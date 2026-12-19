import { expect, test, type Page } from '@playwright/test';

/* GHSA-7rqq-prvp-x9jh: Mermaid before 11.10.0 let a sequence diagram's
   participant label carry HTML into the drawn diagram. Every view that shows
   a skill now hands its Mermaid to the Library's sandboxed frame, so the main
   document never runs Mermaid. The shipped Mermaid is past the fix, and the
   strict window policy blocks inline handlers anyway, so an unchanged title
   alone proves little: the replay also checks that the frame's bundle took
   the diagram, that a plain diagram comes back as an image, and that the
   advisory's diagram comes back as its source. */
const VIEWS = [
  ['detail', "Cowork's skill detail"],
  ['modal', "Code mode's skill modal"],
  ['factory', "Factory's read-only skill view"],
] as const;

async function open(page: Page, url: string) {
  const frameBundles: string[] = [];
  page.on('request', request => {
    if (/\/library-mermaid\.frame-[^/]+\.js$/.test(new URL(request.url()).pathname)) frameBundles.push(request.url());
  });
  const dialogs: string[] = [];
  page.on('dialog', dialog => { dialogs.push(dialog.message()); void dialog.dismiss(); });
  await page.goto(url);
  const diagram = page.locator('[data-mermaid-source]');
  await expect(diagram).toHaveCount(1);
  await expect(page.locator('#doc-steps')).toHaveText('Steps');
  return { frameBundles, dialogs, diagram };
}

async function expectNoMainWindowMermaid(page: Page) {
  await expect(page.locator('svg[id^="mermaid"], [data-testid="message-mermaid"]')).toHaveCount(0);
  await expect(page.locator('[onerror]')).toHaveCount(0);
  await expect(page.locator('img[src="x"]')).toHaveCount(0);
}

for (const [view, name] of VIEWS) {
  test(`${name} draws a plain diagram in the sandboxed frame`, async ({ page }, info) => {
    const { frameBundles, diagram } = await open(page, `/?view=${view}&diagram=plain`);
    await expect(diagram.locator('img[src^="blob:"]')).toBeVisible();
    expect(frameBundles).toHaveLength(1);
    await expectNoMainWindowMermaid(page);

    const screenshot = info.outputPath(`skill-reader-${view}.png`);
    await page.screenshot({ path: screenshot });
    await info.attach(`skill-reader-${view}`, { contentType: 'image/png', path: screenshot });
  });

  test(`${name} keeps the GHSA-7rqq-prvp-x9jh diagram out of the main document`, async ({ page }, info) => {
    const { frameBundles, dialogs, diagram } = await open(page, `/?view=${view}`);
    // The frame takes the diagram and refuses it, so the reader shows its source.
    await expect(diagram.locator('pre code')).toContainText('participant A as Alice<img src="x" onerror=');
    await expect(diagram.locator('img, iframe')).toHaveCount(0);
    expect(frameBundles).toHaveLength(1);
    await expectNoMainWindowMermaid(page);
    await expect(page).toHaveTitle('Skill reader');
    expect(dialogs).toEqual([]);

    const screenshot = info.outputPath(`skill-reader-${view}-advisory.png`);
    await page.screenshot({ path: screenshot });
    await info.attach(`skill-reader-${view}-advisory`, { contentType: 'image/png', path: screenshot });
  });
}
