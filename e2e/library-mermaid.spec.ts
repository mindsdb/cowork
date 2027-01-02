import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { fallbacks, sequence, verticalFlow } from './library-reader/mermaid-pages';
import pin from '../src/renderer/cowork/factory/library/mermaid/windowHash.json';

const sequenceImage = '.library-reader img[data-line="5"][src^="blob:"]';

async function openWithBundlePaused(page: Page, url: string) {
  let intercept!: (route: Route) => void;
  const requested = new Promise<Route>(resolve => { intercept = resolve; });
  await page.route(/\/library-mermaid\.frame-[^/]+\.js$/, intercept);
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  return requested;
}

function afterLayout(page: Page) {
  return page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

function readerOffset(block: Locator) {
  return block.evaluate(element => element.getBoundingClientRect().top - element.closest('.library-reader')!.getBoundingClientRect().top);
}

/* The block's offset once it has held still for five animation frames. A save paints the new version a frame or more
   before the reader puts the block back in place, and a slow runner can take longer than two frames to get there,
   so an offset read too early is the one between the two. */
function settledOffset(block: Locator) {
  return block.evaluate(element => new Promise<number>(resolve => {
    const reader = element.closest('.library-reader')!;
    const offset = () => element.getBoundingClientRect().top - reader.getBoundingClientRect().top;
    let last = offset();
    let still = 0;
    const tick = () => {
      const now = offset();
      still = now === last ? still + 1 : 0;
      last = now;
      if (still >= 5) resolve(now);
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }));
}

function imageSize(image: Locator) {
  return image.evaluate(async element => {
    const img = element as HTMLImageElement;
    await img.decode();
    return {
      width: img.clientWidth, height: img.clientHeight, nativeWidth: img.naturalWidth, nativeHeight: img.naturalHeight,
      available: img.closest('[data-mermaid-source]')!.clientWidth,
    };
  });
}

test('a plain page loads no Mermaid bundle, then a sequence diagram decodes under the strict window policy', async ({ page }, info) => {
  const scriptRequests: string[] = [];
  page.on('request', request => {
    if (request.resourceType() === 'script' && /\/library-mermaid\.frame[^/]*\.js$/.test(new URL(request.url()).pathname)) {
      scriptRequests.push(request.url());
    }
  });
  await page.goto('/?scenario=mermaid-plain');
  await expect(page.locator('.library-reader pre')).toHaveText('This page contains a code example.');
  await expect(page.locator('.library-reader iframe')).toHaveCount(0);
  expect(scriptRequests).toEqual([]);

  /* The app and its styles are already available when a desktop user opens
     a page. Start at the fixture's LibraryPage mount and stop at image decode. */
  await page.addInitScript(() => {
    document.addEventListener('load', async event => {
      const image = event.target;
      if (!(image instanceof HTMLImageElement) || !image.closest('.library-reader')) return;
      await image.decode();
      performance.measure('library-diagram-decoded', 'library-page-open');
    }, true);
  });
  await page.goto('/?scenario=mermaid-sequence');
  const image = page.locator(sequenceImage);
  await expect(image).toBeVisible();
  await page.waitForFunction(() => performance.getEntriesByName('library-diagram-decoded').length === 1);
  const elapsed = await page.evaluate(() => performance.getEntriesByName('library-diagram-decoded')[0].duration);
  expect(elapsed, 'elapsed milliseconds from opening the Library page to a decoded diagram').toBeLessThanOrEqual(2000);
  expect(await image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(1);
  await expect(page.locator('.library-reader [data-mermaid-source] svg')).toHaveCount(0);
  expect(scriptRequests).toHaveLength(1);

  const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  const scriptSources = policy?.split(';').map(part => part.trim().split(/\s+/)).find(parts => parts[0] === 'script-src');
  expect(scriptSources).toContain(`'sha256-${pin.sha256}'`);
  expect(scriptSources).not.toContain("'unsafe-inline'");
  const timing = info.outputPath('library-diagram-timing.json');
  await writeFile(timing, JSON.stringify({ elapsedMs: elapsed, bundleRequests: scriptRequests.length }));
  await info.attach('library-diagram-timing', { contentType: 'application/json', path: timing });
  const screenshot = info.outputPath('library-diagram.png');
  await page.screenshot({ path: screenshot });
  await info.attach('library-diagram', { contentType: 'image/png', path: screenshot });
});

test('a mixed page keeps each rejected fence as source and draws the valid diagram', async ({ page }) => {
  await page.goto('/?scenario=mermaid-mixed');
  await expect(page.locator(sequenceImage)).toBeVisible();
  const reader = page.locator('.library-reader');
  await expect(reader.locator('iframe')).toHaveCount(0);
  const sources = reader.locator('pre');
  await expect(sources).toHaveCount(fallbacks.length);
  for (const [index, item] of fallbacks.entries()) {
    expect((await sources.nth(index).textContent())?.trimEnd(), item.title).toBe(item.source);
  }
  await expect(reader.locator('img')).toHaveCount(1);
  await expect(reader.locator('canvas')).toHaveCount(0);
});

/* In the 3,133 px main column a 3,840-point window gives beside the right
   panel, each diagram keeps its own size at the text column's left edge,
   as R8-Reader-UltraWide draws it. */
test('a diagram keeps its own size at the text column\'s left edge in a 3,133 px main column', async ({ page }) => {
  await page.goto('/?scenario=mermaid-sizes&theme=dark&frame=3493x900');
  const column = page.locator('.library-reader-column');
  await expect(page.locator('.library-reader [data-mermaid-source] img')).toHaveCount(2);
  const text = await column.boundingBox();
  expect(text?.width).toBe(2841);
  const figures = page.locator('.library-reader [data-mermaid-source]');
  for (const index of [0, 1]) {
    const image = figures.nth(index).locator('img');
    const size = await imageSize(image);
    expect(size.nativeWidth).toBeLessThan(text!.width);
    expect(Math.abs(size.width - size.nativeWidth)).toBeLessThanOrEqual(1);
    expect((await image.boundingBox())?.x).toBe(text!.x);
  }
});

test('a narrow flowchart keeps its own width and a wide sequence shrinks with the reader', async ({ page }) => {
  await page.goto('/?scenario=mermaid-sizes&theme=dark');
  const figures = page.locator('.library-reader [data-mermaid-source]');
  const flow = figures.nth(0).locator('img');
  const sequenceImage = figures.nth(1).locator('img');
  const tall = await imageSize(flow);
  /* Narrow next to the reader, whatever width the Mermaid version draws it. */
  expect(tall.nativeWidth).toBeLessThan(tall.available / 3);
  expect(tall.nativeHeight).toBeGreaterThan(700);
  expect(Math.abs(tall.width - tall.nativeWidth)).toBeLessThanOrEqual(1);
  expect(Math.abs(tall.height - tall.nativeHeight)).toBeLessThanOrEqual(1);

  await page.setViewportSize({ width: 375, height: 760 });
  const wide = await imageSize(sequenceImage);
  expect(wide.nativeWidth).toBeGreaterThan(wide.available);
  expect(Math.abs(wide.width - wide.available)).toBeLessThanOrEqual(1);
  expect(Math.abs(wide.height - wide.width * wide.nativeHeight / wide.nativeWidth)).toBeLessThanOrEqual(1);
  await expect(sequenceImage).toHaveCSS('background-color', 'rgb(255, 255, 255)');

  for (const [index, source] of [verticalFlow, sequence].entries()) {
    const figure = figures.nth(index);
    const toggle = figure.getByRole('button', { name: /show source/i });
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(figure.locator('pre code')).toHaveText(source);
    await expect(figures.nth(1 - index).locator('pre')).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(figure.locator('pre')).toHaveCount(0);
  }
});

test('a link near the end stays in view as the diagram above it replaces its source', async ({ page }) => {
  const asset = await openWithBundlePaused(page, '/?scenario=mermaid-linked&height=530');
  const reader = page.locator('.library-reader');
  const heading = reader.getByRole('heading', { name: 'Target heading' });
  await reader.getByRole('button', { name: 'Jump to target' }).click();
  await expect(heading).toHaveClass(/library-reader-flash/);
  await expect(heading).toBeInViewport();
  await asset.continue();
  const flow = await imageSize(reader.locator('img'));
  expect(flow.height).toBeGreaterThan(await reader.evaluate(element => element.clientHeight));
  await expect.poll(() => heading.evaluate(element => {
    const reader = element.closest('.library-reader')!.getBoundingClientRect();
    const target = element.getBoundingClientRect();
    return target.top >= reader.top - 1 && target.bottom <= reader.bottom + 1;
  })).toBe(true);
});

test('a heading jump stays aligned as the diagram above it finishes drawing', async ({ page }) => {
  const asset = await openWithBundlePaused(page, '/?scenario=mermaid-linked&height=530');
  const entry = page.getByRole('navigation', { name: 'On this page' }).getByRole('button', { name: 'Target heading' });
  const heading = page.locator('.library-reader #doc-target-heading');
  await entry.click();
  await expect.poll(() => readerOffset(heading)).toBeCloseTo(0, 0);
  await asset.continue();
  await imageSize(page.locator('.library-reader [data-mermaid-source] img'));
  await expect.poll(() => readerOffset(heading)).toBeCloseTo(0, 0);
  await expect(entry).toHaveAttribute('aria-current', 'location');
});

test('scrolling away from the linked heading takes precedence over a late diagram', async ({ page }) => {
  const asset = await openWithBundlePaused(page, '/?scenario=mermaid-linked&long&height=530');
  const reader = page.locator('.library-reader');
  const heading = reader.getByRole('heading', { name: 'Target heading' });
  await reader.getByRole('button', { name: 'Jump to target' }).click();
  await expect(heading).toBeInViewport();
  expect(await reader.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await reader.hover({ position: { x: 24, y: 24 } });
  await page.mouse.wheel(0, -5000);
  await expect.poll(() => reader.evaluate(element => element.scrollTop)).toBe(0);
  await asset.continue();
  await imageSize(reader.locator('img'));
  await afterLayout(page);
  expect(await reader.evaluate(element => element.scrollTop)).toBe(0);
  await expect(heading).not.toBeInViewport();
});

test('saving while reading a diagram keeps its place beside a duplicate plain-code example', async ({ page }) => {
  await page.goto('/?scenario=mermaid-versions&height=530');
  const reader = page.locator('.library-reader');
  const diagram = reader.locator('[data-mermaid-source]');
  await imageSize(diagram.locator('img'));
  await expect(reader.locator('pre code')).toHaveText(verticalFlow);
  await diagram.evaluate(element => {
    const reader = element.closest<HTMLElement>('.library-reader')!;
    reader.scrollTop += element.getBoundingClientRect().top - reader.getBoundingClientRect().top + 2;
  });
  await afterLayout(page);
  const before = await readerOffset(diagram);
  expect(Math.abs(before + 2)).toBeLessThanOrEqual(1);
  for (const added of ['An unrelated final paragraph.', 'Text inserted before the diagram.']) {
    await page.evaluate(() => (window as unknown as { saveVersion: () => void }).saveVersion());
    await expect(reader.getByText(added)).toBeAttached();
    // Settled before the next save, which would otherwise take its place from the frame before this one's.
    expect(Math.abs((await settledOffset(diagram)) - before)).toBeLessThanOrEqual(1);
  }
});

test('under the strict window policy, a page image shows from its blob: URL', async ({ page }) => {
  const blocked: string[] = [];
  page.on('console', message => { if (/Content Security Policy/i.test(message.text())) blocked.push(message.text()); });
  await page.goto('/?scenario=images');
  const image = page.locator('.library-reader img[alt="CI trace"]');
  await expect(image).toHaveAttribute('src', /^blob:/);
  expect(await image.evaluate(async element => {
    await (element as HTMLImageElement).decode();
    return (element as HTMLImageElement).naturalWidth;
  })).toBe(2880);
  expect(blocked).toEqual([]);
});

/* The zoomed diagram's box, the room the view leaves it, its own size, and
   whether the view scrolls. */
function zoomedLayout(dialog: Locator) {
  return dialog.locator('img').evaluate(async (element) => {
    const img = element as HTMLImageElement;
    await img.decode();
    const scroller = img.parentElement!;
    const inset = parseFloat(getComputedStyle(scroller).paddingLeft);
    const { width, height } = img.getBoundingClientRect();
    return {
      width, height, natural: [img.naturalWidth, img.naturalHeight],
      room: { width: scroller.clientWidth - 2 * inset, height: scroller.clientHeight - 2 * inset },
      scrolls: scroller.scrollHeight > scroller.clientHeight,
    };
  });
}

for (const opener of ['Zoom diagram', 'a click on the diagram'] as const) {
  test(`${opener} opens the drawn diagram on white, filling the view, and Esc returns focus to Zoom diagram in place`, async ({ page }) => {
    await page.goto('/?scenario=mermaid-sequence');
    const diagram = page.locator(sequenceImage);
    await expect(diagram).toBeVisible();
    const inline = await imageSize(diagram);
    const zoom = page.getByRole('button', { name: 'Zoom diagram' });
    const top = () => page.locator('.library-reader').evaluate(element => element.scrollTop);
    /* The read-only file notice can push the opener below the fold.
       Measure from the place where the user can click it. */
    const target = opener === 'Zoom diagram' ? zoom : diagram;
    await target.scrollIntoViewIfNeeded();
    await afterLayout(page);
    const before = await top();
    await target.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const zoomed = dialog.locator('img');
    await expect(zoomed).toHaveAttribute('src', (await diagram.getAttribute('src'))!);
    expect(await zoomed.evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgb(255, 255, 255)');
    // A vector image scales up until it fills the room in one direction, never below the page's size.
    const fitted = await zoomedLayout(dialog);
    expect(fitted.width).toBeLessThanOrEqual(fitted.room.width);
    expect(fitted.height).toBeLessThanOrEqual(fitted.room.height);
    expect(Math.min(fitted.room.width - fitted.width, fitted.room.height - fitted.height)).toBeLessThanOrEqual(1);
    expect(fitted.width).toBeGreaterThanOrEqual(inline.width - 1);
    expect(fitted.height).toBeGreaterThanOrEqual(inline.height - 1);
    await dialog.getByRole('button', { name: 'Actual size' }).click();
    await expect.poll(async () => {
      const actual = await zoomedLayout(dialog);
      return [Math.round(actual.width), Math.round(actual.height)];
    }).toEqual([inline.nativeWidth, inline.nativeHeight]);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(zoom).toBeFocused();
    expect(Math.abs(await top() - before)).toBeLessThanOrEqual(1);
  });
}

test('a tall diagram opens no smaller than the page shows it, and Esc after a click on it, with Zoom diagram below the view, keeps the reader in place', async ({ page }) => {
  await page.goto('/?scenario=mermaid-versions&height=530');
  const reader = page.locator('.library-reader');
  const image = reader.locator('[data-mermaid-source] img');
  const inline = await imageSize(image);
  await image.evaluate((element) => {
    const container = element.closest<HTMLElement>('.library-reader')!;
    container.scrollTop += element.getBoundingClientRect().top - container.getBoundingClientRect().top;
  });
  await afterLayout(page);
  const zoom = page.getByRole('button', { name: 'Zoom diagram' });
  const view = await reader.evaluate(element => element.getBoundingClientRect().toJSON());
  expect((await zoom.boundingBox())!.y).toBeGreaterThan(view.bottom);
  const before = await reader.evaluate(element => element.scrollTop);
  const box = (await image.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, view.top + 100);
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const fitted = await zoomedLayout(dialog);
  expect(fitted.height).toBeGreaterThan(fitted.room.height);
  expect(fitted.height).toBeGreaterThanOrEqual(inline.height - 1);
  expect(fitted.scrolls).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(zoom).toBeFocused();
  expect(Math.abs(await reader.evaluate(element => element.scrollTop) - before)).toBeLessThanOrEqual(1);
});

test('versions that add text below and above an open diagram zoom keep the view open, and Esc returns focus to Zoom diagram', async ({ page }) => {
  await page.goto('/?scenario=mermaid-versions&height=530');
  const reader = page.locator('.library-reader');
  const image = reader.locator('[data-mermaid-source] img');
  await imageSize(image);
  await page.getByRole('button', { name: 'Zoom diagram' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  for (const added of ['An unrelated final paragraph.', 'Text inserted before the diagram.']) {
    await page.evaluate(() => (window as unknown as { saveVersion: () => void }).saveVersion());
    await expect(reader.getByText(added)).toBeAttached();
  }
  await expect(image).toHaveAttribute('src', /^blob:/);
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('img')).toHaveAttribute('src', (await image.getAttribute('src'))!);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Zoom diagram' })).toBeFocused();
});
