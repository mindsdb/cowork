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

test('a folder page names its file on the gray line, cut at its end on one line, and its date in the time column', async ({ page }) => {
  // A fixed clock keeps "Dec 3" and "Dec 4" in this year, and the Log's time known.
  await page.clock.setFixedTime(new Date('2026-12-16T09:00:00'));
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
  /* The long path leaves its row as tall as a short path's. Note 9 is its
     group's last row, which alone also draws the group's bottom border, so
     each row is measured inside its borders. */
  const inside = (title: string) => row(title).evaluate(el => {
    const style = getComputedStyle(el);
    return el.getBoundingClientRect().height - parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth);
  });
  expect(await inside('Note 9')).toBe(await inside('Login flake: the cookie parser throws'));
  await page.getByRole('tab', { name: /^Project notes/ }).click();
  await expect(row('README').getByText('README.md', { exact: true })).toBeVisible();
  await expect(row('README').locator('time')).toHaveText('Dec 3');
  await expect(row('Log').locator('time')).toHaveText('today, 9:00 AM');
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
