import { test, expect, type Locator, type Page } from '@playwright/test';

/* happy-dom has no layout, so whether a long title truncates before the
   row's chip column, and the chips line up in one column, needs a real browser. */

const LONG = 'Login flake: the cookie parser throws on an empty Set-Cookie header';

/* The title's own width against the text it holds, and the chip column's. */
async function titleLine(row: Locator) {
  const title = row.locator('.factory-library-row__title');
  const chips = row.locator('.factory-row__chips');
  const [titleBox, chipsBox, rowBox] = await Promise.all([title.boundingBox(), chips.boundingBox(), row.boundingBox()]);
  const clipped = await title.evaluate(el => el.scrollWidth > el.clientWidth);
  const chipWhole = await chips.locator('.factory-chip').evaluate(el => el.scrollWidth <= el.clientWidth);
  return { titleBox: titleBox!, chipsBox: chipsBox!, rowBox: rowBox!, clipped, chipWhole };
}

async function open(page: Page, query = '') {
  await page.goto('/' + query);
  await expect(page.locator('body[data-ready="1"]')).toBeAttached();
}

test('a long title truncates before the chip column, and the chip stays whole', async ({ page }) => {
  await page.setViewportSize({ width: 620, height: 720 });
  await open(page);
  const row = page.locator('[data-page-id]', { hasText: LONG });
  const line = await titleLine(row);
  expect(line.clipped, 'the long title is cut with an ellipsis').toBe(true);
  expect(line.chipWhole, 'the chip shows its whole word').toBe(true);
  expect(line.chipsBox.x).toBeGreaterThanOrEqual(line.titleBox.x + line.titleBox.width);
  expect(line.chipsBox.x + line.chipsBox.width).toBeLessThanOrEqual(line.rowBox.x + line.rowBox.width);
});

test('every row\'s kind chip starts in one column, whatever its title\'s length', async ({ page }) => {
  await open(page);
  const short = await titleLine(page.locator('[data-page-id]', { hasText: 'Retry the sync job on network errors' }));
  const long = await titleLine(page.locator('[data-page-id]', { hasText: LONG }));
  expect(short.clipped).toBe(false);
  expect(short.chipsBox.x).toBe(long.chipsBox.x);
});

test('the pills, the group bars and the rows share one left edge, 22 px in', async ({ page }) => {
  await open(page);
  const panel = await page.getByRole('tabpanel').boundingBox();
  const pill = await page.getByRole('tab').first().boundingBox();
  const row = page.locator('[data-page-id]').first();
  const [slot, dot] = await Promise.all([
    row.locator('.factory-library-row__unread').boundingBox(), row.locator('.factory-library-row__dot').boundingBox(),
  ]);
  expect(pill!.x - panel!.x).toBe(22);
  /* The caret's drawn chevron, not its 14 px box, starts on the edge: on a
     linked work item bar, inside its fold button, and on the project's bar. */
  const linked = page.locator('.factory-group-bar--linked').first();
  await expect(linked.locator('.factory-group-bar__link')).toBeVisible();
  const linkedCaret = await linked.locator('.factory-group-bar__fold .factory-group-bar__caret path').boundingBox();
  expect(Math.abs(linkedCaret!.x - panel!.x - 22)).toBeLessThanOrEqual(1);
  const projectCaret = await page.locator('button.factory-group-bar .factory-group-bar__caret path').last().boundingBox();
  expect(Math.abs(projectCaret!.x - panel!.x - 22)).toBeLessThanOrEqual(1);
  /* The unread dot's 14 px slot starts on the edge, as the board's leading
     slot does, and centers the 8 px dot in it, so the dot's ink starts 3 px in. */
  expect(slot!.x - panel!.x).toBe(22);
  expect([dot!.x - panel!.x, dot!.width]).toEqual([25, 8]);
  expect((await row.boundingBox())!.height).toBe(40);
});

