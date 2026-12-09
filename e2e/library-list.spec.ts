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
  await expect(row.getByText('#14 Add retry to the sync job', { exact: true })).toBeVisible();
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
