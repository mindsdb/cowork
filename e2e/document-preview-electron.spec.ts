import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { expect, test, type Frame } from '@playwright/test';
import type { WebPreferences } from 'electron';

import { PREVIEW_FRAME_NAME, PROJECT_HTML_PREVIEW_FRAME_NAME } from '../src/shared/document-preview';
import { buildPreviewSrcdoc, PREVIEW_SANDBOX, previewFramePolicy } from '../src/renderer/cowork/preview/frameDocument';
import {
  launchPreviewHost,
  loadTokenFrames,
  mountFrame,
  requestingDocument,
  startFakeListener,
  startTokenServer,
  type FakeListener,
  type PreviewHost,
  type RecordedRequest,
  type TokenServer,
} from './helpers/document-preview-electron';

/*
 * The desktop document preview's isolation. The host window
 * (helpers/document-preview-electron-app.cjs) runs on the main window's
 * production webPreferences and preload (main-window-preferences.ts), with the
 * production guard (document-preview-guard.ts), and adds the server token and
 * the window proof to loopback requests with app.ts's own listener
 * (server-token-listener.ts). A loopback server records which requests arrived
 * with the token and which with the proof.
 *
 * The isolation checks build the real preview frame from frameDocument.ts's
 * exports. The real frame's policy blocks fetches and server images, so the
 * token checks also use a frame that carries the preview name and no content
 * policy, which exercises the main process's rule alone. Artifact frames get
 * the token only when the host page registered them (server-frame-access.ts),
 * and only on their own artifact's routes; any other frame's request to the
 * server is cancelled. A second loopback server stands in for the preview
 * listener, whose frames load from <label>.localhost on a port of its own.
 */

/* The policy the window's own page sets, which its srcdoc frames inherit. */
function shellPolicy(): string {
  const html = fs.readFileSync(path.resolve('src/renderer/index.html'), 'utf8');
  const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1];
  if (!policy) throw new Error('src/renderer/index.html has no Content-Security-Policy meta');
  return policy;
}

/* The script the preview frame runs. Its policy allows it by its hash. */
const PREVIEW_SCRIPT = 'document.documentElement.dataset.previewScript = "ran";';

let server: TokenServer;
let host: PreviewHost;

test.beforeAll(async () => {
  server = await startTokenServer();
  host = await launchPreviewHost(server);
});

test.afterAll(async () => {
  await host?.close();
  await server?.close();
});

test.beforeEach(async () => {
  await host.page.evaluate(() => document.querySelectorAll('iframe').forEach((frame) => frame.remove()));
});

function mountPreviewFrame(): Promise<Frame> {
  const scriptSha256 = createHash('sha256').update(PREVIEW_SCRIPT).digest('base64');
  return mountFrame(host.page, {
    id: 'preview',
    name: PREVIEW_FRAME_NAME,
    sandbox: PREVIEW_SANDBOX,
    srcdoc: buildPreviewSrcdoc({
      policy: previewFramePolicy(scriptSha256),
      token: randomBytes(16).toString('hex'),
      scriptText: PREVIEW_SCRIPT,
      scriptSha256,
    }),
  });
}

/* The requests the server received under this path prefix, sorted by path. */
function requestsUnder(prefix: string): RecordedRequest[] {
  return server.requests.filter((request) => request.path.startsWith(prefix)).sort((a, b) => a.path.localeCompare(b.path));
}

function pathsUnder(prefix: string): string[] {
  return requestsUnder(prefix).map((request) => request.path);
}

/* The paths under this prefix the token listener saw, whether or not it let them through. */
async function listenedUnder(prefix: string): Promise<string[]> {
  return (await host.record()).listenerCalls.map((call) => call.path).filter((p) => p.startsWith(prefix)).sort();
}

/* A draft folder on the test server, shaped like an artifact's. */
function draftFolder(id: string): string {
  return `/api/v1/artifacts/drafts/e2e/${id}/`;
}

/* Registers `url` the way the renderer registers an artifact frame, and returns the frame name. */
async function registerFrame(url: string): Promise<string> {
  const name = await host.page.evaluate((href) => window.antontron.registerArtifactFrame?.(href), url);
  if (typeof name !== 'string' || !name) throw new Error(`no frame name for ${url}`);
  return name;
}

