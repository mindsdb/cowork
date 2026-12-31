import { test, expect } from '@playwright/test';
import { startFixtureRenderer, warm, withCodeFixture, WARM_UP_TIMEOUT_MS, type FixtureRenderer } from './helpers/fixture-renderer';

// The composer lip shows its whole notice, as chat's usage bar does, but stops
// growing at a cap so raw error text can't cover the conversation. happy-dom has
// no layout, so this renders the real lip in Chromium, in a narrow window.

const LAUNCH = { query: 'codeFixture=long-notice', width: 760 };
let renderer: FixtureRenderer | undefined;


test.beforeAll(async () => {
  test.setTimeout(WARM_UP_TIMEOUT_MS + 30_000);
  renderer = await startFixtureRenderer();
  await warm(renderer, LAUNCH, (page) => expect(page.locator('.code-composer-lip')).toBeVisible({ timeout: WARM_UP_TIMEOUT_MS }));
});


test.afterAll(() => {
  renderer?.stop();
});


test('shows a long composer lip notice in full, within its height cap', async () => {
  await withCodeFixture(renderer!, LAUNCH, async (page) => {
    const lip = page.locator('.code-composer-lip');
    await expect(lip).toBeVisible({ timeout: 30_000 });
    await expect(lip).toContainText('Commit or stash them before merging.');

    const layout = await lip.evaluate((element) => ({
      height: element.clientHeight,
      maxHeight: parseFloat(getComputedStyle(element).maxHeight),
      overflows: element.scrollHeight > element.clientHeight,
    }));
    // Several lines tall, not clamped to two, and this copy fits under the cap.
    expect(layout.height).toBeGreaterThan(60);
    expect(layout.height).toBeLessThanOrEqual(layout.maxHeight);
    expect(layout.overflows).toBe(false);
  });
});
