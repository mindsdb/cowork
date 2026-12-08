import { expect, test, type Page } from '@playwright/test';

/*
 * Home's top strip holds the welcome notice for a sign-up from Desktop, centred,
 * and the buttons at the top right: the plan offer and Use Case Gallery. The
 * notice's close button has to stay the thing under the pointer at every pane
 * width, whatever the plan and however long the language makes the buttons.
 */
const WIDTHS = [480, 640, 820, 950, 1100, 1260, 1440];
// The notice is the status line that carries a close button; the page has others.
const notice = (page: Page) => page.getByRole('status').filter({ has: page.getByRole('button') });

for (const plan of ['free', 'plus', 'pro']) {
  for (const lang of ['en', 'de']) {
    test(`the welcome notice's close button is clickable on a ${plan} plan in ${lang}`, async ({ page }) => {
      await page.goto(`/?plan=${plan}&lang=${lang}`);
      const close = notice(page).getByRole('button');
      await expect(close).toBeVisible();
      if (plan !== 'pro') await expect(page.getByRole('button', { name: /Plus|Pro/ }).first()).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('lang', lang);

      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 800 });
        const box = (await close.boundingBox())!;
        const onTop = await page.evaluate(([x, y]) => {
          const el = document.elementFromPoint(x, y);
          return !!el?.closest('[role="status"] button');
        }, [box.x + box.width / 2, box.y + box.height / 2]);
        expect(onTop, `close button covered at ${width}px`).toBe(true);
      }
    });
  }
}

test('closing the welcome notice opens no plan offer', async ({ page }) => {
  await page.goto('/?plan=free&lang=en');
  await page.setViewportSize({ width: 950, height: 800 });
  const popups: string[] = [];
  page.on('popup', (p) => popups.push(p.url()));
  await notice(page).getByRole('button').click();
  await expect(notice(page)).toHaveCount(0);
  expect(popups).toEqual([]);
});
