import { test, expect } from '@playwright/test';
import { startFixtureRenderer, warm, withCodeFixture, WARM_UP_TIMEOUT_MS, type FixtureRenderer } from './helpers/fixture-renderer';

// The composer lip clamps its text to two lines. happy-dom has no layout, so
// this renders the real lip in Chromium, with long copy in a narrow window.

const LAUNCH = { query: 'codeFixture=long-notice', width: 760 };
let renderer: FixtureRenderer | undefined;


test.beforeAll(async () => {
  test.setTimeout(WARM_UP_TIMEOUT_MS + 30_000);
  renderer = await startFixtureRenderer();
  await warm(renderer, LAUNCH, (page) => expect(page.locator('.code-composer-lip__text')).toBeVisible({ timeout: WARM_UP_TIMEOUT_MS }));
});


test.afterAll(() => {
  renderer?.stop();
});


test('keeps a long composer lip notice to two lines, with the full text on hover', async () => {
  await withCodeFixture(renderer!, LAUNCH, async (page) => {
    const text = page.locator('.code-composer-lip__text');
    await expect(text).toBeVisible({ timeout: 30_000 });

    const layout = await text.evaluate((element) => {
      // The clipped box is what shows, so padding inside it would reveal a third line.
      return {
        lines: element.clientHeight / parseFloat(getComputedStyle(element).lineHeight),
        overflows: element.scrollHeight > element.clientHeight,
        title: element.getAttribute('title') || '',
      };
    });

    expect(layout.lines).toBeGreaterThan(1.9);
    expect(layout.lines).toBeLessThanOrEqual(2.05);
    // The copy is longer than two lines, so the clamp is what holds it there.
    expect(layout.overflows).toBe(true);
    expect(layout.title).toContain('Commit or stash them before merging.');
  });
});