test.describe('the preview frame', () => {
  test('runs on the production webPreferences, with the preload flag on', async () => {
    const preferences = await host.app.evaluate(({ BrowserWindow }) => {
      /* Electron's runtime method; its typings leave it out. */
      const contents = BrowserWindow.getAllWindows()[0].webContents as unknown as { getLastWebPreferences(): WebPreferences | null };
      const { sandbox, webSecurity, contextIsolation, nodeIntegration } = contents.getLastWebPreferences() ?? {};
      return { sandbox, webSecurity, contextIsolation, nodeIntegration };
    });
    expect(preferences).toEqual({ sandbox: false, webSecurity: true, contextIsolation: true, nodeIntegration: false });
    expect(await host.page.evaluate(() => window.antontron.supportsDocumentPreview)).toBe(true);
  });

  test("runs frameDocument.ts's document in a process apart from the main frame's", async () => {
    const frame = await mountPreviewFrame();
    expect(await frame.evaluate(() => document.documentElement.dataset.previewScript)).toBe('ran');

    const processes = await host.app.evaluate(({ BrowserWindow }, name) => {
      const { mainFrame } = BrowserWindow.getAllWindows()[0].webContents;
      const preview = mainFrame.framesInSubtree.find((candidate) => candidate.name === name);
      return { main: mainFrame.osProcessId, preview: preview?.osProcessId };
    }, PREVIEW_FRAME_NAME);
    expect(processes.preview).toBeGreaterThan(0);
    expect(processes.preview).not.toBe(processes.main);
  });

  test("keeps two artifact frames that share a process out of each other's document", async () => {
    /* Sandboxed srcdoc frames under the window share one renderer process.
       With webSecurity off, a frame there reads any other frame's document. */
    await mountFrame(host.page, { id: 'shared-a', name: 'shared-a', sandbox: 'allow-scripts', srcdoc: '<title>secret-a</title>' });
    const reader = await mountFrame(host.page, { id: 'shared-b', name: 'shared-b', sandbox: 'allow-scripts', srcdoc: '<p>b</p>' });

    const processes = await host.app.evaluate(({ BrowserWindow }) => {
      const { mainFrame } = BrowserWindow.getAllWindows()[0].webContents;
      const of = (name: string) => mainFrame.framesInSubtree.find((candidate) => candidate.name === name)?.osProcessId;
      return { a: of('shared-a'), b: of('shared-b') };
    });
    expect(processes.a).toBeGreaterThan(0);
    expect(processes.b, 'premise: both frames share one renderer process').toBe(processes.a);

    const read = await reader.evaluate(() => {
      try {
        return (parent.frames as unknown as Record<string, Window>)['shared-a'].document.title;
      } catch (error) {
        return (error as Error).name;
      }
    });
    expect(read).toBe('SecurityError');
  });

  test('leaves the parent responsive while the frame busy-loops', async () => {
    const frame = await mountPreviewFrame();
    const busyUntil = frame.evaluate(() => {
      const end = Date.now() + 3_000;
      while (Date.now() < end) { /* spin */ }
    }).then(() => Date.now());
    await new Promise((resolve) => setTimeout(resolve, 300));

    const asked = Date.now();
    await host.page.evaluate(() => document.title);
    const answered = Date.now();
    const busyEnded = await busyUntil;

    expect(answered - asked).toBeLessThan(500);
    expect(answered).toBeLessThan(busyEnded);
  });

  test('runs the frame in an OS-sandboxed process on macOS', async () => {
    test.skip(process.platform !== 'darwin', 'getAppMetrics() reports `sandboxed` on macOS, and Playwright starts Electron with --no-sandbox on Linux');
    await mountPreviewFrame();
    const sandboxed = await host.app.evaluate(({ app, BrowserWindow }, name) => {
      const preview = BrowserWindow.getAllWindows()[0].webContents.mainFrame.framesInSubtree.find((candidate) => candidate.name === name);
      return app.getAppMetrics().find((metric) => metric.pid === preview?.osProcessId)?.sandboxed;
    }, PREVIEW_FRAME_NAME);
    expect(sandboxed).toBe(true);
  });

  /* One way out of the frame: `run` tries it from `frame` toward `url`. */
  interface Escape {
    label: string;
    run(frame: Frame, url: string): Promise<void>;
  }

  /* Each way out of the frame, run on a fresh preview frame against its own URL. */
  const escapes: Escape[] = [
    {
      label: 'a link click',
      run: async (frame, url) => {
        await frame.evaluate((href) => {
          const link = document.createElement('a');
          link.id = 'escape';
          link.href = href;
          link.textContent = 'escape';
          document.body.append(link);
        }, url);
        await frame.click('#escape');
      },
    },
    {
      label: 'location.href to the loopback server',
      run: (frame, url) => frame.evaluate((href) => { location.href = href; }, url),
    },
    {
      label: 'a meta refresh',
      run: (frame, url) => frame.evaluate((href) => {
        const refresh = document.createElement('meta');
        refresh.httpEquiv = 'refresh';
        refresh.content = `0;url=${href}`;
        document.head.append(refresh);
      }, url),
    },
    {
      label: 'location.href after the frame renames itself',
      run: (frame, url) => frame.evaluate((href) => {
        window.name = 'renamed';
        location.href = href;
      }, url),
    },
  ];

  for (const { label, run } of escapes) {
    test(`stays at about:srcdoc through ${label}, and opens nothing`, async () => {
      const frame = await mountPreviewFrame();
      const url = `${server.origin}/nav/${label.replace(/\W+/g, '-')}`;

      await run(frame, url);
      await expect.poll(async () => (await host.record()).navigations.filter((navigation) => navigation.url === url))
        .toEqual([{ url, cancelled: true }]);

      expect(await frame.evaluate(() => location.href)).toBe('about:srcdoc');
      expect(pathsUnder(new URL(url).pathname)).toEqual([]);
      const record = await host.record();
      expect(record.openedExternally).toEqual([]);
      expect(record.windowsCreated).toBe(1);
    });
  }
});

