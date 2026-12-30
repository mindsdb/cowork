import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

/* One Cowork per userData folder (app.requestSingleInstanceLock() in
   src/main/app.ts): a second launch with the same folder hands over to the
   first process and exits, and the first keeps its one window. The real main
   process runs both times, with a clean HOME, as in boot.spec.ts. */

const MAIN = path.resolve('dist/main/main/index.js');
// Node resolves the electron package to its binary's path.
const electronBinary = createRequire(__filename)('electron') as unknown as string;

interface SecondExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

let app: ElectronApplication | undefined;
let tmpHome = '';
let tmpUserData = '';

test.afterEach(async () => {
  await app?.close().catch(() => {});
  if (tmpHome) fs.rmSync(tmpHome, { recursive: true, force: true });
  if (tmpUserData) fs.rmSync(tmpUserData, { recursive: true, force: true });
});

test('a second launch hands over to the first window and exits', async () => {
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-e2e-'));
  tmpUserData = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-e2e-user-data-')));
  // ELECTRON_RUN_AS_NODE leaks from IDE-spawned shells and makes the binary
  // run as plain Node; see boot.spec.ts.
  const { ELECTRON_RUN_AS_NODE: _stripped, ...cleanEnv } = process.env;
  const env = {
    ...(cleanEnv as Record<string, string>),
    HOME: tmpHome,
    USERPROFILE: tmpHome,
    COWORK_DEV_HOME: path.join(tmpHome, '.cowork-e2e'),
    COWORK_BUILD_KIND: 'prod',
    ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
  };
  const args = [MAIN, `--user-data-dir=${tmpUserData}`];

  app = await electron.launch({ args, env });
  await app.firstWindow();
  const handedOver = app.evaluate(({ app: firstApp }) => new Promise<boolean>((resolve) => {
    firstApp.once('second-instance', () => resolve(true));
  }));

  // Playwright starts the first launch with --no-sandbox; the second must match,
  // or Chromium aborts on a runner whose AppArmor blocks its sandbox (Ubuntu 24.04).
  const linuxFlags = process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : [];
  const second = spawn(electronBinary, [...linuxFlags, ...args], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  second.stderr!.on('data', (data: Buffer) => { stderr += data.toString(); });
  const exit = await new Promise<SecondExit>((resolve) => {
    second.once('exit', (code, signal) => resolve({ code, signal }));
  });

  expect(exit, `the second launch's stderr:\n${stderr}`).toEqual({ code: 0, signal: null });
  expect(await handedOver).toBe(true);
  expect(app.process().exitCode).toBeNull();
  expect(app.windows()).toHaveLength(1);
});