test('a linked bar underlines its name and brightens its arrow on hover, and its caret only folds', async ({ page }) => {
  await open(page);
  const linked = page.locator('.factory-group-bar--linked').first();
  const name = linked.locator('.factory-group-bar__name');
  const arrow = linked.locator('.factory-group-bar__arrow');
  await expect(name).toHaveCSS('text-decoration-line', 'none');
  const idle = await arrow.evaluate(el => getComputedStyle(el).color);
  await linked.locator('.factory-group-bar__link').hover();
  await expect(name).toHaveCSS('text-decoration-line', 'underline');
  expect(await arrow.evaluate(el => getComputedStyle(el).color)).not.toBe(idle);
  const fold = linked.locator('.factory-group-bar__fold');
  await fold.hover();
  await expect(name).toHaveCSS('text-decoration-line', 'none');
  await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
});

/* Opens the display menu's reminders view, in English or German. */
async function openReminders(page: Page) {
  await page.getByRole('button', { name: /^(Display options|Anzeigeoptionen):/ }).click();
  await page.getByRole('menuitemradio', { name: /^(Remind me later|Später erinnern)$/ }).click();
}

for (const [lang, until] of [['en', /^Until Sep 30, 2030, 12:00\sPM$/], ['de', /^Bis 30\.09\.2030, 12:00$/]] as const) {
  test(`the reminders view holds each "Until …" on one line in its wider time column, in ${lang}`, async ({ page }) => {
    await open(page, lang === 'en' ? '' : '?lang=' + lang);
    await openReminders(page);
    const rows = page.locator('.factory-library-row--reminder');
    await expect(rows).toHaveCount(2);
    await expect(rows.first().locator('time')).toHaveText(until);
    const lines = await rows.evaluateAll(els => els.map(row => {
      const column = row.querySelector<HTMLElement>('.factory-row__time')!;
      const time = column.querySelector('time')!;
      const lineHeight = parseFloat(getComputedStyle(time).lineHeight) || 18;
      return {
        row: row.getBoundingClientRect().height, columnWidth: column.getBoundingClientRect().width,
        fits: column.scrollWidth <= column.clientWidth, oneLine: time.getBoundingClientRect().height <= lineHeight + 1,
        chips: row.querySelector('.factory-row__chips')!.getBoundingClientRect().x,
      };
    }));
    for (const line of lines) {
      expect(line).toMatchObject({ row: 40, columnWidth: 190, fits: true, oneLine: true });
    }
    expect(lines[1].chips, 'the chips line up in one column').toBe(lines[0].chips);
  });
}

/* How far each shown row's kind chip, time and menu's place start from the row's right edge, to the pixel, and
   whether the row has a badge. A folder's row has no chip. */
async function rowColumns(page: Page) {
  return page.locator('[role="tabpanel"] .factory-library-row').evaluateAll(rows => rows.map(row => {
    const right = row.getBoundingClientRect().right;
    const from = (selector: string) => {
      const part = row.querySelector(selector);
      return part && Math.round(right - part.getBoundingClientRect().left);
    };
    return {
      badge: row.querySelector('[data-sync]') !== null,
      chips: from('.factory-row__chips'), time: from('.factory-row__time'), menu: from('.factory-library-row__menu'),
    };
  }));
}

for (const width of [620, 1280]) {
  for (const view of ['list', 'reminders view']) {
    test(`kind chips, dates and menus keep one column at ${width} px in the ${view}, with a Linear badge and without`, async ({ page }) => {
      await page.setViewportSize({ width, height: 720 });
      await open(page, '?sync=1');
      if (view === 'reminders view') await openReminders(page);
      await expect(page.locator('.factory-library-row--reminder')).toHaveCount(view === 'reminders view' ? 3 : 0);
      const rows = await rowColumns(page);
      expect(new Set(rows.map(row => row.badge)), 'the view holds rows of both kinds').toEqual(new Set([true, false]));
      /* The menu's 28 px place ends on the row's 22 px edge, and a 10 px gap keeps the time before it. */
      const time = 50 + 10 + (view === 'list' ? 112 : 190);
      const chips = time + 10 + (view === 'reminders view' && width === 620 ? 30 : 132);
      for (const { badge: _badge, ...columns } of rows) expect(columns).toEqual({ chips, time, menu: 50 });
      /* A narrow row drops the badge's word from view, and a screen reader still hears it. */
      const title = view === 'list' ? 'Retry policy' : 'Read the backoff notes again';
      const badge = page.getByRole('button', { name: 'Linear: Sync failed · ' + title });
      const word = await badge.locator('.factory-sync-word').boundingBox();
      if (width === 620) expect(word!.width).toBeLessThanOrEqual(1);
      else expect(word!.width).toBeGreaterThan(40);
      const [box, kind] = await Promise.all([badge.boundingBox(), page.locator('.factory-library-row', { has: badge })
        .locator('.factory-row__chips').boundingBox()]);
      expect(box!.height).toBe(20);
      expect(kind!.x - box!.x - box!.width, 'from the badge to the kind chip').toBeCloseTo(18, 0);
    });
  }
}