test.describe('the server token', () => {
  for (const surface of loadTokenFrames()) {
    test(`${surface.token ? 'reaches' : 'never reaches'} the ${surface.id} frame's image and fetch`, async () => {
      const folder = draftFolder(surface.id);
      const folderUrl = `${server.origin}${folder}`;
      const registered = surface.register ? await registerFrame(`${folderUrl}index.html`) : undefined;
      const name = surface.previewName ? PREVIEW_FRAME_NAME : registered;
      const framesBefore = (await host.record()).framesCreated.length;
      const frame = await mountFrame(host.page, {
        id: surface.id,
        name,
        sandbox: surface.sandbox,
        ...(surface.load === 'src'
          ? { src: `${folderUrl}index.html` }
          : { srcdoc: surface.base ? `<base href="${folderUrl}">${requestingDocument('')}` : requestingDocument(folderUrl) }),
      });

      /* The guard reads the same name at the same event, before the frame's first request. */
      const namesAtCreation = (await host.record()).framesCreated.slice(framesBefore);
      expect(namesAtCreation).toContain(name ?? '');
      expect(namesAtCreation.filter((created) => created !== (name ?? ''))).toEqual([]);

      if (!surface.token) {
        /* The listener saw the frame's first requests and cancelled them, so none reached the server. */
        const first = surface.load === 'src' ? [`${folder}index.html`] : [`${folder}data.txt`, `${folder}image.png`];
        await expect.poll(() => listenedUnder(folder)).toEqual(expect.arrayContaining(first));
        expect(pathsUnder(folder)).toEqual([]);
        return;
      }
      await expect.poll(() => pathsUnder(folder)).toEqual(expect.arrayContaining([`${folder}data.txt`, `${folder}image.png`]));
      expect(requestsUnder(folder).filter((request) => !request.authorized)).toEqual([]);
      /* Only the main window's top-level fetches carry the window proof, never a frame's. */
      expect(requestsUnder(folder).filter((request) => request.proved)).toEqual([]);
      const imageWidth = () => frame.evaluate(() => {
        const image = document.querySelector('img');
        return image?.complete ? image.naturalWidth : -1;
      });
      await expect.poll(imageWidth).toBe(1);
    });
  }

  test("keeps a registered frame to its own artifact's routes", async () => {
    const folder = draftFolder('scoped');
    const other = draftFolder('other');
    const frame = await mountFrame(host.page, {
      id: 'scoped',
      name: await registerFrame(`${server.origin}${folder}index.html`),
      sandbox: 'allow-scripts',
      src: `${server.origin}${folder}index.html`,
    });
    await expect.poll(() => pathsUnder(folder)).toEqual(expect.arrayContaining([`${folder}data.txt`]));
    const results = await frame.evaluate(async (urls) => Promise.all(urls.map((url) => fetch(url, { mode: 'no-cors' }).then(() => 'sent', () => 'cancelled'))), [
      `${server.origin}${other}data.txt`,
      `${server.origin}/api/v1/conversations`,
      `http://localhost:${server.port}${folder}data.txt`,
    ]);
    expect(results).toEqual(['cancelled', 'cancelled', 'sent']);
    expect(pathsUnder(other)).toEqual([]);
    expect(pathsUnder('/api/v1/conversations')).toEqual([]);
  });

  test('cancels the preview frame after it renames itself, and a frame nested in it', async () => {
    const folder = '/f/preview-renamed/';
    const frame = await mountFrame(host.page, {
      id: 'preview-renamed',
      name: PREVIEW_FRAME_NAME,
      sandbox: 'allow-scripts',
      srcdoc: '<p>preview</p>',
    });
    await frame.evaluate((url) => {
      window.name = 'renamed';
      void fetch(`${url}renamed.txt`).catch(() => undefined);
      new Image().src = `${url}image.png`;
      const nested = document.createElement('iframe');
      nested.srcdoc = `<script>fetch("${url}nested.txt").catch(() => undefined)</script>`;
      document.body.append(nested);
    }, `${server.origin}${folder}`);

    await expect.poll(() => listenedUnder(folder)).toEqual([`${folder}image.png`, `${folder}nested.txt`, `${folder}renamed.txt`]);
    expect(pathsUnder(folder)).toEqual([]);
    /* Electron named the nested frame, so the frame rule, not the no-frame rule, cancelled it. */
    expect((await host.record()).listenerCalls).toContainEqual({ path: `${folder}nested.txt`, hadFrame: true });
  });

  test('cancels a request with no frame', async () => {
    /* A request through the session with no frame, as a service worker or a main-process net.fetch sends. */
    const result = await host.app.evaluate(async ({ net }, url) => net.fetch(url).then(() => 'sent', () => 'cancelled'), `${server.origin}/no-frame/data.txt`);
    expect(result).toBe('cancelled');
    expect((await host.record()).listenerCalls).toContainEqual({ path: '/no-frame/data.txt', hadFrame: false });
    expect(requestsUnder('/no-frame/')).toEqual([]);
  });

  test("reaches the main window's fetch, image, redirect follow-up and download", async () => {
    const folder = '/main/';
    await host.page.evaluate(async (url) => {
      await fetch(`${url}data.txt`);
      await fetch(`${url}redirect`);
      await new Promise((resolve) => {
        const image = new Image();
        image.onload = image.onerror = resolve;
        image.src = `${url}image.png`;
      });
      const link = document.createElement('a');
      link.href = `${url}download`;
      link.download = 'download.bin';
      document.body.append(link);
      link.click();
      link.remove();
    }, `${server.origin}${folder}`);

    await expect.poll(() => pathsUnder(folder)).toEqual(['data.txt', 'download', 'image.png', 'redirect', 'redirected'].map((file) => `${folder}${file}`));
    expect(requestsUnder(folder).filter((request) => !request.authorized)).toEqual([]);
    /* The proof goes on the window's fetches and their redirect follow-up, never on an image or a download. */
    expect(requestsUnder(folder).filter((request) => request.proved).map((request) => request.path))
      .toEqual(['data.txt', 'redirect', 'redirected'].map((file) => `${folder}${file}`));
  });

  test("replaces a window proof the main window's fetch brought with the real one", async () => {
    const url = `${server.origin}/forged/data.txt`;
    await host.page.evaluate((href) => fetch(href, { headers: { 'X-Cowork-Window-Proof': 'forged' } }).then(() => undefined), url);

    expect(requestsUnder('/forged/')).toEqual([{ path: '/forged/data.txt', authorized: true, proved: true }]);
  });
});

