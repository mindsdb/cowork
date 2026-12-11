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
  for (const lang of ['en', 'de', 'fr']) {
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

// On a phone the app offers no gallery, so the strip is the plan offer alone:
// one line, inside the screen, in the longer languages too.
for (const lang of ['en', 'pt-BR', 'fr', 'de', 'es', 'ja']) {
  test(`the plan offer stays on one line on a phone in ${lang}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(`/?plan=free&welcome=0&lang=${lang}`);
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    const offer = page.getByRole('button', { name: /Plus/ }).first();
    await expect(offer).toBeVisible();

    for (const width of [320, 360, 390, 430, 639]) {
      await page.setViewportSize({ width, height: 800 });
      const strip = await page.evaluate(() => {
        const el = document.querySelector('.absolute.top-3\\.5.right-3\\.5')!;
        return {
          left: el.getBoundingClientRect().left,
          buttons: [...el.querySelectorAll('button')].map((b) => ({
            height: b.getBoundingClientRect().height,
            overflow: b.scrollWidth > b.clientWidth,
          })),
        };
      });
      expect(strip.buttons, `only the plan offer at ${width}px`).toHaveLength(1);
      expect(strip.left, `strip runs off the left edge at ${width}px`).toBeGreaterThan(0);
      expect(strip.buttons[0].height, `the offer wrapped at ${width}px`).toBeLessThanOrEqual(32);
      expect(strip.buttons[0].overflow, `the offer's label overflows at ${width}px`).toBe(false);
    }
  });
}

// ENG-5256: the box on Home is as wide as the box on the conversation screen,
// so it does not change width when the first message opens the conversation.
// The conversation's dock sits 40px in from each side, 14px on a phone
// (ChatView's chat-floating-composer); Home's gutters are the same.
test('the box on Home keeps the conversation screen\'s gutters at every width', async ({ page }) => {
  await page.goto('/?plan=free&welcome=0&lang=en');
  const box = page.locator('.composer-wrap');
  await expect(box).toBeVisible();

  for (const width of [320, 360, 390, 430, 639]) {
    await page.setViewportSize({ width, height: 800 });
    const rect = (await box.boundingBox())!;
    expect(rect.x, `left gutter at ${width}px`).toBeCloseTo(14, 0);
    expect(rect.width, `width at ${width}px`).toBeCloseTo(width - 28, 0);
  }
  // Wider than a phone: the 640px measure under 40px gutters, as before.
  for (const width of [700, 1100]) {
    await page.setViewportSize({ width, height: 800 });
    const rect = (await box.boundingBox())!;
    expect(rect.width, `width at ${width}px`).toBeCloseTo(Math.min(640, width - 80), 0);
    expect(rect.x, `left gutter at ${width}px`).toBeGreaterThanOrEqual(40);
  }
});
