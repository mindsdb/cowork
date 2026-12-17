import { expect, test, type Locator, type Page } from '@playwright/test';

/*
 * The work item page's layout, measured in a real browser on the boards'
 * findings scene (visual-fixtures/factory-work-item-scenes.ts): the two
 * halves of 50%, the cards in columns of at least 360px, one column under
 * 900px of page in the page's own order, the rows' and the Description's
 * gaps, the right half once nothing waits, and the Description's fold and
 * editor in Edit. The boards' clock is 4:41:30 PM on Tue 1 Dec 2026, in the page's
 * time zone (the config's).
 */

const BOARD_TIME = new Date('2026-12-01T16:41:30-05:00');

/* The parts of the page, in the order a narrow page draws them. */
const PARTS = ['.factory-wi__waits', '.factory-wi__main:not([hidden])', '.factory-wi-agents', '.factory-wi__cards', '.factory-wi__details'];

/* A cold server compiles the page's modules on the first load, which the
   fixture imports only once its language loads, so the load event comes
   before them. One load here, with time for that, lets each test measure a
   warm page. */
test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(180_000);
  const page = await browser.newPage({ baseURL: testInfo.project.use.baseURL });
  await page.goto('/?scene=findings');
  await expect(page.locator('.factory-wi-agent')).toHaveCount(5, { timeout: 170_000 });
  await page.close();
});

async function open(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await page.clock.setFixedTime(BOARD_TIME);
  await page.goto('/?scene=findings');
  await expect(page.locator('.factory-wi-agent')).toHaveCount(5, { timeout: 20_000 });
  await expect(page.locator('.factory-wi').getByRole('group', { name: 'Findings', exact: true })).toBeVisible();
  await expect(page.locator('.factory-wi__waits .factory-ask-row')).toHaveCount(1);
  await expect(page.locator('.factory-wi-description').getByRole('heading', { name: 'Story' })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error('The part has no box.');
  return rect;
}

/* The Description's caption, "Shared · Edit · History", under its text or
   its editor, and the section above it. */
async function captionGap(page: Page): Promise<number> {
  const description = page.locator('.factory-wi-description');
  const section = await box(description.locator('section[tabindex="-1"]'));
  const caption = await box(description.locator('.factory-panel-card__body')
    .getByRole('button', { name: /^(click to edit|Done)$/ }).locator('..'));
  return caption.y - (section.y + section.height);
}

/* The color a theme token resolves to on this page. */
async function tokenColor(page: Page, token: string): Promise<string> {
  return page.evaluate(name => {
    const probe = document.createElement('span');
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);
}

test('splits the page into two halves of 50% at 1,440, with what waits on you over the agents in the right half', async ({ page }) => {
  await open(page, 1440, 1610);
  const halves = await box(page.locator('.factory-wi__halves'));
  const left = await box(page.locator('.factory-wi__left'));
  const waits = await box(page.getByRole('region', { name: 'What waits on you' }));
  const right = await box(page.getByRole('complementary', { name: 'The agents, the findings and the details' }));
  expect(left.width).toBeCloseTo(halves.width / 2, 0);
  expect(right.width).toBeCloseTo(halves.width / 2, 0);
  expect(right.x).toBeCloseTo(left.x + left.width, 0);
  expect([waits.x, waits.width]).toEqual([right.x, right.width]);
  expect(right.y).toBeCloseTo(waits.y + waits.height, 0);
  /* The asks' head starts 18px under the pills' rule, and the agents 14px
     under the asks' box. */
  const head = await box(page.locator('.factory-wi__waits .factory-ask-rows__head'));
  const asks = await box(page.locator('.factory-wi__waits .factory-ask-rows__list'));
  const agents = await box(page.locator('.factory-wi').getByRole('region', { name: 'Agents', exact: true }));
  expect(head.y - waits.y).toBeCloseTo(18, 0);
  expect(agents.y - (asks.y + asks.height)).toBeCloseTo(14, 0);
});

test("hides what waits on you once nothing waits, and starts the agents 18px under the pills' rule", async ({ page }) => {
  await open(page, 1440, 1610);
  /* The host always draws the box's wrappers, and with nothing waiting each
     one is empty. */
  const waits = page.locator('.factory-wi__waits');
  await waits.locator(':scope > *').evaluateAll(nodes => nodes.forEach(node => node.replaceChildren()));
  await expect(waits).toHaveCSS('display', 'none');
  /* Both halves start under the pills' rule. */
  const left = await box(page.locator('.factory-wi__left'));
  const right = await box(page.getByRole('complementary', { name: 'The agents, the findings and the details' }));
  const agents = await box(page.locator('.factory-wi').getByRole('region', { name: 'Agents', exact: true }));
  expect(right.y).toBeCloseTo(left.y, 0);
  expect(agents.y - right.y).toBeCloseTo(18, 0);
});

test('keeps each half scrolling on its own in a short window, the right half as one', async ({ page }) => {
  await open(page, 1440, 700);
  const halves = page.locator('.factory-wi__halves');
  const bounds = await box(halves);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(700);
  const sizes = await halves.evaluate(node => [node.scrollHeight, node.clientHeight]);
  expect(sizes[0]).toBeGreaterThan(sizes[1]);
  /* Scrolling the right half moves what waits on you with the agents, and
     leaves the left half where it is. */
  const waits = page.getByRole('region', { name: 'What waits on you' });
  const agents = page.locator('.factory-wi').getByRole('region', { name: 'Agents', exact: true });
  const left = page.locator('.factory-wi__left');
  const before = { waits: await box(waits), agents: await box(agents), left: await box(left) };
  await halves.evaluate(node => { node.scrollTop = 200; });
  const after = { waits: await box(waits), agents: await box(agents), left: await box(left) };
  expect(before.waits.y - after.waits.y).toBeCloseTo(200, 0);
  expect(before.agents.y - after.agents.y).toBeCloseTo(200, 0);
  expect([after.left.y, after.left.height]).toEqual([before.left.y, before.left.height]);
  expect(before.left.height).toBeCloseTo(await halves.evaluate(node => node.clientHeight), 0);
  /* The left half's view scrolls inside it. */
  const main = page.locator('.factory-wi__main:not([hidden])');
  await expect(main).toHaveCSS('overflow-y', 'auto');
  await expect(main).toHaveCSS('overscroll-behavior-y', 'contain');
});

test('flows the cards into columns of at least 360px: one at 1,440, two at 1,920', async ({ page }) => {
  await open(page, 1440, 1610);
  const cards = page.locator('.factory-wi__cards');
  await expect(cards).toHaveCSS('column-width', '360px');
  await expect(cards).toHaveCSS('column-count', '4');
  const lefts = async () => new Set(await cards.locator(':scope > *').evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().left))));
  expect((await lefts()).size).toBe(1);
  await open(page, 1920, 1200);
  expect((await lefts()).size).toBe(2);
  const widths = await cards.locator(':scope > *').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width));
  for (const width of widths) expect(width).toBeGreaterThanOrEqual(360);
});