test('archived rows and folder rows keep the menu\'s place, so their chips and dates stay in the list\'s columns', async ({ page }) => {
  await open(page, '?folder=1');
  const place = { badge: false, chips: 314, time: 172, menu: 50 };
  const listed = await rowColumns(page);
  expect(listed).toContainEqual({ ...place, chips: null });
  for (const row of listed) expect(row).toEqual({ ...place, chips: row.chips && place.chips });
  await page.getByRole('tab', { name: /^Archived/ }).click();
  await expect(page.getByRole('button', { name: /^Restore · / }).first()).toBeVisible();
  for (const row of await rowColumns(page)) expect(row).toEqual(place);
});

test('a Sync failed badge says why on hover, shows its whole focus ring, and a click retries in place', async ({ page }) => {
  await open(page, '?sync=1');
  const badge = page.getByRole('button', { name: 'Linear: Sync failed · Retry policy' });
  const row = page.locator('.factory-library-row', { has: page.getByRole('button', { name: 'Retry policy', exact: true }) });
  await badge.hover();
  await expect(page.getByText('“images/backoff.png” didn’t upload. Click to retry.').filter({ visible: true })).toHaveCount(1);
  await expect(row.locator('.factory-row__context')).toHaveCSS('overflow', 'visible');
  await badge.click();
  await expect(row.locator('[data-sync="synced"]')).toBeVisible();
  await expect(page.getByRole('tab', { name: /^All/ })).toBeVisible();
});

