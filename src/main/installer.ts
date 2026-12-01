import { diagnostic } from '../shared/diagnostics';
import { spawn, execFile } from 'child_process';
import { BrowserWindow, app } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { IPC } from '../shared/ipc-channels';
import { sendEvent } from './analytics';
import { getChannel, getInstallSpec, getMinServerVersion } from './server-source';
import { installerStepPlan, meetsMinVersion } from './update-logic';
import { forgetServerCapability, withServerMaintenance } from './server-process';
import { untilHomePassFinishes } from './home-pass-gate';
import { withPrivateUmask } from './tool-environment';
import { lockedServerInstallArgs } from './server-release-install';
import {
  PYTHON_RANGE,
  getLocalBin,
  getEnvPath,
  coworkServerBinCandidates,
  findOnPath,
  resolveUv,
  inspectInstalledVersion,
  privateInterpreterEnv,
  writeUvOverrides,
} from './uv-paths';

interface InstallStep {
  id: string;
  label: string;
  status: 'pending' | 'running' | 'done' | 'error' | 'skipped' | 'warning';
}

interface InstallerOptions {
  shouldAbort?: () => boolean;
}

function getSteps(): InstallStep[] {
  const plan = installerStepPlan(process.platform, getChannel());
  const steps: InstallStep[] = [];
  if (plan.needsXcodeStep) {
    steps.push({ id: 'xcode', label: 'Xcode Command Line Tools', status: 'pending' });
  }
  if (plan.showGitStep) {
    steps.push({ id: 'git', label: 'Check / install git', status: 'pending' });
  }
  steps.push(
    { id: 'uv', label: 'Install uv (Python package manager)', status: 'pending' },
    { id: 'cowork-server', label: 'Install cowork-server', status: 'pending' },
    { id: 'verify', label: 'Verify installation', status: 'pending' },
    { id: 'server', label: 'Start server', status: 'pending' },
  );
  return steps;
}

function canSend(win: BrowserWindow): boolean {
  return !win.isDestroyed() && !win.webContents.isDestroyed();
}

function sendLog(win: BrowserWindow, message: string) {
  if (!canSend(win)) return;
  try {
    win.webContents.send(IPC.INSTALL_LOG, message);
  } catch {}
}

function sendProgress(win: BrowserWindow, steps: InstallStep[]) {
  if (!canSend(win)) return;
  try {
    win.webContents.send(IPC.INSTALL_PROGRESS, JSON.parse(JSON.stringify(steps)));
  } catch {}
}

function runCommand(
  command: string,
  args: string[],
  win: BrowserWindow,
  opts?: { shell?: boolean; shouldAbort?: () => boolean; env?: NodeJS.ProcessEnv }
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const env = {
      ...process.env,
      PATH: getEnvPath(),
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      // Caller-supplied overrides (e.g. UV_PYTHON_PREFERENCE for the
      // `uv tool install` step) win over the inherited environment.
      ...(opts?.env ?? {}),
    };
    // Each step writes tools the sidecar runs, which only the user may write.
    const proc = withPrivateUmask(() => spawn(command, args, {
      env,
      shell: opts?.shell ?? false,
      stdio: ['ignore', 'pipe', 'pipe'],
    }));

    let stdout = '';
    let stderr = '';
    let resolved = false;

    const finish = (code: number, out: string, err: string) => {
      if (resolved) return;
      resolved = true;
      clearInterval(abortWatcher);
      resolve({ code, stdout: out, stderr: err });
    };

    const abortWatcher = setInterval(() => {
      if (!opts?.shouldAbort?.()) return;
      stderr += 'Installation cancelled by user.\n';
      proc.kill('SIGTERM');
    }, 300);

    proc.stdout.on('data', (data: Buffer) => {
      const text = data.toString();
      stdout += text;
      sendLog(win, text);
    });

    proc.stderr.on('data', (data: Buffer) => {
      const text = data.toString();
      stderr += text;
      sendLog(win, text);
    });

    proc.on('close', (code) => {
      finish(code ?? 1, stdout, stderr);
    });

    proc.on('error', (err) => {
      sendLog(win, `Error: ${err.message}\n`);
      finish(1, stdout, err.message);
    });
  });
}