test.describe('the navigation guard', () => {
  test('leaves the main window free to reload itself', async () => {
    await host.page.evaluate(() => { document.body.dataset.beforeReload = 'yes'; });
    await Promise.all([
      host.page.waitForEvent('load'),
      host.page.evaluate(() => { setTimeout(() => location.reload(), 0); }),
    ]);
    expect(await host.page.evaluate(() => document.body.dataset.beforeReload)).toBeUndefined();
    expect(await host.page.evaluate(() => window.antontron.supportsDocumentPreview)).toBe(true);
  });

  test('lets a srcdoc frame load new srcdoc content', async () => {
    const frame = await mountFrame(host.page, { id: 'editor', sandbox: 'allow-scripts', srcdoc: '<p id="version">one</p>' });
    await host.page.evaluate(() => new Promise<void>((resolve) => {
      const element = document.querySelector<HTMLIFrameElement>('#editor');
      element?.addEventListener('load', () => resolve(), { once: true });
      if (element) element.srcdoc = '<p id="version">two</p>';
    }));
    expect(await frame.locator('#version').textContent()).toBe('two');
  });

  test('lets an HTML viewer frame follow a link within its artifact', async () => {
    const folder = `${server.origin}${draftFolder('viewer')}`;
    const frame = await mountFrame(host.page, {
      id: 'viewer',
      name: await registerFrame(`${folder}index.html`),
      sandbox: 'allow-scripts allow-popups allow-forms allow-modals',
      src: `${folder}index.html`,
    });
    await frame.evaluate((href) => {
      const link = document.createElement('a');
      link.id = 'next';
      link.href = href;
      link.textContent = 'next';
      document.body.append(link);
    }, `${folder}next.txt`);
    await frame.click('#next');

    await expect.poll(() => frame.url()).toBe(`${folder}next.txt`);
    expect(requestsUnder(`${draftFolder('viewer')}next.txt`)).toEqual([{ path: `${draftFolder('viewer')}next.txt`, authorized: true, proved: false }]);
  });

  test('holds an unmarked srcdoc frame in place', async () => {
    const frame = await mountFrame(host.page, { id: 'unmarked', sandbox: 'allow-scripts', srcdoc: '<p>unmarked</p>' });
    const url = `${server.origin}/nav/unmarked`;

    await frame.evaluate((href) => { location.href = href; }, url);
    await expect.poll(async () => (await host.record()).navigations.filter((navigation) => navigation.url === url))
      .toEqual([{ url, cancelled: true }]);

    expect(await frame.evaluate(() => location.href)).toBe('about:srcdoc');
    expect(pathsUnder('/nav/unmarked')).toEqual([]);
  });

  test('holds a frame nested in the preview frame when the window navigates it', async () => {
    /* No content policy, so the nested frame's load reaches the guard. The
       host page starts the load, so only the rule for frames inside the
       preview can cancel it. */
    const frame = await mountFrame(host.page, { id: 'preview-nest', name: PREVIEW_FRAME_NAME, sandbox: 'allow-scripts', srcdoc: '<p>preview</p>' });
    await frame.evaluate(() => { document.body.append(document.createElement('iframe')); });
    /* The preview runs in its own process, so the window sees the new child a moment later. */
    await expect.poll(() => host.page.evaluate(() => document.querySelector<HTMLIFrameElement>('#preview-nest')?.contentWindow?.frames.length ?? 0)).toBe(1);
    const url = `${server.origin}/nav/nested`;

    await host.page.evaluate((href) => {
      const preview = document.querySelector<HTMLIFrameElement>('#preview-nest');
      const nested = preview?.contentWindow?.frames[0];
      if (!nested) throw new Error('the nested frame did not attach');
      nested.location.href = href;
    }, url);
    await expect.poll(async () => (await host.record()).navigations.filter((navigation) => navigation.url === url))
      .toEqual([{ url, cancelled: true }]);

    expect((await host.record()).initiated.filter((record) => record.url === url).map((record) => record.initiator)).not.toContain(PREVIEW_FRAME_NAME);
    expect(pathsUnder('/nav/nested')).toEqual([]);
  });

  test('cancels a load the preview frame starts, which Electron credits to the preview', async () => {
    const frame = await mountFrame(host.page, { id: 'preview-start', name: PREVIEW_FRAME_NAME, sandbox: 'allow-scripts', srcdoc: '<p>preview</p>' });
    const url = `${server.origin}/nav/started`;

    await frame.evaluate((href) => {
      const nested = document.createElement('iframe');
      nested.src = href;
      document.body.append(nested);
    }, url);
    await expect.poll(async () => (await host.record()).navigations.filter((navigation) => navigation.url === url))
      .toEqual([{ url, cancelled: true }]);

    expect((await host.record()).initiated.filter((record) => record.url === url)).toEqual([{ url, initiator: PREVIEW_FRAME_NAME }]);
    expect(pathsUnder('/nav/started')).toEqual([]);
  });
});

