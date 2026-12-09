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

// On a phone the strip has to fit beside nothing: the gallery drops to its icon,
// the plan offer keeps its words, and no label wraps out of its button.
for (const lang of ['en', 'pt-BR', 'fr', 'de', 'es', 'ja']) {
  test(`the top-right buttons stay on one line on a phone in ${lang}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(`/?plan=free&welcome=0&lang=${lang}`);
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    const offer = page.getByRole('button', { name: /Plus/ }).first();
    await expect(offer).toBeVisible();

    for (const width of [320, 360, 390, 430, 639]) {
      await page.setViewportSize({ width, height: 800 });
      const sizes = await page.evaluate(() => {
        const strip = document.querySelector('.absolute.top-3\\.5.right-3\\.5')!;
        return {
          left: strip.getBoundingClientRect().left,
          buttons: [...strip.querySelectorAll('button')].map((b) => ({
            height: b.getBoundingClientRect().height,
            overflow: b.scrollWidth > b.clientWidth,
          })),
        };
      });
      expect(sizes.left, `strip runs off the left edge at ${width}px`).toBeGreaterThan(0);
      for (const b of sizes.buttons) {
        expect(b.height, `a button wrapped at ${width}px`).toBeLessThanOrEqual(32);
        expect(b.overflow, `a label overflows its button at ${width}px`).toBe(false);
      }
      await expect(offer).toBeVisible();
    }
    // At icon size the gallery keeps its name for screen readers, the same as its tooltip.
    const gallery = page.locator('.absolute.top-3\\.5.right-3\\.5 button[title]');
    const title = await gallery.getAttribute('title');
    expect(title).toBeTruthy();
    await expect(gallery).toHaveAccessibleName(title!);
  });
}
