import { expect, test, type Locator, type Page } from '@playwright/test';
import { PROBE_FORMS, REFUSED } from './library-reader/images-pages';

/* A page's images in a real browser layout: happy-dom draws no image and
   measures nothing, so the size a screenshot or an SVG takes, where the
   reader stays when zoom closes or a version arrives, and which requests
   leave the page need Chromium. */

/* Every file the page names, sorted. */
const PAGE_FILES = [
  'images/flow.svg', 'images/missing.png', 'images/ok.png', 'images/passing.png', 'images/small.png', 'images/timeline.png',
  'images/wide.png',
];

const reader = (page: Page) => page.locator('.library-reader');
const readerTop = (page: Page) => reader(page).evaluate(element => element.scrollTop);
const imageRequests = (page: Page) => page.evaluate(() => (window as unknown as { imageRequests: string[] }).imageRequests);

/* The color at the image's center, from the bytes it shows now. */
const centerColor = (image: Locator) => image.evaluate(async (element) => {
  const img = element as HTMLImageElement;
  await img.decode();
  const context = new OffscreenCanvas(1, 1).getContext('2d')!;
  context.drawImage(img, img.naturalWidth / 2, img.naturalHeight / 2, 1, 1, 0, 0, 1, 1);
  return '#' + [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)].map(value => value.toString(16).padStart(2, '0')).join('');
});

async function shownImage(page: Page, name: string): Promise<Locator> {
  const image = page.locator('.library-reader img').and(page.getByRole('img', { name, exact: true }));
  await expect(image).toBeVisible();
  await image.evaluate(element => (element as HTMLImageElement).decode());
  return image;
}

/* Puts the screenshot's top `offset` px below the reader's top, so a close
   that scrolled the reader or its focus return would show in the offset. */
async function screenshotInView(page: Page, offset = 80): Promise<Locator> {
  const image = await shownImage(page, 'CI trace');
  await image.evaluate((element, offset) => {
    const container = element.closest('.library-reader')!;
    container.scrollTop += element.getBoundingClientRect().top - container.getBoundingClientRect().top - offset;
  }, offset);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return image;
}

/* The zoomed image's box, the room the view leaves it, and its own pixels. */
async function zoomedLayout(dialog: Locator) {
  const image = dialog.locator('img');
  await image.evaluate(element => (element as HTMLImageElement).decode());
  return image.evaluate((element) => {
    const img = element as HTMLImageElement;
    const scroller = img.parentElement!;
    const box = img.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    const inset = parseFloat(getComputedStyle(scroller).paddingLeft);
    return {
      width: box.width, height: box.height, right: box.right, bottom: box.bottom,
      centerX: box.left + box.width / 2 - (view.left + scroller.clientLeft + scroller.clientWidth / 2),
      centerY: box.top + box.height / 2 - (view.top + scroller.clientTop + scroller.clientHeight / 2),
      room: { width: scroller.clientWidth - 2 * inset, height: scroller.clientHeight - 2 * inset },
      natural: { width: img.naturalWidth, height: img.naturalHeight },
      scrolls: scroller.scrollWidth > scroller.clientWidth || scroller.scrollHeight > scroller.clientHeight,
    };
  });
}

const boxOf = (image: Locator) => image.evaluate((element) => {
  const { width, height } = element.getBoundingClientRect();
  return { width, height };
});

test('a 2880 px screenshot fits the reader\'s width and never widens it', async ({ page }) => {
  await page.goto('/?scenario=images');
  const image = await shownImage(page, 'CI trace');
  const size = await image.evaluate((element) => {
    const img = element as HTMLImageElement;
    const container = img.closest('.library-reader')!;
    return {
      natural: img.naturalWidth, width: img.getBoundingClientRect().width, height: img.getBoundingClientRect().height,
      available: container.clientWidth, scrollWidth: container.scrollWidth,
    };
  });
  expect(size.natural).toBe(2880);
  expect(size.width).toBeLessThanOrEqual(size.available);
  expect(size.height / size.width).toBeCloseTo(1600 / 2880, 2);
  expect(size.scrollWidth).toBeLessThanOrEqual(size.available);
  const badge = await shownImage(page, 'badge');
  expect(await badge.evaluate(element => (element as HTMLImageElement).getBoundingClientRect().width)).toBe(120);
});

