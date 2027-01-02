import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as cp from 'child_process';

/* child_process is mocked so nothing spawns; each test says what each CLI's
   `--version` run answers. */
vi.mock('child_process');
const uvPaths = vi.hoisted(() => ({
  lookUpOnPath: vi.fn(),
  getEnvPath: vi.fn(() => '/login/shell/bin:/usr/bin'),
  primeLoginShellPath: vi.fn(async () => {}),
}));
vi.mock('../uv-paths', () => uvPaths);

import { readFactoryCliVersions } from './cli-versions';

const CLAUDE = '/opt/homebrew/bin/claude';
const CODEX = '/opt/homebrew/bin/codex';

type ExecCallback = (err: Error | null, stdout: string, stderr: string) => void;
interface ExecOptions { env: NodeJS.ProcessEnv; timeout: number; killSignal: string }
type RunAnswer = { stdout: string } | { error: Error };

/* Both CLIs on PATH unless a test says otherwise. */
function onPath(found: { claude: boolean; codex: boolean } = { claude: true, codex: true }): void {
  uvPaths.lookUpOnPath.mockImplementation(async (cmd: string) => {
    if (cmd === 'claude') return found.claude ? { kind: 'found', path: CLAUDE } : { kind: 'not_found' };
    if (cmd === 'codex') return found.codex ? { kind: 'found', path: CODEX } : { kind: 'not_found' };
    return { kind: 'not_found' };
  });
}

/* What each CLI's run answers, keyed by the path the lookup gave. */
function runs(answers: Record<string, RunAnswer>): void {
  vi.mocked(cp.execFile).mockImplementation(((file: string, _args: string[], _options: ExecOptions, callback: ExecCallback) => {
    const answer = answers[file];
    if (!answer) throw new Error(`unexpected run of ${file}`);
    if ('error' in answer) callback(answer.error, '', '');
    else callback(null, answer.stdout, '');
    return {} as never;
  }) as never);
}

function runOf(file: string): { args: string[]; options: ExecOptions } {
  const call = vi.mocked(cp.execFile).mock.calls.find(([called]) => called === file);
  if (!call) throw new Error(`${file} never ran`);
  return { args: call[1] as string[], options: call[2] as unknown as ExecOptions };
}

/* The error execFile hands back when it kills a run past its timeout. */
function timedOut(): Error {
  return Object.assign(new Error('Command failed: --version'), { killed: true, signal: 'SIGKILL', code: null });
}

