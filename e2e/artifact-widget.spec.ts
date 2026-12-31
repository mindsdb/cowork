import { test, expect } from '@playwright/test';

/* happy-dom has no layout, so whether the HUD's list of steps follows its newest entry needs a real browser (the
   owner's screenshot: the newest step, "Fetch prices…", sat below the panel's fold and the widget looked stale). The
   fixture's window is 420x300; &many=1 streams forty steps, some growing in place. Run with
   `npx playwright test --config e2e/config/playwright.artifact-widget.config.ts`. */

test('the list of steps is what scrolls, and it keeps its newest entry in view', async ({ page }) => {
  await page.goto('/artifact-widget-fixture.html?generating=1&many=1');
  const list = page.getByTestId('widget-hud-lines');
  await expect(list.getByRole('listitem')).toHaveCount(40, { timeout: 10_000 });
  // The list scrolls: it is taller inside than it shows, and the panel's body does not scroll instead.
  const sizes = await list.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight, body: (el.closest('.aw-body') as HTMLElement).scrollHeight - (el.closest('.aw-body') as HTMLElement).clientHeight }));
  expect(sizes.scroll).toBeGreaterThan(sizes.client);
  expect(sizes.body).toBeLessThanOrEqual(1);
  // The newest entry is in view, after it grew in place.
  await expect.poll(async () => {
    const last = await list.getByRole('listitem').last().boundingBox();
    const box = await list.boundingBox();
    return Boolean(last && box && last.y + last.height <= box.y + box.height + 1 && last.y >= box.y - 1);
  }, { timeout: 5_000 }).toBe(true);
});

test('scrolled up, it stays where the person put it', async ({ page }) => {
  await page.goto('/artifact-widget-fixture.html?generating=1&many=1&slow=1');
  const list = page.getByTestId('widget-hud-lines');
  await expect.poll(() => list.getByRole('listitem').count(), { timeout: 10_000 }).toBeGreaterThanOrEqual(10);
  await list.evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); });
  await expect(list.getByRole('listitem')).toHaveCount(40, { timeout: 15_000 });
  expect(await list.evaluate((el) => el.scrollTop)).toBe(0);
});

test('in a window of its own size (440x280, the panel filling it), the newest entry stays in view', async ({ page }) => {
  await page.setViewportSize({ width: 440, height: 280 });
  await page.goto('/artifact-widget-fixture.html?generating=1&many=1&window=1');
  const list = page.getByTestId('widget-hud-lines');
  await expect(list.getByRole('listitem')).toHaveCount(40, { timeout: 10_000 });
  await expect.poll(async () => {
    const last = await list.getByRole('listitem').last().boundingBox();
    const box = await list.boundingBox();
    return Boolean(last && box && last.y + last.height <= Math.min(box.y + box.height, 280) + 1);
  }, { timeout: 5_000 }).toBe(true);
});
