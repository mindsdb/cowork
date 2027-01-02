import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { axeViolations } from './helpers/axe';
import { buttonRow } from './helpers/button-row';
import { ENTER_HINTS, USER_AGENTS, type Platform } from './helpers/user-agents';
import { workItemUuid } from '../src/renderer/cowork/factory/inbox/inboxFixtures';
import { LIBRARY_KIND_ICONS } from '../src/renderer/cowork/factory/parts/kindIcons';
import { WORK_KINDS } from '../src/shared/factory-contract';
import { SUPPORTED_LOCALES } from '../src/shared/i18n/locales';
import { QUEUE_ITEMS } from './factory-parts/queueFixture';

/* Factory's shared parts at the boards' sizes, and the pane bar's search
   field, left edge and breadcrumb. happy-dom has no layout, so the sizes and
   the 22px edge need a real browser. Set FACTORY_PARTS_SHOTS=<dir> to also
   save a screenshot of the parts and of each bar. */

const EDGE = 22;

const box = async (locator: Locator) => (await locator.boundingBox())!;
/* Where a glyph's ink starts: its first path's box, without the stroke. */
const inkLeft = (svg: Locator) => svg.locator('path').first().evaluate(path => path.getBoundingClientRect().left);
const style = (locator: Locator, property: string) =>
  locator.evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property);

/* A computed color's channels from 0 to 255 and its alpha, from rgb(),
   rgba() or the color(srgb …) a color-mix() computes to. */
function channels(color: string): [number, number, number, number] {
  const srgb = /^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)$/.exec(color);
  if (srgb) {
    const [red, green, blue] = srgb.slice(1, 4).map(part => Math.round(Number(part) * 255));
    return [red, green, blue, Number(srgb[4] ?? 1)];
  }
  const rgb = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(color);
  if (!rgb) throw new Error(`unread color ${color}`);
  return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), Number(rgb[4] ?? 1)];
}

/* The suite runs against a built preview. A build loads tailwind.css in a chunk the
   pages share, ahead of the app's CSS on every page, and serves only the pages it
   names, so the CSS-order checks and Code's terminal open the dev server's pages. */
const DEV_URL = 'http://127.0.0.1:5379';

async function open(page: Page, query = '', base = '') {
  await page.goto(base + '/' + query);
  await expect(page.locator('body[data-ready]')).toBeAttached();
}

async function shot(page: Page, name: string, locator: Locator) {
  const dir = process.env.FACTORY_PARTS_SHOTS;
  if (dir) await locator.screenshot({ path: `${dir}/${name}.png` });
}

test('the parts have no accessibility violations', async ({ page }) => {
  await open(page);
  await shot(page, 'parts', page.locator('#root'));
  expect(await axeViolations(page, '#root')).toEqual([]);
});

test('a view pill is 26px, its row 46px, and the first pill sits on the 22px edge', async ({ page }) => {
  await open(page);
  const row = page.locator('.factory-pills-row').first();
  const pills = row.getByRole('tab');
  await expect(pills).toHaveCount(3);
  for (const pill of await pills.all()) expect((await box(pill)).height).toBe(26);
  expect((await box(row)).height).toBe(46);
  expect((await box(pills.first())).x - (await box(row)).x).toBe(EDGE);
  await expect(pills.first()).toHaveAttribute('aria-selected', 'true');
  expect(await style(pills.first(), 'background-color')).not.toBe(await style(pills.nth(1), 'background-color'));
});

test('every chip is 22px tall', async ({ page }) => {
  await open(page);
  const chips = page.locator('.factory-chip');
  expect(await chips.count()).toBeGreaterThan(30);
  for (const chip of await chips.all()) expect((await box(chip)).height).toBe(22);
});

test('every kind chip draws its icon in the muted ink, with no dot and no fill', async ({ page }) => {
  await open(page);
  const kinds = page.getByTestId('kinds').locator('.factory-chip');
  const count = WORK_KINDS.length + Object.keys(LIBRARY_KIND_ICONS).length;
  await expect(kinds).toHaveCount(count);
  await expect(kinds.locator('svg')).toHaveCount(count);
  for (const color of await kinds.locator('svg').evaluateAll(icons => icons.map(icon => getComputedStyle(icon).color))) {
    expect(color).toBe('rgb(138, 151, 174)');
  }
  const feature = kinds.first();
  expect(await style(feature, 'background-color')).toBe('rgba(0, 0, 0, 0)');
  await expect(kinds.locator('.factory-chip__dot')).toHaveCount(0);
});

test('Codex’s Ultra fills the meter in cyan with a plain border, apart from the tinted Ultracode chip', async ({ page }) => {
  await open(page);
  const ultra = page.getByTestId('effort').locator('.factory-chip').last();
  const ultracode = page.getByTestId('chips').getByText('Ultracode');
  const high = page.getByTestId('effort').locator('.factory-chip').nth(2);
  expect(await style(ultra, 'background-color')).toBe('rgba(0, 0, 0, 0)');
  expect(await style(ultra, 'border-color')).toBe(await style(high, 'border-color'));
  expect(await style(ultracode, 'background-color')).not.toBe('rgba(0, 0, 0, 0)');
  expect(await style(ultracode, 'border-color')).not.toBe(await style(high, 'border-color'));
  expect(await style(ultracode, 'color')).toBe('rgb(103, 232, 249)');
  await expect(ultra.locator('.factory-meter__step--filled')).toHaveCount(5);
  await expect(high.locator('.factory-meter__step--filled')).toHaveCount(3);
  const step = ultra.locator('.factory-meter__step').first();
  expect(await box(step)).toMatchObject({ width: 3, height: 9 });
  expect(await style(step, 'background-color')).toBe('rgb(90, 203, 218)');
});

/* The four board colors are Normal Dark's alone: a custom look's accent and
   surfaces reach the parts in Dark as they do in Light. */
test('a custom look in Dark gives the Ultracode text, the Ultra meter and the group bar its own accent', async ({ page }) => {
  await open(page, '?skin=custom&accent=%2322c55e');
  const ultracode = page.getByTestId('chips').getByText('Ultracode');
  const ultra = page.getByTestId('effort').locator('.factory-chip').last();
  expect(await style(ultracode, 'color')).not.toBe('rgb(103, 232, 249)');
  expect(await style(ultra, 'color')).toBe(await style(ultracode, 'color'));
  expect(await style(ultra.locator('.factory-meter__step--filled').first(), 'background-color')).toBe('rgb(34, 197, 94)');
  expect(await style(page.locator('.factory-group-bar').first(), 'background-color')).not.toBe('rgb(15, 28, 44)');
});

test('a dot is 7px, and Stopped is a hollow ring where Idle is filled', async ({ page }) => {
  await open(page);
  const dots = page.getByTestId('dots');
  const idle = dots.locator('.factory-dot[data-state="idle"]');
  const stopped = dots.locator('.factory-dot[data-state="stopped"]');
  for (const dot of await dots.locator('.factory-dot').all()) expect(await box(dot)).toMatchObject({ width: 7, height: 7 });
  expect(await style(idle, 'background-color')).toBe('rgb(90, 106, 138)');
  expect(await style(idle, 'border-top-width')).toBe('0px');
  expect(await style(stopped, 'background-color')).toBe('rgba(0, 0, 0, 0)');
  /* Chromium snaps the 1.5px border to whole pixels, as it does the board's. */
  expect(parseFloat(await style(stopped, 'border-top-width'))).toBeGreaterThanOrEqual(1);
  expect(await style(stopped, 'border-top-color')).toBe('rgb(90, 106, 138)');
});

test('a time is an icon and its value, and Due today turns amber', async ({ page }) => {
  await open(page);
  const times = page.getByTestId('times').locator('.factory-time');
  await expect(times).toHaveCount(8);
  await expect(times.nth(6)).toContainText('9:52 AM');
  /* Failed keeps the muted ink of every time: the row's red dot says Failed. */
  const failed = times.last();
  await expect(failed).toContainText('8:14 AM');
  expect(await style(failed.locator('svg'), 'color')).toBe(await style(times.first().locator('svg'), 'color'));
  const row = page.getByTestId('failed').locator('.factory-row');
  expect(await style(row.locator('.factory-dot'), 'background-color')).toBe('rgb(248, 113, 113)');
  expect(await style(row.locator('.factory-time svg'), 'color')).toBe(await style(times.first().locator('svg'), 'color'));
  const due = page.locator('.factory-time--due-today');
  expect(await style(due, 'color')).not.toBe(await style(times.first(), 'color'));
  expect(await style(due.locator('svg'), 'color')).toBe('rgb(251, 191, 36)');
});

test('a group bar is 36px with its caret on the 22px edge, and its rows are 40px with the dot on the edge', async ({ page }) => {
  await open(page);
  const list = page.getByTestId('list');
  const bar = list.locator('.factory-group-bar').first();
  const left = (await box(bar)).x;
  expect((await box(bar)).height).toBe(36);
  expect(Math.abs(await inkLeft(bar.locator('svg')) - left - EDGE)).toBeLessThanOrEqual(0.5);
  /* A bar that shows every row reads its total alone; one a filter cuts
     reads "1 / 3", which a screen reader hears as words. */
  await expect(bar).toHaveAccessibleName(/^Needs you\s*2$/);
  await expect(bar.locator('.factory-group-bar__count')).toHaveText('2');
  const row = list.locator('.factory-row').first();
  expect((await box(row)).height).toBe(40);
  expect((await box(row.locator('.factory-dot'))).x - (await box(row)).x).toBe(EDGE);
  expect((await box(row.locator('.factory-row__time'))).width).toBe(112);
  await expect(row.locator('.factory-row__chips > *')).toHaveCount(4);
  /* One line between the groups, open or folded: a folded group's own bottom
     line is the line, so the next bar draws no top line on it. */
  const working = list.locator('.factory-group-bar').nth(1);
  await expect(working).toHaveAccessibleName(/^Working\s*1 of 3 shown$/);
  await expect(working.locator('.factory-group-bar__count')).toHaveText('1 / 3');
  expect(await style(working, 'border-top-width')).toBe('1px');
  await bar.click();
  await expect(bar).toHaveAttribute('aria-expanded', 'false');
  await expect(list.locator('#rows-needs-you')).toBeHidden();
  expect(await style(bar, 'border-bottom-width')).toBe('1px');
  expect(await style(working, 'border-top-width')).toBe('0px');
});

