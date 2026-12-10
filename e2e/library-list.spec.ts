import { test, expect, type Locator, type Page } from '@playwright/test';

/* happy-dom has no layout, so whether a long title truncates before its kind
   badge, and the badge stays whole, needs a real browser. */

const LONG = 'Login flake: the cookie parser throws on an empty Set-Cookie header';

/* The title's own width against the text it holds, and the badge's. */
async function titleLine(row: Locator) {
  const badge = row.locator('span', { hasText: /^Finding$|^Plan$/ }).first();
  const title = badge.locator('xpath=preceding-sibling::*[1]');
  const [titleBox, badgeBox, rowBox] = await Promise.all([title.boundingBox(), badge.boundingBox(), row.boundingBox()]);
  const clipped = await title.evaluate(el => {
    const text = (el.querySelector('*:not(:has(*))') ?? el) as HTMLElement;
    return text.scrollWidth > text.clientWidth;
  });
  const badgeWhole = await badge.evaluate(el => el.scrollWidth <= el.clientWidth);
  return { titleBox: titleBox!, badgeBox: badgeBox!, rowBox: rowBox!, clipped, badgeWhole };
}

async function open(page: Page, query = '') {
  await page.goto('/' + query);
  await expect(page.locator('body[data-ready="1"]')).toBeAttached();
}

test('a long title truncates before its kind badge, and the badge stays whole', async ({ page }) => {
  await page.setViewportSize({ width: 620, height: 720 });
  await open(page);
  const row = page.locator('[data-page-id]', { hasText: LONG });
  const line = await titleLine(row);
  expect(line.clipped, 'the long title is cut with an ellipsis').toBe(true);
  expect(line.badgeWhole, 'the badge shows its whole word').toBe(true);
  expect(line.badgeBox.x).toBeGreaterThanOrEqual(line.titleBox.x + line.titleBox.width);
  expect(line.badgeBox.x + line.badgeBox.width).toBeLessThanOrEqual(line.rowBox.x + line.rowBox.width);
});

test('a short title keeps its whole text with the badge right after it', async ({ page }) => {
  await open(page);
  const row = page.locator('[data-page-id]', { hasText: 'Retry the sync job on network errors' });
  const line = await titleLine(row);
  expect(line.clipped).toBe(false);
  expect(line.badgeBox.x - (line.titleBox.x + line.titleBox.width)).toBeLessThanOrEqual(12);
});

test('a Trash row shows the same badge after its title', async ({ page }) => {
  await open(page, '?trash=1');
  const row = page.getByRole('tabpanel').locator('[data-page-id]', { hasText: 'Old plan for the sync retry' });
  await expect(row.getByText('Plan', { exact: true })).toBeVisible();
  await expect(row.getByText('Add retry to the sync job', { exact: true })).toBeVisible();
});

test('a read row\'s dimmer title lines up with an unread row\'s title, in the dark theme', async ({ page }) => {
  await open(page, '?theme=dark');
  const unread = page.locator('[data-page-id]', { hasText: 'Sync retries: two things to fix before review' })
    .getByText('Sync retries: two things to fix before review', { exact: true });
  const read = page.locator('[data-page-id]', { hasText: 'Retry the sync job on network errors' })
    .getByText('Retry the sync job on network errors', { exact: true });
  const [unreadBox, readBox] = await Promise.all([unread.boundingBox(), read.boundingBox()]);
  expect(readBox!.x).toBe(unreadBox!.x);
  await expect(read).toHaveCSS('color', 'rgb(199, 210, 229)');
  await expect(unread).toHaveCSS('color', 'rgb(242, 246, 255)');
});

test('the paste dialog\'s Text box opens 90 px tall and grows when its corner is dragged', async ({ page }) => {
  await open(page, '?theme=dark');
  await page.getByRole('button', { name: /Add to the Library/ }).click();
  await page.getByRole('menuitem', { name: /Paste text or a thread/ }).click();
  const box = page.getByRole('dialog').getByLabel('Text', { exact: true });
  await expect(box).toBeVisible();
  const before = (await box.boundingBox())!;
  expect(before.height).toBe(90);
  await page.mouse.move(before.x + before.width - 3, before.y + before.height - 3);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width - 3, before.y + before.height + 80, { steps: 5 });
  await page.mouse.up();
  expect((await box.boundingBox())!.height).toBeGreaterThan(before.height + 40);
});

test('a stale list shows the ST-Lists bar with its load time over rows faded to 55%', async ({ page }) => {
  await open(page, '?theme=dark&stale=1');
  const bar = page.getByRole('status').filter({ hasText: /^Reconnecting… pages as of \d{1,2}:\d{2}/ });
  await expect(bar).toBeVisible();
  const look = await bar.evaluate(el => {
    const style = getComputedStyle(el);
    const dot = el.firstElementChild!.getBoundingClientRect();
    return {
      padding: style.padding, radius: style.borderRadius, size: style.fontSize, color: style.color,
      fill: style.backgroundColor, dot: [dot.width, dot.height], gap: style.columnGap,
    };
  });
  expect(look).toMatchObject({ padding: '5px 8px', radius: '7px', size: '11.5px', color: 'rgb(138, 151, 174)', dot: [7, 7], gap: '6px' });
  expect(look.fill, 'a 5% fill of the dark ink, #F2F6FF').toMatch(/0\.05\)$/);
  const row = page.locator('[data-page-id]').first();
  const faded = await row.evaluate(el => {
    for (let node: Element | null = el; node; node = node.parentElement) {
      if (getComputedStyle(node).opacity !== '1') return getComputedStyle(node).opacity;
    }
    return '1';
  });
  expect(faded).toBe('0.55');
});

