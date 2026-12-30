import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

/* The web renderer under a Vite dev server, for specs that open a Code Mode
   fixture (`?codeFixture=…`) in e2e/helpers/code-fixture-app.cjs. A cold dev
   server answers `/` at once but transforms the renderer's modules on the first
   page load, which takes about 30 s on a CI runner. warm() pays that once, in
   beforeAll, so each test's own waits measure the app and not Vite. */

export interface FixtureRenderer {
  origin: string;
  /** Vite's stdout and stderr so far, for a failure message. */
  output(): string;
  stop(): void;
}

export interface CodeFixtureLaunch {
  /** The query after `?`, such as `codeFixture=long-notice`. */
  query: string;
  width: number;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

async function waitForServer(url: string, server: ChildProcess, output: () => string, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (server.exitCode !== null || server.signalCode !== null) {
      throw new Error(`Vite exited before it answered at ${url}:\n${output()}`);
    }
    try {
      if ((await fetch(url)).ok) return;
    } catch { /* not listening yet */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`The web renderer did not start at ${url}:\n${output()}`);
}

export async function startFixtureRenderer(): Promise<FixtureRenderer> {
  const port = await freePort();
  const origin = `http://localhost:${port}`;
  const server = spawn(process.execPath, [path.resolve('node_modules/vite/bin/vite.js'), 'dev', 'src/renderer', '--port', String(port), '--strictPort'], {
    env: { ...process.env, BUILD_TARGET: 'web' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  const append = (data: Buffer) => { log += data.toString(); };
  server.stdout!.on('data', append);
  server.stderr!.on('data', append);
  const output = () => log;
  try {
    await waitForServer(origin, server, output);
  } catch (error) {
    server.kill();
    throw error;
  }
  return { origin, output, stop: () => { server.kill(); } };
}

/** Opens one fixture in its own Electron with a throwaway profile, runs `body`
 *  on its window, then closes it. */
export async function withCodeFixture(
  renderer: FixtureRenderer,
  launch: CodeFixtureLaunch,
  body: (page: Page, app: ElectronApplication) => Promise<void>,
): Promise<void> {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-code-fixture-'));
  const { ELECTRON_RUN_AS_NODE: _drop, ...env } = process.env;
  const app = await electron.launch({
    args: [path.resolve('e2e/helpers/code-fixture-app.cjs')],
    env: {
      ...env,
      CODE_FIXTURE_PROFILE: profile,
      CODE_FIXTURE_URL: `${renderer.origin}/?${launch.query}`,
      CODE_FIXTURE_WIDTH: String(launch.width),
    },
  });
  try {
    await body(await app.firstWindow(), app);
  } finally {
    await app.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

/** Loads the fixture once and waits for `ready`, with Vite's output in the
 *  error if the page never gets there. Call it from beforeAll after
 *  test.setTimeout(WARM_UP_TIMEOUT_MS + 30_000). */
export async function warm(
  renderer: FixtureRenderer,
  launch: CodeFixtureLaunch,
  ready: (page: Page) => Promise<void>,
): Promise<void> {
  try {
    await withCodeFixture(renderer, launch, (page) => ready(page));
  } catch (error) {
    throw new Error(`The fixture page did not load during the warm-up: ${String(error)}\nVite's output:\n${renderer.output()}`, { cause: error });
  }
}

export const WARM_UP_TIMEOUT_MS = 120_000;