test('the Zoom button sits inside an image that holds it as drawn, and right after a badge, an icon or a thin strip, clear of the words', async ({ page }) => {
  await page.goto('/?scenario=images');
  for (const [name, overlay] of [['badge', true], ['passing', false], ['ok', false]] as const) {
    const image = await shownImage(page, name);
    const zoom = page.getByRole('button', { name: `Zoom ${name}` });
    await expect(zoom).toBeVisible();
    const layout = await image.evaluate((element, zoomName) => {
      const button = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === zoomName)!;
      const wrapper = element.closest('[data-image-alt]')!;
      const before = document.createRange();
      before.selectNodeContents(wrapper.previousSibling!);
      // The first word after the image.
      const after = document.createRange();
      after.setStart(wrapper.nextSibling!, 1);
      after.setEnd(wrapper.nextSibling!, 3);
      return {
        image: element.getBoundingClientRect().toJSON(), button: button.getBoundingClientRect().toJSON(),
        before: before.getBoundingClientRect().toJSON(), after: after.getBoundingClientRect().toJSON(),
      };
    }, `Zoom ${name}`);
    if (overlay) {
      expect(layout.button.left).toBeGreaterThanOrEqual(layout.image.left);
      expect(layout.button.right).toBeLessThanOrEqual(layout.image.right);
      expect(layout.button.top).toBeGreaterThanOrEqual(layout.image.top);
      expect(layout.button.bottom).toBeLessThanOrEqual(layout.image.bottom);
    } else {
      // The button sits after the image, on its line, clear of the words before and after it.
      expect(layout.button.left).toBeGreaterThanOrEqual(layout.image.right);
      expect(layout.before.right).toBeLessThanOrEqual(layout.image.left + 1);
      expect(layout.after.left).toBeGreaterThanOrEqual(layout.button.right - 1);
      expect(Math.abs(layout.button.bottom - layout.image.bottom)).toBeLessThanOrEqual(1);
    }
  }
  // A 1600 by 60 strip holds the button at its own size, but the reader draws it a few pixels tall.
  const timeline = await shownImage(page, 'timeline');
  await expect(page.getByRole('button', { name: 'Zoom timeline' })).toBeVisible();
  const strip = await timeline.evaluate((element) => {
    const button = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Zoom timeline')!;
    return {
      image: element.getBoundingClientRect().toJSON(), button: button.getBoundingClientRect().toJSON(),
      room: element.closest('[data-image-alt]')!.parentElement!.getBoundingClientRect().toJSON(),
    };
  });
  expect(strip.image.height).toBeLessThan(48);
  // The button sits after the strip, on its line, and both fit the reader's width.
  expect(strip.button.left).toBeGreaterThanOrEqual(strip.image.right);
  expect(strip.button.right).toBeLessThanOrEqual(strip.room.right + 1);
  expect(Math.abs(strip.button.bottom - strip.image.bottom)).toBeLessThanOrEqual(1);
});

test('an image in a sentence stays in the sentence, with the words after it on its line', async ({ page }) => {
  await page.goto('/?scenario=images');
  const badge = await shownImage(page, 'badge');
  const layout = await badge.evaluate((element) => {
    const image = element.getBoundingClientRect();
    const after = element.closest('[data-image-alt]')!.nextSibling!;
    const words = document.createRange();
    words.setStart(after, 1);
    words.setEnd(after, 5);
    const sits = words.getBoundingClientRect();
    return { imageRight: image.right, imageBottom: image.bottom, sitsLeft: sits.left, sitsBottom: sits.bottom, text: words.toString() };
  });
  expect(layout.text).toBe('sits');
  expect(layout.sitsLeft).toBeGreaterThanOrEqual(layout.imageRight);
  expect(Math.abs(layout.sitsBottom - layout.imageBottom)).toBeLessThanOrEqual(12);
});

test('an SVG sized only by its viewBox and width="100%" shows at the viewBox\'s size, capped at the reader\'s width', async ({ page }) => {
  await page.goto('/?scenario=images');
  const flow = await shownImage(page, 'flow');
  const box = await flow.evaluate((element) => {
    const img = element as HTMLImageElement;
    const { width, height } = img.getBoundingClientRect();
    return { natural: [img.naturalWidth, img.naturalHeight], width, height, room: img.closest('[data-image-alt]')!.parentElement!.clientWidth };
  });
  expect(box.natural).toEqual([1200, 600]);
  expect(box.width).toBeGreaterThan(0);
  expect(Math.abs(box.width - Math.min(1200, box.room))).toBeLessThanOrEqual(1);
  expect(Math.abs(box.height - box.width / 2)).toBeLessThanOrEqual(1);
});