test("draws each agent's row with no empty context, its state 168px wide before the time, and an ask's kind 64px wide", async ({ page }) => {
  await open(page, 1920, 1200);
  const contexts = await page.locator('.factory-wi-agent .factory-row__context').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).display));
  expect(contexts).toEqual(Array(5).fill('none'));
  const row = page.locator('.factory-wi-agent').filter({ hasText: 'Review' });
  const state = await box(row.locator('.factory-wi-agent__state'));
  const time = await box(row.locator('.factory-row__time'));
  /* The state's 168px, a 10px gap and every row's 112px time column. */
  expect(state.width).toBeCloseTo(168, 0);
  expect(time.x + time.width - state.x).toBeCloseTo(290, 0);
  await expect(row.locator('.factory-wi-agent__state')).toHaveText('Waiting on you');
  /* A sign-off today shows whole, as every Factory date reads it. */
  await expect(page.locator('.factory-wi-agent__state[data-state="signed_off"]')).toHaveText(/^Signed off today, \d/);
  const cut = await page.locator('.factory-wi-agent__state').evaluateAll(nodes => nodes.filter(node => node.scrollWidth > node.clientWidth).map(node => node.textContent));
  expect(cut).toEqual([]);
  /* So does the widest, at the longest clock. */
  const widest = await page.locator('.factory-wi-agent__state[data-state="signed_off"]').evaluate(node => {
    node.textContent = 'Signed off today, 12:59 PM';
    return [node.scrollWidth, node.clientWidth];
  });
  expect(widest[0]).toBeLessThanOrEqual(widest[1]);
  /* The chips follow the name after one gap. */
  const name = await box(row.locator('.factory-row__name'));
  const chips = await box(row.locator('.factory-row__chips'));
  expect(chips.x).toBeGreaterThan(name.x);
  const kind = page.locator('.factory-wi__waits .factory-ask-row__kind');
  await expect(kind).toHaveCSS('width', '64px');
  await expect(kind).toHaveText('Sign-off');
});