test('a list that fails to load says it could not load the Library', async ({ page }) => {
  await open(page, '?theme=dark&failed=1');
  await expect(page.getByRole('alert').first()).toHaveText(/Couldn’t load the Library\./);
  await expect(page.getByText(/Reconnecting/)).toHaveCount(0);
});

test('a folder page names its file on the gray line, cut at its end on one line, and its date in the time column', async ({ page }) => {
  await open(page, '?theme=dark&folder=1');
  await page.getByRole('tab', { name: /^Sources/ }).click();
  const row = (title: string) => page.getByRole('tabpanel').locator('[data-page-id]', { hasText: title });
  const flake = row('Login flake: the cookie parser throws');
  await expect(flake.getByText('reports/2026-12-04-login-flake.md', { exact: true })).toBeVisible();
  await expect(flake.locator('time')).toHaveText('Dec 4');
  await expect(row('Session store').getByText('design/Session store.md', { exact: true })).toBeVisible();
  const long = row('Note 9').getByText(/^archive\/2025\/q4\/old\/drafts\//);
  const line = await long.evaluate(el => ({
    clipped: el.scrollWidth > el.clientWidth, ellipsis: getComputedStyle(el).textOverflow, height: el.getBoundingClientRect().height,
    lineHeight: parseFloat(getComputedStyle(el).lineHeight),
  }));
  expect(line).toMatchObject({ clipped: true, ellipsis: 'ellipsis' });
  expect(line.height, 'the path keeps one line').toBe(line.lineHeight);
  const [shortRow, longRow] = await Promise.all([flake.boundingBox(), row('Note 9').boundingBox()]);
  expect(longRow!.height).toBe(shortRow!.height);
  await page.getByRole('tab', { name: /^Project notes/ }).click();
  await expect(row('README').getByText('README.md', { exact: true })).toBeVisible();
  await expect(row('README').locator('time')).toHaveText('Dec 3');
  await expect(row('Log').locator('time')).toHaveText('today');
});

/* The page id of the row that holds focus. */
const focusedRow = (page: Page) => page.evaluate(() => document.activeElement?.closest<HTMLElement>('[data-page-id]')?.dataset.pageId ?? null);

for (const [index, where] of [[5, 'in view'], [95, 'scrolled away']] as const) {
  test(`a row ${where} keeps keyboard focus when the list grows from 100 to 101 rows and starts drawing only the rows in view`, async ({ page }) => {
    await open(page, '?n=100');
    await expect(page.getByRole('tab', { name: 'All 100' })).toBeVisible();
    const rows = page.locator('[role="tabpanel"] [data-page-id]');
    await expect(rows).toHaveCount(100);
    const row = rows.nth(index);
    const id = await row.getAttribute('data-page-id');
    await row.locator('[data-item-activator]').focus();
    if (where === 'scrolled away') {
      await page.mouse.move(640, 400);
      await page.mouse.wheel(0, -100_000);
      await expect(rows.first()).toBeInViewport();
      await expect(row).not.toBeInViewport();
    }
    expect(await focusedRow(page)).toBe(id);
    await page.evaluate(() => (window as unknown as { listOneMorePage: () => void }).listOneMorePage());
    await expect(page.getByRole('tab', { name: 'All 101' })).toBeVisible();
    expect(await rows.count(), 'the list draws only the rows in view').toBeLessThan(60);
    expect(await focusedRow(page)).toBe(id);
  });
}

/* The time from a click on a tab to the first frame that shows its rows. */
async function switchTab(page: Page, name: RegExp) {
  return page.evaluate(async pattern => {
    const label = new RegExp(pattern);
    const tab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(el => label.test(el.textContent ?? ''))!;
    const start = performance.now();
    tab.click();
    for (;;) {
      await new Promise(requestAnimationFrame);
      if (tab.getAttribute('aria-selected') === 'true' && document.querySelector('[role="tabpanel"] [data-page-id]')) break;
    }
    await new Promise(requestAnimationFrame);
    return performance.now() - start;
  }, name.source);
}

/* With every file from the folder missing, as when the folder moves away,
   one line counts them in place of a line and two buttons per page. */
for (const missing of [false, true]) {
  const which = missing ? ' whose folder files are all missing' : '';
  test(`opens 10,000 pages${which} and switches to each tab in under 2 seconds, drawing only the rows in view`, async ({ page }) => {
    test.setTimeout(60_000);
    await open(page, '?n=10000' + (missing ? '&missing=1' : ''));
    await page.waitForFunction(() => performance.getEntriesByName('library-opened').length > 0);
    const opened = await page.evaluate(() => performance.getEntriesByName('library-opened')[0].duration);
    await expect(page.getByRole('tab', { name: 'All 10,000' })).toBeVisible();
    if (missing) {
      await expect(page.getByText('9,400 pages’ files are missing on disk.')).toBeVisible();
      await expect(page.getByRole('button', { name: /^Restore file/ })).toHaveCount(0);
    }
    const timings: [string, number][] = [['open', opened]];
    for (const name of [/^Findings 200$/, /^Plans 200$/, /^Answers 200$/, /^Project notes 4$/, /^Sources 9,396$/, /^Trash 500$/, /^All 10,000$/]) {
      timings.push([name.source.slice(1, -1), await switchTab(page, name)]);
      const drawn = await page.locator('[role="tabpanel"] [data-page-id]').count();
      expect(drawn, `${name.source} draws only the rows in view`).toBeLessThan(60);
    }
    test.info().annotations.push({
      type: 'timing',
      description: `Library at 10,000 pages${which} (ms): ` + timings.map(([step, ms]) => `${step} ${ms.toFixed(0)}`).join(', '),
    });
    for (const [step, ms] of timings) expect(ms, step).toBeLessThan(2000);
  });
}