function fileExists(p: string): boolean {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

function xcodeCliInstalled(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile('xcode-select', ['-p'], (err) => {
      resolve(!err);
    });
  });
}

function triggerXcodeInstall(win: BrowserWindow): Promise<boolean> {
  return new Promise((resolve) => {
    const proc = spawn('xcode-select', ['--install'], { stdio: 'pipe' });
    proc.on('close', (code) => {
      if (code === 0) {
        resolve(true);
        return;
      }
      sendLog(win, 'Trying alternate install method...\n');
      const fallback = spawn('open', ['/System/Library/CoreServices/Install Command Line Developer Tools.app']);
      fallback.on('close', (fbCode) => {
        resolve(fbCode === 0);
      });
      fallback.on('error', () => resolve(false));
    });
    proc.on('error', () => resolve(false));
  });
}

function waitForXcodeInstall(
  win: BrowserWindow,
  timeoutMs: number = 600000,
  shouldAbort?: () => boolean
): Promise<boolean> {
  return new Promise((resolve) => {
    let elapsed = 0;
    const interval = 3000;
    const check = () => {
      if (shouldAbort?.()) {
        resolve(false);
        return;
      }
      xcodeCliInstalled().then((installed) => {
        if (installed) {
          resolve(true);
          return;
        }
        elapsed += interval;
        if (elapsed >= timeoutMs) {
          resolve(false);
          return;
        }
        if (!win.isDestroyed()) {
          sendLog(win, '.');
        }
        setTimeout(check, interval);
      });
    };
    check();
  });
}

function sendInstallError(win: BrowserWindow, message: string) {
  if (!canSend(win)) return;
  try {
    win.webContents.send(IPC.INSTALL_ERROR, message);
  } catch {}
}

function sendInstallCancelled(win: BrowserWindow) {
  if (!canSend(win)) return;
  try {
    win.webContents.send(IPC.INSTALL_CANCELLED);
  } catch {}
}

// Discriminated result so the installer's verify step can say WHAT failed.
// The old boolean collapsed three distinct states into one, and the verify
// error then claimed "binary not found" even when the binary was sitting on
// disk with an undeterminable version (ENG-1293/ENG-1323).
export type ServerInstallCheck =
  | { installed: true; binary: string | null }
  | { installed: false; reason: 'binary-missing' }
  | { installed: false; reason: 'version-unknown'; binary: string; detail: string }
  | { installed: false; reason: 'below-minimum'; binary: string; version: string; minVersion: string };

export async function inspectCoworkServerInstall(): Promise<ServerInstallCheck> {
  // Dev mode: if the sibling cowork-server source directory exists,
  // treat it as installed — server-process.ts will run it via `uv run`.
  if (!app.isPackaged) {
    const devDir = process.env.COWORK_SERVER_DIR
      ? path.resolve(process.env.COWORK_SERVER_DIR)
      : path.join(__dirname, '..', '..', '..', '..', 'cowork-server');
    if (fileExists(path.join(devDir, 'pyproject.toml'))) return { installed: true, binary: null };
  }
  // Same candidate list server-process.getCoworkServerBin() starts from (the
  // prod+win32 %LOCALAPPDATA%\bin fallback included) — otherwise this check
  // and the thing it's gating could disagree: a prod Windows install whose
  // binary sits only at the legacy location, off PATH, would start fine but
  // report binary-missing here and trigger a needless reinstall.
  const binary = coworkServerBinCandidates().find(fileExists) ?? await findOnPath('cowork-server');
  if (!binary) return { installed: false, reason: 'binary-missing' };

  // Binary exists — verify the installed version meets the minimum.
  // An outdated version may be missing new dependencies (e.g. alembic)
  // and crash on import, so we treat it as "not installed" to trigger
  // the installer which does --force --reinstall.
  const probe = await inspectInstalledVersion();
  if (probe.version === null) {
    diagnostic("main.installer", "INFO", "installer_cowork_server_version_could_not_be_determined_reinstall_needed", '[installer] cowork-server version could not be determined, reinstall needed');
    return { installed: false, reason: 'version-unknown', binary, detail: probe.reason };
  }
  const { version } = probe;
  const minVersion = getMinServerVersion();
  if (!meetsMinVersion(version, minVersion)) {
    diagnostic("main.installer", "INFO", "installer_cowork_server_is_below_minimum_needs_upgrade",
      `[installer] cowork-server ${version} is below minimum ${minVersion}, needs upgrade`,
    );
    return { installed: false, reason: 'below-minimum', binary, version, minVersion };
  }
  return { installed: true, binary };
}