test('only the page\'s own files are asked for: refused and remote sources send nothing, in every form an image takes', async ({ page }) => {
  const remote: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.hostname === 'example.com' || /cowork\.db|settings\/raw|etc\/hosts|other\.png|api\/v1\/health/.test(url.pathname)) remote.push(request.url());
  });
  await page.goto('/?scenario=images');
  await shownImage(page, 'CI trace');
  const refused = [...Object.keys(REFUSED), ...PROBE_FORMS, 'missing'];
  await expect(page.getByText('(image not found)')).toHaveCount(refused.length);
  expect([...await imageRequests(page)].sort()).toEqual(PAGE_FILES);
  expect(remote).toEqual([]);
  await expect(page.getByRole('img', { name: 'remote', exact: true })).toHaveText('remote');
  for (const name of refused) {
    await expect(page.getByRole('img', { name, exact: true })).toHaveText(name);
  }
  // Every image the reader draws shows a page file's bytes: one per file that exists.
  const drawn = reader(page).locator('img');
  await expect(drawn).toHaveCount(PAGE_FILES.length - 1);
  for (const src of await drawn.evaluateAll(images => images.map(image => image.getAttribute('src')))) {
    expect(src).toMatch(/^blob:/);
  }
});

for (const close of ['Escape', 'Close', 'backdrop'] as const) {
  test(`zoom opens the screenshot at the largest size the window holds, and ${close} returns focus to Zoom with the reader where it was`, async ({ page }) => {
    await page.goto('/?scenario=images');
    const image = await screenshotInView(page);
    const inline = await boxOf(image);
    const before = await readerTop(page);
    const zoom = page.getByRole('button', { name: 'Zoom CI trace' });
    await zoom.click();
    const dialog = page.getByRole('dialog', { name: 'CI trace' });
    await expect(dialog).toBeVisible();
    const fitted = await zoomedLayout(dialog);
    const viewport = page.viewportSize()!;
    expect(fitted.right).toBeLessThanOrEqual(viewport.width);
    expect(fitted.bottom).toBeLessThanOrEqual(viewport.height);
    // Fitted: it fills the room in one direction, below its own 2880 px and never below the page's size.
    expect(fitted.width).toBeLessThanOrEqual(fitted.room.width);
    expect(fitted.height).toBeLessThanOrEqual(fitted.room.height);
    expect(Math.min(fitted.room.width - fitted.width, fitted.room.height - fitted.height)).toBeLessThanOrEqual(1);
    expect(fitted.width).toBeLessThan(2880);
    expect(fitted.width).toBeGreaterThanOrEqual(inline.width - 1);

    if (close === 'Escape') await page.keyboard.press('Escape');
    if (close === 'Close') await dialog.getByRole('button', { name: 'Close' }).click();
    if (close === 'backdrop') await page.mouse.click(4, 4);
    await expect(dialog).toBeHidden();
    await expect(zoom).toBeFocused();
    expect(Math.abs(await readerTop(page) - before)).toBeLessThanOrEqual(1);
  });
}

