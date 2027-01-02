import { expect, test } from '@playwright/test';
import { PREVIEW_FRAME_NAME } from '../src/shared/document-preview';
import { launchPreviewHost, mountFrame, startTokenServer } from './helpers/document-preview-electron';

test('the Library diagram frame cannot contact the local server or carry its credentials', async ({ baseURL }) => {
  const server = await startTokenServer();
  try {
    const host = await launchPreviewHost(server);
    try {
      const url = new URL('/', baseURL);
      url.searchParams.set('scenario', 'mermaid-network');
      url.searchParams.set('probePort', String(server.port));
      await host.page.goto(url.href);
      const reader = host.page.locator('.library-reader');
      await expect(reader.locator('img[data-line="5"][src^="blob:"]')).toBeVisible();
      await expect.poll(async () => (await host.record()).framesCreated).toContain(PREVIEW_FRAME_NAME);
      /* The passive external image label may draw or fall back to source. */
      await expect(reader.locator('img[src^="blob:"], pre')).toHaveCount(2);
      await expect(reader.locator('iframe')).toHaveCount(0);

      /* A positive request from the real window shows the local server and
         the production credential listener are both observing this test. */
      const control = '/mermaid/window-control';
      await host.page.evaluate(url => fetch(url, { mode: 'no-cors' }).then(() => undefined), server.origin + control);
      expect(server.requests.filter(request => request.path === control)).toEqual([
        { path: control, authorized: true, proved: true },
      ]);
      expect(server.requests.filter(request => request.path === '/mermaid/legend/image.png')).toEqual([]);

      /* Exercise the name-based Electron guard independently of the stricter
         frame CSP. This plain srcdoc tries a harmless request to the fake server. */
      const marked = await mountFrame(host.page, {
        id: 'credential-check', name: PREVIEW_FRAME_NAME, sandbox: 'allow-scripts', srcdoc: '<p>Credential check</p>',
      });
      const probe = '/mermaid/frame-control';
      /* The credential listener cancels a request from a frame the shell
         doesn't own (server-frame-access.ts), so it never reaches the server. */
      const sent = await marked.evaluate(url => fetch(url, { mode: 'no-cors' }).then(() => 'sent', () => 'cancelled'), server.origin + probe);
      expect(sent).toBe('cancelled');
      expect(server.requests.filter(request => request.path === probe)).toEqual([]);
    } finally {
      await host.close();
    }
  } finally {
    await server.close();
  }
});
