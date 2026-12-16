import { test, expect, type Locator, type Page } from '@playwright/test';

/* What Factory's parts hold fits inside their boxes, with the longest words
   they show, in a whole window's pane and in a split's. happy-dom has no
   layout, so these need a real browser. Set FACTORY_FIT_SHOTS=<dir> to also
   save a screenshot of each part. */

const WIDE = 1080;
const SPLIT = 520;

const box = async (locator: Locator) => (await locator.boundingBox())!;
const right = ({ x, width }: { x: number; width: number }) => x + width;
const bottom = ({ y, height }: { y: number; height: number }) => y + height;
/* Whether the text shows whole: nothing of it is wider than its box. */
const whole = (locator: Locator) => locator.evaluate(element => element.scrollWidth <= element.clientWidth);
/* Whether two boxes share any area. */
const overlap = (a: Awaited<ReturnType<typeof box>>, b: Awaited<ReturnType<typeof box>>) =>
  a.x < right(b) && b.x < right(a) && a.y < bottom(b) && b.y < bottom(a);

async function open(page: Page, query: string, width: number) {
  await page.goto(`/?part=${query}&width=${width}`);
  await expect(page.locator('body[data-ready]')).toBeAttached();
}

async function shot(page: Page, name: string) {
  const dir = process.env.FACTORY_FIT_SHOTS;
  if (dir) await page.getByTestId('pane').screenshot({ path: `${dir}/${name}.png` });
}

/* No part of `container` shows past its right edge, and it has nothing to
   scroll sideways. What a part's own box cuts ends where that box does. */
