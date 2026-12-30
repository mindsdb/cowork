import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, win32 } from 'node:path';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import yaml from 'js-yaml';
import { assertWindowsSignature, readWindowsSignatures } from './windows-signatures.mjs';
import { assertSetupPassed, inspectableCopy, packageIdentity, validateManifest } from './macos-setup-contract.mjs';
import { appEnvironment, assertRemoved, assertTrimmed, installedExecutable, removalPlan, rootsToRemove, ROOT_AUTO_UPDATE_BACKUP, ROOT_BACKUP } from './windows-setup-contract.mjs';

const R3 = 'D69B561148F01C77C54578C10926DF5B856976AD';
const X1 = 'CABD2A79A1076A31F21D253635CB039D4329A5E8';
const R46 = '53A2B04BCA6BD645E6398A8EC40DD2BF77C3A290';
const YR = 'C5F111DA84F7DEF8E6F3F99F8F5F36FF85BAB1B1';
const OTHER = 'A'.repeat(40);
const entry = (store, thumbprint, subject = 'CN=Fixture') => ({ store, thumbprint, subject });

test('the trim removes every downloaded root and the named roots the image installed, nothing else', () => {
  const stores = [
    entry('LocalMachine\\AuthRoot', OTHER), entry('LocalMachine\\AuthRoot', R3),
    entry('LocalMachine\\Root', X1), entry('LocalMachine\\Root', R46), entry('LocalMachine\\Root', YR), entry('LocalMachine\\Root', 'B'.repeat(40)),
    entry('CurrentUser\\Root', R3), entry('CurrentUser\\Root', 'B'.repeat(40)),
  ];
  assert.deepEqual(rootsToRemove(stores), [stores[0], stores[1], stores[2], stores[3], stores[4]]);
  assert.deepEqual(rootsToRemove([entry('LocalMachine\\Root', X1.toLowerCase())]).length, 1);
});

test('the removal plan names exactly the planned certificates, AuthRoot first, and refuses anything else', () => {
  assert.deepEqual(
    removalPlan([entry('LocalMachine\\Root', R3), entry('LocalMachine\\AuthRoot', OTHER), entry('LocalMachine\\AuthRoot', R3)]),
    [{ store: 'AuthRoot', thumbprint: OTHER }, { store: 'AuthRoot', thumbprint: R3 }, { store: 'Root', thumbprint: R3 }],
  );
  // CurrentUser\Root deletes open a confirmation dialog; a quote would escape a path.
  assert.throws(() => removalPlan([entry('CurrentUser\\Root', R3)]), /Refusing/);
  assert.throws(() => removalPlan([entry('LocalMachine\\Root', `${R3.slice(0, 39)}'`)]), /Refusing/);
  assert.throws(() => removalPlan([entry('LocalMachine\\My', R3)]), /Refusing/);
});

