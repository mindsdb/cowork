import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_CHALLENGE_HEADER, judgeServer, newAppChallenge, newAppSecret } from '../src/main/app-secret';
import { newServerCredentials } from '../src/main/server-auth';
import { HANDOFF_PROTOCOL, STDIN_FLAG, launchStdinLine, serverSecuritySwitches } from '../src/shared/server-launch';
import { closeFixtureApp } from './helpers/close-fixture-app';
import { freePort, python, serverDir, waitForServer } from './helpers/paired-sidecar';

const connectionsPath = '/api/v1/factory/projects/5938733f-6626-4828-9bdf-ba039dfed799/connections';

async function stop(child?: ChildProcess) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  if (child.stdin) child.stdin.end();
  else child.kill();
  const timer = setTimeout(() => child.kill('SIGKILL'), 8_000);
  try { await exited; } finally { clearTimeout(timer); }
}

test('a Project saves its GitHub repository account and Linear team across a desktop and sidecar restart', { tag: '@paired-sidecar' }, async () => {
  const info = test.info();
  test.setTimeout(720_000);
  test.skip(!process.env.COWORK_E2E_SERVER_DIR && !fs.existsSync(python), 'Install the adjacent cowork-server or set COWORK_E2E_SERVER_DIR.');
  expect(fs.existsSync(python), 'Python environment for the paired sidecar').toBe(true);
  const backendPort = await freePort();
  const rendererPort = await freePort();
  const backend = 'http://127.0.0.1:' + backendPort;
  const renderer = 'http://127.0.0.1:' + rendererPort;
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-project-connections-'));
  const home = path.join(temp, 'cowork');
  fs.mkdirSync(home);
  const account = 'offline-fixture-owner';
  const logPath = info.outputPath('paired.log');
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const log = fs.openSync(logPath, 'a');
  const backendEnv = {
    PYTHONPATH: serverDir, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    HOME: temp, USERPROFILE: temp, LANG: 'en_US.UTF-8', COWORK_HOME: home, PYTHON_DOTENV_DISABLED: '1',
    HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', ALL_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost',
    ANTON_ANALYTICS_ENABLED: 'false', DATABASE_URI: 'sqlite:///' + path.join(home, 'cowork.db'),
    COWORK_LISTEN_PORT: String(backendPort), COWORK_RENDERER_PORT: String(rendererPort),
    COWORK_FACTORY_OWNER_USER_ID: account,
    ...serverSecuritySwitches({ serverPort: backendPort, env: { COWORK_RENDERER_PORT: String(rendererPort) } }),
  };
  let sidecar: ChildProcess | undefined;
  let vite: ChildProcess | undefined;
  let app: ElectronApplication | undefined;
  const start = async () => {
    const credentials = newServerCredentials();
    sidecar = spawn(python, ['-c', 'from cowork.cli import main; main()'], {
      cwd: temp, env: { ...backendEnv, [STDIN_FLAG]: String(HANDOFF_PROTOCOL) }, stdio: ['pipe', log, log],
    });
    // The fixture makes no inference call, so the launch origin only has to be well formed.
    sidecar.stdin!.write(launchStdinLine({ ...credentials, appSecret: newAppSecret(), mindsApiOrigin: 'https://inference.example.test' }));
    const challenge = newAppChallenge();
    const health = await (await waitForServer(sidecar, backend + '/api/v1/health/', logPath, { [APP_CHALLENGE_HEADER]: challenge })).json();
    expect(judgeServer({ appSecretProtocol: health.app_secret_protocol, appSecretProof: health.app_secret_proof }, challenge)).toBe('protected');
    return credentials;
  };
  const open = async (credentials: ReturnType<typeof newServerCredentials>) => {
    const { ELECTRON_RUN_AS_NODE: _drop, ...env } = process.env;
    app = await electron.launch({
      args: ['--proxy-server=http://127.0.0.1:1', path.resolve('e2e/helpers/factory-project-connections-app.cjs')],
      env: { ...env, HOME: temp, USERPROFILE: temp, FACTORY_FIXTURE_PROFILE: path.join(temp, 'electron') },
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(30_000);
    await page.setViewportSize({ width: 1380, height: 960 });
    page.on('pageerror', (error) => fs.writeSync(log, 'Renderer error: ' + error.message + '\n'));
    page.on('response', (response) => {
      const url = new URL(response.url());
      if (url.pathname.startsWith('/api/') && response.status() >= 400) {
        fs.writeSync(log, response.request().method() + ' ' + url.pathname + ' ' + response.status() + '\n');
      }
    });
    await app.evaluate((_, args) => {
      (globalThis as typeof globalThis & { attachFixtureStore(value: typeof args): void }).attachFixtureStore(args);
    }, { ...credentials, backendPort, rendererPort, account, root: home });
    await page.context().addInitScript(() => {
      Object.defineProperty(window, 'antontron', { value: {
        codeModeAvailable: true, serverStart: async () => ({ running: (await fetch('/api/v1/projects/')).ok }),
      } });
    });
    // An empty Code fixture starts the shell without replacing the HTTP API.
    await page.goto(renderer + '/?codeFixture=', { waitUntil: 'commit', timeout: 180_000 });
    await expect(page.getByRole('combobox', { name: 'Code Project' })).toBeVisible({ timeout: 180_000 });
    const showSidebar = page.getByRole('button', { name: 'Open sidebar', exact: true });
    if (await showSidebar.isVisible()) await showSidebar.press('Enter');
    await page.getByRole('button', { name: 'Cowork', exact: true }).press('Enter');
    if (await showSidebar.isVisible()) await showSidebar.press('Enter');
    await page.getByRole('button', { name: 'Projects', exact: true }).press('Enter');
    await page.getByRole('button', { name: 'alpha', exact: true }).click();
    return page;
  };
  try {
    execFileSync(process.execPath, [path.resolve('scripts/preview-bundles.mjs')], { stdio: ['ignore', log, log] });
    const initial = await start();
    execFileSync(python, [path.resolve('e2e/helpers/factory-project-connections-home.py')], {
      cwd: temp, env: backendEnv, stdio: ['ignore', log, log],
    });
    vite = spawn(process.execPath, [path.resolve('node_modules/vite/bin/vite.js'), 'dev', 'src/renderer', '--host', '127.0.0.1', '--strictPort'], {
      env: { ...process.env, HOME: temp, USERPROFILE: temp, BUILD_TARGET: 'web', VITE_RENDERER_PORT: String(rendererPort), COWORK_SERVER_PORT: String(backendPort) },
      stdio: ['ignore', log, log],
    });
    await waitForServer(vite, renderer, logPath, { Accept: 'text/html' });
    const page = await open(initial);
    await page.getByRole('checkbox', { name: 'Personal', exact: true }).check();
    await page.getByRole('checkbox', { name: 'Work', exact: true }).check();
    await page.getByRole('combobox', { name: /alpha-api/ }).click();
    await page.getByRole('option', { name: 'Work', exact: true }).click();
    await page.getByRole('combobox', { name: 'Linear', exact: true }).click();
    await page.getByRole('option', { name: 'Engineering workspace', exact: true }).click();
    await page.getByRole('textbox', { name: 'Linear team key', exact: true }).fill('ENG');
    const [saved] = await Promise.all([
      page.waitForResponse((response) => response.url().endsWith(connectionsPath) && response.request().method() === 'PATCH'),
      page.getByRole('button', { name: 'Save changes', exact: true }).click(),
    ]);
    expect(saved.status()).toBe(200);
    const settings = await saved.json();
    expect(settings.repository_connections).toEqual({ api: 'work' });
    expect(settings.linear_team).toBe('ENG');
    expect(settings.connections).toHaveLength(3);
    expect(settings.connections).toEqual(expect.arrayContaining([
      { provider: 'github', name: 'personal' }, { provider: 'github', name: 'work' }, { provider: 'linear', name: 'engineering' },
    ]));
    const denied = await fetch(backend + connectionsPath, {
      method: 'PATCH', headers: { Authorization: 'Bearer ' + initial.authToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ linear_team: 'OPS' }),
    });
    expect(denied.status).toBe(403);
    expect(denied.headers.get('X-Cowork-Reason')).toBe('window_proof_required');

    await closeFixtureApp(app);
    app = undefined;
    await stop(sidecar);
    const reopened = await open(await start());
    await expect(reopened.getByRole('checkbox', { name: 'Personal', exact: true })).toBeChecked();
    await expect(reopened.getByRole('checkbox', { name: 'Work', exact: true })).toBeChecked();
    await expect(reopened.getByRole('combobox', { name: /alpha-api/ })).toHaveText('Work');
    await expect(reopened.getByRole('combobox', { name: 'Linear', exact: true })).toHaveText('Engineering workspace');
    await expect(reopened.getByRole('textbox', { name: 'Linear team key', exact: true })).toHaveValue('ENG');
    await expect(reopened.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled();
    await reopened.screenshot({ path: info.outputPath('reopened-project.png') });
  } catch (error) {
    if (app) {
      const page = app.windows()[0];
      if (page && !page.isClosed()) fs.writeSync(log, await page.locator('body').ariaSnapshot({ timeout: 3000 }).catch(() => 'Renderer closed'));
    }
    throw error;
  } finally {
    await closeFixtureApp(app);
    await stop(sidecar);
    await stop(vite);
    fs.closeSync(log);
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