test('a row in a 590px pane keeps its chips and time in the row, and ends the name in an ellipsis', async ({ page }) => {
  await open(page);
  const row = page.getByTestId('narrow').locator('.factory-row');
  const name = row.locator('.factory-row__name');
  const rowBox = await box(row);
  const time = await box(row.locator('.factory-row__time'));
  expect(rowBox.width).toBe(590);
  expect(time.x + time.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
  expect((await box(row.locator('.factory-row__context'))).width).toBe(0);
  expect(await name.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
  expect(await style(name, 'text-overflow')).toBe('ellipsis');
  await shot(page, 'row-590', row);
});

test('an Anton row shows no effort or access chip', async ({ page }) => {
  await open(page);
  const anton = page.locator('.factory-row', { hasText: 'Ask about retry limits' });
  await expect(anton.locator('.factory-chip')).toHaveCount(1);
  await expect(anton.locator('.factory-chip')).toHaveText('Anton · Sonnet 5.5');
});

test('the bar puts Back on the 22px edge, then Forward, and the breadcrumb 12px after Forward, with no search field', async ({ page }) => {
  await open(page, '?view=bar&width=590');
  const bar = page.locator('.factory-workspace__bar');
  await shot(page, 'bar-590', bar);
  const back = page.getByRole('button', { name: 'Back' });
  const forward = page.getByRole('button', { name: 'Forward' });
  expect(Math.abs(await inkLeft(back.locator('svg')) - (await box(bar)).x - EDGE)).toBeLessThanOrEqual(0.5);
  await expect(bar.getByRole('button', { name: /^Search/ })).toHaveCount(0);
  /* The breadcrumb starts with the work item's icon, 12px after Forward,
     and the work item's link follows the icon 6px on. */
  const crumb = page.getByRole('navigation', { name: 'Where you are' });
  const icon = await box(crumb.locator('svg.factory-workspace__crumb-icon').first());
  const link = crumb.getByRole('button', { name: /Fix the flaky login test/ });
  expect(icon.x - ((await box(forward)).x + (await box(forward)).width)).toBeCloseTo(12, 0);
  expect((await box(link)).x - (icon.x + icon.width)).toBeCloseTo(6, 0);
});

test('the Inbox’s breadcrumb draws its 14px glyph, its name and a 26px "Inbox options" button, as InboxA3-Linear-v4 draws them', async ({ page }) => {
  await open(page, '?view=bar&width=590&route=inbox');
  const bar = page.locator('.factory-workspace__bar');
  await shot(page, 'bar-inbox', bar);
  const crumb = page.getByRole('navigation', { name: 'Where you are' });
  const glyph = crumb.locator('.factory-workspace__crumb-icon');
  expect(await box(glyph)).toMatchObject({ width: 14, height: 14 });
  expect(await style(glyph, 'color')).toBe('rgb(138, 151, 174)');
  const name = crumb.locator('.factory-workspace__crumb-here');
  await expect(name).toHaveText('Inbox');
  expect(await style(name, 'font-weight')).toBe('500');
  expect(await style(name, 'font-size')).toBe('12.5px');
  expect(await style(name, 'color')).toBe('rgb(242, 246, 255)');
  const more = crumb.getByRole('button', { name: 'Inbox options' });
  expect(await box(more)).toMatchObject({ width: 26, height: 26 });
  expect(await box(more.locator('svg'))).toMatchObject({ width: 16, height: 16 });
  expect(await style(more, 'color')).toBe('rgb(138, 151, 174)');
  /* 12px from Forward to the glyph, then v4's 6px to the name and 4px to the button. */
  const forward = page.getByRole('button', { name: 'Forward' });
  expect((await box(glyph)).x - ((await box(forward)).x + (await box(forward)).width)).toBeCloseTo(12, 0);
  expect((await box(name)).x - ((await box(glyph)).x + 14)).toBeCloseTo(6, 0);
  expect((await box(more)).x - ((await box(name)).x + (await box(name)).width)).toBeCloseTo(4, 0);
  await more.click();
  const menu = page.getByRole('menu', { name: 'Inbox options' });
  await expect(menu.getByRole('menuitem')).toHaveText([/^New work item/]);
  await shot(page, 'bar-inbox-menu', page.locator('body'));
  expect(await axeViolations(page, '.factory-workspace__crumb', '[role="menu"]')).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();
});

test('a wide bar shows the work item’s name whole', async ({ page }) => {
  await open(page, '?view=bar&width=590');
  const link = page.getByRole('navigation', { name: 'Where you are' }).getByRole('button', { name: /Fix the flaky login test/ });
  expect(await link.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test('the bar that holds the mode switch keeps its end in view down to a 300px pane', async ({ page }) => {
  const bar = page.locator('.factory-workspace__bar');
  const end = page.locator('.factory-workspace__bar-end');
  for (const width of [451, 300]) {
    await open(page, `?view=bar&width=${width}&switch=1`);
    expect((await box(end)).x + (await box(end)).width).toBeLessThanOrEqual((await box(bar)).x + (await box(bar)).width - 8);
    expect((await box(end)).y, 'the switch stays under the tab strip').toBeGreaterThanOrEqual((await box(bar)).y);
  }
});

test('two work-item tabs share one navigation bar', async ({ page }) => {
  await open(page, '?view=bar&width=1180&secondItem=1');
  await shot(page, 'bar-two-items', page.getByTestId('workspace'));
  await expect(page.getByRole('navigation', { name: 'Where you are' })).toHaveCount(1);
  await expect(page.getByTestId('workspace').getByRole('tab')).toHaveCount(3);
  await expect(page.getByTestId('workspace').getByRole('button', { name: /^Search/ })).toHaveCount(0);
});

/* The side bar's rows: in a 300px side bar, every row is two lines, whatever its
   title, step or wait line, and its time stays inside the row. */
test.describe('the side bar rows', () => {
  const rows = (page: Page) => page.locator('[data-factory-inbox-sidebar] [data-work-item-id] > button');
  const row = (page: Page, id: string) => page.locator(`[data-factory-inbox-sidebar] [data-work-item-id="${id}"] > button`);

  test('every row is two lines, its text cut with … before the time leaves it', async ({ page }) => {
    await open(page, '?view=sidebar');
    await shot(page, 'sidebar', page.getByTestId('sidebar'));
    const all = await rows(page).all();
    expect(all).toHaveLength(7);
    const height = (await box(all[0])).height;
    for (const each of all) {
      expect((await box(each)).height).toBe(height);
      /* The title and the second line, one line each: a second wrapped line would make either about 38px. */
      const title = each.locator('.factory-sidebar__item-title');
      const second = each.locator('.factory-sidebar__item-line');
      expect((await box(title)).height).toBeLessThanOrEqual(20);
      expect((await box(second)).height).toBeLessThanOrEqual(20);
      const time = each.locator('.factory-time');
      expect((await box(time)).x + (await box(time)).width).toBeLessThanOrEqual((await box(each)).x + (await box(each)).width);
    }
    expect(height).toBe(49);
    /* The longest wait line is cut with …, and its tooltip holds it whole. */
    const wait = row(page, workItemUuid(3)).locator('[data-wait-line]');
    expect(await wait.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
    expect(await style(wait, 'text-overflow')).toBe('ellipsis');
    await expect(wait).toHaveAttribute('title', /^Run pnpm test --filter login .* in packages\/web-client\?$/);
  });

  test('a Needs you row shows what it waits for, and its bar names the agent and step', async ({ page }) => {
    await open(page, '?view=sidebar');
    const signOff = row(page, workItemUuid(1));
    await expect(signOff.locator('[data-wait-line]')).toHaveText('Start Build?');
    await expect(signOff.getByText('Plan · Sign-off')).toHaveCount(0);
    await expect(signOff.locator('.factory-progress-bar')).toHaveAttribute('title', 'Plan · Sign-off');
    const running = row(page, workItemUuid(5));
    await expect(running.locator('[data-wait-line]')).toHaveCount(0);
    await expect(running.locator('.factory-progress-label')).toHaveText('Build · Code');
  });

  test('the side bar rows have no accessibility violations', async ({ page }) => {
    await open(page, '?view=sidebar');
    expect(await axeViolations(page, '[data-testid="sidebar"]')).toEqual([]);
  });
});

/* A hosted tab's queue of input_not_clear items (queue.tsx), in the
   narrowest pane that shows the list and in the coordinator's panel's
   column: each item's line under its words, its buttons, and the line that
   says what keeps Send now off. */
test.describe('the send queue', () => {
  const SEND_NOW_LINE = 'Cowork can’t tell what a key left in Build’s input. If the input is empty, Send now types this. '
    + 'If not, use Copy as Markdown.';
  const HELD_LINE = 'Cowork can’t follow what’s in Build’s input. This types once Cowork can follow it again, as after you send '
    + 'a message in Build’s tab. Or use Copy as Markdown.';
  const INPUT_LINE = 'Build’s input holds a menu, a command or a paste. This types once it clears, or Copy as Markdown.';
  /* Each item's line, and whether its Send now is on. */
  const LINES = [
    [QUEUE_ITEMS.sendNow, SEND_NOW_LINE, true],
    [QUEUE_ITEMS.boxText, SEND_NOW_LINE, false],
    [QUEUE_ITEMS.recentKey, SEND_NOW_LINE, false],
    [QUEUE_ITEMS.writerBusy, SEND_NOW_LINE, false],
    [QUEUE_ITEMS.held, HELD_LINE, false],
    [QUEUE_ITEMS.dialogCause, HELD_LINE, false],
    [QUEUE_ITEMS.screenMenu, INPUT_LINE, false],
  ] as const;
  /* Each item whose Send now stays off with a line of its own, and that line. */
  const OFF_LINES = [
    [QUEUE_ITEMS.boxText, 'Send now stays off while Build’s input shows text.'],
    [QUEUE_ITEMS.recentKey, 'Send now stays off for 5 seconds after a key in Build’s tab.'],
    [QUEUE_ITEMS.writerBusy, 'Send now stays off until Build is idle.'],
    [QUEUE_ITEMS.dialogCause, 'Send now stays off until Cowork can follow Build’s input again.'],
  ] as const;
  const PANES = ['narrow', 'wide'] as const;
  const pane = (page: Page, name: (typeof PANES)[number]) => page.getByTestId(`send-queue-${name}`);
  const item = (page: Page, name: (typeof PANES)[number], id: string) => pane(page, name).locator(`li[data-queued-id="${id}"]`);

  async function openQueue(page: Page) {
    await open(page, '?view=send-queue');
    await expect(page.locator('li[data-queued-id]')).toHaveCount(2 * LINES.length);
  }
  /* Each of an item's buttons' tops, from the item's own top. */
  async function buttonTops(row: Locator) {
    const top = (await box(row)).y;
    return Promise.all((await row.getByRole('button').all()).map(async button => (await box(button)).y - top));
  }
  /* The boxes a line's words take, one for each line they wrap to: where
     the words sit, which padding, an indent or an alignment moves away from
     the edges of the element's own box. */
  const textRects = (line: Locator) => line.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return [...range.getClientRects()].map(({ top, left }) => ({ top, left }));
  });
  /* Where a line's words start: the least left edge of their boxes. */
  const textLeft = async (line: Locator) => Math.min(...(await textRects(line)).map(rect => rect.left));

  test('the send queue has no accessibility violations', async ({ page }) => {
    await openQueue(page);
    await shot(page, 'send-queue', page.getByTestId('send-queue'));
    expect(await axeViolations(page, '[data-testid="send-queue"]')).toEqual([]);
  });

  test('each item reads the line of its hold, and Send now is on only where nothing keeps it off', async ({ page }) => {
    await openQueue(page);
    for (const name of PANES) {
      for (const [id, line, on] of LINES) {
        const row = item(page, name, id);
        await expect.soft(row.locator('p.factory-send-queue__line'), `${name} ${id}`).toHaveText(line);
        expect.soft(await row.getByRole('button', { name: 'Send now' }).isEnabled(), `${name} ${id}`).toBe(on);
      }
    }
  });

  test('in the 256px pane every item stays inside the pane, every line and button inside its item, and a long off line wraps', async ({ page }) => {
    await openQueue(page);
    const narrow = await box(pane(page, 'narrow'));
    expect(narrow.width).toBe(256);
    expect(await pane(page, 'narrow').locator('section').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    for (const [id] of LINES) {
      const row = item(page, 'narrow', id);
      const bounds = await box(row);
      expect.soft(bounds.x, id).toBeGreaterThanOrEqual(narrow.x);
      expect.soft(bounds.x + bounds.width, id).toBeLessThanOrEqual(narrow.x + narrow.width);
      expect.soft(await row.evaluate(element => element.scrollWidth <= element.clientWidth), id).toBe(true);
      /* The words, the line, any off line, Send now and the ⋯ button; an
         empty notice line draws nothing. */
      const parts = row.locator('p, button').filter({ visible: true });
      expect(await parts.count()).toBeGreaterThanOrEqual(4);
      for (const part of await parts.all()) {
        const { x, width } = await box(part);
        expect.soft(x, id).toBeGreaterThanOrEqual(bounds.x);
        expect.soft(x + width, id).toBeLessThanOrEqual(bounds.x + bounds.width);
      }
    }
    /* An off line wider than its item takes a second line within it. */
    for (const id of [QUEUE_ITEMS.recentKey, QUEUE_ITEMS.dialogCause]) {
      const off = item(page, 'narrow', id).locator('.factory-send-queue__off');
      const lines = new Set((await textRects(off)).map(rect => Math.round(rect.top))).size;
      expect.soft(lines, id).toBeGreaterThanOrEqual(2);
      expect.soft(await off.evaluate(element => element.scrollWidth <= element.clientWidth), id).toBe(true);
    }
  });

  /* An off line takes a row of its own right under the item's reason line,
     with no gap between them, and its words start where the reason line's
     words start. The item's buttons come after it, on one line at the
     item's right edge: under the lines in the narrow pane, and beside them
     in the wide one. */
  test('an off line sits under its item’s reason line, and the buttons keep one line after them', async ({ page }) => {
    await openQueue(page);
    for (const name of PANES) {
      await expect(pane(page, name).locator('.factory-send-queue__off')).toHaveCount(OFF_LINES.length);
      for (const [id] of OFF_LINES) {
        const row = item(page, name, id);
        const reason = row.locator('p.factory-send-queue__line');
        const offLine = row.locator('.factory-send-queue__off');
        const line = await box(reason);
        expect.soft((await box(offLine)).y, `${name} ${id}`).toBeCloseTo(line.y + line.height, 0);
        expect.soft(await textLeft(offLine), `${name} ${id}`).toBeCloseTo(await textLeft(reason), 0);
        const off = await box(offLine);
        const tops = await buttonTops(row);
        expect.soft(tops, `${name} ${id}`).toHaveLength(2);
        expect.soft(new Set(tops).size, `${name} ${id}`).toBe(1);
        const more = await box(row.getByRole('button', { name: 'More for this message' }));
        expect.soft(more.x + more.width, `${name} ${id}`).toBeCloseTo((await box(row)).x + (await box(row)).width, 0);
        if (name === 'narrow') expect.soft(more.y, id).toBeGreaterThanOrEqual(off.y + off.height);
        else expect.soft(more.x, id).toBeGreaterThanOrEqual(off.x + off.width);
      }
    }
  });

  /* Edit opens from the menu, which closes with the buttons as the editor
     takes their place: focus goes to the editor's box, not to the page, and
     back to the ⋯ button on Cancel. */
  test('the ⋯ menu holds the rest of the actions, and Edit hands focus to its box and back', async ({ page }) => {
    await openQueue(page);
    const row = item(page, 'narrow', QUEUE_ITEMS.held);
    const more = row.getByRole('button', { name: 'More for this message' });
    await more.click();
    const menu = page.getByRole('menu', { name: 'More for this message' });
    await expect(menu.getByRole('menuitem')).toHaveText(['Copy as Markdown', 'Edit', 'Remove']);
    await shot(page, 'send-queue-menu', page.getByTestId('send-queue'));
    expect(await axeViolations(page, '[role="menu"]')).toEqual([]);
    await menu.getByRole('menuitem', { name: 'Edit' }).click();
    await expect(menu).toHaveCount(0);
    await expect(row.getByRole('textbox')).toBeFocused();
    await row.getByRole('button', { name: 'Cancel' }).click();
    await expect(more).toBeFocused();
    await page.keyboard.press('Enter');
    // The menu takes focus a moment after it opens, and an arrow pressed before that moves nothing.
    await expect(menu.getByRole('menuitem', { name: 'Copy as Markdown' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(row.getByRole('textbox')).toBeFocused();
  });

  test('a Send now that an off line holds off names that line as its description', async ({ page }) => {
    await openQueue(page);
    for (const name of PANES) {
      for (const [id, line] of OFF_LINES) {
        const row = item(page, name, id);
        const off = row.locator('.factory-send-queue__off');
        await expect(off).toHaveText(line);
        const sendNow = row.getByRole('button', { name: 'Send now' });
        await expect(sendNow).toBeDisabled();
        await expect(sendNow).toHaveAttribute('aria-describedby', (await off.getAttribute('id'))!);
        await expect(sendNow).toHaveAccessibleDescription(line);
      }
      /* Send now that is on, or off for the reason the item's own line
         gives, has no off line to name. */
      for (const id of [QUEUE_ITEMS.sendNow, QUEUE_ITEMS.held, QUEUE_ITEMS.screenMenu]) {
        await expect(item(page, name, id).locator('.factory-send-queue__off')).toHaveCount(0);
        await expect(item(page, name, id).getByRole('button', { name: 'Send now' })).not.toHaveAttribute('aria-describedby');
      }
    }
  });
});

/* A Claude Code agent's own plan and question on the hosted agent's visual
   fixture (agent.html), at 850px tall, about what a 1440 by 900 screen leaves
   the window: the plan box is the card's only scroller, the frame around it
   draws the focus ring its fade would clip, on the agent's page the plan
   waits as one row whose Details holds the plan, and a question's Your
   answer is the plan input's box. */
test.describe("a Claude Code agent's own plan and question", () => {
  const LONG_PLAN = '6 · Coordinator panel: a long plan';

  async function openAgent(page: Page, query: string) {
    await page.setViewportSize({ width: 1440, height: 850 });
    await page.goto('/agent.html' + query);
  }

  async function planCard(page: Page, frame: string) {
    await openAgent(page, '?case=plan-cards');
    const card = page.locator(`[data-state="${frame}"] .factory-ask--plan`);
    await expect(card).toBeVisible();
    return card;
  }

  /* The share of the pixels in `clip` within 48 of `color` on each channel,
     read from a screenshot the page draws on a canvas. */
  async function shareOf(page: Page, clip: { x: number; y: number; width: number; height: number }, color: string) {
    const png = await page.screenshot({ clip });
    return page.evaluate(async ({ data, rgb }) => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + data;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let near = 0;
      for (let at = 0; at < pixels.length; at += 4) {
        if ([0, 1, 2].every(channel => Math.abs(pixels[at + channel] - rgb[channel]) <= 48)) near += 1;
      }
      return near / (pixels.length / 4);
    }, { data: png.toString('base64'), rgb: color.match(/\d+/g)!.slice(0, 3).map(Number) });
  }

  test('a focused, scrolled plan box draws its focus ring above and below its fade', async ({ page }) => {
    const card = await planCard(page, LONG_PLAN);
    const plan = card.getByRole('region', { name: 'Plan approval', exact: true });
    const frame = card.locator('.factory-ask__plan-frame');
    await card.scrollIntoViewIfNeeded();
    await plan.evaluate(element => { element.scrollTop = (element.scrollHeight - element.clientHeight) / 2; });
    await expect(plan).toHaveClass(/is-cut-start/);
    await expect(plan).toHaveClass(/is-cut-end/);
    const edges = async () => {
      const { x, y, width, height } = await box(frame);
      /* The ring's 2px line, 2px outside the frame. */
      return [{ x: x + 16, y: y - 4, width: width - 32, height: 2 }, { x: x + 16, y: y + height + 2, width: width - 32, height: 2 }];
    };
    const accent = await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--accent)';
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
    for (const edge of await edges()) expect(await shareOf(page, edge, accent)).toBeLessThan(0.1);
    /* Tab walks the card's stops from the card, as it does in the panel: the
       box is one of them, once, and draws its ring while it holds focus. */
    await card.focus();
    let visits = 0;
    for (let presses = 0; presses < 12; presses += 1) {
      await page.keyboard.press('Tab');
      const focus = await card.evaluate(element => ({ inCard: element.contains(document.activeElement),
        onPlan: document.activeElement?.matches('.factory-ask__plan:focus-visible') === true && document.activeElement.scrollTop > 0 }));
      if (!focus.inCard) break;
      if (!focus.onPlan) continue;
      visits += 1;
      for (const edge of await edges()) expect(await shareOf(page, edge, accent)).toBeGreaterThan(0.9);
    }
    expect(visits).toBe(1);
  });

  /* happy-dom drops a color-mix() value, so the Suggested tag's border is
     read here. The next agent's card draws the same tag on its effort pill
     (StartPicks' EffortPill), as the plan's Effort row does. */
  test('the Suggested tag draws a 1px solid border at 35% of the accent', async ({ page }) => {
    await openAgent(page, '?case=plan-picks&theme=dark');
    /* The rows open on what Build runs at, with the plan's suggestion under them. */
    const opened = page.locator('[data-state="The plan suggests a lower effort than Build runs at"]');
    await expect(opened.locator('.factory-start__suggested')).toHaveCount(0);
    await expect(opened.locator('.factory-ask__plan-suggestion')).toHaveCount(1);
    await expect(opened.getByRole('button', { name: 'Use the suggestion' })).toBeVisible();
    const tags = page.locator('[data-state="You use the suggestion"] .factory-start__suggested');
    /* After Use the suggestion, the Effort row's pill and the Ultracode row each hold it. */
    await expect(tags).toHaveCount(2);
    const accent = channels(await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--accent)';
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    }));
    for (const tag of await tags.all()) {
      expect(await style(tag, 'border-top-width')).toBe('1px');
      expect(await style(tag, 'border-top-style')).toBe('solid');
      const border = channels(await style(tag, 'border-top-color'));
      for (const channel of [0, 1, 2]) expect(Math.abs(border[channel] - accent[channel])).toBeLessThanOrEqual(1);
      expect(border[3]).toBeCloseTo(0.35, 2);
    }
  });

  test('a long coordinator plan keeps Keep planning and Approve plan in view at 850px, its box the only scroller', async ({ page }) => {
    const card = await planCard(page, LONG_PLAN);
    const plan = card.getByRole('region', { name: 'Plan approval', exact: true });
    expect(await plan.evaluate(element => element.scrollHeight > element.clientHeight + 1)).toBe(true);
    const tray = card.locator(':scope > .code-decision-tray');
    expect(await tray.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
    await card.evaluate(element => element.scrollIntoView({ block: 'start' }));
    expect((await box(card)).height).toBeLessThanOrEqual(850);
    for (const name of ['Keep planning', 'Approve plan']) await expect(card.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
  });

  test("Build's plan waits as one row above its Terminal, and Details holds the plan with both answers in view", async ({ page }) => {
    await openAgent(page, '?case=plan');
    const row = page.getByRole('group', { name: 'Plan approval Build’s plan is ready' });
    await expect(row).toBeVisible();
    const estimate = 'Estimate: 3 to 6 h of build after approval';
    await expect(row.getByText(estimate)).toBeVisible();
    await expect(row).toHaveAccessibleDescription(estimate);
    await expect(row.getByRole('button')).toHaveText([/^Approve build plan/, 'Details']);
    const rowBox = await box(row);
    expect(rowBox.height).toBeLessThanOrEqual(48);
    for (const button of await row.getByRole('button').all()) {
      const { y, height } = await box(button);
      expect(y).toBeGreaterThanOrEqual(rowBox.y);
      expect(y + height).toBeLessThanOrEqual(rowBox.y + rowBox.height);
    }
    expect(rowBox.y + rowBox.height).toBeLessThanOrEqual((await box(page.getByRole('tabpanel', { name: 'Terminal' }))).y);
    await row.getByRole('button', { name: 'Details' }).click();
    const details = page.getByRole('dialog', { name: 'Build · Plan' });
    await expect(details.getByText(estimate)).toBeVisible();
    await expect(details.getByRole('heading', { name: 'Retry the sync job on network errors' })).toBeVisible();
    await expect(details.getByText('Effort for the build: Xhigh')).toBeVisible();
    await expect(details.getByRole('textbox', { name: 'Add your input (optional)' })).toBeVisible();
    for (const name of ['Keep planning', 'Approve build plan']) await expect(details.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
  });

  /* MarkdownContent gives a ## heading a 1.3 line, so Details sets each
     heading on the text's own line. */
  test("Details sets the plan's headings on its text's line", async ({ page }) => {
    await openAgent(page, '?case=plan');
    await page.getByRole('group', { name: 'Plan approval Build’s plan is ready' }).getByRole('button', { name: 'Details' }).click();
    const text = page.getByRole('dialog', { name: 'Build · Plan' }).locator('.factory-ask-details__text');
    const body = await style(text.getByText(/^The sync job fails the whole run/), 'line-height');
    expect(parseFloat(body)).toBeCloseTo(13.5 * 1.55, 1);
    await expect(text.getByRole('heading').first()).toHaveText('Retry the sync job on network errors');
    for (const heading of await text.getByRole('heading').all()) expect(await style(heading, 'line-height')).toBe(body);
  });

  /* A question's Your answer takes the box of the plan's input
     (R7-PlanAsk): 8px corners, no grip, 12.5px type, the --line border and
     8 by 10 padding, under the board's 12px label on an 18px line, in a
     lone question's Details and in a set's. */
  test("every Your answer box in a question's Details is the plan input's box", async ({ page }) => {
    const BOX = ['border-radius', 'resize', 'font-size', 'border-color', 'padding'];
    const boxOf = (input: Locator) => input.evaluate((element, names) => {
      const computed = getComputedStyle(element);
      return Object.fromEntries(names.map(name => [name, computed.getPropertyValue(name)]));
    }, BOX);
    /* The color --line gives beside a box. */
    const lineBeside = (input: Locator) => input.evaluate(element => {
      const probe = element.parentElement!.appendChild(document.createElement('span'));
      probe.style.color = 'var(--line)';
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
    /* Opens a frame's row's Details, with neither the pointer nor the focus on a box. */
    const details = async (frame: string, name: string) => {
      const row = page.locator(`[data-state="${frame}"] .factory-ask-row`);
      /* Details is a button beside one answer, and in ⋯ after two. */
      const button = row.getByRole('button', { name: /^Details / });
      if (await button.count()) await button.click();
      else {
        await row.getByRole('button', { name: /^More actions / }).click();
        await page.getByRole('menuitem', { name: 'Details' }).click();
      }
      const dialog = page.getByRole('dialog', { name });
      await expect(dialog).toBeVisible();
      await page.mouse.move(0, 0);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      return dialog;
    };
    await openAgent(page, '?case=plan-cards');
    const input = (await details('1 · Agent page: the plan as its row', 'Build · Plan'))
      .getByRole('textbox', { name: 'Add your input (optional)' });
    const plan = await boxOf(input);
    expect(plan).toEqual({ 'border-radius': '8px', resize: 'none', 'font-size': '12.5px', 'border-color': await lineBeside(input), padding: '8px 10px' });
    await page.keyboard.press('Escape');
    const labels: Record<string, string>[] = [];
    for (const [frame, count] of [['10 · A question: one click answers', 1], ['11 · Two questions: Answer opens Details', 2]] as const) {
      const answers = (await details(frame, 'Build · Question')).getByRole('textbox', { name: 'Your answer' });
      await expect(answers).toHaveCount(count);
      for (const answer of await answers.all()) {
        expect.soft(await boxOf(answer), frame).toEqual(plan);
        labels.push(await answer.evaluate(element => {
          const computed = getComputedStyle(element.closest('label')!);
          return { 'font-size': computed.fontSize, 'line-height': computed.lineHeight, color: computed.color };
        }));
      }
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    expect(labels[0]).toMatchObject({ 'font-size': '12px', 'line-height': '18px' });
    for (const label of labels) expect.soft(label).toEqual(labels[0]);
  });

  test('a 300px plan row shows its summary and keeps the controls together, with or without an estimate', async ({ page }) => {
    await openAgent(page, '?case=plan-cards');
    for (const state of ['4 · Narrowest: the row', '16 · Narrowest: plan without an estimate']) {
      const row = page.locator(`[data-state="${state}"] .factory-ask-row`);
      const summary = row.getByText('Build’s plan is ready', { exact: true });
      await expect(summary).toBeVisible();
      expect(await summary.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      const centers: number[] = [];
      const bounds = await box(row);
      for (const name of [/^Approve build plan/, 'Details']) {
        const button = row.getByRole('button', { name });
        await expect(button).toBeVisible();
        const { x, y, width, height } = await box(button);
        expect(x).toBeGreaterThanOrEqual(bounds.x);
        expect(x + width).toBeLessThanOrEqual(bounds.x + bounds.width);
        centers.push(y + height / 2);
      }
      expect(centers[0]).toBeCloseTo(centers[1], 0);
    }
  });

  /* The board's Button row: Send back to Plan, Build's picks joined to Start build
     ⌘↵, then ⋯ with Stop here and Details, on one line at every width. The
     narrowest row holds Send back in ⋯. */
  for (const [state, whole] of [['17 · Narrowest: the hand-off row', false], ['18 · The hand-off row', true]] as const) {
    test(`${state} keeps one line of whole buttons at one height`, async ({ page }) => {
      await openAgent(page, '?case=plan-cards');
      const row = page.locator(`[data-state="${state}"] .factory-ask-row`);
      const pill = row.getByRole('button', { name: /’s picks: / });
      await expect(pill).toContainText('Claude · Opus 5.5 · High');
      const bounds = await box(row);
      const parts: Awaited<ReturnType<typeof box>>[] = [];
      await expect(row.getByRole('button', { name: 'Send back to Plan' })).toHaveCount(whole ? 1 : 0);
      for (const name of [...(whole ? ['Send back to Plan'] : []), /’s picks: /, /^Start build/, /^More actions/]) {
        const part = await box(row.getByRole('button', { name }));
        expect.soft(part.height, String(name)).toBe(28);
        expect.soft(part.y, String(name)).toBeCloseTo(parts[0]?.y ?? part.y, 0);
        expect.soft(part.x + part.width, String(name)).toBeLessThanOrEqual(bounds.x + bounds.width);
        parts.push(part);
      }
      const [picks, start, more] = parts.slice(-3);
      expect(parts[0].x).toBeGreaterThanOrEqual(bounds.x);
      if (whole) expect(picks.x - (parts[0].x + parts[0].width)).toBeCloseTo(6, 0);
      expect(start.x).toBeCloseTo(picks.x + picks.width, 0);
      expect(more.x - (start.x + start.width)).toBeCloseTo(6, 0);
      /* The pill keeps its minimum width and cuts its words, and Start build is never cut. */
      const minimum = parseFloat(await style(pill, 'min-width'));
      expect(minimum).toBeGreaterThan(0);
      expect(picks.width).toBeGreaterThanOrEqual(minimum);
      const words = row.locator('.factory-ask__next-picks-text');
      await expect(words).toHaveCSS('text-overflow', 'ellipsis');
      const fits = (element: Element) => element.scrollWidth <= element.clientWidth;
      expect(await row.getByRole('button', { name: /^Start build/ }).locator('> span').evaluate(fits)).toBe(true);
      if (whole) expect(await words.evaluate(fits)).toBe(true);
    });
  }

  /* A plan's row at 300px, in every language: its two buttons stay inside the
     line, and an approval too long for it ends in an ellipsis. */
  for (const lang of SUPPORTED_LOCALES) {
    test(`the narrowest plan row keeps its approval and Details inside it, in ${lang}`, async ({ page }) => {
      await openAgent(page, `?case=plan-cards&lng=${lang}`);
      await expect(page.locator('html')).toHaveAttribute('lang', lang);
      const buttons = page.locator('[data-state="4 · Narrowest: the row"] .factory-ask-row .factory-ask__buttons');
      await expect(buttons.getByRole('button')).toHaveCount(2);
      await expect.poll(async () => await buttonRow(buttons.getByRole('button'), buttons)).toMatchObject({ lines: 1, heights: [28], inside: true });
      const approval = buttons.locator('.btn.primary');
      /* The key hint is whole, or off a Mac left out where it would cut the words. */
      const keys = approval.locator('kbd');
      if (await keys.textContent() === '⌘↵' || await buttons.getAttribute('data-keys-out') === null) await expect(keys).toBeInViewport({ ratio: 1 });
      else await expect(keys).toBeHidden();
      const words = approval.locator('span');
      await expect(words).toHaveCSS('text-overflow', 'ellipsis');
      if (lang === 'en') expect(await words.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    });
  }

  /* The narrowest hand-off row, 300px, in every language: Start build is
     whole, and Send back either has room for all its words or is the first item in ⋯. */
  for (const lang of SUPPORTED_LOCALES) {
    test(`the narrowest hand-off row loses neither Start build nor Send back to Plan, in ${lang}`, async ({ page }) => {
      await openAgent(page, `?case=plan-cards&lng=${lang}`);
      await expect(page.locator('html')).toHaveAttribute('lang', lang);
      const row = page.locator('[data-state="17 · Narrowest: the hand-off row"] .factory-ask-row');
      await expect(row.locator('.factory-ask__next-picks')).toContainText('Opus');
      const buttons = row.locator('.factory-ask__buttons');
      /* Inside the line of buttons, not only inside the row's own padding. */
      await expect.poll(async () => await buttonRow(buttons.getByRole('button'), buttons)).toMatchObject({ lines: 1, heights: [28], inside: true });
      expect(await buttons.locator('.btn.primary > span').evaluate(words => words.scrollWidth <= words.clientWidth)).toBe(true);
      const sendBack = buttons.locator('> .factory-ask__send-back');
      const inRow = await sendBack.count() === 1;
      if (inRow) expect(await sendBack.locator('> span').evaluate(words => words.scrollWidth <= words.clientWidth)).toBe(true);
      await buttons.locator('.btn.icon').click();
      const items = page.getByRole('menuitem');
      await expect(items).toHaveCount(inRow ? 2 : 3);
      if (inRow) return;
      await items.first().click();
      await expect(page.getByRole('dialog').getByRole('textbox')).toBeFocused();
    });
  }

  /* One frame of the cards and rows, on `platform` in `lang`. */
  async function openFrame(browser: Browser, baseURL: string | undefined, platform: Platform, state: string, lang: string) {
    const page = await browser.newPage({ userAgent: USER_AGENTS[platform], baseURL });
    await openAgent(page, `?case=plan-cards&lng=${lang}`);
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await page.evaluate(() => document.fonts.ready);
    const frame = page.locator(`[data-state="${state}"]`);
    await expect(frame.locator('kbd').first()).toHaveText(ENTER_HINTS[platform]);
    return frame;
  }

  /* "Ctrl+↵" is wider than a Mac's "⌘↵", so off a Mac the buttons leave the
     hint out where it would cut a word, and Revise folds at a Mac's width.
     `buttons` leaves out those that a closed Details keeps. */
  async function sameButtonsAtEveryWidth(browser: Browser, baseURL: string | undefined, state: string, lang: string, buttons: string, widths: readonly number[]) {
    const [mac, linux] = [await openFrame(browser, baseURL, 'mac', state, lang), await openFrame(browser, baseURL, 'linux', state, lang)];
    const drawnAt = (frame: Locator, width: number) => frame.evaluate((element: HTMLElement, at) => {
      element.style.width = at.width + 'px';
      /* The card takes the frame's width, never more for its words. */
      element.style.gridTemplateColumns = 'minmax(0, 1fr)';
      const row = element.querySelector(at.buttons)!;
      return {
        labels: [...row.querySelectorAll('button')].map(button => button.querySelector('span')?.textContent),
        cut: [...row.querySelectorAll('.truncate, .factory-ask__next-picks-text')].filter(words => words.scrollWidth > words.clientWidth).map(words => words.textContent),
      };
    }, { width, buttons });
    for (const width of widths) {
      await expect.poll(async () => {
        const [onMac, onLinux] = [await drawnAt(mac, width), await drawnAt(linux, width)];
        return { labels: JSON.stringify(onMac.labels) === JSON.stringify(onLinux.labels), cutMore: onLinux.cut.filter(words => !onMac.cut.includes(words)) };
      }, `${width}px`).toEqual({ labels: true, cutMore: [] });
    }
    await mac.page().close();
    await linux.page().close();
  }

  for (const lang of ['en', 'it'] as const) {
    test(`the hand-off row shows the same buttons and whole words on Linux as on a Mac, at every width, in ${lang}`, async ({ browser, baseURL }) => {
      await sameButtonsAtEveryWidth(browser, baseURL, '18 · The hand-off row', lang, '.factory-ask__buttons.factory-ask-row__controls',
        Array.from({ length: 51 }, (_, index) => 290 + index * 7));
    });
  }

  /* Widths where a Mac's "⌘↵" leaves Keep planning whole and "Ctrl+↵" beside Approve plan would cut it. */
  for (const [card, state, lang, widths] of [
    ["the coordinator's plan card", '5 · Coordinator panel: its own plan in full', 'en', [274, 280, 286, 292]],
    ["the coordinator's plan card", '5 · Coordinator panel: its own plan in full', 'fr', [352, 358, 364, 370, 376]],
    ["Build's plan card", '14 · Build plan with estimate', 'es', [406, 412, 418, 424, 430]],
    ["Build's plan card", '14 · Build plan with estimate', 'fr', [436, 442, 448, 454, 460]],
  ] as const) {
    test(`${card} cuts no more words on Linux than on a Mac, in ${lang}`, async ({ browser, baseURL }) => {
      await sameButtonsAtEveryWidth(browser, baseURL, state, lang, '.code-decision-tray__actions', widths);
    });
  }

  /* This frame grows with the card's words, so a hint or a Revise that comes
     and goes changes the width it is measured in. */
  for (const lang of ['ko', 'zh-CN'] as const) {
    test(`the hand-off card at 280px keeps Revise and its key hint still from frame to frame, in ${lang}`, async ({ browser, baseURL }) => {
      const drawnAt280 = async (platform: Platform) => {
        const frame = await openFrame(browser, baseURL, platform, '19 · The hand-off card', lang);
        const states = await frame.evaluate(async (element: HTMLElement) => {
          const nextFrame = () => new Promise(resolve => { requestAnimationFrame(resolve); });
          element.style.width = '280px';
          for (let settling = 0; settling < 6; settling += 1) await nextFrame();
          const seen: { revise: boolean; keysOut: boolean }[] = [];
          for (let at = 0; at < 24; at += 1) {
            await nextFrame();
            const row = element.querySelector('.factory-ask__buttons')!;
            seen.push({ revise: row.querySelector('.factory-ask__revise') !== null, keysOut: row.hasAttribute('data-keys-out') });
          }
          return seen;
        });
        await frame.page().close();
        for (const state of states) expect(state).toEqual(states[0]);
        return states[0];
      };
      const [mac, linux] = [await drawnAt280('mac'), await drawnAt280('linux')];
      expect(mac.keysOut).toBe(false);
      expect(linux.revise).toBe(mac.revise);
    });
  }

  /* The font may arrive after the row, and be narrower than the one before it. */
  test('a hand-off row that folded brings Send back to Plan back once its words have room', async ({ page }) => {
    await openAgent(page, '?case=plan-cards');
    const row = page.locator('[data-state="18 · The hand-off row"] .factory-ask-row');
    const sendBack = row.getByRole('button', { name: 'Send back to Plan' });
    await expect(sendBack).toBeVisible();
    const start = row.getByRole('button', { name: /^Start build/ });
    await start.evaluate(element => { element.style.letterSpacing = '60px'; });
    await expect(sendBack).toHaveCount(0);
    await start.evaluate(element => { element.style.letterSpacing = ''; });
    await expect(sendBack).toBeVisible();
  });

  /* WI-A5-HandOff: Build's picks panel hangs 8px under the joined control,
     its right edge in line with Start build, at the board's 372px, and holds
     "Who runs Build", the five harness rows, a rule, then Model, Effort and
     Ultracode on their labeled rows, each inside it. */
  test('the hand-off picks panel at the board\'s 1,120px page keeps every row inside it, under the joined control', async ({ page }) => {
    await openAgent(page, '?case=handoff-picks');
    const row = page.locator('[data-state="21 · Plan’s hand-off with Build’s picks open"] .factory-ask-row');
    const panel = page.getByRole('dialog', { name: 'Build’s picks' });
    await expect(panel).toBeVisible();
    const bounds = await box(panel);
    expect(bounds.width).toBeCloseTo(372, 0);
    const start = await box(row.getByRole('button', { name: /^Start build/ }));
    const pill = await box(row.getByRole('button', { name: /’s picks: / }));
    expect(bounds.x + bounds.width).toBeCloseTo(start.x + start.width, 0);
    /* The pill sits on a half-pixel line in the row, and the panel lands on a
       whole pixel, so the two can differ by a rounding. */
    expect(Math.abs(bounds.y - (pill.y + pill.height + 8))).toBeLessThanOrEqual(1);
    const radios = panel.getByRole('radiogroup', { name: 'Who runs Build' }).getByRole('radio');
    await expect(radios).toHaveCount(5);
    const parts = [panel.getByText('Who runs Build', { exact: true }), ...await radios.all(), panel.locator('hr'),
      ...await panel.locator('dt, dd').all()];
    for (const part of parts) {
      const { x, y, width, height } = await box(part);
      const name = (await part.textContent()) || await part.evaluate(element => element.tagName);
      expect.soft(x, name).toBeGreaterThanOrEqual(bounds.x);
      expect.soft(x + width, name).toBeLessThanOrEqual(bounds.x + bounds.width);
      expect.soft(y, name).toBeGreaterThanOrEqual(bounds.y);
      expect.soft(y + height, name).toBeLessThanOrEqual(bounds.y + bounds.height);
    }
    /* Each row keeps its name and payer on one line, with no cut, and its sign-in state on the next. */
    for (const radio of await radios.all()) {
      expect.soft((await box(radio)).height, await radio.getAttribute('aria-label') ?? '').toBeCloseTo(52, 0);
      expect.soft(await radio.evaluate(element => element.scrollWidth <= element.clientWidth), await radio.getAttribute('aria-label') ?? '').toBe(true);
    }
    await expect(panel.locator('dt')).toHaveText(['Model', 'Effort', 'Ultracode']);
    /* Model takes Effort's box: the name at the start, one down chevron at the end, no maker mark. */
    const model = panel.getByRole('combobox', { name: 'Model' });
    const effort = panel.getByRole('button', { name: 'Effort' });
    for (const property of ['height', 'border-top', 'border-radius', 'background-color', 'padding-left', 'padding-right', 'color']) {
      expect.soft(await style(model, property), property).toBe(await style(effort, property));
    }
    await expect(model.locator('svg')).toHaveCount(1);
    const [modelBox, effortBox] = [await box(model), await box(effort)];
    expect(modelBox.x).toBeCloseTo(effortBox.x, 0);
    expect(modelBox.width).toBeCloseTo(effortBox.width, 0);
    const chevronEnd = async (control: Locator) => { const chevron = await box(control.locator('svg').last()); return chevron.x + chevron.width; };
    expect(await chevronEnd(model)).toBeCloseTo(await chevronEnd(effort), 0);
    await expect(panel.getByRole('switch', { name: 'Ultracode' })).toHaveAttribute('aria-checked', 'false');
    expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  });

  /* The tag, the state and the buttons once took the whole row, and the words
     of the ask, the only part that shrinks, were gone. A wide font, as the
     8-Bit look's and Linux's, leaves them the least room. */
  for (const mode of ['auto', 'manual']) for (const width of [520, 300]) for (const font of ['its own', 'a wide']) {
    test(`a row in ${mode} at ${width}px in ${font} font shows the start of what it asks, and keeps every control inside it`, async ({ page }) => {
      await openAgent(page, '?case=auto-rows');
      if (font === 'a wide') await page.addStyleTag({ content: '* { font-family: monospace !important; }' });
      const rows = page.locator(`[data-state="${mode} ${width}"] .factory-ask-row`);
      await expect(rows).toHaveCount(5);
      for (const row of await rows.all()) {
        const bounds = await box(row);
        const text = row.locator('.factory-ask-row__text');
        const words = await box(text);
        const name = await text.innerText();
        const whole = await text.evaluate(element => element.scrollWidth);
        expect.soft(words.width, name).toBeGreaterThanOrEqual(Math.min(whole, 72));
        const tag = row.getByText('Needs you', { exact: true });
        await expect(tag).toHaveCount(mode === 'auto' ? 1 : 0);
        if (mode === 'auto') {
          const tagged = await box(tag);
          expect.soft(tagged.x, name).toBeGreaterThanOrEqual(words.x + words.width);
          expect.soft(tagged.y + tagged.height / 2, name).toBeCloseTo(words.y + words.height / 2, 0);
        }
        for (const button of await row.getByRole('button').all()) {
          const { x, width: wide } = await box(button);
          expect.soft(x, name).toBeGreaterThanOrEqual(bounds.x);
          expect.soft(x + wide, name).toBeLessThanOrEqual(bounds.x + bounds.width);
        }
        /* Hover shows the whole line in the app's own hint, which opens at
           the line, and no native title, which macOS may draw at the
           window's top left. */
        await expect.soft(text).not.toHaveAttribute('title');
        await text.hover();
        const hint = page.locator('[data-side]', { hasText: /\S/ }).last();
        await expect.soft(hint, name).toBeVisible();
        expect.soft(Math.abs((await box(hint)).x - words.x), name).toBeLessThan(4);
        await page.mouse.move(0, 0);
        await expect(page.locator('[data-side]')).toHaveCount(0);
      }
      if (font === 'its own') await shot(page, `${mode}-rows-${width}`, page.locator(`[data-state="${mode} ${width}"]`));
    });
  }

  test('a Manual row with room for its words keeps one 44px line, with its buttons at the end', async ({ page }) => {
    await openAgent(page, '?case=auto-rows');
    const rows = page.locator('[data-state="manual 900"] .factory-ask-row');
    await expect(rows).toHaveCount(5);
    await expect(page.locator('[data-state^="manual"]').getByText('Needs you', { exact: true })).toHaveCount(0);
    for (const row of await rows.all()) {
      const bounds = await box(row);
      expect(bounds.height).toBe(44);
      const last = await box(row.getByRole('button').last());
      expect(last.x + last.width).toBeCloseTo(bounds.x + bounds.width - 12, 0);
    }
  });

  test('the plan cards and rows have no accessibility violations', async ({ page }) => {
    await planCard(page, LONG_PLAN);
    const plans = await page.locator('[data-shot="plan-cards"] > section').evaluateAll(frames => frames
      .filter(frame => frame.querySelector('[data-factory-ask^="plan-"]'))
      .map(frame => `[data-state="${frame.getAttribute('data-state')}"]`));
    expect(plans).toHaveLength(12);
    for (const state of ['14 · Build plan with estimate', '15 · Split Build plan with estimate']) {
      const selector = `[data-state="${state}"]`;
      expect(plans).toContain(selector);
      await expect(page.locator(selector).getByText('Estimate: 2 to 3 h')).toBeVisible();
    }
    expect(await axeViolations(page, ...plans)).toEqual([]);
  });
});

/* Review's page while its sign-off waits and once you signed it off
   (R14-AgentTerm-k3-Waiting and -SignedOff, drawn dark): the waiting chip's
   6% warning fill, a step not started in the surface fill and the ink, the
   page's 22px gutter, Continue right under the agent line with no row
   between them, 10px under an open ask's row, and 10px over the Terminal. */
test.describe("an agent's sign-off on its page", () => {
  async function openSignOff(page: Page, query: string) {
    await page.setViewportSize({ width: 1440, height: 850 });
    await page.goto('/agent.html' + query);
  }

  /* How far `locator` starts from the page's left edge. */
  const inset = async (page: Page, locator: Locator) => (await box(locator)).x - (await box(page.locator('section.factory-agent-tab'))).x;

  test('the waiting Sign-off step has the 6% warning fill, and a step not started the surface fill and the ink', async ({ page }) => {
    await openSignOff(page, '?case=sign-off-waiting');
    const waiting = page.getByRole('button', { name: 'Sign-off needs you. Open the sign-off.' });
    await expect(waiting).toBeVisible();
    const [red, green, blue, alpha] = channels(await style(waiting, 'background-color'));
    expect([red, green, blue]).toEqual([251, 191, 36]);
    expect(alpha).toBeCloseTo(0.06, 3);
    expect(await inset(page, page.locator('.factory-agent-tab__cards'))).toBe(EDGE);
    /* Review ends at its Sign-off, so Build at its plan shows a step not started. */
    await openSignOff(page, '?case=plan&theme=dark');
    const later = page.locator('.factory-agent-tab__steps li').last().locator('.factory-agent-tab__step');
    await expect(later).toHaveText('Sign-off');
    expect(await style(later, 'background-color')).toBe('rgb(14, 22, 38)');
    expect(await style(later, 'color')).toBe('rgb(242, 246, 255)');
  });

  test('the page keeps the 22px gutter, and Continue sits 10px over the Terminal', async ({ page }) => {
    await openSignOff(page, '?case=signed-off');
    const continueCard = page.locator('.factory-agent-continue');
    await expect(continueCard.getByRole('group', { name: 'Continue Review' })).toBeVisible();
    const terminal = page.locator('.factory-agent__terminal');
    await expect(terminal).toBeVisible();
    for (const part of [page.locator('.factory-agent-tab__title'), page.locator('.factory-agent-tab__steps li').first(),
      page.locator('.factory-agent__line'), continueCard, terminal]) {
      expect.soft(await inset(page, part)).toBe(EDGE);
    }
    const above = await box(continueCard);
    expect((await box(terminal)).y - (above.y + above.height)).toBe(10);
    /* The cards' box stays in the page with no row in it, and adds nothing. */
    const line = page.locator('.factory-agent__line');
    const lineBox = await box(line);
    expect(above.y - (lineBox.y + lineBox.height)).toBeCloseTo(parseFloat(await style(line, 'margin-bottom')), 1);
    await expect(page.getByText(/^Signed off today, \d/)).toBeVisible();
  });

  test("Continue sits 10px under an open ask's row", async ({ page }) => {
    await openSignOff(page, '?case=signed-off&ask=page-question');
    await expect(page.getByRole('region', { name: '1 needs you' })).toBeVisible();
    const continueCard = page.locator('.factory-agent-continue');
    await expect(continueCard.getByRole('group', { name: 'Continue Review' })).toBeVisible();
    const cards = await box(page.locator('.factory-agent-tab__cards'));
    expect((await box(continueCard)).y - (cards.y + cards.height)).toBeCloseTo(10, 1);
  });
});

/* Project settings' Library folder and Extra folders rows, with a folder
   picked, in English and in the two languages with the longest labels: each
   button keeps its label on one line, clear of the row's text and inside the
   row. Where two buttons don't fit side by side, the second goes under the
   first. */
test.describe("Project settings' folder rows keep each button's label whole", () => {
  /* How many lines each of the element's own text runs takes. */
  const textLines = (button: Locator) => button.evaluate(element => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const lines: number[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      lines.push(new Set([...range.getClientRects()].filter(rect => rect.width > 0).map(rect => Math.round(rect.top))).size);
    }
    return lines;
  });

  async function expectWholeButtons(row: Locator) {
    const text = await box(row.locator(':scope > div').first());
    const own = await box(row);
    const buttons = await row.locator(':scope > div').nth(1).getByRole('button').all();
    expect(buttons.length).toBeGreaterThan(1);
    for (const button of buttons) {
      const label = (await button.textContent())?.trim();
      const edges = await box(button);
      expect(await textLines(button), `${label} keeps one line`).toEqual([1]);
      expect(edges.x, `${label} starts clear of the row's text`).toBeGreaterThanOrEqual(text.x + text.width);
      expect(edges.x + edges.width, `${label} ends inside the row`).toBeLessThanOrEqual(own.x + own.width + 0.5);
    }
  }

  /* Each language's two Save labels, so a run that fell back to English fails. */
  const saves: Record<string, readonly [string, string]> = {
    en: ['Save folder…', 'Save extra folders'],
    de: ['Ordner speichern…', 'Ordner speichern'],
    fr: ['Enregistrer le dossier…', 'Enregistrer les dossiers'],
  };

  for (const [lang, [librarySave, extraSave]] of Object.entries(saves)) {
    test(`in ${lang}`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`/agent.html?case=library-folder&theme=dark&lng=${lang}`);
      await expect(page.locator('html')).toHaveAttribute('lang', lang);
      await page.evaluate(() => { (window as { fixturePick?: string }).fixturePick = '/Users/alex/notes/auth'; });
      const library = page.locator('section[data-state="library-picked"] > div > div');
      const change = library.locator(':scope > div').nth(1).getByRole('button');
      await expect(change).toHaveCount(1);
      await change.click();
      await expect(library.locator(':scope > div').nth(1).getByRole('button')).toHaveCount(2);
      await expect(library.locator(':scope > div').nth(1).getByRole('button').nth(1)).toHaveText(librarySave);
      await expectWholeButtons(library);
      await shot(page, `folder-rows-library-${lang}`, library);

      await page.goto(`/agent.html?case=extra-folders&theme=dark&lng=${lang}`);
      await expect(page.locator('html')).toHaveAttribute('lang', lang);
      const extra = page.locator('section[data-state="picked"] > div > div');
      const add = extra.locator(':scope > div').nth(1).getByRole('button').first();
      for (const folder of ['/Users/alex/factory-notes', '/Users/alex/factory-prompts']) {
        await page.evaluate(path => { (window as { fixturePick?: string }).fixturePick = path; }, folder);
        await add.click();
        await expect(extra.getByText(folder.replace('/Users/alex', '~'), { exact: true })).toBeVisible();
      }
      await expect(extra.locator(':scope > div').nth(1).getByRole('button')).toHaveCount(2);
      await expect(extra.locator(':scope > div').nth(1).getByRole('button').nth(1)).toHaveText(extraSave);
      await expectWholeButtons(extra);
      await shot(page, `folder-rows-extra-${lang}`, extra);
    });
  }
});

/* The Library folder's Save dialog over its row, in a browser: happy-dom
   neither clicks a focused button on Enter nor hands a double click's second
   press to whatever opened under it, and it gives a closing dialog no focus
   to return. The fixture never answers the Save, so a Save shows as the
   row's Saving…. */
test.describe("The Library folder's Save dialog in a browser", () => {
  async function picked(page: Page) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/agent.html?case=library-folder&theme=dark');
    await page.evaluate(() => { (window as { fixturePick?: string }).fixturePick = '/Users/alex/notes/auth'; });
    const row = page.locator('section[data-state="library-picked"]');
    await row.getByRole('button', { name: 'Change folder… · Library folder' }).click();
    const save = row.getByRole('button', { name: 'Save folder… · Library folder' });
    await expect(save).toBeVisible();
    /* The row's controls, behind the open dialog too, where they are hidden
       from assistive technology. A Save that went turns Save folder… into
       Saving…. */
    const controls = row.getByRole('button', { includeHidden: true });
    return { row, save, controls, dialog: page.getByRole('dialog', { name: 'Save this Library folder?' }) };
  }

  test('a double click on Save folder… leaves the dialog open', async ({ page }) => {
    const { save, controls, dialog } = await picked(page);
    await save.dblclick();
    await expect(dialog).toBeVisible();
    /* Long enough for a close that the second press started to finish. */
    await page.waitForTimeout(400);
    await expect(dialog).toBeVisible();
    await expect(controls).toHaveText(['Change folder…', 'Save folder…']);
  });

  test('a held Enter on Save folder… opens the dialog and saves nothing', async ({ page }) => {
    const { save, controls, dialog } = await picked(page);
    await save.focus();
    await page.keyboard.down('Enter');
    await expect(dialog.getByRole('button', { name: 'Save folder', exact: true })).toBeFocused();
    /* The keyboard's repeats of the same press. */
    for (let repeat = 0; repeat < 3; repeat++) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await page.waitForTimeout(400);
    await expect(dialog).toBeVisible();
    await expect(controls).toHaveText(['Change folder…', 'Save folder…']);
    /* A press of its own still saves. */
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(controls).toHaveText(['Change folder…', 'Saving…']);
  });

  test('a click outside closes the dialog and gives focus back to Save folder…', async ({ page }) => {
    const { save, controls, dialog } = await picked(page);
    await save.click();
    await expect(dialog).toBeVisible();
    await page.mouse.click(8, 8);
    await expect(dialog).toBeHidden();
    await expect(save).toBeFocused();
    await expect(controls).toHaveText(['Change folder…', 'Save folder…']);
  });
});

/* Links in a hosted agent's Terminal, drawn by real xterm on the agent
   fixture (agent.html?case=links), whose bridge keeps each address its
   openExternal gets in `window.fixtureOpened`. */
test.describe("links in an agent's Terminal", () => {
  /* The middle of `text` on the Terminal's screen, from the rows xterm draws. */
  async function middleOf(page: Page, text: string) {
    const point = await page.evaluate((wanted) => {
      /* xterm splits a row into spans by style and draws each space as a
         no-break space, so search each row's whole text with plain spaces. */
      for (const row of document.querySelectorAll('.xterm-rows > div')) {
        const nodes: Text[] = [];
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
        const at = nodes.map((node) => node.data).join('').replace(/\u00a0/g, ' ').indexOf(wanted);
        if (at < 0) continue;
        /* The text node and offset that a character of the row's text falls in. */
        const place = (offset: number): [Text, number] => {
          for (const node of nodes) {
            if (offset <= node.data.length) return [node, offset];
            offset -= node.data.length;
          }
          throw new Error('past the row');
        };
        const range = document.createRange();
        range.setStart(...place(at));
        range.setEnd(...place(at + wanted.length));
        const box = range.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }
      return null;
    }, text);
    expect(point, `"${text}" on the Terminal's screen`).not.toBeNull();
    return point!;
  }

  /* Points at `text` until xterm shows a link there, then clicks it. */
  async function clickLink(page: Page, text: string) {
    const { x, y } = await middleOf(page, text);
    const pointer = page.locator('.factory-agent__terminal .xterm-cursor-pointer');
    await expect(async () => {
      await page.mouse.move(x, y - 4);
      await page.mouse.move(x, y);
      await expect(pointer).toHaveCount(1, { timeout: 500 });
    }).toPass({ timeout: 10_000 });
    await shot(page, `terminal-link-hover-${text.replace(/\W+/g, '-')}`, page.locator('.factory-agent__terminal'));
    await page.mouse.click(x, y);
  }

  test('a click opens a URL and a printed hyperlink in the browser with no dialog, and a file: link opens nothing', async ({ page }) => {
    const dialogs: string[] = [];
    page.on('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.dismiss(); });
    await page.setViewportSize({ width: 1440, height: 850 });
    await page.goto('/agent.html?case=links');
    await expect(page.locator('.xterm-rows')).toContainText('the local notes');
    const opened = () => page.evaluate(() => [...(window as unknown as { fixtureOpened: string[] }).fixtureOpened]);

    await clickLink(page, 'https://github.com/mindsdb/cowork/pull/2100');
    await expect.poll(opened).toEqual(['https://github.com/mindsdb/cowork/pull/2100']);

    await clickLink(page, "the PR's files");
    await expect.poll(opened).toEqual(['https://github.com/mindsdb/cowork/pull/2100', 'https://github.com/mindsdb/cowork/pull/2100/files']);

    /* xterm offers no link for a file: hyperlink, so the pointer never shows, and a click opens nothing. */
    const notes = await middleOf(page, 'the local notes');
    await page.mouse.move(notes.x, notes.y);
    await page.mouse.click(notes.x, notes.y);
    await page.waitForTimeout(300);
    await expect(page.locator('.factory-agent__terminal .xterm-cursor-pointer')).toHaveCount(0);
    expect(await opened()).toHaveLength(2);
    expect(dialogs).toEqual([]);
  });
});

/* Code mode's terminal, drawn by real xterm (code-terminal.html). */
test.describe("Code mode's terminal", () => {
  const sent = (page: Page) => page.evaluate(() => (window as unknown as { fixtureTerminal: { starts: string[]; resizes: string[] } }).fixtureTerminal);

  for (const [name, query] of [['a shell it starts', ''], ['a shell that already runs', '&case=running']]) {
    test(`draws ${name} at 13px on a solid background, with no error`, async ({ page }) => {
      const failures: string[] = [];
      page.on('pageerror', (error) => failures.push(error.message));
      await page.goto(DEV_URL + '/code-terminal.html?codeFixture=normal' + query);
      const rows = page.locator('.code-terminal__screen .xterm-rows');
      await expect(rows).toContainText('caf\u00e9');
      await expect(rows).toContainText('ready');
      expect(await style(rows, 'font-size')).toBe('13px');
      /* The color xterm paints from its theme, before the panel's own CSS. */
      const background = await page.locator('.code-terminal .xterm-viewport').evaluate((viewport) => (viewport as HTMLElement).style.backgroundColor);
      expect(channels(background)[3]).toBe(1);
      expect(background).toBe(await style(page.locator('.code-terminal'), 'background-color'));
      await expect(page.locator('.code-terminal .xterm-helper-textarea')).toBeFocused();
      await expect(page.locator('.code-terminal__error')).toHaveCount(0);
      const { starts, resizes } = await sent(page);
      expect(starts).toHaveLength(query ? 0 : 1);
      for (const size of [...starts, ...resizes]) {
        const [cols, lines] = size.split('x').map(Number);
        expect(cols, size).toBeGreaterThan(80);
        expect(lines, size).toBeGreaterThan(5);
      }
      expect(failures).toEqual([]);
      await shot(page, `code-terminal${query && '-running'}`, page.locator('.code-terminal'));
    });
  }
});

/* The parts Cowork and Factory share look the same whichever side of the app's
   CSS Tailwind loads on: the web build and this suite's / load a part's CSS
   after Tailwind, and the desktop app loads it before. The expected values are
   the design's, written out here rather than read from the components. */
test.describe('the shared parts in both CSS orders', () => {
  type Look = Record<string, string>;

  /* A value may name a token or inherit, such as var(--line-2). A probe beside
     the part, at the font size the part should have, resolves it as the part
     would. */
  async function expectLook(part: Locator, look: Look) {
    await expect.poll(() => part.evaluate((element, expected) => {
      const probe = document.createElement('div');
      element.parentElement!.append(probe);
      const wrong: string[] = [];
      for (const [property, value] of Object.entries(expected)) {
        probe.style.cssText = `border-style: solid; outline-style: solid; font-size: ${expected['font-size'] ?? 'inherit'}; ${property}: ${value}`;
        if (!probe.style.getPropertyValue(property)) wrong.push(`${property}: ${value} is not CSS`);
        const want = getComputedStyle(probe).getPropertyValue(property);
        const got = getComputedStyle(element).getPropertyValue(property);
        if (got !== want) wrong.push(`${property}: ${got}, not ${want}`);
      }
      probe.remove();
      return wrong;
    }, look)).toEqual([]);
  }

  const sides = (property: (side: string) => string, value: string): Look =>
    Object.fromEntries(['top', 'right', 'bottom', 'left'].map(side => [property(side), value]));
  const border = (color: string): Look => ({
    ...sides(side => `border-${side}-width`, '1px'),
    ...sides(side => `border-${side}-style`, 'solid'),
    ...sides(side => `border-${side}-color`, color),
  });
  const padding = (block: string, inline: string): Look => ({
    'padding-top': block, 'padding-bottom': block, 'padding-left': inline, 'padding-right': inline,
  });
  const radius = (value: string): Look => Object.fromEntries(
    ['top-left', 'top-right', 'bottom-right', 'bottom-left'].map(corner => [`border-${corner}-radius`, value]));
  const RING: Look = {
    'outline-width': '2px', 'outline-style': 'solid', 'outline-color': 'var(--accent)', 'outline-offset': '2px',
  };
  const INHERITED_FONT: Look = { 'font-family': 'inherit', 'font-weight': 'inherit', 'line-height': 'inherit' };

  const PILL: Look = {
    display: 'flex', 'align-items': 'center', 'column-gap': '6px', 'flex-grow': '0', 'flex-shrink': '0',
    height: '26px', ...sides(side => `margin-${side}`, '0px'), ...padding('0px', '10px'),
    ...border('var(--line-2)'), ...radius('7px'), 'background-color': 'transparent', color: 'var(--ink-2)',
    ...INHERITED_FONT, 'font-weight': '400', 'font-size': '12.5px', 'white-space': 'nowrap', cursor: 'pointer', opacity: '1',
  };
  const PILL_SELECTED: Look = { ...PILL, 'background-color': 'var(--surface-3)', color: 'var(--ink)' };
  const COUNT: Look = { 'font-weight': '500', color: 'var(--ink-3)', 'font-size': '12.5px' };
  const COUNT_SELECTED: Look = { ...COUNT, color: 'var(--ink-2)' };

  const CHIP: Look = {
    display: 'flex', 'align-items': 'center', 'column-gap': '5px', 'flex-grow': '0', 'flex-shrink': '0',
    height: '22px', ...padding('0px', '8px'), ...border('var(--line-2)'), ...radius('6px'),
    'background-color': 'transparent', color: 'var(--ink-2)', ...INHERITED_FONT, 'font-size': '12px', 'white-space': 'nowrap',
  };

  /* A text link: the accent, darker in light, 12.5px, with no box and no line until the pointer
     or the keyboard is on it. */
  const LINK: Look = {
    ...padding('0px', '0px'), ...sides(side => `border-${side}-width`, '0px'), 'background-color': 'transparent', 'box-shadow': 'none',
    color: 'var(--link-ink)', ...INHERITED_FONT, 'font-weight': '400', 'font-size': '12.5px',
    'text-decoration-line': 'none', cursor: 'pointer', opacity: '1',
  };
  const LINK_HOVER: Look = { ...LINK, 'text-decoration-line': 'underline', 'text-underline-offset': '2px' };
  const LINK_FOCUS: Look = { ...LINK_HOVER, ...RING };

  /* A small quiet Button, with no line and no fill at rest. */
  const QUIET: Look = {
    display: 'flex', 'align-items': 'center', 'justify-content': 'center', height: '28px', ...border('transparent'), ...radius('6px'),
    'background-color': 'transparent', 'box-shadow': 'none', color: 'var(--ink-3)',
    'font-family': 'var(--font-sans)', 'font-size': '12px', 'font-weight': '500', cursor: 'pointer', opacity: '1',
  };
  const TOGGLE: Look = { ...QUIET, width: '28px', ...padding('0px', '0px') };
  const TOGGLE_ON: Look = { ...TOGGLE, 'background-color': 'var(--surface-3)', color: 'var(--ink)' };

  /* A picker in a composer's toolbar, with no line and no fill at rest. */
  const PICKER: Look = {
    display: 'flex', 'align-items': 'center', height: '28px', ...padding('0px', '10px'), ...border('transparent'), ...radius('8px'),
    'background-color': 'transparent', color: 'var(--ink-2)', 'font-family': 'var(--font-sans)', 'font-size': '13px',
    cursor: 'pointer', opacity: '1',
  };
  const PICKER_OPEN: Look = { ...PICKER, 'background-color': 'var(--surface-2)', color: 'var(--ink)' };
  /* The harness pick outside a composer's toolbar, and its menu's own box. */
  const HARNESS_PILL: Look = {
    height: '28px', ...border('var(--line-2)'), ...radius('8px'), 'background-color': 'transparent', color: 'var(--ink-2)',
    'font-size': '12.5px', 'font-weight': '500', cursor: 'pointer',
  };
  const HARNESS_PILL_OPEN: Look = {
    ...HARNESS_PILL, ...border('color-mix(in srgb, var(--accent) 55%, var(--line-2))'), 'background-color': 'var(--accent-bg)',
  };
  const HARNESS_BOX: Look = {
    ...padding('6px', '6px'), ...border('var(--line-2)'), ...radius('12px'), 'background-color': 'var(--surface-raised)', color: 'var(--ink)',
    /* Tailwind's shadow utility puts its two ring layers, empty here, before the shadow. */
    'box-shadow': '0 0 0 0 transparent, 0 0 0 0 transparent, var(--sh-popup)', 'animation-name': 'none',
  };
  const mix = (color: string, percent: number) => `color-mix(in srgb, ${color} ${percent}%, transparent)`;

  const ORDERS = [
    { name: 'Tailwind first', page: '', tailwindLast: false },
    { name: 'Tailwind last', page: 'tailwind-last.html', tailwindLast: true },
  ];
  for (const order of ORDERS) for (const theme of ['dark', 'light']) {
    test.describe(`${order.name}, ${theme}`, () => {
      test.beforeEach(async ({ page }) => {
        await open(page, `${order.page}?view=shared&theme=${theme}`, DEV_URL);
        /* Vite names each style element after its file, in load order. */
        const files = await page.locator('style[data-vite-dev-id]').evaluateAll(styles =>
          styles.map(element => element.getAttribute('data-vite-dev-id')!.split('/').pop()));
        for (const file of ['globals.css', 'parts.css', 'work-item-page.css', 'change-card.css', 'tray.css', 'chat.css', 'code.css', 'coordinator-panel.css', 'start-box.css', 'harness-menu.css']) {
          expect(files).toContain(file);
          expect(files.indexOf('tailwind.css') > files.indexOf(file)).toBe(order.tailwindLast);
        }
      });

      test('the view pills and their row', async ({ page }) => {
        const row = page.getByTestId('shared-pills').locator('.factory-pills-row');
        await expectLook(row, {
          display: 'flex', 'align-items': 'center', 'column-gap': '6px', height: '46px', 'padding-left': '22px', 'padding-right': '12px',
        });
        const list = row.getByRole('tablist');
        await expectLook(list, {
          display: 'flex', 'align-items': 'center', 'column-gap': '6px', 'min-width': '0px', 'border-bottom-width': '0px',
        });
        const [open8, done14, all, closed] = ['Open 8', 'Done 14', 'All', 'Closed'].map(name => row.getByRole('tab', { name, exact: true }));
        await expectLook(open8, PILL_SELECTED);
        await expectLook(open8.locator('span'), COUNT_SELECTED);
        await expectLook(done14, PILL);
        await expectLook(done14.locator('span'), COUNT);
        await expectLook(all, PILL);
        await expectLook(closed, { ...PILL, cursor: 'default', opacity: '0.5' });
        expect((await box(open8)).height).toBe(26);
        expect((await box(open8)).x - (await box(row)).x).toBe(EDGE);
        expect((await box(done14)).x - (await box(open8)).x - (await box(open8)).width).toBeCloseTo(6, 1);
        await page.keyboard.press('Tab');
        await expect(open8).toBeFocused();
        await expectLook(open8, { ...PILL_SELECTED, ...RING });
      });

      test('the plain, attention, Ultracode and tip chips', async ({ page }) => {
        const [plain, attention, ultracode, tip] = await page.getByTestId('shared-chips').locator('.factory-chip').all();
        await expectLook(plain, CHIP);
        await expectLook(attention, {
          ...CHIP, ...border(mix('var(--warning)', 35)), 'background-color': mix('var(--warning)', 8), color: 'var(--warning-text)',
        });
        await expectLook(ultracode, {
          ...CHIP, ...border(mix('var(--accent)', 30)), 'background-color': mix('var(--accent)', 10), color: 'var(--factory-ultracode-ink)',
        });
        await expectLook(tip, { ...CHIP, cursor: 'default' });
        /* The selected pill is the page's first tab stop, and the tip chip its second. */
        await page.keyboard.press('Tab');
        await page.keyboard.press('Tab');
        await expect(tip).toBeFocused();
        await expectLook(tip, {
          ...CHIP, ...border('var(--factory-line-hover)'), 'background-color': mix('var(--ink)', 4), cursor: 'default', ...RING,
        });
        for (const chip of [plain, attention, ultracode, tip]) expect((await box(chip)).height).toBe(22);
      });

      test("Activity's filters, which are chips on a button", async ({ page }) => {
        const filter: Look = { ...CHIP, height: '24px', ...padding('0px', '10px'), color: 'var(--ink-3)', cursor: 'pointer' };
        const [all, asks] = await page.getByTestId('shared-filters').getByRole('button').all();
        await expectLook(all, { ...filter, 'background-color': 'var(--surface-3)', color: 'var(--ink)' });
        await expectLook(asks, filter);
        await asks.press('Shift');
        await expectLook(asks, { ...filter, ...RING });
      });

      test('the underline tabs and a default badge', async ({ page }) => {
        const tab: Look = {
          ...sides(side => `border-${side}-width`, '0px'), 'border-bottom-width': '2px', 'border-bottom-color': 'transparent',
          ...padding('6px', '12px'), 'margin-bottom': '-1px', ...radius('0px'), 'background-color': 'transparent', color: 'var(--ink-3)',
          ...INHERITED_FONT, 'font-size': '12px', cursor: 'pointer',
        };
        const tabs = page.getByTestId('shared-tabs');
        await expectLook(tabs.getByRole('tab', { name: 'Overview' }), { ...tab, 'border-bottom-color': 'var(--accent)', color: 'var(--ink)' });
        await expectLook(tabs.getByRole('tab', { name: 'Activity' }), tab);
        /* A badge shows no line: its classes set a border's width and color but
           no style, and this app loads no reset that sets one. */
        await expectLook(page.getByTestId('shared-badge').getByText('Beta'), {
          display: 'inline-flex', 'align-items': 'center', 'column-gap': '4px', height: '22px', ...padding('0px', '8px'),
          ...sides(side => `border-${side}-width`, '0px'), ...radius('9999px'), 'background-color': 'var(--surface-2)', color: 'var(--ink-2)',
          'font-family': 'var(--font-body)', 'font-size': '11px', 'font-weight': '500', 'white-space': 'nowrap',
        });
      });

      test('a text link at rest, under the pointer, on the keyboard and disabled', async ({ page }) => {
        const links = page.getByTestId('shared-links');
        const retry = links.getByRole('button', { name: 'Retry' });
        const undo = links.getByRole('button', { name: 'Undo' });
        await expectLook(retry, LINK);
        /* #5ACBDA in dark. In light, #187988 at 65% over the ink #0E0F10. */
        const ink = channels(await style(retry, 'color')).map(Math.round);
        expect(ink).toEqual(theme === 'dark' ? [0x5A, 0xCB, 0xDA, 1] : [21, 84, 94, 1]);
        await expectLook(undo, { ...LINK, opacity: '0.55', cursor: 'not-allowed' });
        await retry.hover();
        await expectLook(retry, LINK_HOVER);
        await page.mouse.move(0, 0);
        await expectLook(retry, LINK);
        await retry.press('Shift');
        await expect(retry).toBeFocused();
        await expectLook(retry, LINK_FOCUS);
        /* It sits in the sentence, on the one 21px line. Its smaller text on the
           sentence's baseline adds under a pixel. */
        expect(Math.abs((await box(links)).height - (21 + 2 * EDGE))).toBeLessThan(1);
      });

      test('a change card keeps the look of a small button and of a text link', async ({ page }) => {
        const card = page.getByTestId('shared-card-link');
        await expectLook(card.getByRole('button', { name: 'Dismiss' }), { height: '28px', 'font-size': '12px' });
        const undo = card.getByRole('button', { name: 'Undo' });
        await expectLook(undo, LINK);
        await undo.hover();
        await expectLook(undo, LINK_HOVER);
        await undo.press('Shift');
        await expectLook(undo, LINK_FOCUS);
      });

      test('an icon toggle at rest and while it is on', async ({ page }) => {
        const toggles = page.getByTestId('shared-toggles');
        const off = toggles.getByRole('button', { name: 'Off' });
        await expectLook(off, TOGGLE);
        for (const name of ['Pressed', 'Open', 'Filtered']) await expectLook(toggles.getByRole('button', { name }), TOGGLE_ON);
        await off.hover();
        await expectLook(off, { ...TOGGLE, 'background-color': 'var(--ghost-hover)', color: 'var(--ink)' });
        const pressed = toggles.getByRole('button', { name: 'Pressed' });
        await pressed.hover();
        await expectLook(pressed, TOGGLE_ON);
      });

      test("the selection toolbar's buttons", async ({ page }) => {
        const toolbar = page.getByTestId('shared-toolbar').getByRole('toolbar');
        const more = toolbar.getByRole('button', { name: 'More actions' });
        expect(await box(more)).toMatchObject({ width: 28, height: 28 });
        const buttons = (await toolbar.getByRole('button').all()).slice(0, -1);
        expect(buttons).toHaveLength(3);
        for (const button of buttons) await expectLook(button, { ...QUIET, ...padding('0px', '10px'), 'column-gap': '4px' });
        await buttons[1].hover();
        await expectLook(buttons[1], { ...QUIET, 'background-color': 'var(--ghost-hover)', color: 'var(--ink)' });
        /* One row: 28px buttons, 4px of padding and a 1px line around them. */
        expect((await box(toolbar)).height).toBe(28 + 2 * (4 + 1));
      });

      test("a composer's picks, in the coordinator's row and in an engine agent's composer", async ({ page }) => {
        const coordinator = page.getByTestId('shared-coordinator-picks');
        const harness = coordinator.getByRole('button', { name: 'Agents Claude · your sign-in' });
        const effort = coordinator.getByRole('button', { name: 'Effort' });
        const engine = page.getByTestId('shared-engine-composer');
        const picks = [
          harness, coordinator.getByRole('combobox', { name: 'Model' }), effort,
          engine.getByRole('combobox', { name: 'Model' }), engine.getByRole('button', { name: 'Effort' }),
        ];
        for (const pick of picks) {
          await expectLook(pick, PICKER);
          expect((await box(pick)).height).toBe(28);
        }
        for (const pick of [harness, effort]) {
          await pick.click();
          await expect(page.getByRole('menu')).toBeVisible();
          await page.mouse.move(0, 0);
          await expectLook(pick, PICKER_OPEN);
          await page.keyboard.press('Escape');
          await expect(page.getByRole('menu')).toHaveCount(0);
        }
      });

      test('the harness menu and its bordered trigger', async ({ page }) => {
        const frame = page.getByTestId('shared-harness').locator('.composer-frame');
        const trigger = frame.getByRole('button', { name: 'Agents Claude · your sign-in' });
        await expectLook(trigger, HARNESS_PILL);
        await trigger.click();
        const menu = page.getByRole('menu', { name: 'Who runs Build' });
        await expect(menu).toBeVisible();
        await page.mouse.move(0, 0);
        await expectLook(trigger, HARNESS_PILL_OPEN);
        await expectLook(menu, HARNESS_BOX);
        /* As wide as the composer's frame, 8px from it, and the rows fill the box. */
        const [popup, anchor, row] = [await box(menu), await box(frame), await box(menu.getByRole('menuitemradio').first())];
        expect(popup.width).toBeCloseTo(anchor.width, 0);
        expect(popup.x).toBeCloseTo(anchor.x, 0);
        const below = await menu.getAttribute('data-side') === 'bottom';
        const gap = below ? popup.y - anchor.y - anchor.height : anchor.y - popup.y - popup.height;
        /* The popup sits on whole pixels, and the frame's edge can fall between two. */
        expect(Math.abs(gap - 8)).toBeLessThan(1);
        expect(row.x - popup.x).toBe(7);
        await expectLook(menu.getByRole('menuitemradio').first(), { ...padding('8px', '10px'), ...radius('8px'), 'background-color': 'var(--ghost-hover)' });
        await page.keyboard.press('Escape');
        await expect(trigger).toBeFocused();
      });

      test("Cowork's gallery pills are the same box", async ({ page }) => {
        const pills = page.getByTestId('shared-gallery').getByRole('tab');
        await expect(pills.first()).toBeVisible();
        const count = await pills.count();
        expect(count).toBeGreaterThan(2);
        for (const pill of await pills.all()) {
          const selected = await pill.getAttribute('aria-selected') === 'true';
          /* The gallery dims a category that has nothing in it. */
          const empty = await pill.locator('span').textContent() === '0';
          await expectLook(pill, { ...(selected ? PILL_SELECTED : PILL), opacity: empty ? '0.6' : '1' });
          await expectLook(pill.locator('span'), selected ? COUNT_SELECTED : COUNT);
        }
        await expect(pills.and(page.locator('[aria-selected="true"]'))).toHaveCount(1);
      });
    });
  }
});