test('a click on the screenshot opens it, Actual size shows its own pixels, and Esc goes back to the same place', async ({ page }) => {
  await page.goto('/?scenario=images');
  const image = await screenshotInView(page);
  const before = await readerTop(page);
  await image.click();
  const dialog = page.getByRole('dialog', { name: 'CI trace' });
  await expect(dialog).toBeVisible();
  const zoomed = dialog.locator('img');
  await dialog.getByRole('button', { name: 'Actual size' }).click();
  await expect(dialog.getByRole('button', { name: 'Actual size' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => zoomed.evaluate(element => element.getBoundingClientRect().width)).toBe(2880);
  const scroller = dialog.locator('[data-image-zoom="actual"]');
  expect(await scroller.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
  await zoomed.click();
  await expect(dialog.locator('[data-image-zoom="fit"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Zoom CI trace' })).toBeFocused();
  expect(Math.abs(await readerTop(page) - before)).toBeLessThanOrEqual(1);
});

test('a version that rewrites a shown screenshot shows its new bytes, and keeps the reader at the paragraph it was at', async ({ page }) => {
  await page.goto('/?scenario=images');
  const screenshot = await shownImage(page, 'CI trace');
  expect(await centerColor(screenshot)).toBe('#3a6ea5');
  const firstUrl = await screenshot.getAttribute('src');
  const target = page.getByText('After paragraph 3.', { exact: false });
  const offset = () => target.evaluate(element =>
    element.getBoundingClientRect().top - element.closest('.library-reader')!.getBoundingClientRect().top);
  await target.evaluate((element) => {
    const container = element.closest('.library-reader')!;
    container.scrollTop += element.getBoundingClientRect().top - container.getBoundingClientRect().top - 24;
  });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const before = await offset();
  const requests = (await imageRequests(page)).length;

  await page.evaluate(() => (window as unknown as { saveVersion(): void }).saveVersion());
  await expect(page.getByText('A paragraph the agent added above the screenshot.')).toBeAttached();
  // A new version asks again for every file the page names, since each can change in place.
  await expect.poll(async () => (await imageRequests(page)).slice(requests).sort()).toEqual(PAGE_FILES);
  await expect(screenshot).not.toHaveAttribute('src', firstUrl!);
  await expect(screenshot).toHaveAttribute('src', /^blob:/);
  expect(await centerColor(screenshot)).toBe('#3aa56e');
  await expect.poll(async () => Math.abs(await offset() - before)).toBeLessThanOrEqual(1);
});

test('a small image opens at its own pixels, centered, and Actual size keeps it centered', async ({ page }) => {
  await page.goto('/?scenario=images');
  await shownImage(page, 'badge');
  await page.getByRole('button', { name: 'Zoom badge' }).click();
  const dialog = page.getByRole('dialog', { name: 'badge' });
  for (const mode of ['fit', 'actual'] as const) {
    if (mode === 'actual') await dialog.getByRole('button', { name: 'Actual size' }).click();
    await expect(dialog.locator(`[data-image-zoom="${mode}"]`)).toBeVisible();
    const layout = await zoomedLayout(dialog);
    expect([layout.width, layout.height]).toEqual([120, 80]);
    expect(Math.abs(layout.centerX)).toBeLessThanOrEqual(1);
    expect(Math.abs(layout.centerY)).toBeLessThanOrEqual(1);
    expect(layout.scrolls).toBe(false);
  }
});

test('an SVG from the page\'s folder scales up to fill the view, and Actual size shows its viewBox\'s size', async ({ page }) => {
  await page.goto('/?scenario=images');
  const flow = await shownImage(page, 'flow');
  const inline = await boxOf(flow);
  await page.getByRole('button', { name: 'Zoom flow' }).click();
  const dialog = page.getByRole('dialog', { name: 'flow' });
  const fitted = await zoomedLayout(dialog);
  expect(Math.min(fitted.room.width - fitted.width, fitted.room.height - fitted.height)).toBeLessThanOrEqual(1);
  expect(fitted.width).toBeLessThanOrEqual(fitted.room.width);
  expect(fitted.height).toBeLessThanOrEqual(fitted.room.height);
  expect(fitted.width).toBeGreaterThanOrEqual(inline.width - 1);
  expect(Math.abs(fitted.height - fitted.width / 2)).toBeLessThanOrEqual(1);
  await dialog.getByRole('button', { name: 'Actual size' }).click();
  await expect.poll(async () => {
    const actual = await zoomedLayout(dialog);
    return [actual.width, actual.height];
  }).toEqual([1200, 600]);
});

test('Esc after a click on the screenshot\'s lower half, with its Zoom button above the view, returns focus to Zoom without scrolling', async ({ page }) => {
  await page.goto('/?scenario=images');
  const image = await screenshotInView(page, -60);
  const zoom = page.getByRole('button', { name: 'Zoom CI trace' });
  const view = await reader(page).evaluate(element => element.getBoundingClientRect().toJSON());
  const button = (await zoom.boundingBox())!;
  expect(button.y + button.height).toBeLessThan(view.top);
  const box = (await image.boundingBox())!;
  const before = await readerTop(page);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.75);
  const dialog = page.getByRole('dialog', { name: 'CI trace' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(zoom).toBeFocused();
  expect(Math.abs(await readerTop(page) - before)).toBeLessThanOrEqual(1);
});

test('a version that adds a paragraph above an open zoom keeps the view open on the new bytes, and Esc returns focus to Zoom', async ({ page }) => {
  await page.goto('/?scenario=images');
  await screenshotInView(page);
  await page.getByRole('button', { name: 'Zoom CI trace' }).click();
  const dialog = page.getByRole('dialog', { name: 'CI trace' });
  const zoomedImage = dialog.locator('img');
  expect(await centerColor(zoomedImage)).toBe('#3a6ea5');
  const firstUrl = await zoomedImage.getAttribute('src');

  await page.evaluate(() => (window as unknown as { saveVersion(): void }).saveVersion());
  await expect(page.getByText('A paragraph the agent added above the screenshot.')).toBeAttached();
  await expect(zoomedImage).not.toHaveAttribute('src', firstUrl!);
  await expect(dialog).toBeVisible();
  expect(await centerColor(zoomedImage)).toBe('#3aa56e');

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Zoom CI trace' })).toBeFocused();
});
