import { test, expect, _electron as electron } from '@playwright/test';
import { closeFixtureApp } from './helpers/close-fixture-app';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

// Leaving Connectors from the sidebar while a new project's editor is
// suspended must not leave a closed dialog mounted over the app. happy-dom has
// no animations, so Base UI's unmount path only runs for real in Chromium.

let server: ChildProcess | undefined;
let origin = '';


function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}


async function waitForServer(url: string, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(url)).ok) return;
    } catch { /* not listening yet */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`The web renderer did not start at ${url}`);
}


test.beforeAll(async () => {
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [path.resolve('node_modules/vite/bin/vite.js'), 'dev', 'src/renderer', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    env: { ...process.env, BUILD_TARGET: 'web' },
    stdio: 'ignore',
  });
  await waitForServer(origin);
});


test.afterAll(() => {
  server?.kill();
});


test('leaving Connectors from the sidebar leaves no dialog over the app', async () => {
  test.slow(); // A cold renderer compiles the shared Projects and Code workspaces.
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-project-editor-'));
  const { ELECTRON_RUN_AS_NODE: _drop, ...env } = process.env;
  const app = await electron.launch({
    args: [path.resolve('e2e/helpers/code-fixture-app.cjs')],
    env: { ...env, CODE_FIXTURE_PROFILE: profile, CODE_FIXTURE_URL: 'about:blank', CODE_FIXTURE_WIDTH: '1280' },
  });
  try {
    const page = await app.firstWindow();
    // Code supplies an in-memory catalogue. Keep the surrounding Cowork
    // shell independent of any sidecar running on the developer's machine.
    await page.route('**/api/v1/**', (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.includes('/health')) return route.fulfill({ json: { status: 'ok', config_ready: true } });
      if (pathname.endsWith('/projects/')) return route.fulfill({ json: [] });
      if (pathname.includes('connectors') || pathname.includes('connections')) return route.fulfill({ json: { connections: [] } });
      return route.fulfill({ json: { items: [], sources: [] } });
    });
    await page.goto(origin + '/?codeFixture=new', { waitUntil: 'commit' });
    await expect(page.getByRole('combobox', { name: 'Code Project' })).toBeVisible({ timeout: 90_000 });
    const newProject = async () => {
      await page.getByRole('combobox', { name: 'Code Project' }).click();
      await page.getByRole('option', { name: 'New project' }).click();
      await expect(page.getByRole('dialog', { name: 'Start a new project' })).toBeVisible();
    };
    await newProject();
    await page.getByRole('button', { name: /Clone a repository/ }).click();
    await page.getByRole('button', { name: 'Connect GitHub' }).click();
    await page.getByRole('button', { name: /New code task/ }).first().click();
    await expect(page.locator('[role=dialog]')).toHaveCount(0);
    await newProject();
    await page.keyboard.press('Escape');
    await expect(page.locator('[role=dialog]')).toHaveCount(0);
  } finally {
    await closeFixtureApp(app);
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