test('the workflow restores the runner\'s roots and settings from where the harness backs them up, even after a failure', () => {
  const workflow = readFileSync(resolve('.github/workflows/windows-setup-smoke.yml'), 'utf8');
  const restore = workflow.slice(workflow.indexOf('- name: Restore the runner\'s root store'));
  assert.match(restore, /^- name: Restore the runner's root store\n\s+if: always\(\)/);
  assert.ok(restore.includes(ROOT_BACKUP) && restore.includes(ROOT_AUTO_UPDATE_BACKUP));
  assert.ok(workflow.indexOf('Restore the runner\'s root store') > workflow.indexOf('npm run test:windows-setup'));
});

test('a trim that left a downloaded root, a named root visible to Python, or root downloads off fails before setup', () => {
  const on = { policy: null, setting: null };
  const trimmed = (entries, rootAutoUpdateOff = on) => assertTrimmed({ entries, rootAutoUpdateOff });
  assert.doesNotThrow(() => assertRemoved({ entries: [entry('LocalMachine\\Root', 'B'.repeat(40)), entry('CurrentUser\\Root', 'B'.repeat(40))] }));
  assert.throws(() => assertRemoved({ entries: [entry('LocalMachine\\AuthRoot', OTHER)] }), /remain in LocalMachine\\AuthRoot/);
  assert.doesNotThrow(() => trimmed([entry('LocalMachine\\Root', 'B'.repeat(40)), entry('CurrentUser\\Root', 'B'.repeat(40))]));
  // Once downloads are back on, another program on the runner may download an unrelated root, as on a fresh machine.
  assert.doesNotThrow(() => trimmed([entry('LocalMachine\\AuthRoot', OTHER)]));
  assert.throws(() => trimmed([entry('LocalMachine\\AuthRoot', R3)]), /GlobalSign Root CA - R3 in LocalMachine\\AuthRoot/);
  assert.throws(() => trimmed([entry('CurrentUser\\Root', R3)]), /GlobalSign Root CA - R3 in CurrentUser\\Root/);
  assert.throws(() => trimmed([entry('LocalMachine\\Root', X1)]), /ISRG Root X1 in LocalMachine\\Root/);
  // pypi.org and GitHub's hosts send a newer root cross-signed by R3 or X1, and verify at either.
  assert.throws(() => trimmed([entry('LocalMachine\\Root', R46)]), /GlobalSign Root R46 in LocalMachine\\Root/);
  assert.throws(() => trimmed([entry('CurrentUser\\Root', YR)]), /ISRG Root YR in CurrentUser\\Root/);
  // The hosted image sets the policy; left on, Install uv fails where a fresh machine downloads ISRG Root X1.
  assert.throws(() => trimmed([], { policy: 1, setting: null }), /still turned off/);
  assert.throws(() => trimmed([], { policy: null, setting: 1 }), /still turned off/);
});

test('the release-server-install Windows jobs remove and check the same named roots, with no list of their own', () => {
  const workflow = readFileSync(resolve('.github/workflows/tests-unit.yml'), 'utf8');
  const job = workflow.slice(workflow.indexOf('\n  release-server-install:'), workflow.indexOf('\n  nginx-logging:'));
  const trim = job.slice(job.indexOf('- name: Remove the roots a fresh Windows downloads only on demand'), job.indexOf('- name: Verify real downloads on that store'));
  assert.match(trim, /import \{ ON_DEMAND_ROOTS \} from '\.\/scripts\/windows-setup-contract\.mjs'/);
  assert.match(trim, /"COWORK_ON_DEMAND_ROOTS=\$roots" >> \$env:GITHUB_ENV/);
  // An action pinned to a commit SHA is not a root list.
  assert.doesNotMatch(job.replace(/^\s*(?:- )?uses: .*$/gm, ''), /[0-9A-F]{40}/i);
  // ReleaseTests may hold commit ids and wheel digests; the trust and store tests come after it.
  const python = readFileSync(resolve('scripts/test_install_release_server.py'), 'utf8');
  assert.notEqual(python.indexOf('\nclass TrustTests('), -1);
  assert.doesNotMatch(python.slice(python.indexOf('\nclass TrustTests(')), /\b[0-9a-f]{40}\b|\b[0-9a-f]{64}\b/i);
});

test('the harness checks the emptied AuthRoot before it turns root downloads back on', () => {
  const smoke = readFileSync(resolve('scripts/windows-setup-smoke.mjs'), 'utf8');
  const removed = smoke.indexOf('assertRemoved(await rootStores(');
  const downloadsOn = smoke.indexOf('Remove-ItemProperty');
  assert.ok(removed > 0 && removed < downloadsOn && downloadsOn < smoke.indexOf('assertTrimmed(await rootStores('));
});

test('the harness launches the installed exe before it copies it, and stops what is left from the install folder', () => {
  const smoke = readFileSync(resolve('scripts/windows-setup-smoke.mjs'), 'utf8');
  const at = (text) => {
    const index = smoke.indexOf(text);
    assert.ok(index > 0, text);
    return index;
  };
  assert.ok(at("result.failingStep = 'Verify installed signatures'") < at("result.failingStep = 'Check release fuses'"));
  assert.ok(at("result.failingStep = 'Check release fuses'") < at('await checkLaunches(installedApp)'));
  assert.ok(at('await checkLaunches(installedApp)') < at("await stopInstalledApp(installed.installLocation, 'stopped-after-launch-checks.txt')"));
  assert.ok(at("await stopInstalledApp(installed.installLocation, 'stopped-after-launch-checks.txt')") < at("result.failingStep = 'Open signed app'"));
  assert.ok(at("result.failingStep = 'Open signed app'") < at("result.failingStep = 'Prepare inspectable copy'"));
  assert.ok(at("result.failingStep = 'Prepare inspectable copy'") < at("result.failingStep = 'Trim root store'"));
  assert.match(smoke, /const installedApp = \{ executable: installed\.executable,/);
  // The install-folder sweep runs whether the checks pass or throw.
  assert.match(smoke, /\} finally \{\n\s+await stopInstalledApp\(installed\.installLocation, 'stopped-after-launch-checks\.txt'\);\n\s+\}/);
});

test('Windows preparation checks the unpacked app fuses before handing it to the signer', () => {
  const { jobs } = yaml.load(readFileSync(resolve('.github/workflows/build-windows-installer.yml'), 'utf8'));
  const steps = jobs.prepare.steps;
  const build = steps.findIndex(step => step.name === 'Prepare the unpacked Windows app');
  const check = steps.findIndex(step => step.name === 'Check release fuses');
  const upload = steps.findIndex(step => step.name === 'Upload the unpacked app for the signing job');
  assert.ok(build >= 0 && build < check && check < upload);
  assert.equal(steps[check].if, undefined);
  assert.equal(steps[check].env.COWORK_BUILD_KIND, '${{ inputs.build_kind }}');
  assert.match(steps[check].run, /node scripts\/channel-identity\.mjs value productName/);
  assert.match(steps[check].run, /node scripts\/release-app-check\.mjs "release\/win-unpacked\/\$product\.exe"/);
  assert.equal(steps[upload].with.path, 'release/win-unpacked/');
  assert.equal(jobs.build.needs, 'prepare');
});

test('the app gets a fresh profile and system folders only, never CI tokens or runner tools', () => {
  const runner = {
    SystemRoot: 'C:\\Windows', SystemDrive: 'C:', PATHEXT: '.COM;.EXE;.BAT;.CMD', ProgramData: 'C:\\ProgramData',
    ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', NUMBER_OF_PROCESSORS: '4',
    PROCESSOR_ARCHITECTURE: 'AMD64', OS: 'Windows_NT', USERNAME: 'runneradmin', USERDOMAIN: 'runner', COMPUTERNAME: 'runner',
    GITHUB_TOKEN: 'secret', ACTIONS_RUNTIME_TOKEN: 'secret', COWORK_SERVER_PACKAGE: 'C:\\source', UV_TOOL_DIR: 'C:\\tools',
    Path: 'C:\\hostedtoolcache\\windows\\uv;C:\\Program Files\\Git\\cmd', USERPROFILE: 'C:\\Users\\runneradmin',
  };
  const environment = appEnvironment('D:\\a\\_temp\\cowork-profile-x', 41234, runner);
  for (const key of ['GITHUB_TOKEN', 'ACTIONS_RUNTIME_TOKEN', 'COWORK_SERVER_PACKAGE', 'UV_TOOL_DIR', 'Path']) assert.equal(environment[key], undefined, key);
  assert.equal(environment.PATH, 'C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem;C:\\Windows\\System32\\WindowsPowerShell\\v1.0');
  for (const key of ['USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'UV_CACHE_DIR', 'UV_PYTHON_INSTALL_DIR']) {
    assert.ok(environment[key].startsWith('D:\\a\\_temp\\cowork-profile-x'), key);
  }
  assert.equal(environment.COWORK_SERVER_PORT, '41234');
});

// Shapes recorded from the hosted runner: no InstallLocation, and Stable's folder is the package name.
const registration = (displayName, displayIcon) => ({ displayName, installLocation: null, displayIcon });
const programs = 'C:\\Users\\runneradmin\\AppData\\Local\\Programs';

test('the installed executable comes from the channel\'s own uninstall registration', () => {
  const staging = registration('MindsHub Cowork (Staging) 2.261023.1-722.ge5d59fbb', `${programs}\\anton\\MindsHub Cowork (Staging).exe,0`);
  const prod = registration('MindsHub Cowork 2.261023.1', `"${programs}\\MindsHub Cowork\\MindsHub Cowork.exe",0`);
  assert.deepEqual(installedExecutable([staging, prod], 'MindsHub Cowork (Staging)', programs), { installLocation: `${programs}\\anton`, executable: `${programs}\\anton\\MindsHub Cowork (Staging).exe` });
  // Prod's name is a prefix of Staging's; a startsWith match would see two installations.
  assert.equal(installedExecutable([staging, prod], 'MindsHub Cowork', programs).executable, `${programs}\\MindsHub Cowork\\MindsHub Cowork.exe`);
  assert.throws(() => installedExecutable([staging], 'MindsHub Cowork', programs), /found 0/);
  assert.throws(() => installedExecutable([prod, { ...prod }], 'MindsHub Cowork', programs), /found 2/);
  for (const displayIcon of ['C:\\Windows\\System32\\cmd.exe,0', `${programs}\\MindsHub Cowork\\icon.ico`, `${programs}\\MindsHub Cowork.exe`, `${programs}\\a\\b\\MindsHub Cowork.exe`, 'C:\\Users\\other\\MindsHub Cowork\\MindsHub Cowork.exe']) {
    assert.throws(() => installedExecutable([{ ...prod, displayIcon }], 'MindsHub Cowork', programs), /per-user Programs folder/, displayIcon);
  }
});

test('the inspectable copy keeps the install folder\'s name in a fresh folder and launches the executable inside it', () => {
  const staging = registration('MindsHub Cowork (Staging) 2.261023.1-722.ge5d59fbb', `${programs}\\anton\\MindsHub Cowork (Staging).exe,0`);
  const { installLocation, executable } = installedExecutable([staging], 'MindsHub Cowork (Staging)', programs);
  assert.deepEqual(inspectableCopy(installLocation, executable, 'D:\\a\\_temp\\cowork-app-x', win32), {
    root: 'D:\\a\\_temp\\cowork-app-x\\anton',
    executable: 'D:\\a\\_temp\\cowork-app-x\\anton\\MindsHub Cowork (Staging).exe',
  });
  for (const outside of [installLocation, `${programs}\\MindsHub Cowork\\MindsHub Cowork.exe`, `${programs}\\anton-old\\MindsHub Cowork (Staging).exe`]) {
    assert.throws(() => inspectableCopy(installLocation, outside, 'D:\\a\\_temp\\cowork-app-x', win32), /not inside the installed app/, outside);
  }
});

test('Windows installer URLs and manifests are checked like the macOS package', () => {
  const version = '2.26.10.23.1-stable-e5d59fb';
  const key = `mindshub-cowork/windows/snapshots/mindshub-cowork-${version}.exe`;
  const url = `https://downloads.mindshub.ai/${key}`;
  const manifest = { version, key, url, size_bytes: 113843464, sha256: '523d85c9abea24ac973c60adec1d3a160dc183d42f447280215f3543fc9f4c90' };
  assert.equal(validateManifest(manifest, 'stable', url, '', 'windows'), manifest);
  assert.throws(() => validateManifest(manifest, 'stable', url.replace('e5d59fb', '1234567'), '', 'windows'), /this pipeline/);
  assert.throws(() => validateManifest(manifest, 'stable'), /macOS package URL/);
  for (const invalid of [url.replace('.exe', '.pkg'), url.replace('/windows/', '/mac/'), `${url}?x=1`, url.replace('/snapshots/', '/')]) {
    assert.throws(() => packageIdentity(invalid, 'stable', 'windows'));
  }
  assert.equal(packageIdentity('https://downloads.mindshub.ai/mindshub-cowork/windows/mindshub-cowork-2.26.10.23.1.exe', 'prod', 'windows'), '2.26.10.23.1');
});

test('the notification reads Windows results and can name the root-trim phase', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cowork-windows-summary-'));
  const artifacts = join(directory, 'test-results/windows-setup-stable');
  mkdirSync(artifacts, { recursive: true });
  writeFileSync(join(artifacts, 'result.json'), JSON.stringify({ passed: false, failingStep: 'Trim root store' }));
  const output = join(directory, 'output');
  writeFileSync(output, '');
  const processResult = spawnSync(process.execPath, [resolve('scripts/macos-setup-summary.mjs')], { cwd: directory, env: { ...process.env, CHANNELS: 'stable', GITHUB_OUTPUT: output, INSTALL_RESULT: 'failure', SETUP_PLATFORM: 'windows' }, encoding: 'utf8' });
  assert.equal(processResult.status, 0, processResult.stderr);
  assert.match(readFileSync(output, 'utf8'), /label=Windows setup \(stable: Trim root store; setup logs/);
  const unknown = spawnSync(process.execPath, [resolve('scripts/macos-setup-summary.mjs')], { cwd: directory, env: { ...process.env, CHANNELS: 'stable', GITHUB_OUTPUT: output, SETUP_PLATFORM: 'linux' }, encoding: 'utf8' });
  assert.notEqual(unknown.status, 0);
});

test('the real smoke command refuses a local machine and still writes failure evidence', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cowork-windows-guard-'));
  const command = spawnSync(process.execPath, [resolve('scripts/windows-setup-smoke.mjs')], {
    cwd: directory, encoding: 'utf8', timeout: 15_000,
    env: { ...process.env, GITHUB_ACTIONS: 'false', WINDOWS_SETUP_CHANNEL: 'stable', GITHUB_STEP_SUMMARY: '' },
  });
  assert.equal(command.status, 1, command.stderr);
  const result = JSON.parse(readFileSync(join(directory, 'test-results/windows-setup-stable/result.json'), 'utf8'));
  assert.equal(result.passed, false);
  assert.equal(result.failingStep, 'Preparation');
  assert.match(result.error, /GitHub-hosted Windows runner/);
});

function setupObserver(invoke, isMainFrame = true) {
  const ipcRenderer = new EventEmitter();
  ipcRenderer.invoke = invoke;
  let bridge;
  runInNewContext(readFileSync(new URL('./windows-setup-observer.cjs', import.meta.url), 'utf8'), {
    process: { isMainFrame },
    require: (name) => {
      if (name === 'node:crypto') return { randomUUID };
      assert.equal(name, 'electron');
      return { ipcRenderer, contextBridge: { exposeInMainWorld: (name, value) => {
        assert.equal(name, '__setupSmoke');
        bridge = value;
      } } };
    },
  });
  return { ipcRenderer, snapshot: () => JSON.parse(JSON.stringify(bridge.snapshot())), bridge };
}

test('the observer routes onboarding to setup without starting or replacing installation', async () => {
  const calls = [];
  const { ipcRenderer, snapshot } = setupObserver(async (...args) => {
    calls.push(args);
    return args[0] === 'install:start' ? true : { configured: false };
  });
  assert.equal(snapshot().startCalls, 0);
  assert.notEqual(snapshot().documentId, setupObserver(async () => true).snapshot().documentId);
  assert.equal(calls.length, 0);
  assert.equal((await ipcRenderer.invoke('settings:check-configured')).configured, true);
  assert.equal(calls.length, 0);
  await ipcRenderer.invoke('install:check', 'unchanged argument');
  assert.deepEqual(calls, [['install:check', 'unchanged argument']]);
  assert.equal(await ipcRenderer.invoke('install:start'), true);
  assert.equal(snapshot().returned, true);
  assert.equal(snapshot().startCalls, 1);
  assert.equal(calls.filter(([channel]) => channel === 'install:start').length, 1);
  assert.equal((await ipcRenderer.invoke('settings:check-configured')).configured, false);
  await ipcRenderer.invoke('install:start');
  assert.equal(snapshot().startCalls, 2);
});

test('completion events cannot turn a false return or warning into a passing setup', async () => {
  for (const returned of [false, true]) {
    const { ipcRenderer, snapshot } = setupObserver(async () => returned);
    const steps = ['uv', 'cowork-server', 'verify', 'server'].map((id) => ({ id, status: 'done' }));
    ipcRenderer.emit('install:progress', {}, steps);
    ipcRenderer.emit('install:log', {}, 'uv not found. Installing...\n');
    ipcRenderer.emit('install:log', {}, 'uv installed at fixture\n');
    ipcRenderer.emit('install:done', {});
    assert.equal(snapshot().returned, null);
    assert.equal(await ipcRenderer.invoke('install:start'), returned);
    assert.equal(snapshot().returned, returned);
    if (returned) assert.doesNotThrow(() => assertSetupPassed(snapshot()));
    else assert.throws(() => assertSetupPassed(snapshot()), /did not finish successfully/);
    steps[3].status = 'warning';
    ipcRenderer.emit('install:progress', {}, steps);
    assert.throws(() => assertSetupPassed(snapshot()));
  }
});

test('the observer preserves installer rejection, error and cancellation without installing in subframes', async () => {
  const error = new Error('installer failed');
  const { ipcRenderer, snapshot } = setupObserver(async () => { throw error; });
  await assert.rejects(ipcRenderer.invoke('install:start'), (actual) => actual === error);
  assert.equal(snapshot().returned, false);
  assert.match(snapshot().error, /installer failed/);
  ipcRenderer.emit('install:error', {}, 'certificate failure');
  assert.equal(snapshot().error, 'certificate failure');
  ipcRenderer.emit('install:cancelled', {});
  assert.equal(snapshot().cancelled, true);
  const child = setupObserver(() => assert.fail('subframe invoked IPC'), false);
  assert.equal(child.bridge, undefined);
  assert.equal(child.ipcRenderer.eventNames().length, 0);
});

test('signature checks require the installed file, a trusted publisher, and a timestamp', () => {
  const report = { file: 'MindsHub Cowork (Staging).exe', status: 'Valid', signerSubject: 'CN="Mindsdb, Inc.", O="Mindsdb, Inc."', timestampSubject: 'CN=Timestamp' };
  const check = overrides => assertWindowsSignature({ ...report, ...overrides }, 'Mindsdb, Inc.');
  assert.doesNotThrow(() => check({}));
  assert.throws(() => check({ status: 'NotSigned' }), /exe: Authenticode status is NotSigned/);
  assert.throws(() => check({ file: 'Uninstall MindsHub Cowork (Staging).exe', status: 'Missing' }), /Uninstall .*Missing/);
  assert.throws(() => check({ signerSubject: 'CN=Mindsdb, O=Another Company' }), /expected publisher/);
  assert.throws(() => check({ timestampSubject: null }), /no timestamp/);
});

test('the Windows signature inventory reports and rejects a missing uninstaller', { skip: process.platform !== 'win32' }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'cowork-missing-uninstaller-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const app = join(directory, 'MindsHub Cowork (Staging).exe');
  const uninstaller = join(directory, 'Uninstall MindsHub Cowork (Staging).exe');
  copyFileSync(process.execPath, app);

  const reports = await readWindowsSignatures(app, { installed: true });
  const missing = reports.find(report => report.file === uninstaller);
  assert.ok(missing, 'The inventory must include the expected uninstaller even when it is absent.');
  assert.equal(missing.status, 'Missing');
  assert.throws(() => assertWindowsSignature(missing), { message: `${uninstaller}: Authenticode status is Missing.` });
});
