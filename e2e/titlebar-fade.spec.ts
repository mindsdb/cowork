import { expect, test, type Page } from '@playwright/test';

/*
 * Every view scrolls up under the titlebar and fades out beneath it, the same
 * way on pages and in transcripts, and only once it is scrolled.
 */
const BAR = 52;
const scroller = (page: Page) => page.locator('.titlebar-fade');
const fade = (page: Page) => scroller(page).evaluate((el) => Number(getComputedStyle(el).getPropertyValue('--fade-on')));
const top = (page: Page, selector: string) => page.locator(selector).last().evaluate((el) => el.getBoundingClientRect().top);

for (const view of ['page', 'chat']) {
  test(`a ${view} reaches the window's top and fades only once scrolled`, async ({ page }) => {
    await page.goto(`/?view=${view}`);
    expect(await scroller(page).evaluate((el) => el.getBoundingClientRect().top)).toBe(0);
    const first = view === 'page' ? 'h1' : '[data-turn-id="0"]';
    await scroller(page).evaluate((el) => { el.scrollTop = 0; });
    expect(await top(page, first)).toBeGreaterThanOrEqual(BAR);
    await expect.poll(() => fade(page)).toBe(0);
    await scroller(page).evaluate((el) => { el.scrollTop = 200; });
    await expect.poll(() => fade(page)).toBe(1);
  });

  // A no-drag box over the titlebar would stop it from moving the window.
  test(`a ${view} leaves the titlebar draggable`, async ({ page }) => {
    await page.goto(`/?view=${view}`);
    expect(await scroller(page).evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region'))).toBe('none');
  });

  test(`a ${view} with no titlebar leaves no room for one`, async ({ page }) => {
    await page.goto(`/?view=${view}&bar=0`);
    const first = view === 'page' ? 'h1' : '[data-turn-id="0"]';
    await scroller(page).evaluate((el) => { el.scrollTop = 0; });
    // The room above the content is its own, not a titlebar's.
    expect(await top(page, first) - await top(page, '.titlebar-fade')).toBeLessThan(BAR);
  });
}

test('a sent message rests clear of the titlebar', async ({ page }) => {
  await page.goto('/?view=chat');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect.poll(() => top(page, '[data-turn-id]')).toBe(BAR + 24);
});