async function expectInside(container: Locator) {
  const past = await container.evaluate(element => {
    const edge = element.getBoundingClientRect().right + 0.5;
    const shownRight = (child: Element) => {
      let end = child.getBoundingClientRect().right;
      for (let parent = child.parentElement; parent && parent !== element; parent = parent.parentElement) {
        if (getComputedStyle(parent).overflowX !== 'visible') end = Math.min(end, parent.getBoundingClientRect().right);
      }
      return end;
    };
    return [...element.querySelectorAll('*')].filter(child => child.getBoundingClientRect().width > 1 && shownRight(child) > edge)
      .map(child => `${child.tagName.toLowerCase()}.${child.getAttribute('class')}`);
  });
  expect(past).toEqual([]);
  expect(await container.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
}

for (const width of [WIDE, SPLIT]) {
  for (const agents of [false, true]) {
    const named = agents ? ', with each row naming its agent' : '';
    test(`History in a ${width}px pane keeps each time clear of what follows it${named}`, async ({ page }) => {
      await open(page, agents ? 'history&agents=1' : 'history', width);
      await shot(page, `history-${width}${agents ? '-agents' : ''}`);
      const rows = page.locator('.factory-answer');
      await expect(rows).toHaveCount(3);
      const lefts = new Set<number>();
      for (const row of await rows.all()) {
        const time = row.locator('.factory-answer__time');
        const kind = row.locator('.factory-answer__kind');
        expect(await whole(time)).toBe(true);
        expect(overlap(await box(time), await box(kind))).toBe(false);
        expect(right(await box(time))).toBeLessThanOrEqual((await box(kind)).x);
        lefts.add(Math.round((await box(kind)).x));
        expect((await box(row.locator('.factory-answer__question'))).width).toBeGreaterThanOrEqual(144);
      }
      expect(lefts.size).toBe(1);
      await expectInside(page.locator('.factory-answers__list'));
    });
  }

  test(`a repeated agent's card in a ${width}px pane holds its count, both buttons and its ask`, async ({ page }) => {
    await open(page, 'repeated', width);
    await shot(page, `repeated-${width}`);
    const group = page.locator('.factory-asks__repeated');
    await expect(group).toContainText('3 asks are waiting.');
    for (const name of ['Open the agent', 'Stop now']) {
      const button = group.locator('.factory-asks__agent-actions').getByRole('button', { name });
      await expect(button).toBeVisible();
      expect(await whole(button)).toBe(true);
    }
    expect((await box(group.locator('.factory-ask-row__text'))).width).toBeGreaterThanOrEqual(80);
    await expectInside(page.locator('.factory-ask-rows__list'));
  });

  test(`a refused plan in a ${width}px pane says so under its row`, async ({ page }) => {
    await open(page, 'refused', width);
    await shot(page, `refused-${width}`);
    const line = page.getByRole('note');
    await expect(line).toHaveText('An approval for this plan came from outside this window. Cowork refused it, and the plan still waits for you.');
    expect((await box(line)).y).toBeGreaterThanOrEqual(bottom(await box(page.locator('.factory-ask-row').first())) - 0.5);
    await expectInside(page.locator('.factory-ask-rows__list'));
  });
}

for (const width of [WIDE, SPLIT]) {
  for (const tab of ['open', 'done']) {
    test(`the Work items list's ${tab} rows in a ${width}px pane show each time whole`, async ({ page }) => {
      await open(page, `work&tab=${tab}`, width);
      await shot(page, `work-${tab}-${width}`);
      const times = page.locator('.factory-work-row .factory-row__time');
      await expect(times).toHaveCount(2);
      await expect(times.getByRole('button', { name: 'Reopen' })).toHaveCount(tab === 'done' ? 2 : 0);
      for (const time of await times.all()) {
        await expectInside(time);
        expect(await whole(time.locator('.factory-work-row-time'))).toBe(true);
        for (const words of await time.locator('.factory-time, .btn').all()) expect(await whole(words)).toBe(true);
      }
      if (tab === 'done') return;
      await expect(page.locator('.factory-time--words')).toContainText('added today');
      const waiting = page.locator('.factory-work-row', { hasText: 'Keep the nightly import' });
      expect((await box(waiting.locator('.factory-row__time'))).width).toBe(112);
    });
  }

  test(`the coordinator's open questions in a ${width}px pane are rows of the Needs you group, with no card`, async ({ page }) => {
    await open(page, 'work&tab=open&asks=1', width);
    await shot(page, `work-asks-${width}`);
    const rows = page.getByRole('region', { name: 'Needs you' }).locator('.factory-request-row');
    await expect(rows).toHaveCount(2);
    await expect(page.locator('.factory-ask')).toHaveCount(0);
    const [long, short] = [rows.first(), rows.last()];
    /* The short question takes the row's two lines in 44px; the long one wraps under its name, and its hover holds it whole. */
    expect(Math.round((await box(short)).height)).toBe(44);
    expect((await box(long)).y + (await box(long)).height).toBeLessThanOrEqual((await box(short)).y + 0.5);
    expect(await whole(short.locator('.factory-ask-row__text'))).toBe(true);
    /* The long one's hint, the app's own, holds it whole beside its line, where a native title could open at the window's top left. */
    const line = long.locator('.factory-ask-row__text');
    await expect(line).not.toHaveAttribute('title');
    await line.hover();
    const hint = page.locator('[data-side]', { hasText: /first invoice on the next night\?$/ }).last();
    await expect(hint).toBeVisible();
    const [lineBox, hintBox] = [await box(line), await box(hint)];
    expect(Math.abs(hintBox.x - lineBox.x), 'the hint starts at the line').toBeLessThan(4);
    const gap = hintBox.y >= bottom(lineBox) ? hintBox.y - bottom(lineBox) : lineBox.y - bottom(hintBox);
    expect(gap, 'the hint sits just over or under the line').toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(12);
    await page.mouse.move(0, 0);
    for (const row of [long, short]) {
      await expect(row.getByRole('button', { name: 'Coordinator · p1' })).toBeVisible();
      await expectInside(row);
    }
  });

  test(`a work item's long title in a ${width}px pane shows whole, with its buttons whole beside or under it`, async ({ page }) => {
    await open(page, 'title', width);
    await shot(page, `title-${width}`);
    const row = page.locator('.factory-wi-title');
    const heading = row.locator('.factory-wi-title__heading');
    await expect(heading).toContainText('halfway through a page of invoices');
    expect(await whole(heading)).toBe(true);
    expect(await whole(heading.locator('.factory-wi-title__name'))).toBe(true);
    const actions = await box(row.locator('.factory-wi-title__actions'));
    expect(overlap(await box(heading), actions)).toBe(false);
    if (width === SPLIT) expect(actions.y).toBeGreaterThanOrEqual(bottom(await box(heading)));
    await expectInside(row);
  });
}

test("the Agents list shows a limited agent's whole state, and keeps the other rows' column", async ({ page }) => {
  await open(page, 'agents', WIDE);
  await shot(page, 'agents-1080');
  const limited = page.locator('.factory-agents__state', { hasText: 'no news since' });
  expect(await whole(limited)).toBe(true);
  const row = page.locator('.factory-row', { has: limited });
  expect(right(await box(limited))).toBeLessThanOrEqual((await box(row.locator('.factory-agents__step'))).x);
  const other = page.locator('.factory-agents__state:not(.factory-agents__state--limited)');
  expect((await box(other)).width).toBe(190);
});

test("Settings' Projects draws its 22px heading over one bordered box, and a long name stays inside it", async ({ page }) => {
  await open(page, 'projects', SPLIT);
  await shot(page, 'projects-520');
  expect(await page.getByRole('heading', { name: 'Projects' }).evaluate(element => getComputedStyle(element).fontSize)).toBe('22px');
  const list = page.getByRole('list');
  expect(await list.evaluate(element => {
    const { borderTopWidth, borderTopStyle, borderTopLeftRadius } = getComputedStyle(element);
    return [borderTopWidth, borderTopStyle, borderTopLeftRadius];
  })).toEqual(['1px', 'solid', '12px']);
  await expectInside(list);
});

test("the side bar's notice sits over the account and the icons, which keep their own row", async ({ page }) => {
  await open(page, 'foot', WIDE);
  await shot(page, 'foot');
  const foot = page.locator('.anton-sidebar__footer');
  const row = foot.locator('.anton-sidebar__footer-row');
  expect(bottom(await box(foot.getByRole('status')))).toBeLessThanOrEqual((await box(row)).y);
  const controls = await Promise.all((await row.getByRole('button').all()).map(box));
  expect(controls.length).toBeGreaterThanOrEqual(2);
  controls.forEach((control, index) => controls.slice(index + 1).forEach(next => expect(overlap(control, next)).toBe(false)));
  await expectInside(foot);
});

test("a hosted agent's Chat in a split gives each prompt its line in the rail, and Send its whole place", async ({ page }) => {
  await open(page, 'chat', SPLIT);
  const entries = page.locator('.factory-chat-outline__entry');
  await expect(entries).toHaveCount(3);
  await shot(page, 'chat-520');
  for (const entry of await entries.all()) {
    const line = await box(entry.locator('.factory-chat-outline__line'));
    expect(line.width).toBeGreaterThan(60);
    expect(overlap(line, await box(entry.locator('.factory-chat-outline__time')))).toBe(false);
  }
  await expectInside(page.locator('.factory-chat-outline'));
  const composer = page.locator('.factory-hosted-chat__composer');
  await expectInside(composer);
  for (const words of ['Claude · your sign-in', 'Opus 5.5', 'High']) expect(await whole(composer.getByText(words, { exact: true }))).toBe(true);
  expect(await whole(composer.locator('button[role="combobox"] .truncate'))).toBe(true);
  const send = await box(composer.locator('.send-slot'));
  const frame = await box(composer.locator('.composer-frame'));
  expect(send.width).toBe(30);
  expect(right(send)).toBeLessThanOrEqual(right(frame));
  expect(bottom(send)).toBeLessThanOrEqual(bottom(frame));
});

test('the composer stays at the foot of a Chat whose read failed', async ({ page }) => {
  await open(page, 'chat&read=failed', WIDE);
  await expect(page.locator('.factory-chat__failed')).toBeVisible();
  await shot(page, 'chat-failed-1080');
  const main = await box(page.locator('.factory-hosted-chat__main'));
  expect(bottom(await box(page.locator('.factory-hosted-chat__composer')))).toBeCloseTo(bottom(main), 0);
});