test.describe('preview listener frames', () => {
  let listener: FakeListener;

  test.beforeAll(async () => {
    listener = await startFakeListener();
  });

  test.afterAll(async () => {
    await listener?.close();
  });

  const listenerUrl = (label: string, file: string) => `http://${label}.localhost:${listener.port}/_t/${label}/${file}`;

  function mountListenerFrame(id: string, label: string, file: string): Promise<Frame> {
    return mountFrame(host.page, { id, sandbox: 'allow-scripts', src: listenerUrl(label, file) });
  }

  test('keeps preview listener frames apart', async () => {
    await mountListenerFrame('listener-a', 'a1', 'a.html');
    await mountListenerFrame('listener-b', 'b2', 'b.html');

    const processes = await host.app.evaluate(({ BrowserWindow }, urls) => {
      const { mainFrame } = BrowserWindow.getAllWindows()[0].webContents;
      const of = (url: string) => mainFrame.framesInSubtree.find((candidate) => candidate.url === url)?.osProcessId;
      return { main: mainFrame.osProcessId, a: of(urls.a), b: of(urls.b) };
    }, { a: listenerUrl('a1', 'a.html'), b: listenerUrl('b2', 'b.html') });
    expect(processes.a).toBeGreaterThan(0);
    expect(processes.b).toBeGreaterThan(0);
    expect(processes.a).not.toBe(processes.main);
    expect(processes.b).not.toBe(processes.main);
    expect(processes.a).not.toBe(processes.b);

    const navigation = { authorization: false, proof: false, secFetchSite: 'cross-site', secFetchDest: 'iframe' };
    const mounted = ['/_t/a1/a.html', '/_t/b2/b.html'];
    expect(listener.requests.filter((request) => mounted.includes(request.path))).toEqual([
      { ...navigation, host: `a1.localhost:${listener.port}`, path: '/_t/a1/a.html' },
      { ...navigation, host: `b2.localhost:${listener.port}`, path: '/_t/b2/b.html' },
    ]);
  });

  test("keeps two fullstack apps' storage, cookies and documents apart", async () => {
    const sandbox = 'allow-scripts allow-same-origin allow-popups allow-forms allow-modals';
    const mountApp = (label: string) => mountFrame(host.page, { id: `frame-${label}`, sandbox, src: listenerUrl(label, 'app.html') });
    const first = await mountApp('app1');
    const second = await mountApp('app2');

    const cookie = 'login=first; Path=/; SameSite=None; Secure';
    expect(await first.evaluate((value) => {
      localStorage.setItem('owner', 'first');
      document.cookie = value;
      document.cookie = `shared=first; Domain=localhost; Path=/; SameSite=None; Secure`;
      return [localStorage.getItem('owner'), document.cookie];
    }, cookie)).toEqual(['first', 'login=first']);

    expect(await second.evaluate(() => {
      const read = (get: () => unknown) => { try { return get(); } catch (error) { return (error as Error).name; } };
      const siblings = Array.from({ length: window.parent.frames.length }, (_, i) => window.parent.frames[i]).filter((frame) => frame !== window);
      return {
        owner: localStorage.getItem('owner'),
        cookie: document.cookie,
        siblings: [...new Set(siblings.map((frame) => read(() => frame.localStorage.getItem('owner'))))],
      };
    })).toEqual({ owner: null, cookie: '', siblings: ['SecurityError'] });

    const processes = await host.app.evaluate(({ BrowserWindow }, urls) => {
      const { mainFrame } = BrowserWindow.getAllWindows()[0].webContents;
      return urls.map((url) => mainFrame.framesInSubtree.find((candidate) => candidate.url === url)?.osProcessId);
    }, [listenerUrl('app1', 'app.html'), listenerUrl('app2', 'app.html')]);
    expect(processes[0]).toBeGreaterThan(0);
    expect(processes[1]).toBeGreaterThan(0);
    expect(processes[0]).not.toBe(processes[1]);

    /* A sandboxed frame inside the app still reads the app's API. */
    const nested = await first.evaluate((url) => new Promise((resolve) => {
      window.addEventListener('message', (event) => resolve(event.data), { once: true });
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.srcdoc = `<script>fetch('${url}').then((r) => r.status, (e) => e.name).then((v) => parent.postMessage(v, '*'))</script>`;
      document.body.append(frame);
    }), listenerUrl('app1', 'data.json'));
    expect(nested).toBe(200);

    const probe = '/api/v1/app-probe';
    const fetched = await first.evaluate((url) => fetch(url, { mode: 'no-cors' }).then(() => 'sent', (error: Error) => error.name), `${server.origin}${probe}`);
    expect(fetched).toBe('TypeError');
    expect(requestsUnder(probe)).toEqual([]);
  });

  test('a preview listener frame never reaches the API port', async () => {
    const probe = '/api/v1/listener-probe/';
    const frame = await mountListenerFrame('listener-probe', 'a1', 'probe.html');

    const fetched = await frame.evaluate((url) => fetch(url, { mode: 'no-cors' }).then(() => 'sent', (error: Error) => error.name), `${server.origin}${probe}f`);
    expect(fetched).toBe('TypeError');
    await frame.evaluate((url) => {
      new Image().src = `${url}img`;
      const nested = document.createElement('iframe');
      nested.src = `${url}nested`;
      document.body.append(nested);
    }, `${server.origin}${probe}`);

    /* The listener saw all three and cancelled them, so none reached the server. */
    await expect.poll(() => listenedUnder(probe)).toEqual([`${probe}f`, `${probe}img`, `${probe}nested`]);
    expect(requestsUnder(probe)).toEqual([]);

    await frame.evaluate((url) => fetch(url, { mode: 'no-cors' }).then(() => undefined), listenerUrl('a1', 'pic.png'));
    expect(listener.requests.filter((request) => request.path === '/_t/a1/pic.png')).toEqual([
      expect.objectContaining({ authorization: false, proof: false, secFetchSite: expect.any(String) }),
    ]);
  });

  /* The host page has no policy, so the srcdoc carries the one it would inherit
     from the window's page. */
  function mountBasedSrcdoc(label: string, policy: string): Promise<Frame> {
    return mountFrame(host.page, {
      id: `srcdoc-listener-${label}`,
      sandbox: 'allow-scripts',
      srcdoc: `<meta http-equiv="Content-Security-Policy" content="${policy}"><base href="${listenerUrl(label, '')}"><p>x</p>`,
    });
  }

  const fetchData = (frame: Frame) => frame.evaluate(() => fetch('data.json').then((r) => r.status, (error: Error) => error.name));

  test('a srcdoc frame based on the preview listener reads it without the bearer', async () => {
    const frame = await mountBasedSrcdoc('s1', shellPolicy());

    expect(await fetchData(frame)).toBe(200);
    expect(listener.requests.filter((request) => request.path === '/_t/s1/data.json')).toEqual([{
      host: `s1.localhost:${listener.port}`,
      path: '/_t/s1/data.json',
      authorization: false,
      proof: false,
      secFetchSite: 'cross-site',
      secFetchDest: 'empty',
    }]);

    /* The policy's img-src leaves the listener out. */
    const image = await frame.evaluate(() => new Promise<{ event: string; src: string }>((resolve) => {
      const element = new Image();
      element.onload = element.onerror = (event) => resolve({ event: (event as Event).type, src: element.src });
      element.src = 'pic.png';
    }));
    expect(image).toEqual({ event: 'error', src: listenerUrl('s1', 'pic.png') });
    expect(listener.requests.filter((request) => request.path === '/_t/s1/pic.png')).toEqual([]);

    const probe = '/api/v1/listener-probe/srcdoc';
    const fetched = await frame.evaluate((url) => fetch(url, { mode: 'no-cors' }).then(() => 'sent', (error: Error) => error.name), `${server.origin}${probe}`);
    expect(fetched).toBe('TypeError');
    await expect.poll(() => listenedUnder(probe)).toEqual([probe]);
    expect(requestsUnder(probe)).toEqual([]);
  });

  test('a srcdoc frame cannot fetch the preview listener without connect-src allowing it', async () => {
    const policy = shellPolicy();
    const without = policy.replaceAll(' http://*.localhost:*', '');
    expect(without).not.toBe(policy);
    const frame = await mountBasedSrcdoc('s2', without);

    expect(await fetchData(frame)).toBe('TypeError');
    expect(listener.requests.filter((request) => request.path.startsWith('/_t/s2/'))).toEqual([]);
  });

  test('gives a project-preview name on a frame nested in a listener frame no token', async () => {
    const asset = '/api/v1/projects/preview-asset/e2e/nested-name.html';
    const frame = await mountListenerFrame('listener-named', 'a1', 'named.html');

    await frame.evaluate(({ name, src }) => {
      const nested = document.createElement('iframe');
      nested.name = name;
      nested.src = src;
      document.body.append(nested);
    }, { name: PROJECT_HTML_PREVIEW_FRAME_NAME, src: `${server.origin}${asset}` });

    await expect.poll(() => listenedUnder(asset)).toEqual([asset]);
    expect(requestsUnder(asset)).toEqual([]);
  });

  test('does not send a preview listener request through a proxy', async () => {
    const proxied: string[] = [];
    const proxy = http.createServer((req, res) => {
      proxied.push(req.url ?? '');
      res.writeHead(200, { 'content-type': 'text/html' }).end('<p>proxy</p>');
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const setRouteGate = (on: boolean) => host.app.evaluate((_electron, value) => {
      (globalThis as unknown as { previewHost: { routeGate: boolean } }).previewHost.routeGate = value;
    }, on);

    try {
      await host.app.evaluate(async ({ BrowserWindow }, port) => {
        const { session } = BrowserWindow.getAllWindows()[0].webContents;
        await session.setProxy({ proxyRules: `http=127.0.0.1:${port}`, proxyBypassRules: '<-loopback>' });
        await session.closeAllConnections();
      }, (proxy.address() as AddressInfo).port);

      /* Premise: with the gate off, this proxy setting takes a listener request. */
      await mountListenerFrame('listener-proxied', 'a1', 'proxied.html');
      expect(proxied).toContain(listenerUrl('a1', 'proxied.html'));

      await setRouteGate(true);
      await mountListenerFrame('listener-held', 'a1', 'held.html');

      expect((await host.record()).listenerCalls.map((call) => call.path)).toContain('/_t/a1/held.html');
      await expect.poll(async () => (await host.record()).proxyRefusals).toBeGreaterThanOrEqual(1);
      expect(proxied).not.toContain(listenerUrl('a1', 'held.html'));
      expect(listener.requests.filter((request) => request.path.startsWith('/_t/a1/held') || request.path.startsWith('/_t/a1/proxied'))).toEqual([]);
    } finally {
      await setRouteGate(false);
      await host.app.evaluate(async ({ BrowserWindow }) => {
        const { session } = BrowserWindow.getAllWindows()[0].webContents;
        await session.setProxy({ mode: 'direct' });
        await session.closeAllConnections();
      });
      await new Promise<void>((resolve) => {
        proxy.close(() => resolve());
        proxy.closeAllConnections();
      });
    }
  });
});