export async function checkCoworkServerInstalled(): Promise<boolean> {
  return (await inspectCoworkServerInstall()).installed;
}

// Convenience wrapper used by the boot flow IPC. Returns the full
// readiness picture so the renderer can branch cleanly.
export async function checkInstallStatus(): Promise<{
  antonInstalled: boolean;
  serverDepsReady: boolean;
}> {
  /* The home's first pass can remove a tool environment another account could
   * write (discardToolEnvironment in private-files.ts), so it is looked for
   * only once that pass has run. */
  await untilHomePassFinishes();
  const installed = await checkCoworkServerInstalled();
  // Both fields report the same value — cowork-server is a single
  // package that includes all server dependencies. The two-field
  // shape is kept for renderer compatibility with the old boot flow.
  return { antonInstalled: installed, serverDepsReady: installed };
}

export async function runInstaller(win: BrowserWindow, opts?: InstallerOptions): Promise<boolean> {
  const steps = getSteps();
  const shouldAbort = opts?.shouldAbort ?? (() => false);

  const setStep = (id: string, status: InstallStep['status']) => {
    const step = steps.find((s) => s.id === id);
    if (step) step.status = status;
    sendProgress(win, steps);
  };

  const abortIfRequested = () => {
    if (!shouldAbort()) return false;
    const runningStep = steps.find((step) => step.status === 'running');
    if (runningStep) {
      runningStep.status = 'skipped';
    }
    for (const step of steps) {
      if (step.status === 'pending') {
        step.status = 'skipped';
      }
    }
    sendProgress(win, steps);
    sendLog(win, '\nInstallation cancelled by user.\n');
    sendInstallCancelled(win);
    return true;
  };

  try {
    if (abortIfRequested()) return false;

    await untilHomePassFinishes();
    if (abortIfRequested()) return false;

    const plan = installerStepPlan(process.platform, getChannel());

    // Step 0 (macOS, git channel only): Xcode Command Line Tools. PyPI
    // installs are wheel-only and never invoke git, so a stock Mac skips
    // this entirely.
    if (plan.needsXcodeStep) {
      setStep('xcode', 'running');
      sendLog(win, '--- Checking for Xcode Command Line Tools ---\n');
      const hasXcode = await xcodeCliInstalled();
      if (!hasXcode) {
        if (abortIfRequested()) return false;
        sendLog(win, 'Xcode Command Line Tools not found.\n');
        sendLog(win, 'Attempting to launch installer — please click "Install" in the system dialog.\n');
        const triggered = await triggerXcodeInstall(win);
        if (triggered) {
          sendLog(win, 'Installer launched. Continuing with dependency checks while CLT installs.\n');
          sendLog(win, 'You can also install manually from Terminal: xcode-select --install\n');
          const installedQuickly = await waitForXcodeInstall(win, 15000, shouldAbort);
          if (installedQuickly) {
            sendLog(win, 'Xcode Command Line Tools installed.\n');
            setStep('xcode', 'done');
          } else {
            sendLog(win, 'Xcode Command Line Tools still installing in background (non-blocking).\n');
            setStep('xcode', 'warning');
          }
        } else {
          sendLog(win, 'Could not launch Xcode installer automatically.\n');
          sendLog(win, 'Please run manually in Terminal: xcode-select --install\n');
          setStep('xcode', 'warning');
        }
      } else {
        sendLog(win, 'Xcode Command Line Tools found.\n');
        setStep('xcode', 'done');
      }
    }

    if (abortIfRequested()) return false;

    // Step 1: Check git. Only shown on the git channel, where uv shells out
    // to fetch a git+https source. A pypi install is wheels-only, so the git
    // step is skipped entirely (no "Checking for git" row/log) — git is at
    // most a runtime nice-to-have for agent tasks there, not an install
    // prerequisite worth surfacing.
    if (plan.showGitStep) {
      setStep('git', 'running');
      sendLog(win, '--- Checking for git ---\n');
      let gitStatus: InstallStep['status'] = 'done';
      const gitPath = await findOnPath('git');
      if (!gitPath) {
        if (!plan.gitRequired) {
          sendLog(win, 'git not found. Not required for this install; agent features that use git will be limited until it is installed.\n');
          gitStatus = 'warning';
        } else if (process.platform === 'darwin') {
          setStep('git', 'error');
          sendLog(win, '\nERROR: git is not installed.\n');
          sendLog(win, 'Install it with: xcode-select --install\n');
          sendInstallError(win, 'git is required but not found.');
          return false;
        } else if (process.platform !== 'win32') {
          // Linux/other: the deb declares git as a package dependency, so
          // this only triggers if git was removed after install. No winget
          // here, and auto-installing via the right package manager is
          // guesswork — tell the user what to run.
          setStep('git', 'error');
          sendLog(win, '\nERROR: git is not installed.\n');
          sendLog(win, 'Install it with your package manager, e.g.:\n');
          sendLog(win, '  Debian/Ubuntu: sudo apt install git\n');
          sendLog(win, '  Fedora:        sudo dnf install git\n');
          sendInstallError(win, 'git is required but not found.');
          return false;
        } else {
          sendLog(win, 'git not found. Installing via winget...\n');
          const result = await runCommand(
            'winget',
            ['install', '--id', 'Git.Git', '-e', '--source', 'winget', '--accept-package-agreements', '--accept-source-agreements'],
            win,
            { shouldAbort }
          );
          if (abortIfRequested()) return false;
          if (result.code !== 0) {
            setStep('git', 'error');
            sendLog(win, '\nERROR: Failed to install git via winget.\n');
            sendLog(win, 'Install it manually from: https://git-scm.com/downloads/win\n');
            sendInstallError(win, 'Failed to install git.');
            return false;
          }
          // winget can install git machine-wide (C:\Program Files\Git\cmd) or
          // per-user (%LOCALAPPDATA%\Programs\Git\cmd) depending on elevation.
          // Probe both since winget updates the registry PATH but not the running
          // process's inherited env — we must inject the real path ourselves.
          const gitCandidates = [
            'C:\\Program Files\\Git\\cmd',
            path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Git', 'cmd'),
          ];
          const gitCmdPath = gitCandidates.find(p => fileExists(path.join(p, 'git.exe')));
          if (!gitCmdPath) {
            setStep('git', 'error');
            sendLog(win, '\nERROR: git was installed but its path could not be located.\n');
            sendInstallError(win, 'git installed but path not found.');
            return false;
          }
          if (!process.env.PATH?.includes(gitCmdPath)) {
            process.env.PATH = `${gitCmdPath}${path.delimiter}${process.env.PATH ?? ''}`;
          }
          if (!(await findOnPath('git'))) {
            setStep('git', 'error');
            sendLog(win, '\nERROR: git was installed but is still not resolvable on PATH.\n');
            sendInstallError(win, 'git not resolvable after install.');
            return false;
          }
          sendLog(win, 'git installed successfully.\n');
        }
      } else {
        sendLog(win, `git found at ${gitPath}.\n`);
      }
      setStep('git', gitStatus);
    }

    // Step 2: Check/install uv
    if (abortIfRequested()) return false;
    setStep('uv', 'running');
    sendLog(win, '\n--- Checking for uv ---\n');
    // Probed locations first (that is the binary the install step runs);
    // PATH fallback so a package-manager uv still reports its real location.
    let uvPath = await resolveUv();

    if (!uvPath) {
      sendLog(win, 'uv not found. Installing...\n');
      if (process.platform === 'win32') {
        const result = await runCommand(
          'powershell',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
           "& ([scriptblock]::Create((Invoke-RestMethod https://astral.sh/uv/install.ps1)))"],
          win,
          { shouldAbort }
        );
        if (abortIfRequested()) return false;
        if (result.code !== 0) {
          setStep('uv', 'error');
          sendInstallError(win, 'Failed to install uv');
          return false;
        }
      } else {
        const result = await runCommand(
          'sh',
          ['-c', 'curl -LsSf https://astral.sh/uv/install.sh | sh'],
          win,
          { shell: false, shouldAbort }
        );
        if (abortIfRequested()) return false;
        if (result.code !== 0) {
          setStep('uv', 'error');
          sendInstallError(win, 'Failed to install uv');
          return false;
        }
      }
      uvPath = await resolveUv();
      if (!uvPath) {
        setStep('uv', 'error');
        sendLog(win, 'ERROR: uv installation completed but binary not found.\n');
        sendInstallError(win, 'uv installation failed');
        return false;
      }
      sendLog(win, `uv installed at ${uvPath}.\n`);
    } else {
      sendLog(win, `uv found at ${uvPath}.\n`);
    }
    setStep('uv', 'done');

    // Step 3: Install cowork-server
    if (abortIfRequested()) return false;
    setStep('cowork-server', 'running');
    sendLog(win, `\n--- Installing cowork-server v${getMinServerVersion()}+ ---\n`);

    // The same binary the uv step resolved and logged ("uv found at X") —
    // re-deriving here could execute a different uv than the one reported.
    const uvBin = uvPath;
    const spec = getInstallSpec();
    sendLog(win, `Source: ${spec.channel} — ${spec.package}${spec.overrides.length ? ` (override: ${spec.overrides.join(', ')})` : ''}\n`);

    // Resolve the stream's exact release. Its packaged contract selects Anton
    // and every registry dependency; lookup failure stops before installation.
    let packageSpec = spec.package;
    if (spec.channel === 'pypi' && !process.env.COWORK_SERVER_PACKAGE) {
      const { resolvePypiInstallTarget } = await import('./server-updater');
      const target = await resolvePypiInstallTarget();
      if (target) {
        packageSpec = `cowork-server==${target.version}`;
        sendLog(win, `Resolved cowork-server ${target.version} from PyPI\n`);
      } else {
        setStep('cowork-server', 'error');
        sendInstallError(win, 'Could not select a server release. Retry when PyPI is available.');
        return false;
      }
    }
    /*
     * --no-cache: this install builds the sidecar's environment when there
     * is none, as after the first launch removed one another account could
     * write (`checkToolEnvironmentsOnce`, the home pass). uv's package cache
     * is shared by every channel and the user's own projects, and an older
     * build or the user's own uv left it as their umask made it, so another
     * account may have changed an unpacked file there. uv links those files
     * into the environment without hashing them again, even with --refresh,
     * which revalidates only what the index says.
     */
    const installArgs = [
      'tool', 'install',
      packageSpec,
      '--force', '--reinstall',
      '--python', PYTHON_RANGE,
      '--no-cache',
    ];

    /*
     * UV_PYTHON_PREFERENCE=only-managed — without this uv builds the tool
     * venv on whatever base interpreter it discovers on PATH (Anaconda /
     * Miniconda, the Windows Store python stub, …). Those bases are not
     * self-contained, so the resulting venv can be broken or fail to launch
     * outside their activation shell. A uv-managed standalone CPython has no
     * such dependency, and uv fetches it on demand if absent. On macOS and
     * Linux uv fetches it into Cowork's own private folder, never uv's shared
     * one, which another account may have changed (`privateInterpreterEnv`).
     */
    let interpreterEnv: NodeJS.ProcessEnv;
    try {
      interpreterEnv = await privateInterpreterEnv();
    } catch (err: any) {
      setStep('cowork-server', 'error');
      sendLog(win, `\nERROR: ${err.message}\n`);
      sendInstallError(win, err.message);
      return false;
    }
    const uvOverrides = writeUvOverrides(spec.overrides);
    const uvEnv: NodeJS.ProcessEnv = {
      ...interpreterEnv,
      // Exact requirements in the release contract enable only reviewed rc versions.
      ...uvOverrides.env,
    };
    sendLog(win, `Python: uv-managed (UV_PYTHON_PREFERENCE=only-managed${interpreterEnv.UV_PYTHON_INSTALL_DIR ? `, in ${interpreterEnv.UV_PYTHON_INSTALL_DIR}` : ''})\n`);

    const installResult = await withServerMaintenance(
      () => {
        // The install replaces the server whose answer is recorded.
        forgetServerCapability();
        return runCommand(uvBin, lockedServerInstallArgs(uvBin, installArgs), win, { shouldAbort, env: uvEnv });
      },
    ).finally(() => uvOverrides.remove());
    if (abortIfRequested()) return false;

    if (installResult.code !== 0) {
      setStep('cowork-server', 'error');
      sendLog(win, '\nERROR: Failed to install cowork-server.\n');
      sendInstallError(win, 'cowork-server installation failed');
      return false;
    }
    sendLog(win, 'cowork-server installed.\n');
    setStep('cowork-server', 'done');

    // Step 4: Verify
    if (abortIfRequested()) return false;
    setStep('verify', 'running');
    sendLog(win, '\n--- Verifying installation ---\n');
    const check = await inspectCoworkServerInstall();
    if (!check.installed) {
      setStep('verify', 'error');
      if (check.reason === 'binary-missing') {
        sendLog(win, 'ERROR: cowork-server binary not found after installation.\n');
      } else if (check.reason === 'version-unknown') {
        sendLog(win, `ERROR: cowork-server was found at ${check.binary}, but its version could not be determined via uv.\nCause: ${check.detail}\n`);
      } else {
        sendLog(win, `ERROR: cowork-server v${check.version} at ${check.binary} is below the required minimum v${check.minVersion}.\n`);
      }
      sendInstallError(win, 'Verification failed');
      return false;
    }
    if (check.binary) sendLog(win, `cowork-server found at ${check.binary}\n`);
    sendLog(win, 'cowork-server is ready!\n');
    setStep('verify', 'done');

    // Step 5: Start the server
    if (abortIfRequested()) return false;
    setStep('server', 'running');
    sendLog(win, '\n--- Starting server ---\n');
    try {
      const { startServer } = await import('./server-process');
      const result = await startServer();
      if (result.ok) {
        sendLog(win, `Server running on http://127.0.0.1:${result.port}\n`);
        setStep('server', 'done');
      } else {
        sendLog(win, `WARNING: server did not start: ${result.reason}\n`);
        sendLog(win, 'You can retry by re-launching the app.\n');
        setStep('server', 'warning');
      }
    } catch (err: any) {
      sendLog(win, `WARNING: server start threw: ${err.message}\n`);
      setStep('server', 'warning');
    }

    sendEvent('ANTONAPP_INSTALLATION_SUCCESS');
    if (canSend(win)) {
      win.webContents.send(IPC.INSTALL_DONE);
    }
    return true;
  } catch (err: any) {
    sendLog(win, `\nUnexpected error: ${err.message}\n`);
    sendInstallError(win, err.message);
    return false;
  }
}
