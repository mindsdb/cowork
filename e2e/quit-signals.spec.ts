// Real-Electron regression test for the quit signal handlers. The unit tests
// emit events on a mock process, so they can't see Electron replace the
// handlers with its own native ones during startup. That replacement is what
// let an earlier version pass them while a repeated Ctrl-C still killed main
// partway through the sidecar drain.
//
// This launches the Electron binary with a small app that installs the handlers
// the way app.ts does, starts a detached child in its own process group as a
// stand-in for the sidecar, and stops it from a copy of app.ts's before-quit
// drain. It then delivers repeated operating-system signals and checks that the
// drain finished, the app exited cleanly, and the child is gone.
import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import ts from 'typescript';
import { test, expect } from '@playwright/test';

const requireElectron = createRequire(path.join(__dirname, 'quit-signals.spec.ts'));

// Compile the real helper, its dependency and the shared modules they require next to the fixture app.
function buildFixture(dir: string): string {
  const compile = (from: string, to: string) => {
    if (fs.existsSync(path.join(dir, to))) return;
    const source = fs.readFileSync(path.join(__dirname, '../src/main', from), 'utf8');
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    fs.mkdirSync(path.dirname(path.join(dir, to)), { recursive: true });
    fs.writeFileSync(path.join(dir, to), outputText);
    // Type-only imports compile away, so only the modules the file runs are followed.
    for (const [, relative] of outputText.matchAll(/require\("(\.{1,2}\/[^"]+)"\)/g)) {
      compile(path.join(path.dirname(from), `${relative}.ts`), path.join(path.dirname(to), `${relative}.js`));
    }
  };
  compile('quit-signals.ts', 'main/quit-signals.js');
  compile('../shared/diagnostics.ts', 'shared/diagnostics.js');
  const main = path.join(dir, 'main.js');
  fs.writeFileSync(main, `
const { app } = require('electron');
const { spawn } = require('child_process');
const { installQuitSignalHandlers } = require('./main/quit-signals.js');

// The sidecar stand-in leads its own process group (detached), like the real
// one, so a Ctrl-C to the app's group never reaches it.
const child = spawn('sleep', ['300'], { detached: true, stdio: 'ignore' });
console.log('child ' + child.pid);

// Copy of app.ts's before-quit drain, with a slow server stop.
let quitDrained = false;
async function drainServerForQuit() {
  if (quitDrained) return;
  quitDrained = true;
  try { process.kill(-child.pid, 'SIGTERM'); } catch {}
  await new Promise((resolve) => setTimeout(resolve, 1000));
  console.log('drain finished');
}
app.on('before-quit', (event) => {
  if (quitDrained) return;
  event.preventDefault();
  drainServerForQuit().finally(() => app.quit());
});
app.on('window-all-closed', () => {});

// Called at the top level, as app.ts does.
void installQuitSignalHandlers(app);
app.whenReady().then(() => setTimeout(() => console.log('ready'), 200));
`);
  return main;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

let electron: ChildProcess | null = null;
let childPid: number | null = null;
let fixtureDir: string | null = null;

test.afterEach(() => {
  if (electron && electron.exitCode === null && electron.signalCode === null) electron.kill('SIGKILL');
  if (childPid && alive(childPid)) process.kill(childPid, 'SIGKILL');
  if (fixtureDir) fs.rmSync(fixtureDir, { recursive: true, force: true });
  electron = null;
  childPid = null;
  fixtureDir = null;
});

test('stops the sidecar and exits cleanly when Ctrl-C arrives as several signals', async () => {
  test.skip(process.platform === 'win32', 'requires POSIX signals');
  fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quit-signals-'));
  const main = buildFixture(fixtureDir);
  const linuxFlags = process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : [];
  const binary: string = requireElectron('electron');
  const { ELECTRON_RUN_AS_NODE: _drop, ...env } = process.env;
  const proc = spawn(binary, [...linuxFlags, main], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  electron = proc;

  let output = '';
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    proc.on('exit', (code, signal) => resolve({ code, signal }));
  });
  const ready = new Promise<void>((resolve, reject) => {
    proc.once('error', reject);
    const onData = (data: Buffer) => {
      output += data.toString();
      const match = output.match(/^child (\d+)\r?$/m);
      if (match) childPid = Number(match[1]);
      if (childPid && /^ready\r?$/m.test(output)) resolve();
    };
    proc.stdout!.on('data', onData);
    proc.stderr!.on('data', (data: Buffer) => { output += data.toString(); });
    void exited.then(() => reject(new Error(`Electron exited before it was ready:\n${output}`)));
  });
  await ready;
  expect(childPid).not.toBeNull();
  expect(alive(childPid!)).toBe(true);

  for (let i = 0; i < 3; i += 1) {
    proc.kill('SIGINT');
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  const result = await exited;
  expect(output).toContain('drain finished');
  expect(result).toEqual({ code: 0, signal: null });
  expect(alive(childPid!)).toBe(false);
});