beforeEach(() => {
  vi.mocked(cp.execFile).mockReset();
  uvPaths.lookUpOnPath.mockReset();
  uvPaths.primeLoginShellPath.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('readFactoryCliVersions', () => {
  it('reads "2.1.322 (Claude Code)" and "codex-cli 0.173.0" as their versions', async () => {
    onPath();
    runs({ [CLAUDE]: { stdout: '2.1.322 (Claude Code)\n' }, [CODEX]: { stdout: 'codex-cli 0.173.0\n' } });

    await expect(readFactoryCliVersions()).resolves.toEqual({
      claude: { kind: 'version', version: '2.1.322' },
      codex: { kind: 'version', version: '0.173.0' },
    });
  });

  it('answers not_installed for a CLI the PATH lookup does not find, and runs nothing for it', async () => {
    onPath({ claude: false, codex: false });
    runs({});

    await expect(readFactoryCliVersions()).resolves.toEqual({
      claude: { kind: 'not_installed' },
      codex: { kind: 'not_installed' },
    });
    expect(cp.execFile).not.toHaveBeenCalled();
  });

  it('answers failed, not not_installed, when the PATH lookup itself fails, and runs nothing for it', async () => {
    uvPaths.lookUpOnPath.mockImplementation(async (cmd: string) => (cmd === 'claude' ? { kind: 'failed' } : { kind: 'found', path: CODEX }));
    runs({ [CODEX]: { stdout: 'codex-cli 0.173.0\n' } });

    await expect(readFactoryCliVersions()).resolves.toEqual({
      claude: { kind: 'failed' },
      codex: { kind: 'version', version: '0.173.0' },
    });
    expect(vi.mocked(cp.execFile).mock.calls.map(([file]) => file)).toEqual([CODEX]);
  });

  it('reads each CLI on its own: one missing leaves the other read', async () => {
    onPath({ claude: true, codex: false });
    runs({ [CLAUDE]: { stdout: '2.1.322 (Claude Code)\n' } });

    await expect(readFactoryCliVersions()).resolves.toEqual({
      claude: { kind: 'version', version: '2.1.322' },
      codex: { kind: 'not_installed' },
    });
  });

  it('answers failed when the run errors', async () => {
    onPath();
    const exited = Object.assign(new Error('Command failed'), { code: 1 });
    runs({ [CLAUDE]: { error: exited }, [CODEX]: { error: exited } });

    await expect(readFactoryCliVersions()).resolves.toEqual({
      claude: { kind: 'failed' },
      codex: { kind: 'failed' },
    });
  });

  it('answers failed when the run times out', async () => {
    onPath();
    runs({ [CLAUDE]: { error: timedOut() }, [CODEX]: { error: timedOut() } });

    await expect(readFactoryCliVersions()).resolves.toEqual({
      claude: { kind: 'failed' },
      codex: { kind: 'failed' },
    });
  });

  it('answers failed for output with no x.y.z version', async () => {
    onPath();
    runs({ [CLAUDE]: { stdout: 'Claude Code, latest\n' }, [CODEX]: { stdout: 'codex-cli dev\n' } });

    await expect(readFactoryCliVersions()).resolves.toEqual({
      claude: { kind: 'failed' },
      codex: { kind: 'failed' },
    });
  });

  it("keeps claude's parse anchored and reads codex's version from the first line only", async () => {
    onPath();
    runs({
      [CLAUDE]: { stdout: 'Claude Code 2.1.322\n' },
      [CODEX]: { stdout: 'codex-cli dev\nbuilt with rustc 1.90.0\n' },
    });

    await expect(readFactoryCliVersions()).resolves.toEqual({
      claude: { kind: 'failed' },
      codex: { kind: 'failed' },
    });
  });

  it('runs `--version` for 3 s at most, killed with SIGKILL, on the login shell PATH', async () => {
    onPath();
    runs({ [CLAUDE]: { stdout: '2.1.322 (Claude Code)\n' }, [CODEX]: { stdout: 'codex-cli 0.173.0\n' } });

    await readFactoryCliVersions();

    expect(uvPaths.primeLoginShellPath).toHaveBeenCalled();
    for (const file of [CLAUDE, CODEX]) {
      const { args, options } = runOf(file);
      expect(args).toEqual(['--version']);
      expect(options.timeout).toBe(3000);
      expect(options.killSignal).toBe('SIGKILL');
      expect(options.env.PATH).toBe('/login/shell/bin:/usr/bin');
    }
  });

  it("runs claude in Claude Code's launch environment and codex without the claude-only drops", async () => {
    vi.stubEnv('COWORK_PROBE_SETTING', 'app-only');
    vi.stubEnv('CLAUDECODE', '1');
    onPath();
    runs({ [CLAUDE]: { stdout: '2.1.322 (Claude Code)\n' }, [CODEX]: { stdout: 'codex-cli 0.173.0\n' } });

    await readFactoryCliVersions();

    const claudeEnv = runOf(CLAUDE).options.env;
    const codexEnv = runOf(CODEX).options.env;
    expect(claudeEnv.COWORK_PROBE_SETTING).toBeUndefined();
    expect(claudeEnv.CLAUDECODE).toBeUndefined();
    expect(codexEnv.COWORK_PROBE_SETTING).toBeUndefined();
    expect(codexEnv.CLAUDECODE).toBe('1');
  });

  it('starts both runs before either answers', async () => {
    onPath();
    const pending = new Map<string, ExecCallback>();
    vi.mocked(cp.execFile).mockImplementation(((file: string, _args: string[], _options: ExecOptions, callback: ExecCallback) => {
      pending.set(file, callback);
      return {} as never;
    }) as never);

    const read = readFactoryCliVersions();
    await vi.waitFor(() => expect(pending.size).toBe(2));
    pending.get(CODEX)?.(null, 'codex-cli 0.173.0\n', '');
    pending.get(CLAUDE)?.(null, '2.1.322 (Claude Code)\n', '');

    await expect(read).resolves.toEqual({
      claude: { kind: 'version', version: '2.1.322' },
      codex: { kind: 'version', version: '0.173.0' },
    });
  });
});
