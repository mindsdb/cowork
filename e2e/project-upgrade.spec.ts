import { test, expect, _electron as electron, type Page, type ElectronApplication } from '@playwright/test';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeFixtureApp } from './helpers/close-fixture-app';
import { freePort, python, serverDir, waitForServer } from './helpers/paired-sidecar';

const alphaId = 'c8166d03-a24a-41b4-95cf-23a6da85e501';
const oldAlpha = 'e4a9018b-925e-4b7d-8805-a57eb6ca28d1';

async function stop(child: ChildProcess | undefined): Promise<void> {
  if (child && child.exitCode === null && child.signalCode === null) {
    const ended = once(child, 'exit');
    child.kill();
    const timer = setTimeout(() => child.kill('SIGKILL'), 8_000);
    try { await ended; } finally { clearTimeout(timer); }
  }
}

function catalogueSnapshot(home: string) {
  const directory = path.join(home, 'coding/projects');
  return Object.fromEntries(fs.readdirSync(directory).sort().map((name) => {
    const filename = path.join(directory, name);
    return [name, [fs.readFileSync(filename).toString('base64'), fs.statSync(filename).mode]];
  }));
}

test('desktop imports the legacy project catalogue once and keeps old project IDs usable', { tag: '@paired-sidecar' }, async () => {
  const info = test.info();
  test.setTimeout(720_000);
  test.skip(!process.env.COWORK_E2E_SERVER_DIR && !fs.existsSync(python), 'Install the adjacent cowork-server checkout or set COWORK_E2E_SERVER_DIR to run the paired desktop upgrade.');
  expect(fs.existsSync(python), `Python environment for the paired sidecar: ${python}`).toBe(true);
  const backendPort = await freePort();
  const rendererPort = await freePort();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-upgrade-'));
  const home = path.join(temp, 'cowork');
  fs.mkdirSync(home);
  const backend = `http://127.0.0.1:${backendPort}`;
  const renderer = `http://127.0.0.1:${rendererPort}`;
  const logPath = info.outputPath('sidecar.log');
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const log = fs.openSync(logPath, 'a');
  const backendEnv = {
    PYTHONPATH: serverDir, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: temp, USERPROFILE: temp,
    LANG: 'en_US.UTF-8', COWORK_HOME: home,
    HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost', COWORK_REQUIRE_AUTH: 'false',
    COWORK_LISTEN_PORT: String(backendPort), COWORK_RENDERER_PORT: String(rendererPort),
    COWORK_ALLOWED_ORIGINS: JSON.stringify([renderer, backend]), DATABASE_URI: `sqlite:///${home}/cowork.db`,
  };
  const fixture = (args: string[] = []) => execFileSync(python, [path.resolve('e2e/helpers/project-upgrade-home.py'), ...args], {
    cwd: serverDir, env: backendEnv, stdio: ['ignore', log, log],
  });
  const start = () => spawn(python, ['-m', 'uvicorn', 'cowork.server:app', '--host', '127.0.0.1', '--port', String(backendPort)], {
    cwd: serverDir, env: backendEnv, stdio: ['ignore', log, log],
  });
  let sidecar: ChildProcess | undefined;
  let vite: ChildProcess | undefined;
  let app: ElectronApplication | undefined;
  let window: Page | undefined;
  try {
    // Starting Vite directly bypasses npm's predev:web hook. Generate the
    // preview registry and its assets just as a normal renderer boot does.
    execFileSync(process.execPath, [path.resolve('scripts/preview-bundles.mjs')], { stdio: ['ignore', log, log] });
    fixture();
    const before = catalogueSnapshot(home);
    sidecar = start();
    await waitForServer(sidecar, backend + '/api/v1/projects/', logPath);
    expect((await (await fetch(backend + '/api/v1/factory/version')).json()).factory_api_markers).toContain('factory-api-110');
    fixture(['--verify-backup']);
    expect(fs.readFileSync(logPath, 'utf8')).toContain('broken.json');
    expect(fs.readFileSync(logPath, 'utf8')).toContain('broken-folder.json');
    expect((await (await waitForServer(sidecar, backend + '/api/v1/health/', logPath)).json()).config_ready).toBe(true);
    const projects = await (await fetch(backend + '/api/v1/projects/')).json();
    const coding = await (await fetch(backend + '/api/v1/coding/projects')).json();
    const ids = projects.map((p: { id: string }) => p.id).sort();
    expect(coding.items.map((p: { id: string }) => p.id).sort()).toEqual(ids);
    expect(projects.map((p: { name: string }) => p.name).sort()).toEqual(['alpha', 'beta', 'gamma', 'general', 'remote-only']);
    const old = await (await fetch(backend + '/api/v1/coding/projects/' + oldAlpha)).json();
    expect(old.id).toBe(alphaId);
    const fromPatch = await (await fetch(backend + '/api/v1/projects/' + oldAlpha, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })).json();
    expect(fromPatch.id).toBe(alphaId);
    const remote = await (await fetch(backend + '/api/v1/coding/projects/legacy-remote')).json();
    expect(remote.resources[0].source_url).toBe('https://github.com/example/remote-only');
    expect(remote.resources[0].local_path).toBeNull();

    vite = spawn(process.execPath, [path.resolve('node_modules/vite/bin/vite.js'), 'dev', 'src/renderer', '--host', '127.0.0.1', '--strictPort'], {
      env: { ...process.env, HOME: temp, USERPROFILE: temp, BUILD_TARGET: 'web', VITE_RENDERER_PORT: String(rendererPort), COWORK_SERVER_PORT: String(backendPort) },
      stdio: ['ignore', log, log],
    });
    await waitForServer(vite, renderer, logPath, { Accept: 'text/html' });
    const openWindow = async () => {
      const { ELECTRON_RUN_AS_NODE: _drop, ...env } = process.env;
      app = await electron.launch({
        args: ['--proxy-server=http://127.0.0.1:1', path.resolve('e2e/helpers/code-fixture-app.cjs')],
        env: { ...env, HOME: temp, USERPROFILE: temp, CODE_FIXTURE_PROFILE: path.join(temp, 'electron'),
          CODE_FIXTURE_URL: 'about:blank', CODE_FIXTURE_WIDTH: '1280' },
      });
      const win = await app.firstWindow();
      window = win;
      win.on('pageerror', (error) => fs.writeSync(log, 'renderer error: ' + error.message + '\n'));
      win.on('requestfailed', (request) => fs.writeSync(log, 'request failed: ' + request.url() + '\n'));
      win.on('console', (message) => {
        if (message.type() === 'error') fs.writeSync(log, 'renderer console: ' + message.text() + '\n');
      });
      await win.context().addInitScript(() => {
        Object.defineProperty(window, 'antontron', { value: {
          codeModeAvailable: true,
          serverStart: async () => ({ running: (await fetch('/api/v1/projects/')).ok }),
        } });
      });
      // An empty fixture name starts on the Code workspace but leaves
      // getCodeFixtureApi() null: every project read and write uses HTTP.
      win.on('response', (response) => {
        if (response.url().includes('/api/') || response.request().isNavigationRequest())
          fs.writeSync(log, `HTTP ${response.status()} ${response.url()}\n`);
      });
      const consumed = win.waitForResponse((response) => response.url().includes('/projects/import-notice/consume') && response.ok(), { timeout: 180_000 });
      const [response] = await Promise.all([consumed, win.goto(renderer + '/?codeFixture=', { waitUntil: 'commit', timeout: 180_000 })]);
      return { page: win, count: (await response.json()).count };
    };
    const { page, count } = await openWindow();
    expect(count).toBe(2);
    const notice = '2 Code projects joined your Projects';
    await expect(page.getByText(notice, { exact: true })).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: /New code task/ }).first().click();
    await page.getByRole('combobox', { name: 'Code Project' }).click();
    for (const name of ['alpha', 'beta', 'gamma', 'general', 'remote-only']) {
      await expect(page.getByRole('option', { name: new RegExp('^' + name + '(\\s|$)', 'i') })).toHaveCount(1);
    }
    await page.screenshot({ path: info.outputPath('upgrade-picker.png') });
    await page.getByRole('option', { name: 'New project' }).click();
    const create = page.getByRole('dialog', { name: 'Start a new project' });
    await create.getByPlaceholder('acme-engineering').fill('chat-only');
    await create.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(create).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: 'Code Project' })).toContainText('chat-only');
    await expect(page.getByText('Add a repository or folder to this project in Project settings.')).toBeVisible();
    await page.getByRole('textbox', { name: 'Coding task' }).fill('Check this empty project');
    await expect(page.getByRole('button', { name: 'Start task', exact: true })).toBeDisabled();
    await page.getByRole('textbox', { name: 'Coding task' }).clear();
    const empty = (await (await fetch(backend + '/api/v1/coding/projects')).json()).items.find((p: { name: string }) => p.name === 'chat-only');
    expect(empty.resources).toEqual([]);
    ids.push(empty.id);
    ids.sort();

    await page.getByRole('button', { name: 'Cowork', exact: true }).click();
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    const names = ['alpha', 'beta', 'gamma', 'general', 'remote-only', 'chat-only'];
    for (const name of names) await expect(page.getByRole('button', { name: new RegExp('^' + name + '$', 'i') })).toHaveCount(1);
    await page.getByRole('button', { name: 'alpha', exact: true }).click();
    await page.getByRole('button', { name: 'Project settings', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'Project settings' });
    const folderRow = editor.locator('.code-project-resource').filter({ hasText: 'Reports' });
    await expect(folderRow).toContainText('Only build-workstation');
    await folderRow.screenshot({ path: info.outputPath('folder-owner.png') });
    await editor.getByRole('button', { name: 'Remove library-22', exact: true }).click();
    await editor.getByRole('button', { name: 'Remove library-23', exact: true }).click();
    const add = editor.getByRole('button', { name: 'Add repository', exact: true });
    await expect(add).toBeDisabled();
    await add.scrollIntoViewIfNeeded();
    await expect(editor.getByText('Save your removals before adding another folder or repository.')).toBeVisible();
    await editor.screenshot({ path: info.outputPath('resource-limit.png') });
    await editor.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(editor).toHaveCount(0);
    await page.getByRole('button', { name: 'Project settings', exact: true }).click();
    await expect(add).toBeEnabled();
    await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
    const menu = page.getByRole('button', { name: 'Project menu' });
    await menu.focus(); // The detail header reveals its actions on focus or hover.
    await menu.press('Enter');
    await page.getByRole('menuitem', { name: /Rename/ }).click();
    const rename = page.locator('input[value="alpha"]');
    await rename.fill('alpha-2');
    await rename.press('Enter');
    await expect(page.getByText('alpha-2', { exact: true }).first()).toBeVisible();
    const renamed = await (await fetch(backend + '/api/v1/coding/projects/' + oldAlpha)).json();
    expect(renamed).toMatchObject({ id: alphaId, name: 'alpha-2' });
    const checkout = renamed.resources.find((resource: { id: string }) => resource.id === 'repo').local_path;
    expect(fs.realpathSync(checkout)).toBe(fs.realpathSync(path.join(temp, 'alpha')));
    expect(fs.statSync(path.join(temp, 'alpha')).isDirectory()).toBe(true);
    await page.getByRole('button', { name: /New task/ }).first().click();
    await page.getByRole('button', { name: 'Choose project' }).click();
    for (const name of ['alpha-2', 'beta', 'gamma', 'general', 'remote-only', 'chat-only']) {
      await expect(page.locator('.project-menu-list').getByRole('button', { name: new RegExp('^' + name + '$', 'i') })).toHaveCount(1);
    }
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Code', exact: true }).click();
    await page.getByRole('combobox', { name: 'Code Project' }).click();
    await expect(page.getByRole('option', { name: /^alpha-2/ })).toHaveCount(1);
    await expect(page.getByRole('option', { name: /^alpha(\s|$)/ })).toHaveCount(0);

    fs.writeSync(log, 'Verified all three project lists and the rename. Restarting Electron and the sidecar.\n');
    await closeFixtureApp(app);
    app = undefined;
    await stop(sidecar);
    sidecar = start();
    await waitForServer(sidecar, backend + '/api/v1/projects/', logPath);
    const { page: second, count: secondCount } = await openWindow();
    expect(secondCount).toBe(0);
    await expect(second.getByText(notice, { exact: true })).toHaveCount(0);
    fixture(['--verify-backup']);
    expect(catalogueSnapshot(home)).toEqual(before);
    const after = await (await fetch(backend + '/api/v1/projects/')).json();
    expect(after.map((p: { id: string }) => p.id).sort()).toEqual(ids);
  } catch (error) {
    fs.writeSync(log, String(error) + '\n');
    if (window && !window.isClosed()) fs.writeSync(log, await window.locator('body').ariaSnapshot({ timeout: 3000 }).catch(() => 'Renderer closed'));
    throw error;
  } finally {
    await closeFixtureApp(app);
    await stop(sidecar);
    await stop(vite);
    fs.closeSync(log);
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