/* Plan, Build and Review with all four chips (&chips=full), measured with the
   agents' list at a set width: the window sets it in the app, and a split or
   the rail moves it. */
async function openFullChips(page: Page, language = 'en') {
  await page.addInitScript(lang => localStorage.setItem('cowork.language', lang), language);
  await page.setViewportSize({ width: 1920, height: 1200 });
  await page.clock.setFixedTime(BOARD_TIME);
  await page.goto('/?scene=findings&chips=full');
  await expect(page.locator('html')).toHaveAttribute('lang', language);
  await expect(page.locator('.factory-wi-agent:has(.factory-row__chips > :nth-child(4))')).toHaveCount(3, { timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
}

interface AgentRowBox {
  name: string;
  /* The name shows with no ellipsis. */
  whole: boolean;
  chips: number;
  height: number;
  /* The chips start under the name, not beside it. */
  chipsUnder: boolean;
  /* From the name's left edge to the chips'. */
  chipsIndent: number;
  /* From the last chip's right edge to the row's 22px padding. */
  chipsRoom: number;
  /* From the state's left edge to the row's padding. */
  stateToEnd: number;
  /* How far the name's, the state's and the time's centers sit apart. */
  centersApart: number;
}

/* Each row's parts, with the list `width` wide, or as the window draws it. */
async function agentRows(page: Page, width?: number): Promise<AgentRowBox[]> {
  const list = page.locator('.factory-wi-agents');
  if (width !== undefined) {
    await list.evaluate((node, px) => { node.style.width = px + 'px'; }, width);
    expect((await box(list)).width).toBe(width);
  }
  return page.locator('.factory-wi-agent').evaluateAll(rows => rows.map(row => {
    const part = (selector: string) => {
      const node = row.querySelector<HTMLElement>(selector);
      if (!node) throw new Error('The row has no ' + selector);
      return node;
    };
    const name = part('.factory-row__name');
    const chips = [...part('.factory-row__chips').children].map(chip => chip.getBoundingClientRect());
    const nameBox = name.getBoundingClientRect();
    const end = row.getBoundingClientRect().right - 22;
    const centers = [nameBox, part('.factory-wi-agent__state').getBoundingClientRect(), part('.factory-time').getBoundingClientRect()]
      .map(rect => rect.top + rect.height / 2);
    return {
      name: name.textContent ?? '', whole: name.scrollWidth <= name.clientWidth, chips: chips.length,
      height: row.getBoundingClientRect().height, chipsUnder: chips[0].top >= nameBox.bottom, chipsIndent: chips[0].left - nameBox.left,
      chipsRoom: end - chips[chips.length - 1].right, stateToEnd: end - part('.factory-wi-agent__state').getBoundingClientRect().left,
      centersApart: Math.max(...centers) - Math.min(...centers),
    };
  }));
}

/* What holds for every row at every width: the whole name, the chips inside
   the row, and the state's column, 290px before the row's padding. */
function expectWholeRows(rows: AgentRowBox[], at: string) {
  expect(rows.filter(row => !row.whole).map(row => row.name), at).toEqual([]);
  for (const row of rows) {
    expect(row.chipsRoom, `${row.name}, ${at}`).toBeGreaterThanOrEqual(0);
    expect(row.stateToEnd, `${row.name}, ${at}`).toBeCloseTo(290, 0);
  }
}

test("shows each agent's whole name beside all four chips at 1,920, where the list is 785px", async ({ page }) => {
  await openFullChips(page);
  expect(Math.abs((await box(page.locator('.factory-wi-agents'))).width - 785)).toBeLessThanOrEqual(2);
  const rows = await agentRows(page);
  expect(rows.filter(row => row.chips === 4).map(row => row.name).sort()).toEqual(['Build', 'Plan', 'Review']);
  expectWholeRows(rows, 'at 1,920');
});

for (const width of [660, 785, 1000]) {
  test(`shows Plan, Build and Review whole in a ${width}px list with all four chips`, async ({ page }) => {
    await openFullChips(page);
    const rows = await agentRows(page, width);
    expectWholeRows(rows, `${width}px`);
    for (const row of rows) {
      /* The chips start under the name's first letter once they wrap, and
         the first line's parts stay level either way. */
      if (row.chipsUnder) expect(row.chipsIndent, row.name).toBeCloseTo(0, 0);
      expect(row.centersApart, row.name).toBeLessThanOrEqual(1);
    }
    const four = rows.filter(row => row.chips === 4);
    expect(four.map(row => row.chipsUnder)).toEqual(Array(3).fill(width < 1000));
    if (width === 1000) expect(four.map(row => row.height)).toEqual(Array(3).fill(40));
  });
}

/* In every language, since the names and the chips are far wider in some. */
for (const language of ['en', 'de', 'es', 'fr', 'it', 'ja', 'ko', 'pt-BR', 'zh-CN']) {
  test(`keeps every agent's name whole at each list width in ${language}`, async ({ page }) => {
    await openFullChips(page, language);
    for (let width = 600; width <= 1100; width += 20) expectWholeRows(await agentRows(page, width), `${width}px`);
  });
}

/* Build's three chips start with "Claude · your sign-in · Opus 5.5", the
   harness menu's name for its path. Beside "Build" they fill the 785px list
   to the pixel with macOS's Inter, and Linux draws them a little wider, so
   that row may move its chips under its name, as any row does when they
   don't fit. */
test("keeps the boards' rows of up to two chips on one 40px line at 1,920, and moves three that don't fit under the name", async ({ page }) => {
  await open(page, 1920, 1200);
  const rows = await agentRows(page);
  expect(Math.max(...rows.map(row => row.chips))).toBe(3);
  expectWholeRows(rows, 'at 1,920');
  for (const row of rows) {
    if (row.chips < 3) expect([row.chipsUnder, row.height], row.name).toEqual([false, 40]);
    else if (row.chipsUnder) expect(row.chipsIndent, row.name).toBeCloseTo(0, 0);
    else expect(row.height, row.name).toBe(40);
  }
});

test('moves every row\'s chips to a line of their own under 660px of list, whatever their number', async ({ page }) => {
  await open(page, 1920, 1200);
  const rows = await agentRows(page, 659);
  expect(rows.map(row => row.chipsUnder)).toEqual(Array(5).fill(true));
  for (const row of rows) expect(row.chipsIndent, row.name).toBeCloseTo(0, 0);
  expect((await agentRows(page, 660)).some(row => !row.chipsUnder)).toBe(true);
});

/* The waiting row's kind, "Sign-off" as the boards draw it, shows whole in
   every language: in its 64px column, or up to 84px for a longer word, as
   Italian's "Approvazione". */
for (const language of ['de', 'es', 'fr', 'it', 'ja', 'ko', 'pt-BR', 'zh-CN']) {
  test(`shows a sign-off's whole kind in ${language}`, async ({ page }) => {
    await page.addInitScript(lang => localStorage.setItem('cowork.language', lang), language);
    await page.setViewportSize({ width: 1440, height: 1610 });
    await page.clock.setFixedTime(BOARD_TIME);
    await page.goto('/?scene=findings');
    await expect(page.locator('.factory-wi-agent')).toHaveCount(5, { timeout: 20_000 });
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    await page.evaluate(() => document.fonts.ready);
    const kind = await page.locator('.factory-wi__waits .factory-ask-row__kind').evaluate(node => [node.scrollWidth, node.clientWidth]);
    expect(kind[0]).toBeLessThanOrEqual(kind[1]);
    expect(kind[1]).toBeGreaterThanOrEqual(64);
    expect(kind[1]).toBeLessThanOrEqual(84);
  });
}

test("fits each agent's state in its 168px column in French, the longest words", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('cowork.language', 'fr'));
  await page.setViewportSize({ width: 1440, height: 1610 });
  await page.clock.setFixedTime(BOARD_TIME);
  await page.goto('/?scene=findings');
  const states = page.locator('.factory-wi-agent__state');
  await expect(states.first()).toHaveText('En attente de vous', { timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('.factory-wi-agent__state[data-state="signed_off"]')).toHaveText(/^Validé aujourd’hui, \d/);
  const cut = await states.evaluateAll(nodes => nodes.filter(node => node.scrollWidth > node.clientWidth).map(node => node.textContent));
  expect(cut).toEqual([]);
});

test('puts the caption 10px under the Description in Read and in Edit', async ({ page }) => {
  await open(page, 1440, 1610);
  expect(await captionGap(page)).toBeCloseTo(10, 0);
  const head = page.locator('.factory-wi-description .factory-panel-card__head');
  await head.getByRole('button', { name: 'Edit' }).click();
  await expect(page.getByRole('textbox', { name: 'Markdown' })).toBeVisible();
  expect(await captionGap(page)).toBeCloseTo(10, 0);
});

test('folds the Description to its head during Edit, and unfolds it to fill the half again', async ({ page }) => {
  await open(page, 1440, 1610);
  const description = page.locator('.factory-wi-description');
  const head = description.locator('.factory-panel-card__head');
  await head.getByRole('button', { name: 'Edit' }).click();
  const editor = page.getByRole('textbox', { name: 'Markdown' });
  await expect(editor).toBeVisible();
  const fold = description.getByRole('button', { name: 'Description', exact: true });
  await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await expect(editor).toBeHidden();
  /* The folded card is its head and the card's own padding and border. */
  const inset = await description.locator(':scope > .factory-panel-card').evaluate(node => {
    const style = getComputedStyle(node);
    return [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth]
      .reduce((sum, value) => sum + parseFloat(value), 0);
  });
  expect((await box(description)).height).toBeCloseTo((await box(head)).height + inset, 0);
  await fold.click();
  await expect(editor).toBeVisible();
  const main = await box(page.locator('.factory-wi__main:not([hidden])'));
  expect((await box(description)).height).toBeGreaterThan(main.height / 2);
});

test('draws one column under 900px of page, in the order the page holds its parts', async ({ page }) => {
  await open(page, 1000, 2400);
  expect((await box(page.locator('.factory-wi'))).width).toBeLessThan(900);
  await expect(page.locator('.factory-wi__halves')).toHaveCSS('flex-direction', 'column');
  const domOrder = await page.locator(PARTS.join(', ')).evaluateAll((nodes, parts) =>
    nodes.map(node => parts.findIndex(part => node.matches(part))), PARTS);
  expect(domOrder).toEqual([0, 1, 2, 3, 4]);
  const tops = [];
  for (const part of PARTS) tops.push((await box(page.locator(part))).y);
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  /* Each part sits on the page's 22px gutter, and the agents run edge to edge. */
  const halves = await box(page.locator('.factory-wi__halves'));
  for (const part of [PARTS[0], PARTS[1], PARTS[3], PARTS[4]]) expect((await box(page.locator(part))).x).toBeCloseTo(halves.x + 22, 0);
  expect((await box(page.locator(PARTS[2]))).x).toBeCloseTo(halves.x, 0);
});

test("keeps the Description's editor at least 8rem tall in one column, with one line in it", async ({ page }) => {
  await open(page, 1000, 2400);
  await page.locator('.factory-wi-description .factory-panel-card__head').getByRole('button', { name: 'Edit' }).click();
  const editor = page.getByRole('textbox', { name: 'Markdown' });
  await expect(editor).toBeVisible();
  /* The ticket's text is far taller than 8rem, and one line is not. */
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('One line.');
  await expect(editor).toHaveText('One line.');
  const frame = await box(page.locator('.factory-wi-description .min-h-32'));
  expect(frame.height).toBeGreaterThanOrEqual(128);
});

test("draws a disabled head action in the muted ink with no hand, and a ticked box in the solid accent with its check cut out", async ({ page }) => {
  await open(page, 1440, 1610);
  const edit = page.locator('.factory-wi-description .factory-panel-card__head').getByRole('button', { name: 'Edit' });
  await edit.evaluate(node => { (node as HTMLButtonElement).disabled = true; });
  await expect(edit).toHaveCSS('color', await tokenColor(page, '--ink-4'));
  await expect(edit).toHaveCSS('cursor', 'default');
  const tick = page.locator('.factory-wi-description .task-list-item input[type="checkbox"]').first();
  await tick.evaluate(node => { (node as HTMLInputElement).checked = true; });
  await expect(tick).toHaveCSS('background-color', await tokenColor(page, '--accent-solid'));
  expect(await tick.evaluate(node => getComputedStyle(node).maskImage)).toContain('url(');
  /* The check's layer cut out of the full box's layer. */
  await expect(tick).toHaveCSS('mask-composite', 'exclude, exclude');
});