test('an archived row shows Restore and Delete before its chip, and no unread dot', async ({ page }) => {
  await open(page, '?archived=1');
  const row = page.getByRole('tabpanel').locator('[data-page-id]', { hasText: 'Old plan for the sync retry' });
  await expect(row.getByText('Plan', { exact: true })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Restore · Old plan for the sync retry' })).toBeVisible();
  const remove = await row.getByRole('button', { name: 'Delete · Old plan for the sync retry' }).boundingBox();
  const chips = await row.locator('.factory-row__chips').boundingBox();
  expect(remove!.x + remove!.width).toBeLessThanOrEqual(chips!.x);
  await expect(row.locator('.factory-library-row__dot')).toHaveCount(0);
});

test('Delete names the file it leaves, and a long path wraps inside the dialog', async ({ page }) => {
  await open(page, '?archived=1&folder=1');
  await page.getByRole('button', { name: 'Delete · An archived source' }).click();
  const dialog = page.getByRole('dialog');
  const path = dialog.getByText(/^archive\/2025\/q4\/old\/drafts\/.*n10\.md$/);
  await expect(path).toBeVisible();
  expect(await path.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const [pathBox, dialogBox] = await Promise.all([path.boundingBox(), dialog.boundingBox()]);
  expect(pathBox!.x + pathBox!.width).toBeLessThanOrEqual(dialogBox!.x + dialogBox!.width);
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
  await expect(read).toHaveCSS('font-weight', '400');
  await expect(unread).toHaveCSS('font-weight', '500');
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

test('a folder\'s Sources show in its folder group, folded by subfolder, each file indented under its folder with its date', async ({ page }) => {
  // A fixed clock keeps "Dec 3" and "Dec 4" in this year, and the Log's time known.
  await page.clock.setFixedTime(new Date('2026-12-16T09:00:00'));
  await open(page, '?theme=dark&folder=1');
  await page.getByRole('tab', { name: /^Sources/ }).click();
  const panel = page.getByRole('tabpanel');
  const group = panel.locator('section[aria-label="notes"]');
  await expect(group.locator('.factory-group-bar')).toHaveText('notes 3');
  const folder = (name: string) => group.getByRole('button', { name: new RegExp(`^${name}, `) });
  await expect(folder('reports')).toHaveAccessibleName('reports, 1 page');
  await expect(folder('design')).toHaveAttribute('aria-expanded', 'false');
  await folder('reports').click();
  const flake = group.locator('[data-page-id]', { hasText: 'Login flake: the cookie parser throws' });
  await expect(flake.locator('time')).toHaveText('Dec 4');
  // The file's folders say where it is, so its row holds one line and names no path.
  await expect(flake.getByText('reports/2026-12-04-login-flake.md')).toHaveCount(0);
  const indent = (row: Locator) => row.locator('.factory-row__line').evaluate(el => parseFloat(getComputedStyle(el).paddingLeft));
  expect(await indent(flake)).toBe(await indent(group.locator('[data-row-key="folder:reports"]')) + 16);
  const heights = await Promise.all([flake, group.locator('[data-row-key="folder:reports"]')]
    .map(row => row.evaluate(el => el.getBoundingClientRect().height)));
  expect(heights[0], 'a file\'s row is as tall as its folder\'s').toBe(heights[1]);
  // The folder's icon and its caret sit centered on the row, as the board draws them.
  const tops = await group.locator('[data-row-key="folder:design"]').evaluate(el => {
    const top = (selector: string) => el.querySelector(selector)!.getBoundingClientRect().top;
    return [top('.factory-library-tree__caret'), top('.factory-library-tree__icon')];
  });
  expect(tops[1], 'the folder icon\'s top').toBe(tops[0]);
  const row = (title: string) => panel.locator('[data-page-id]', { hasText: title });
  await page.getByRole('tab', { name: /^Project notes/ }).click();
  await expect(row('README').getByText('README.md', { exact: true })).toBeVisible();
  await expect(row('README').locator('time')).toHaveText('Dec 3');
  await expect(row('Log').locator('time')).toHaveText('today, 9:00 AM');
});

test('the Images pill lists the image files in their folders, each row drawn as a read note\'s with the image icon and chip', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-16T09:00:00'));
  await open(page, '?theme=dark&folder=1&images=1');
  const panel = page.getByRole('tabpanel');
  const group = panel.locator('section[aria-label="notes"]');
  const row = (title: string) => group.locator('[data-page-id]', { hasText: title });
  const box = (part: Locator) => part.evaluate(el => { const { x, width, height } = el.getBoundingClientRect(); return { x, width, height }; });
  await page.getByRole('tab', { name: /^Sources/ }).click();
  await group.getByRole('button', { name: /^reports, / }).click();
  const note = row('Login flake: the cookie parser throws');
  const noteRow = await box(note);
  const noteChip = await box(note.locator('.factory-chip'));

  const tabs = await page.getByRole('tab').allTextContents();
  expect(tabs.slice(-3).map(tab => tab.replace(/\s+/g, ' '))).toEqual(['Sources 4', 'Images 5', 'Archived 2']);
  await page.getByRole('tab', { name: /^Images/ }).click();
  await expect(group.locator('.factory-group-bar')).toHaveText('notes 5');
  await expect(panel.locator('section')).toHaveCount(1);
  await expect(group.getByRole('button', { name: /^design, / })).toHaveCount(0);
  await expect(group.getByRole('button', { name: 'reports, 4 images' })).toBeVisible();
  await expect(group.locator('.factory-library-tree__count')).toHaveText('4');
  await group.getByRole('button', { name: 'reports, 4 images' }).click();
  const image = row('login-empty-cookie.png');
  await expect(image.locator('time')).toHaveText('Sat, Dec 12');
  await expect(image.locator('.factory-library-row__dot')).toHaveCount(0);
  expect(await box(image)).toEqual(noteRow);
  const chip = await box(image.locator('.factory-chip'));
  expect([chip.x, chip.height]).toEqual([noteChip.x, noteChip.height]);
  expect((await box(image.locator('.factory-library-row__book'))).width).toBe(14);
  await expect(image.locator('.factory-library-row__title')).toHaveCSS('font-weight', '400');
  // The files follow their folder's bar in the board's order, newest change first, and the root's own image comes last.
  const titles = group.locator('.factory-library-row__title');
  await expect.poll(async () => {
    const names = await titles.allTextContents();
    return [...names.slice(0, 2), ...names.slice(2, 4).sort(), ...names.slice(4)];
  }).toEqual([
    'export-timeout-trace.png', 'login-empty-cookie.png', 'login-flake-runs.gif', 'sync-retries.jpg', 'northwind-overview.png',
  ]);
});

/* A notes folder shaped as a big project's: 8,864 Sources, the largest
   folder `projects/atlas/analysis` with 618 files. */
test('opens a notes folder of 8,864 Sources and shows its first rows within a second, its folders folded with their counts', async ({ page }) => {
  await open(page, '?notes=1');
  await page.waitForFunction(() => performance.getEntriesByName('library-opened').length > 0);
  const opened = await page.evaluate(() => performance.getEntriesByName('library-opened')[0].duration);
  const group = page.getByRole('tabpanel').locator('section[aria-label="notes"]');
  await expect(group.locator('.factory-group-bar')).toHaveText('notes 8,864');
  await expect(page.getByRole('tab', { name: 'Sources 8,864' })).toBeVisible();
  await expect(group.getByRole('button', { name: /^projects, / })).toHaveAccessibleName('projects, 6,264 pages');
  await expect(group.getByRole('button', { name: /^ledger, / })).toHaveAccessibleName('ledger, 2,000 pages');
  // The folder's own files show under its bar; no folder's files load before it opens.
  expect(await group.locator('[data-page-id]').count()).toBe(20);
  test.info().annotations.push({ type: 'timing', description: `Library open with 8,864 folder Sources: ${opened.toFixed(0)} ms` });
  expect(opened).toBeLessThan(1000);
});

test.describe(() => {
  /* A busy CI runner can stretch one task past 50 ms, so a failure there runs
     once more. A list that draws too much fails both times. */
  test.describe.configure({ retries: process.env.CI ? 1 : 0 });

  test('opens a 618-file folder and scrolls to its end, showing every file, with no task over 50 ms', async ({ page }) => {
    test.setTimeout(60_000);
    await open(page, '?notes=1');
    await page.evaluate(() => {
      const tasks: number[] = [];
      (window as unknown as { longTasks: number[] }).longTasks = tasks;
      new PerformanceObserver(list => { for (const entry of list.getEntries()) tasks.push(entry.duration); })
        .observe({ type: 'longtask', buffered: false });
    });
    const group = page.getByRole('tabpanel').locator('section[aria-label="notes"]');
    for (const name of ['projects', 'atlas', 'analysis']) await group.getByRole('button', { name: new RegExp(`^${name}, `) }).click();
    const files = group.locator('[data-page-id]', { hasText: 'projects/atlas/analysis note' });
    await expect(files.first()).toBeVisible();
    /* The list draws only the rows in view, so each step scrolls a view down
       and keeps the files it drew, until the row that loads the rest is gone
       and the list's end is in view. */
    const seen = new Set<string>();
    const panel = page.getByRole('tabpanel');
    for (let step = 0; step < 400; step += 1) {
      for (const id of await files.evaluateAll(rows => rows.map(row => (row as HTMLElement).dataset.pageId!))) seen.add(id);
      const end = await panel.evaluate(element => {
        element.scrollTop += element.clientHeight - 80;
        return element.scrollTop + element.clientHeight >= element.scrollHeight - 1;
      });
      if (end && seen.size >= 618 && await group.locator('.factory-library-tree__more').count() === 0) break;
      await page.waitForTimeout(16);
    }
    expect(seen.size).toBe(618);
    await expect(group.locator('.factory-library-tree__more')).toHaveCount(0);
    const longTasks = await page.evaluate(() => (window as unknown as { longTasks: number[] }).longTasks);
    test.info().annotations.push({ type: 'timing', description: `Tasks over 50 ms while opening and scrolling 618 files: ${JSON.stringify(longTasks)}` });
    expect(longTasks).toEqual([]);
  });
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
      if (tab.getAttribute('aria-selected') === 'true' && document.querySelector('[role="tabpanel"] [data-row-key]')) break;
    }
    await new Promise(requestAnimationFrame);
    return performance.now() - start;
  }, name.source);
}

/* With every file from the folder missing, as when the folder moves away,
   one line counts them in place of a line and two buttons per page. */
for (const missing of [false, true]) {
  const which = missing ? ' whose folder files are all missing' : '';
  test(`opens 50,000 pages${which} and switches to each tab in under 2 seconds, drawing only the rows in view`, async ({ page }) => {
    test.setTimeout(60_000);
    await open(page, '?n=50000' + (missing ? '&missing=1' : ''));
    await page.waitForFunction(() => performance.getEntriesByName('library-opened').length > 0);
    const opened = await page.evaluate(() => performance.getEntriesByName('library-opened')[0].duration);
    await expect(page.getByRole('tab', { name: 'All 50,000' })).toBeVisible();
    if (missing) {
      await expect(page.getByText('47,000 pages’ files are missing on disk.')).toBeVisible();
      await expect(page.getByRole('button', { name: /^Restore file/ })).toHaveCount(0);
    }
    const timings: [string, number][] = [['open', opened]];
    for (const name of [/^Findings 1,000$/, /^Plans 1,000$/, /^Answers 1,000$/, /^Project notes 4$/, /^Sources 46,996$/, /^Archived 500$/, /^All 50,000$/]) {
      timings.push([name.source.slice(1, -1), await switchTab(page, name)]);
      const drawn = await page.locator('[role="tabpanel"] [data-page-id]').count();
      expect(drawn, `${name.source} draws only the rows in view`).toBeLessThan(60);
    }
    /* At the end of All, the work item groups lie wholly above the view, so
       they draw none of their rows, and the project's group draws its last. */
    const panel = page.getByRole('tabpanel');
    const groups = panel.locator('section[aria-label]');
    await panel.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await expect(groups.last().locator('[data-page-id]').last()).toBeInViewport();
    await expect(groups.first().locator('[data-page-id]')).toHaveCount(0);
    expect(await panel.locator('[data-page-id]').count(), 'the end of All draws only the rows in view').toBeLessThan(60);
    test.info().annotations.push({
      type: 'timing',
      description: `Library at 50,000 pages${which} (ms): ` + timings.map(([step, ms]) => `${step} ${ms.toFixed(0)}`).join(', '),
    });
    for (const [step, ms] of timings) expect(ms, step).toBeLessThan(2000);
  });
}

test('a folder page can preview, cancel, and then upload to a selected Linear ticket', async ({ page }) => {
  await open(page, '?theme=dark&folder=1&linear=local');
  await page.getByRole('tab', { name: /^Sources/ }).click();
  await page.getByRole('button', { name: /^design, / }).click();
  const actions = page.getByRole('button', { name: 'Page actions · Session store' });
  async function preview() {
    await actions.click();
    await page.getByRole('menuitem', { name: 'Upload to Linear…' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('A ticket or a project', { exact: true }).and(dialog.getByRole('textbox'))).toBeFocused();
    await expect(dialog.getByRole('button', { name: 'Upload', exact: true })).toBeDisabled();
    // A title longer than its row wraps. The icon and the status keep their size.
    const long = dialog.getByRole('button', { name: /NW-140/ });
    const [icon, status] = await Promise.all([long.locator('svg').boundingBox(), long.locator('small').boundingBox()]);
    expect(icon!.width).toBeCloseTo(14, 0);
    expect(status!.height).toBeLessThan(24);
    // A long image address wraps inside the dialog.
    await long.click();
    const alert = dialog.getByRole('alert');
    await expect(alert).toContainText('images.example.com');
    expect(await alert.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    expect((await alert.boundingBox())!.width).toBeLessThanOrEqual((await dialog.boundingBox())!.width);
    await dialog.getByRole('button', { name: /NW-131/ }).click();
    await expect(dialog.getByText(/session-flow.png/)).toBeVisible();
    return dialog;
  }
  const first = await preview();
  await first.getByRole('button', { name: 'Cancel' }).click();
  const second = await preview();
  await second.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Synced' })).toBeVisible();
  await expect(page.getByText('Open in Linear', { exact: true })).toBeVisible();
  for (const name of ['Session flow', 'Storage layout']) {
    const image = page.getByRole('img', { name, exact: true });
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(520);
  }
});

async function openLinked(page: Page, mode: string, lang = '') {
  // The list's own buttons cover its pills in a narrow window, so the page opens in a wide one.
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, '?theme=dark&folder=1&linear=' + mode + lang);
  await page.getByRole('tab', { name: /^Sources|^Quellen/ }).click();
  await page.getByRole('button', { name: /^design, / }).click();
  await page.getByRole('button', { name: 'Session store', exact: true }).click();
}

for (const width of [620, 760]) {
  test(`the page's Linear line stays one line at ${width} px, with a long project name and with a long reason`, async ({ page }) => {
    for (const mode of ['long-name', 'long-image', 'pending', 'stopped']) {
      await openLinked(page, mode);
      const details = page.getByRole('button', { name: 'Details', exact: true });
      if (await details.getAttribute('aria-expanded') === 'true') await details.click();
      await page.setViewportSize({ width, height: 800 });
      const line = page.locator('.library-linear-sync');
      const menu = line.getByRole('button', { name: 'Linear sync' });
      const box = (await line.boundingBox())!;
      expect(box.height).toBeLessThanOrEqual(32);
      expect(await line.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
      const end = (await menu.boundingBox())!;
      expect(end.x + end.width).toBeLessThanOrEqual(box.x + box.width);
      await expect(line.getByRole('link', { name: 'Open in Linear' })).toBeVisible();
    }
    await openLinked(page, 'long-image');
    await page.setViewportSize({ width, height: 800 });
    // The reason has no place to break. It wraps inside its tooltip and stays off the line.
    await page.getByRole('button', { name: 'Sync failed' }).hover();
    const tip = page.locator('[data-side]', { hasText: 'images.example.com' }).last();
    await expect(tip).toBeVisible();
    expect(await tip.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  });
}

test('the menu stops a sync and offers it again from the same ticket', async ({ page }) => {
  await openLinked(page, 'synced');
  const line = page.locator('.library-linear-sync');
  await line.getByRole('button', { name: 'Linear sync' }).click();
  await page.getByRole('menuitem', { name: 'Stop syncing' }).click();
  await expect(line).toContainText('Not synced');
  await expect(line.getByRole('link', { name: 'Open in Linear' })).toBeVisible();
  await line.getByRole('button', { name: 'Linear sync' }).click();
  await page.getByRole('menuitem', { name: 'Turn sync on' }).click();
  await expect(page.getByRole('dialog').getByText(/session-flow.png/)).toBeVisible();
});

test('the menu stays inside a narrow column beside Details, with the longest words', async ({ page }) => {
  await openLinked(page, 'long-image', '&lang=de');
  await page.setViewportSize({ width: 800, height: 800 });
  const column = (await page.locator('.library-page__col').boundingBox())!;
  expect(column.width, 'Details is open beside the page').toBeLessThan(500);
  const line = page.locator('.library-linear-sync');
  const menu = (await line.getByRole('button').last().boundingBox())!;
  expect(menu.x + menu.width).toBeLessThanOrEqual(column.x + column.width);
  expect(await line.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
});
