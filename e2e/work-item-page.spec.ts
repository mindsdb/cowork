import { expect, test, type Locator, type Page } from '@playwright/test';
import { buttonRow } from './helpers/button-row';

/*
 * The work item page's layout, measured in a real browser on the boards'
 * scenes (visual-fixtures/factory-work-item-scenes.ts).
 *
 * ENG-5776's wi- scenes, at 11:02 AM on Tue 1 Dec 2026: the page opens on
 * Overview with the session window's terminal on the left and the work
 * item's document on the right, the stage row keeps one box on every tab,
 * Terminal and Chat share one window, the question shows in the stage row
 * and nothing of Cowork's draws over the terminal, scrolling the document
 * leaves the terminal be, a line typed into the document saves itself, and
 * a narrow page is one column with the window at least 8 rows tall.
 *
 * The findings scene, at 4:41:30 PM on Tue 1 Dec 2026: the cards in columns
 * of at least 360px under Overview's document, the agents' rows, one column
 * under 900px of page in the page's own order, what waits on you once
 * nothing waits, and the Details tab's User story card.
 * Each clock is in the page's time zone (the config's).
 */

const BOARD_TIME = new Date('2026-12-01T16:41:30-05:00');
/* How long after the last change the in-place document saves itself, as
   LibraryPage.tsx's IN_PLACE_IDLE_MS. */
const IN_PLACE_IDLE_MS = 1_500;
const WI_TIME = new Date('2026-12-01T11:02:00-05:00');

/* The parts of the page, in the order a narrow page draws them: the session
   window, then the side with the document, the agents, the cards and Details. */
const PARTS = ['.factory-wi-session__window', '.factory-wi__doc', '.factory-wi-agents', '.factory-wi__cards', '.factory-wi__details'];

/* The tabs, in their order. */
const TABS = ['Overview', 'Terminal', 'Chat', 'Details', 'Activity', 'Messages'];

/* A cold server compiles the page's modules on the first load, which the
   fixture imports only once its language loads, so the load event comes
   before them. One load here, with time for that, lets each test measure a
   warm page. */
test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(180_000);
  const page = await browser.newPage({ baseURL: testInfo.project.use.baseURL });
  await page.goto('/?scene=findings');
  await expect(page.locator('.factory-wi-agent')).toHaveCount(5, { timeout: 170_000 });
  await page.goto('/?scene=wi-asks');
  await expect(page.locator('.xterm-rows')).toContainText('●', { timeout: 60_000 });
  await page.close();
});

async function open(page: Page, width: number, height: number, scene = 'findings') {
  await page.setViewportSize({ width, height });
  await page.clock.setFixedTime(BOARD_TIME);
  await page.goto('/?scene=' + scene);
  await expect(page.locator('.factory-wi-agent')).toHaveCount(5, { timeout: 20_000 });
  await expect(page.locator('.factory-wi').getByRole('group', { name: 'Findings', exact: true })).toBeVisible();
  await expect(page.locator('.factory-wi__doc')).toContainText('Story');
  /* The document's diagram draws after its text and changes the document's
     height, which moves every part under it. */
  await expect(page.locator('.factory-wi__doc [data-mermaid-source] img')).toHaveJSProperty('complete', true, { timeout: 15_000 });
  await page.evaluate(() => document.fonts.ready);
}

/* The findings scene on its Details tab, whose User story is a card. */
async function openDetails(page: Page, width: number, height: number) {
  await open(page, width, height);
  await page.getByRole('tab', { name: 'Details', exact: true }).click();
  await expect(descriptionCard(page).locator('.cm-content')).toContainText('Story');
}

function descriptionCard(page: Page) {
  return page.getByRole('tabpanel').getByRole('group', { name: 'User story', exact: true });
}

/* A wi- scene on Overview, once its terminal draws, or its chat for a stage
   with no terminal. */
async function openScene(page: Page, scene: string, width = 1440, height = 960) {
  await page.setViewportSize({ width, height });
  await page.clock.setFixedTime(WI_TIME);
  await page.goto('/?scene=' + scene);
  await expect(page.locator('.factory-stage-row')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.factory-wi__doc')).toContainText('Change log');
  if (!scene.startsWith('wi-no-terminal') && !scene.startsWith('wi-anton')) await expect(page.locator('.factory-wi-session__terminal .xterm-rows')).toContainText('●');
  await page.evaluate(() => document.fonts.ready);
}

async function showTab(page: Page, name: string) {
  const tab = page.getByRole('tab', { name, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error('The part has no box.');
  return rect;
}

/* The page's fixed parts: the title row, the chips, the tabs, the stage
   row, and the session window's info line. */
async function fixedBoxes(page: Page) {
  return {
    title: await box(page.locator('.factory-wi-title')),
    chips: await box(page.locator('.factory-wi-chips')),
    tabs: await box(page.locator('.factory-wi').getByRole('tablist')),
    stage: await box(page.getByRole('region', { name: 'Stage', exact: true })),
    info: await box(page.locator('.factory-wi-session > .factory-agent__line')),
  };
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

/* Every element that draws over the terminal's screen but is no part of the
   terminal: each visible box that meets the xterm screen's, other than the
   terminal's own container, what it holds and what holds it, the page's
   background canvas, and an open popover's press layer, the transparent
   full-window layer that only closes the popover. */
async function overTerminal(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const terminal = document.querySelector('.factory-wi-session__terminal');
    const screen = terminal?.querySelector('.xterm-screen')?.getBoundingClientRect();
    if (!terminal || !screen || screen.width === 0) throw new Error('The terminal draws no screen.');
    const pressLayer = (node: Element) => {
      const style = getComputedStyle(node);
      return style.position === 'fixed' && node.children.length === 0 && node.getBoundingClientRect().width === window.innerWidth
        && node.getBoundingClientRect().height === window.innerHeight;
    };
    return [...document.body.querySelectorAll('*')].filter(node => {
      if (terminal.contains(node) || node.contains(terminal) || node.id === 'gravity-field-bg' || pressLayer(node)) return false;
      if (!node.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
      const rect = node.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      return rect.left < screen.right && rect.right > screen.left && rect.top < screen.bottom && rect.bottom > screen.top;
    }).map(node => `${node.tagName.toLowerCase()}.${[...node.classList].join('.')}`);
  });
}

function meets(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

test('opens on Overview with the terminal on the left and the document on the right, side by side, at 1,440 by 960', async ({ page }) => {
  await openScene(page, 'wi-asks');
  await expect(page.getByRole('tab', { name: 'Overview', exact: true })).toHaveAttribute('aria-selected', 'true');
  const terminal = page.locator('.factory-wi-session__terminal');
  const doc = page.locator('.factory-wi__doc');
  await expect(terminal).toBeInViewport();
  await expect(doc).toBeInViewport();
  const left = await box(page.locator('.factory-wi-session__window'));
  const right = await box(doc);
  expect(left.x + left.width).toBeLessThanOrEqual(right.x);
  expect(meets(left, right)).toBe(false);
  /* Both start under the stage row and show inside the window. */
  const stage = await box(page.getByRole('region', { name: 'Stage', exact: true }));
  expect(left.y).toBeGreaterThanOrEqual(stage.y + stage.height);
  expect(right.y).toBeGreaterThanOrEqual(stage.y + stage.height);
  expect(left.y + left.height).toBeLessThanOrEqual(960);
});

test('keeps the stage row in one box on every tab', async ({ page }) => {
  await openScene(page, 'wi-asks');
  const stage = page.getByRole('region', { name: 'Stage', exact: true });
  const first = await box(stage);
  for (const name of [...TABS.slice(1), TABS[0]]) {
    await showTab(page, name);
    expect(await box(stage), name).toEqual(first);
  }
});

test('draws Terminal and Chat in one window box, and only what the box shows changes', async ({ page }) => {
  await openScene(page, 'wi-asks');
  await showTab(page, 'Terminal');
  const window = page.locator('.factory-wi-session__window');
  await expect(page.locator('.factory-wi-session__terminal')).toBeVisible();
  await expect(page.locator('.factory-wi-session__chat')).toBeHidden();
  const terminal = { window: await box(window), fixed: await fixedBoxes(page) };
  /* A mark on this terminal's node, which a new terminal wouldn't carry. */
  await page.locator('.factory-wi-session__terminal .xterm').evaluate(node => node.setAttribute('data-stamp', 'before-chat'));
  await showTab(page, 'Chat');
  await expect(page.locator('.factory-wi-session__chat')).toBeVisible();
  await expect(page.locator('.factory-wi-session__terminal')).toBeHidden();
  await expect(page.locator('.factory-wi-session__chat')).toContainText('The fix holds');
  expect(await box(window)).toEqual(terminal.window);
  expect(await fixedBoxes(page)).toEqual(terminal.fixed);
  /* Back on Terminal, the same terminal shows again, not a new one. */
  await showTab(page, 'Terminal');
  await expect(page.locator('.factory-wi-session__terminal .xterm-rows')).toContainText('●');
  await expect(page.locator('.factory-wi-session__terminal .xterm[data-stamp="before-chat"]')).toHaveCount(1);
  expect(await box(window)).toEqual(terminal.window);
});

/* The Terminal's screen has a box: a border, corners and a fill, which is
   #05080F in Normal Dark and --surface in light. The Chat has none, and its
   sticky step heads take the window's own fill, so a scrolled step head
   reads as the page. */
test('draws no box around Chat, and keeps the Terminal in its own', async ({ page }) => {
  await openScene(page, 'wi-asks');
  const window = page.locator('.factory-wi-session__window');
  const drawn = () => window.evaluate(node => {
    const { backgroundColor, borderTopWidth, borderTopLeftRadius } = getComputedStyle(node);
    return [backgroundColor, borderTopWidth, borderTopLeftRadius];
  });
  const NO_BOX = ['rgba(0, 0, 0, 0)', '0px', '0px'];
  const stepHead = () => page.locator('.factory-chat__step-head').first().evaluate(node => getComputedStyle(node).backgroundColor);
  const chatReads = async (look: string, pageFill: string) => {
    await showTab(page, 'Chat');
    await expect(page.locator('.factory-chat__step-head').first()).toBeVisible();
    expect(await drawn(), look + ' Chat').toEqual(NO_BOX);
    expect(await stepHead(), look + ' step head').toBe(pageFill);
  };
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate(value => {
      document.body.dataset.theme = value;
      document.body.classList.remove('gf-theme-dark', 'gf-theme-light');
      document.body.classList.add('gf-theme-' + value);
    }, theme);
    await showTab(page, 'Terminal');
    expect(await drawn(), theme + ' Terminal').toEqual([theme === 'dark' ? 'rgb(5, 8, 15)' : await tokenColor(page, '--surface'), '1px', '10px']);
    await chatReads(theme, theme === 'dark' ? 'rgb(10, 20, 38)' : await tokenColor(page, '--bg'));
  }
  await page.evaluate(() => {
    document.body.dataset.theme = 'dark';
    document.body.dataset.skin = '8bit';
    document.body.classList.replace('gf-theme-light', 'gf-theme-dark');
  });
  await chatReads('8-bit dark', 'rgb(10, 10, 19)');
});

test("keeps the last reply in view above a sign-off whose summary has 200 lines, and the composer under it", async ({ page }) => {
  await openScene(page, 'wi-no-terminal-handoff-long');
  for (const tab of ['Chat', 'Overview']) {
    await showTab(page, tab);
    const chat = page.locator('.factory-wi-session__chat');
    const reply = chat.getByText('The plan is ready for your sign-off.');
    await expect(reply, tab).toBeInViewport({ ratio: 1 });
    const scroller = await box(chat.locator('.chat-scroller__box'));
    expect((await box(reply)).y, tab).toBeGreaterThanOrEqual(scroller.y);
    await expect(chat.locator('.factory-ask').getByRole('button', { name: /Start build/ }), tab).toBeInViewport({ ratio: 1 });
    await expect(chat.locator('.composer-frame'), tab).toBeInViewport({ ratio: 1 });
  }
});

/* Anton's transcript fills its row from its own content, which a container
   sized in both directions would make zero. */
test("shows an Anton agent's last reply over its composer, in the same column", async ({ page }) => {
  await openScene(page, 'wi-anton');
  for (const tab of ['Chat', 'Overview']) {
    await showTab(page, tab);
    const chat = page.locator('.factory-wi-session__chat');
    const reply = chat.getByText('The plan is ready for your sign-off.');
    await expect(reply, tab).toBeInViewport({ ratio: 1 });
    const scroller = await box(chat.locator('.chat-scroller__box'));
    const composer = await box(chat.locator('.composer-frame'));
    expect(scroller.height, tab).toBeGreaterThan(200);
    expect(scroller.y + scroller.height, tab).toBeLessThanOrEqual(composer.y);
    expect(await chat.locator('.chat-scroller__box').evaluate(node => getComputedStyle(node).paddingTop), tab).toBe('24px');
    const column = await box(chat.locator('.chat-scroller__box .chat-column'));
    expect([column.x, column.width], tab).toEqual([composer.x, composer.width]);
    const pane = await box(page.locator('.factory-wi__session'));
    expect(Math.abs(pane.y + pane.height - composer.y - composer.height - 22), tab).toBeLessThanOrEqual(1);
  }
});

for (const [scene, agent] of [['wi-no-terminal', 'a Codex on MindsHub'], ['wi-anton-build', 'an Anton']] as const) {
  for (const width of [1440, 900]) {
    test(`shows ${agent} writer's folder notice in its Chat's column at ${width}px`, async ({ page }) => {
      await openScene(page, scene + '&folder=taken', width);
      await showTab(page, 'Chat');
      const chat = page.locator('.factory-wi-session__chat');
      const notice = await box(chat.getByRole('button', { name: 'Resume agent', exact: true }).locator('xpath=ancestor::div[1]'));
      const composer = await box(chat.locator('.composer-frame'));
      expect(Math.abs(notice.x - composer.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(notice.width - composer.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(composer.y - notice.y - notice.height - 8)).toBeLessThanOrEqual(1);
    });
  }
}

/* The Hand-off fold on a next agent's card stops at 18rem, however tall the window. */
test("keeps a next agent's Hand-off fold within 18rem in a tall window", async ({ page }) => {
  await openScene(page, 'wi-no-terminal-next-long', 1440, 1600);
  await showTab(page, 'Chat');
  const fold = page.locator('.factory-wi-session__chat .factory-chat__drafts .factory-ask__fold .factory-ask__summary');
  await expect(fold).toBeVisible();
  expect((await box(fold)).height).toBeLessThanOrEqual(288);
});

/* The window is about 230px tall here, too short for the card and a reply. */
test("keeps the sign-off's buttons and the composer in reach at 900 by 600", async ({ page }) => {
  await openScene(page, 'wi-no-terminal-handoff-long', 900, 600);
  await showTab(page, 'Chat');
  const chat = page.locator('.factory-wi-session__chat');
  const window = await box(page.locator('.factory-wi-session__window'));
  for (const part of [chat.locator('.factory-ask').getByRole('button', { name: /Start build/ }), chat.locator('.composer-frame')]) {
    await expect(part).toBeInViewport({ ratio: 1 });
    const { y, height } = await box(part);
    expect(y).toBeGreaterThanOrEqual(window.y);
    expect(y + height).toBeLessThanOrEqual(window.y + window.height);
  }
});

/* The answers open under Answer only on its click, as the board draws them,
   and may cover the terminal's top while open; nothing of Cowork's draws in
   the terminal, or over it once they close. */
test("shows Build's question in the stage row with Answer, and draws nothing of Cowork's over the terminal unasked", async ({ page }) => {
  await openScene(page, 'wi-asks');
  const stage = page.getByRole('region', { name: 'Stage', exact: true });
  await expect(stage.locator('.factory-stage-row__words')).toHaveText(/^Build asks:\s*Retry the login test 3 or 5 times in CI\?$/);
  const answer = stage.getByRole('button', { name: 'Answer', exact: true });
  await expect(answer).toBeVisible();
  await expect(page.locator('.factory-wi-session__terminal')).not.toContainText('Answer');
  for (const name of ['Overview', 'Terminal']) {
    await showTab(page, name);
    expect(await overTerminal(page), name).toEqual([]);
    await answer.click();
    const popup = page.getByRole('dialog', { name: 'What Build asks' });
    await expect(popup).toBeVisible();
    await expect(popup).toContainText('Retry the login test 3 or 5 times in CI?');
    expect(await page.locator('.factory-wi-session__terminal').evaluate((terminal, card) => terminal.contains(card),
      await popup.elementHandle()), `${name}: the answers sit in the terminal`).toBe(false);
    await page.keyboard.press('Escape');
    await expect(popup).toBeHidden();
    expect(await overTerminal(page), `${name}, closed`).toEqual([]);
  }
  /* The check finds a part that does draw over the terminal. */
  await page.evaluate(() => {
    const screen = document.querySelector('.factory-wi-session__terminal .xterm-screen')!.getBoundingClientRect();
    const probe = Object.assign(document.createElement('div'), { className: 'probe' });
    Object.assign(probe.style, { position: 'fixed', left: screen.left + 20 + 'px', top: screen.top + 20 + 'px', width: '40px', height: '20px' });
    document.body.append(probe);
  });
  expect(await overTerminal(page)).toEqual(['div.probe']);
});

/* A draft PR's card at the board's width and in the narrowest window: the
   description shows ten whole lines, opens in full, and the foot with its
   buttons stays in view whatever the description's height. */
for (const [width, height] of [[1440, 960], [1440, 520], [400, 700]] as const) for (const theme of ['dark', 'light']) {
  test(`folds a draft PR's description after ten lines and keeps its buttons in view at ${width}x${height}, ${theme}`, async ({ page }) => {
    await openScene(page, 'wi-draft-pr&theme=' + theme);
    await page.setViewportSize({ width, height });
    await page.getByRole('region', { name: 'Stage', exact: true }).getByRole('button', { name: 'Answer', exact: true }).click();
    const popup = page.getByRole('dialog', { name: 'What Build asks' });
    const card = popup.locator('.factory-ask--draft-pr');
    const description = card.locator('.factory-ask__pr-body');
    const foot = card.locator('.code-decision-tray__actions');
    await expect(description).toHaveAttribute('data-folded', 'true');
    /* The card takes the focus, so no link below the fold opens the description. */
    await expect(card).toBeFocused();
    await popup.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)));
    /* Every line is whole or hidden: none crosses the fold. */
    const lines = () => description.evaluate(body => {
      const end = body.getBoundingClientRect().bottom;
      const texts = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      const rows = new Map<number, number>();
      while (texts.nextNode()) {
        if (texts.currentNode.parentElement!.closest('.sr-only')) continue;
        range.selectNodeContents(texts.currentNode);
        for (const { top, bottom, width: wide } of range.getClientRects()) if (wide > 0) rows.set(Math.round((top + bottom) / 2 / 4), bottom - end);
      }
      const past = [...rows.values()];
      return { shown: past.filter(bottom => bottom <= 1).length, cut: past.filter(bottom => bottom > 1 && bottom < 14).length, all: past.length };
    });
    const folded = await lines();
    expect(folded).toMatchObject({ shown: 10, cut: 0 });
    expect(folded.all).toBeGreaterThan(10);
    const buttonsShow = async () => {
      for (const name of ['Deny', 'Allow once']) await expect(foot.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
      const [edge, deny, allow] = await Promise.all([box(foot), box(foot.getByRole('button', { name: 'Deny' })), box(foot.getByRole('button', { name: 'Allow once' }))]);
      expect(Math.abs(allow.x + allow.width - edge.x - edge.width)).toBeLessThanOrEqual(1);
      expect(deny.y).toBe(allow.y);
      /* No band behind the buttons: the foot takes the card's own fill. */
      expect(await foot.evaluate(node => getComputedStyle(node).backgroundColor)).toBe(await card.evaluate(node => getComputedStyle(node).backgroundColor));
    };
    await buttonsShow();
    const shots = process.env.DRAFT_PR_SHOTS;
    if (shots) await page.screenshot({ path: `${shots}/fold-${width}x${height}-${theme}.png` });
    await card.getByRole('button', { name: 'Show the whole description' }).click();
    await expect(card.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
    expect((await lines()).shown).toBe(folded.all);
    await buttonsShow();
    if (shots) await page.screenshot({ path: `${shots}/whole-${width}x${height}-${theme}.png` });
    expect(await card.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
    /* A fade over the foot says that more waits under it, until the popover's end. */
    const fade = (end: boolean) => popup.evaluate(async (node, toEnd) => {
      node.scrollTop = toEnd ? node.scrollHeight : 0;
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      return { scrolls: node.scrollHeight > node.clientHeight, opacity: getComputedStyle(node.querySelector('.code-decision-tray__actions')!, '::before').opacity };
    }, end);
    const top = await fade(false);
    expect(top.opacity).toBe(top.scrolls ? '1' : '0');
    expect((await fade(true)).opacity).toBe('0');
    if (height === 520) expect(top.scrolls).toBe(true);
    /* No line of the description shows between the foot and the popover's bottom edge. */
    const strip = await foot.evaluate((node, popupNode) => {
      const edge = node.getBoundingClientRect();
      const end = Math.min(popupNode!.getBoundingClientRect().bottom, node.closest('article')!.getBoundingClientRect().bottom);
      return { height: end - edge.bottom, covered: parseFloat(getComputedStyle(node).boxShadow.match(/0px ([\d.]+)px 0px 0px/)?.[1] ?? '0') };
    }, await popup.elementHandle());
    expect(strip.covered).toBeGreaterThanOrEqual(strip.height - 1);
  });
}

test('asks to push to a PR that is already open, with none of its own title and description', async ({ page }) => {
  await openScene(page, 'wi-draft-pr-push');
  const stage = page.getByRole('region', { name: 'Stage', exact: true });
  await expect(stage.locator('.factory-stage-row__words')).toHaveText(/^Build asks:\s*Push to mindsdb\/cowork#455\?$/);
  await stage.getByRole('button', { name: 'Answer', exact: true }).click();
  const popup = page.getByRole('dialog', { name: 'What Build asks' });
  await expect(popup).toContainText('The PR is already open, so it keeps its own title and description.');
  await expect(popup.locator('.factory-ask__pr-body')).toHaveCount(0);
  if (process.env.DRAFT_PR_SHOTS) await page.screenshot({ path: `${process.env.DRAFT_PR_SHOTS}/push.png` });
});

/* What the wheel scrolled: the side, or the document's editor. */
async function docScrolls(page: Page) {
  return {
    side: await page.locator('.factory-wi__side').evaluate(node => node.scrollTop),
    editor: await page.locator('.factory-wi__doc .cm-scroller').evaluate(node => node.scrollTop),
  };
}

test("leaves the terminal's box and its scroll where they were while the wheel scrolls the document", async ({ page }) => {
  await openScene(page, 'wi-asks', 1440, 700);
  const window = page.locator('.factory-wi-session__window');
  const viewport = page.locator('.factory-wi-session__terminal .xterm-viewport');
  /* The terminal has scrollback to move, so a scroll it took would show. */
  const room = await viewport.evaluate(node => [node.scrollHeight, node.clientHeight]);
  expect(room[0], "the terminal's scroll height over its own height " + room[1]).toBeGreaterThan(room[1]);
  const before = { window: await box(window), scroll: await viewport.evaluate(node => node.scrollTop) };
  const doc = await box(page.locator('.factory-wi__doc'));
  await page.mouse.move(doc.x + doc.width / 2, Math.min(doc.y + 200, 650));
  await page.mouse.wheel(0, 400);
  await expect.poll(async () => Object.values(await docScrolls(page)).some(top => top > 0)).toBe(true);
  expect(await box(window)).toEqual(before.window);
  expect(await viewport.evaluate(node => node.scrollTop)).toBe(before.scroll);
});

test('draws the whole document in the side, which scrolls it and the cards under it as one', async ({ page }) => {
  await openScene(page, 'wi-asks', 1440, 700);
  const side = page.locator('.factory-wi__side');
  await expect(side).toHaveCSS('overflow-y', 'auto');
  await expect(side).toHaveCSS('overscroll-behavior-y', 'contain');
  /* The document's end, its Findings, shows in the side's flow, not behind
     a scroll of the editor's own. */
  const editor = await page.locator('.factory-wi__doc .cm-scroller').evaluate(node => [node.scrollHeight, node.clientHeight]);
  expect(editor[0], "the document editor's scroll height over its own height " + editor[1]).toBeLessThanOrEqual(editor[1]);
  const doc = await box(page.locator('.factory-wi__doc'));
  await page.mouse.move(doc.x + doc.width / 2, Math.min(doc.y + 200, 650));
  await page.mouse.wheel(0, 400);
  await expect.poll(async () => (await docScrolls(page)).side).toBeGreaterThan(0);
});

test('saves a line typed into the document once, after a short pause, with no Edit', async ({ page }) => {
  await openScene(page, 'wi-asks');
  const doc = page.locator('.factory-wi__doc');
  await expect(doc.getByRole('button', { name: /^(Edit|Done|click to edit)$/ })).toHaveCount(0);
  const editor = doc.getByRole('textbox', { name: 'Markdown' });
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('\nA line typed on Overview.');
  const saves = () => page.evaluate(() => (window as unknown as { fixtureSaves: { body_markdown: string }[] }).fixtureSaves);
  await expect.poll(async () => (await saves()).length, { timeout: 5_000 }).toBe(1);
  /* Nothing more saves once nothing more is typed, a pause and more later. */
  await page.waitForTimeout(IN_PLACE_IDLE_MS + 500);
  const saved = await saves();
  expect(saved).toHaveLength(1);
  expect(saved[0].body_markdown).toContain('A line typed on Overview.');
  expect(saved[0].body_markdown).toContain('## Change log');
});

test('draws one column under 900px of page, with the session window at least 8 rows tall', async ({ page }) => {
  await openScene(page, 'wi-asks', 1000, 900);
  expect((await box(page.locator('.factory-wi'))).width).toBeLessThan(900);
  await expect(page.locator('.factory-wi__body')).toHaveCSS('flex-direction', 'column');
  const window = await box(page.locator('.factory-wi-session__window'));
  const doc = await box(page.locator('.factory-wi__doc'));
  expect(doc.y).toBeGreaterThanOrEqual(window.y + window.height);
  /* 8 rows of 21px, the terminal's 14px padding and its border. */
  expect(window.height).toBeGreaterThanOrEqual(8 * 21 + 2 * 14 + 2);
  expect(await page.locator('.factory-wi-session__terminal .xterm-rows > div').count()).toBeGreaterThanOrEqual(8);
});

/* WI-A5-HandOff: Plan's sign-off ends the stage line with its buttons,
   "Send back to Plan, Claude · Opus 5.5 · High ▾ | Start build ⌘↵, ⋯", 12px from
   the row's right edge, with no Details and nothing under the line. ⋯ holds
   Stop here. The buttons sit 6px apart, the seam between the pill and Start
   build is the accent at 45% in Dark, and ⌘↵ is in the button's own font at
   500 and 85%. */
const HANDOFF_BUTTONS = ['Send back to Plan', /’s picks: /, /^Start build/, 'More actions'] as const;

/* The accent, #5ACBDA, at `alpha`, as Chromium gives a color-mix() back. */
const accentAt = (alpha: number) => new RegExp(`^(color\\(srgb 0\\.352941 0\\.79607[89] 0\\.854902 / ${alpha}\\)|rgba\\(90, 203, 218, ${alpha}\\))$`);

async function handOffParts(stage: Locator) {
  const parts = [];
  for (const name of HANDOFF_BUTTONS) parts.push(await box(stage.getByRole('button', { name })));
  return parts;
}

test("ends the stage line with the sign-off's buttons, and draws nothing under the line", async ({ page }) => {
  await openScene(page, 'wi-handoff');
  const stage = page.getByRole('region', { name: 'Stage', exact: true });
  await expect(stage).toHaveAttribute('data-mode', 'handoff');
  await expect(stage.locator('.factory-stage-row__stage')).toHaveText('Plan');
  const row = await box(stage);
  const line = await box(stage.locator('.factory-stage-row__line'));
  expect(line.height).toBe(48);
  expect(row.height).toBeLessThanOrEqual(line.height + 1);
  await expect(stage.locator('.factory-ask-row')).toHaveCount(0);
  await expect(stage.getByRole('button', { name: /^Details/ })).toHaveCount(0);
  const [sendBack, picks, start, more] = await handOffParts(stage);
  for (const part of [sendBack, picks, start, more]) expect(part.y + part.height / 2).toBeCloseTo(line.y + line.height / 2, 0);
  expect(picks.x - (sendBack.x + sendBack.width)).toBeCloseTo(6, 0);
  expect(start.x).toBeCloseTo(picks.x + picks.width, 0);
  expect(more.x - (start.x + start.width)).toBeCloseTo(6, 0);
  expect(row.x + row.width - (more.x + more.width)).toBeCloseTo(12, 0);
  const startButton = stage.getByRole('button', { name: /^Start build/ });
  await expect(startButton).toHaveCSS('border-left-color', accentAt(0.45));
  await expect(startButton).toHaveCSS('border-top-color', 'rgb(90, 203, 218)');
  const key = startButton.locator('kbd');
  expect(await key.evaluate(node => getComputedStyle(node).fontFamily)).toBe(await startButton.evaluate(node => getComputedStyle(node).fontFamily));
  await expect(key).toHaveCSS('font-weight', '500');
  await expect(key).toHaveCSS('opacity', '0.85');
  await expect(key).toHaveCSS('font-size', '11px');
  /* The seam holds under the pointer too. */
  await startButton.hover();
  await expect(startButton).toHaveCSS('border-left-color', accentAt(0.45));
});

test('opens the Design stop in Plan while its stage hand-off stays ahead', async ({ page }) => {
  await openScene(page, 'wi-design-stop');
  const stage = page.getByRole('region', { name: 'Stage', exact: true });
  await expect(stage.locator('.factory-stage-row__words')).toHaveText('Plan·Design·Needs you');
  await stage.getByRole('button', { name: 'Answer', exact: true }).click();
  const card = page.getByRole('dialog', { name: 'What Plan asks' });
  await expect(card).toContainText('Which design should Build follow?');
  await expect(card.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();
  await expect(stage.getByRole('button', { name: /^Start build/ })).toHaveCount(0);
  await expect(stage.getByRole('button', { name: /^\d+ steps, / })).toHaveCount(0);
});

test("keeps a long step list one click away while Plan waits at its stop", async ({ page }) => {
  await openScene(page, 'wi-long-steps');
  const stage = page.getByRole('region', { name: 'Stage', exact: true });
  await stage.getByRole('button', { name: /^\d+ steps, Plan’s steps$/ }).click();
  const list = page.getByRole('dialog', { name: 'Plan’s steps' });
  await expect(list.getByText('Sign-off', { exact: true })).toBeVisible();
});

/* WI-A5-HandOff's picks panel: the open pill takes a 16% accent fill with
   the ink's words, the picked harness keeps its fill, and each harness row
   is 52px tall, with its sign-in state under its name. */
test("opens Build's picks from the line's pill, with the picked harness filled and 52px rows", async ({ page }) => {
  await openScene(page, 'wi-handoff');
  const pill = page.getByRole('button', { name: /’s picks: / });
  await pill.click();
  const panel = page.getByRole('dialog', { name: 'Build’s picks' });
  await expect(panel).toBeVisible();
  await expect(pill).toHaveCSS('background-color', accentAt(0.16));
  await expect(pill).toHaveCSS('color', 'rgb(242, 246, 255)');
  const radios = panel.getByRole('radiogroup', { name: 'Who runs Build' }).getByRole('radio');
  await expect(radios).toHaveCount(5);
  for (const radio of await radios.all()) expect((await box(radio)).height).toBeCloseTo(52, 0);
  const picked = panel.getByRole('radio', { checked: true });
  await expect(picked).toHaveCount(1);
  await page.mouse.move(0, 0);
  /* --ghost-hover: the ink, #F2F6FF, at 8%. */
  await expect(picked).toHaveCSS('background-color', /^(color\(srgb 0\.94902 0\.964706 1 \/ 0\.08\)|rgba\(242, 246, 255, 0\.08\))$/);
  await expect(panel.getByRole('radio', { checked: false }).first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});

test("opens the sign-off's Details from the line's Sign-off step", async ({ page }) => {
  await openScene(page, 'wi-handoff');
  await page.getByRole('button', { name: 'Sign-off needs you. Open the sign-off’s details.' }).click();
  const details = page.getByRole('dialog', { name: /Sign-off/ });
  await expect(details).toBeVisible();
  await expect(details.getByRole('button', { name: /^Start build/ })).toBeVisible();
});

/* WI-SendBack-Plan: Send back to Plan opens its note in a 460px popover 8px
   under it, left edges in line, with the draft it returns over the note, and
   the line keeps its buttons meanwhile. */
test("opens Send back to Plan's note under Plan's draft in a 460px popover, and keeps the line's buttons", async ({ page }) => {
  await openScene(page, 'wi-handoff');
  const stage = page.getByRole('region', { name: 'Stage', exact: true });
  const sendBack = stage.getByRole('button', { name: 'Send back to Plan' });
  await sendBack.click();
  const popover = page.getByRole('dialog', { name: 'Note for Plan’s new run' });
  await expect(popover).toBeVisible();
  const [trigger, panel] = [await box(sendBack), await box(popover)];
  expect(panel.width).toBeCloseTo(460, 0);
  expect(Math.abs(panel.x - trigger.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(panel.y - (trigger.y + trigger.height + 8))).toBeLessThanOrEqual(1);
  /* What goes back: its heading, then its text in six lines that scroll. */
  await expect(popover.locator('.factory-ask__send-back-head')).toHaveText(/^Plan’s draft · 11:00\sAMOpen report$/);
  await expect(popover.getByRole('heading', { level: 3 })).toHaveText(/^Plan’s draft · /);
  const heading = popover.getByText('Plan’s draft', { exact: true });
  await expect(heading).toHaveCSS('font-size', '12.5px');
  await expect(heading).toHaveCSS('font-weight', '600');
  const draft = popover.locator('.factory-ask__send-back-report');
  await expect(draft).toHaveCSS('font-size', '13px');
  await expect(draft).toHaveCSS('padding', '8px 10px');
  await expect(draft.locator('p').first()).toHaveCSS('margin-top', '4px');
  await expect(draft.locator('li').nth(1)).toHaveCSS('margin-top', '0px');
  /* --ink, as Details draws the same draft's code. */
  await expect(draft.locator('code').first()).toHaveCSS('color', 'rgb(242, 246, 255)');
  expect((await box(popover.locator('.factory-ask__send-back-frame'))).height).toBeLessThanOrEqual(135);
  expect(await draft.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
  const note = popover.getByRole('textbox', { name: 'Note for Plan’s new run' });
  await expect(note).toBeFocused();
  await expect(note).toHaveAttribute('placeholder', 'What should Plan change?');
  expect((await box(note)).height).toBeCloseTo(110, 0);
  await expect(note).toHaveCSS('padding', '7px 10px');
  await expect(note).toHaveCSS('font-size', '13px');
  await expect(note).toHaveCSS('resize', 'none');
  /* Focused, it takes the accent border of Cowork's own fields. */
  await expect(note).toHaveCSS('border-top-color', 'rgb(90, 203, 218)');
  const label = popover.getByText('Note for Plan’s new run', { exact: true });
  await expect(label).toHaveCSS('font-size', '11.5px');
  await expect(label).toHaveCSS('font-weight', '600');
  await expect(label).toHaveCSS('color', 'rgb(138, 151, 174)');
  const keeps = popover.getByText('Plan starts a new run and revises this draft with your note.', { exact: true });
  await expect(keeps).toHaveCSS('font-size', '12px');
  expect((await box(keeps)).y).toBeGreaterThan((await box(note)).y + 110);
  const send = popover.getByRole('button', { name: 'Run Plan again' });
  await expect(send).toBeDisabled();
  for (const name of HANDOFF_BUTTONS) await expect(stage.getByRole('button', { name })).toBeVisible();
  await expect(stage.getByRole('button', { name: /^Start build/ })).toHaveClass(/\bprimary\b/);
  await note.fill('Name the audience.');
  await expect(send).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(popover).toBeHidden();
  /* Open report closes the popover, opens the whole draft in Details, and keeps the note. */
  await sendBack.click();
  await popover.getByRole('button', { name: 'Open report' }).click();
  await expect(popover).toBeHidden();
  const details = page.getByRole('dialog', { name: /Sign-off/ });
  await expect(details).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
  await sendBack.click();
  await expect(popover.getByRole('textbox')).toHaveValue('Name the audience.');
});

/* The app's smallest window, 720 by 440, has no room under the line for the
   whole popover, so it scrolls, and the button that sends the note stays in
   reach. */
test("keeps Send back's popover inside the smallest window", async ({ page }) => {
  await openScene(page, 'wi-handoff');
  await page.setViewportSize({ width: 720, height: 440 });
  const sendBack = page.getByRole('region', { name: 'Stage', exact: true }).getByRole('button', { name: 'Send back to Plan' });
  await sendBack.scrollIntoViewIfNeeded();
  await sendBack.click();
  const popover = page.getByRole('dialog', { name: 'Note for Plan’s new run' });
  await expect(popover).toBeVisible();
  const panel = await box(popover);
  expect(panel.x).toBeGreaterThanOrEqual(0);
  expect(panel.x + panel.width).toBeLessThanOrEqual(720);
  expect(panel.y).toBeGreaterThanOrEqual(0);
  expect(panel.y + panel.height).toBeLessThanOrEqual(440);
  const send = popover.getByRole('button', { name: 'Run Plan again' });
  await send.scrollIntoViewIfNeeded();
  await expect(send).toBeInViewport({ ratio: 1 });
});

/* A window with too little room above and below the line for the whole popover
   keeps it on the button's edge, not beside it over the stage's steps. */
test("keeps Send back's popover on its button's edge in a short window", async ({ page }) => {
  await openScene(page, 'wi-handoff');
  await page.setViewportSize({ width: 1200, height: 650 });
  const sendBack = page.getByRole('region', { name: 'Stage', exact: true }).getByRole('button', { name: 'Send back to Plan' });
  await sendBack.click();
  const popover = page.getByRole('dialog', { name: 'Note for Plan’s new run' });
  await expect(popover).toBeVisible();
  const [trigger, panel] = [await box(sendBack), await box(popover)];
  expect(panel.x).toBeLessThanOrEqual(trigger.x + 1);
  expect(panel.x + panel.width).toBeGreaterThanOrEqual(trigger.x + trigger.width);
  expect(panel.y + panel.height <= trigger.y || panel.y >= trigger.y + trigger.height).toBe(true);
});

/* Under 900px of page, the buttons take one line under the stage and its
   steps, at the line's end, inside the row. Nothing overlaps, and Start
   build is whole. */
for (const width of [1000, 760]) {
  test(`keeps the hand-off's buttons inside the row and whole in a ${width}px window`, async ({ page }) => {
    await openScene(page, 'wi-handoff', width, 900);
    expect((await box(page.locator('.factory-wi'))).width).toBeLessThan(900);
    const stage = page.getByRole('region', { name: 'Stage', exact: true });
    const row = await box(stage);
    const steps = await box(stage.getByRole('list', { name: 'Plan’s steps' }));
    const parts = await handOffParts(stage);
    for (const [index, part] of parts.entries()) {
      expect.soft(part.x, String(HANDOFF_BUTTONS[index])).toBeGreaterThanOrEqual(row.x);
      expect.soft(part.x + part.width, String(HANDOFF_BUTTONS[index])).toBeLessThanOrEqual(row.x + row.width);
      expect.soft(part.y, String(HANDOFF_BUTTONS[index])).toBeGreaterThanOrEqual(steps.y + steps.height);
    }
    for (const [index, a] of parts.entries()) for (const [other, b] of parts.entries()) {
      if (other <= index) continue;
      const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
      expect.soft(apart, `${String(HANDOFF_BUTTONS[index])} and ${String(HANDOFF_BUTTONS[other])}`).toBe(true);
    }
    for (const part of parts) expect.soft([part.y, part.height]).toEqual([parts[0].y, 28]);
    const more = parts[3];
    expect(row.x + row.width - (more.x + more.width)).toBeCloseTo(12, 0);
    expect(await stage.getByRole('button', { name: /^Start build/ }).evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  });
}

/* A sign-off whose next agent's start meets a warning: one 12.5px line in
   the warning's own color under the buttons, its fix a link 8px after its
   words, ending where the ⋯ ends, and the button starts that agent past it. */
test("shows what holds the next agent's start on a line under the hand-off's buttons, which then read Start anyway", async ({ page }) => {
  await openScene(page, 'wi-handoff-warning');
  const stage = page.getByRole('region', { name: 'Stage', exact: true });
  const start = stage.getByRole('button', { name: /^Start anyway/ });
  await expect(start).toBeVisible();
  await expect(stage.getByRole('button', { name: /^Start build/ })).toHaveCount(0);
  /* A person who tabs to the button hears the warning it goes past. */
  await expect(start).toHaveAccessibleDescription(/This project’s skills are off\. Build starts with Claude Code’s own skills only\./);
  const line = stage.locator('.factory-ask__next-checks:visible').getByRole('listitem');
  await expect(line).toHaveText('This project’s skills are off. Build starts with Claude Code’s own skills only.Project settings');
  await expect(line).toHaveCSS('font-size', '12.5px');
  await expect(line).toHaveCSS('line-height', '18.75px');
  await expect(line).toHaveCSS('color', 'rgb(253, 230, 138)');
  const link = line.getByRole('button', { name: 'Project settings' });
  await expect(link).toHaveCSS('font-size', '12.5px');
  await expect(link).toHaveCSS('color', 'rgb(90, 203, 218)');
  await expect(link).toHaveCSS('text-decoration-line', 'none');
  const words = await line.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node.firstChild!);
    return range.getBoundingClientRect().right;
  });
  const [row, more, linked, text] = [await box(stage), await box(stage.getByRole('button', { name: 'More actions' })), await box(link), await box(line)];
  expect(linked.x - words).toBeCloseTo(8, 0);
  expect(linked.x + linked.width).toBeCloseTo(more.x + more.width, 0);
  /* 10px over the line's box, and 10px and the row's rule under it. */
  expect(text.y - (more.y + more.height)).toBeCloseTo(10, 0);
  expect(row.y + row.height - (text.y + text.height)).toBeCloseTo(11, 0);
  /* The stage line above it keeps its own height, with every button on it. */
  expect((await box(stage.locator('.factory-stage-row__line'))).height).toBe(48);
  /* The start's own checks, so they never also show in the picks menu. */
  await stage.getByRole('button', { name: /’s picks: / }).click();
  const picks = page.getByRole('dialog', { name: 'Build’s picks' });
  await expect(picks.getByRole('group', { name: 'Before Build starts' })).toBeVisible();
  await expect(picks).not.toContainText('skills are off');
});

test("follows the picks: a harness with no warning takes the line away and gives the button its own words back", async ({ page }) => {
  await openScene(page, 'wi-handoff-warning');
  const stage = page.getByRole('region', { name: 'Stage', exact: true });
  await expect(stage.getByRole('button', { name: /^Start anyway/ })).toBeVisible();
  await stage.getByRole('button', { name: /’s picks: / }).click();
  await page.getByRole('radio', { name: /^Codex · your/ }).click();
  await expect(stage.getByRole('button', { name: /^Start build/ })).toBeVisible();
  const row = await box(stage);
  expect(row.height).toBeLessThanOrEqual((await box(stage.locator('.factory-stage-row__line'))).height + 1);
});

test("shows the warning in the sign-off's Details and on its agent's page too", async ({ page }) => {
  await openScene(page, 'wi-handoff-warning');
  await page.getByRole('button', { name: /^Sign-off needs you/ }).click();
  const details = page.getByRole('dialog', { name: 'Plan · Sign-off' });
  await expect(details.getByRole('button', { name: /^Start anyway/ })).toBeVisible();
  await expect(details.getByText('This project’s skills are off.')).toBeVisible();
  await page.goto('/?scene=wi-handoff-warning&view=agent');
  const card = page.locator('.factory-ask');
  /* A new page load, so it gets openScene's time for one. */
  await expect(card.getByRole('button', { name: /^Start anyway/ })).toBeVisible({ timeout: 20_000 });
  await expect(card.getByText('This project’s skills are off.')).toBeVisible();
});

/* The lines wrap inside the pane, down to the window's narrowest width, with
   a repository's name of 60 characters in one, and the buttons keep one row. */
for (const width of [1000, 760, 720]) for (const checks of ['two', 'refused'] as const) {
  test(`wraps the lines under the hand-off's one row of buttons in a ${width}px window: ${checks}`, async ({ page }) => {
    await openScene(page, 'wi-handoff-warning&checks=' + checks, width, 900);
    const stage = page.getByRole('region', { name: 'Stage', exact: true });
    if (checks === 'refused') {
      await stage.getByRole('button', { name: /’s picks: / }).click();
      await page.getByRole('radio', { name: /^Codex · your/ }).click();
      await page.keyboard.press('Escape');
    }
    const lines = stage.locator('.factory-ask__next-checks:visible');
    await expect(lines).toContainText(checks === 'two' ? 'CLAUDE_CODE_EFFORT_LEVEL' : 'northwind-customer-billing-reconciliation-and-reporting-jobs');
    /* A refusal turns nothing off here: signing off starts nothing by itself. */
    const primary = stage.getByRole('button', { name: checks === 'two' ? /^Start anyway/ : /^Start build/ });
    await expect(primary).toBeEnabled();
    const controls = stage.locator('.factory-ask-line__controls');
    const { lines: rows, heights, inside, wrapped } = await buttonRow(controls.getByRole('button'), stage);
    expect({ rows, heights, inside, wrapped }).toEqual({ rows: 1, heights: [28], inside: true, wrapped: [] });
    const [row, under, last] = [await box(stage), await box(lines), await box(controls)];
    expect(under.y).toBeGreaterThanOrEqual(last.y + last.height);
    expect(under.x).toBeGreaterThanOrEqual(row.x);
    expect(under.x + under.width).toBeLessThanOrEqual(row.x + row.width);
    expect(await lines.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  });
}

/* WI-A5-HandOff-Long: Build's sign-off leads to Review. Build's done steps
   fold into one chip with the last one's time, which opens their list with
   each step's time. At the board's 1440 px the line holds the steps and the
   buttons in one row; where it has no room, the buttons wrap under the
   steps, whole and inside the row, rather than covering a step. */
test("folds Build's done steps into one chip, and wraps the buttons under them where the line has no room", async ({ page }) => {
  await openScene(page, 'wi-handoff-long');
  const stage = page.getByRole('region', { name: 'Stage', exact: true });
  await expect(stage.locator('.factory-stage-row__stage')).toHaveText('Build');
  for (const name of ['Send back to Build', /’s picks: /, /^Start review/, 'More actions']) await expect(stage.getByRole('button', { name })).toBeVisible();
  expect((await box(stage.locator('.factory-stage-row__line'))).height).toBe(48);
  const fold = stage.getByRole('button', { name: '7 steps done' });
  await expect(fold.locator('svg').first()).toHaveCSS('color', 'rgb(90, 203, 218)');
  await expect(fold.locator('.factory-stage-row__done-at')).toHaveCSS('font-size', '12px');
  await fold.click();
  const list = page.getByRole('dialog', { name: 'Build’s steps' });
  await expect(list).toBeVisible();
  const first = list.getByRole('listitem').first();
  await expect(first).toHaveCSS('color', 'rgb(199, 210, 229)');
  await expect(first.locator('svg')).toHaveCSS('color', 'rgb(90, 203, 218)');
  await expect(first.locator('.factory-stage-row__done-at')).toHaveCSS('font-size', '12px');
  await expect(list.getByRole('list')).toHaveCSS('row-gap', '2px');
  await expect(list.getByRole('listitem')).toHaveText([
    /^Build plan\s*10:18\sAM$/, /^Write tests\s*10:24\sAM$/, /^Code\s*10:38\sAM$/, /^Lint\s*10:40\sAM$/,
    /^Run tests\s*10:46\sAM$/, /^Self-review\s*10:52\sAM$/, /^Docs\s*10:55\sAM$/,
  ]);
  await page.keyboard.press('Escape');
  // 1000 leaves the page 721px beside the side bar, a width where the line has no room for the buttons.
  await page.setViewportSize({ width: 1000, height: 900 });
  const row = await box(stage);
  const steps = await box(stage.getByRole('list', { name: 'Build’s steps' }));
  for (const name of ['Send back to Build', /^Start review/, 'More actions']) {
    const part = await box(stage.getByRole('button', { name }));
    expect.soft(part.x).toBeGreaterThanOrEqual(row.x);
    expect.soft(part.x + part.width).toBeLessThanOrEqual(row.x + row.width);
    expect.soft(part.y, String(name)).toBeGreaterThanOrEqual(steps.y + steps.height);
  }
});

/* The hand-off's buttons keep the line, whole, in every language. */
for (const language of ['de', 'es', 'fr', 'it', 'ja', 'ko', 'pt-BR', 'zh-CN']) {
  test(`keeps the hand-off's buttons whole and inside the row in ${language}`, async ({ page }) => {
    await page.addInitScript(lang => localStorage.setItem('cowork.language', lang), language);
    await openScene(page, 'wi-handoff');
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    const stage = page.locator('.factory-stage-row');
    const row = await box(stage);
    const end = stage.locator('.factory-ask-line__controls');
    const buttons = end.getByRole('button');
    await expect(buttons).toHaveCount(4);
    for (const button of await buttons.all()) {
      const part = await box(button);
      expect.soft(part.x).toBeGreaterThanOrEqual(row.x);
      expect.soft(part.x + part.width).toBeLessThanOrEqual(row.x + row.width);
    }
    const primary = end.locator('.btn.primary');
    expect(await primary.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  });
}

/* With no session, the Start card or the Draft's frame takes the session
   window's place, and its column scrolls it, so its Start stays in reach;
   under 900px the column is as tall as what it holds. */
test("scrolls a draft's frame in the session window's place, and keeps no session's room under 900px", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 520 });
  await page.clock.setFixedTime(BOARD_TIME);
  await page.goto('/?scene=draft');
  const column = page.locator('.factory-wi__session');
  const start = column.getByRole('button', { name: /^Start/ }).first();
  await expect(start).toBeAttached({ timeout: 20_000 });
  await expect(column).toHaveCSS('overflow-y', 'auto');
  await start.scrollIntoViewIfNeeded();
  await expect(start).toBeInViewport();

  await page.setViewportSize({ width: 800, height: 1000 });
  await expect(page.locator('.factory-wi__body')).toHaveCSS('flex-direction', 'column');
  const held = await column.evaluate(node => {
    const style = getComputedStyle(node);
    const children = [...node.children].reduce((sum, child) => sum + (child as HTMLElement).offsetHeight, 0);
    return { height: node.getBoundingClientRect().height, content: children + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + parseFloat(style.rowGap || '0') * Math.max(0, node.children.length - 1) };
  });
  expect(held.height).toBeCloseTo(held.content, 0);
  expect(held.height).toBeLessThan(Math.min(640, 0.7 * 1000));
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

test("hides what waits on you once nothing waits, and starts the agents 18px under the document's rule", async ({ page }) => {
  await open(page, 1440, 1610);
  /* The host always draws the box's wrappers, and with nothing waiting each
     one is empty. */
  const waits = page.locator('.factory-wi__waits');
  await waits.locator(':scope > *').evaluateAll(nodes => nodes.forEach(node => node.replaceChildren()));
  await expect(waits).toHaveCSS('display', 'none');
  /* Read until the layout settles: on a slow machine the column is still
     moving when the box first hides. */
  const rest = page.locator('.factory-wi__rest');
  const agents = page.locator('.factory-wi').getByRole('region', { name: 'Agents', exact: true });
  await expect.poll(async () => (await box(agents)).y - (await box(rest)).y).toBeCloseTo(18 + 1, 0);
});

test("draws each agent's row with no empty context, and its state 168px wide before the time", async ({ page }) => {
  await open(page, 1920, 1200);
  const contexts = await page.locator('.factory-wi-agent .factory-row__context').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).display));
  expect(contexts).toEqual(Array(5).fill('none'));
  const row = page.locator('.factory-wi-agent').filter({ hasText: 'Review' });
  const state = await box(row.locator('.factory-wi-agent__state'));
  const time = await box(row.locator('.factory-row__time'));
  /* The state's 168px, a 10px gap and every row's 112px time column. */
  expect(state.width).toBeCloseTo(168, 0);
  expect(time.x + time.width - state.x).toBeCloseTo(290, 0);
  await expect(row.locator('.factory-wi-agent__state')).toHaveText('Needs you');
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

test("shows each agent's whole name beside all four chips at 1,920, where the list is 787px", async ({ page }) => {
  await openFullChips(page);
  expect(Math.abs((await box(page.locator('.factory-wi-agents'))).width - 787)).toBeLessThanOrEqual(2);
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

test("fits each agent's state in its 168px column in French, the longest words", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('cowork.language', 'fr'));
  await page.setViewportSize({ width: 1440, height: 1610 });
  await page.clock.setFixedTime(BOARD_TIME);
  await page.goto('/?scene=findings');
  const states = page.locator('.factory-wi-agent__state');
  await expect(states.first()).toHaveText('A besoin de vous', { timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('.factory-wi-agent__state[data-state="signed_off"]')).toHaveText(/^Validé aujourd’hui, \d/);
  const cut = await states.evaluateAll(nodes => nodes.filter(node => node.scrollWidth > node.clientWidth).map(node => node.textContent));
  expect(cut).toEqual([]);
});

async function openRepositoryProperties(page: Page, scene: string, width = 1440) {
  await page.setViewportSize({ width, height: 1610 });
  await page.clock.setFixedTime(WI_TIME);
  await page.goto('/?scene=' + scene);
  const card = page.locator('.factory-wi-props');
  await expect(card).toBeVisible({ timeout: 20_000 });
  await showTab(page, 'Details');
  await card.scrollIntoViewIfNeeded();
  await page.evaluate(() => document.fonts.ready);
  return {
    card,
    branch: card.locator('dt:text-is("Branch") + dd'),
    repositories: card.locator('dt:text-is("Repositories") + dd .factory-wi-props__line'),
    prs: card.locator('dt:text-is("PR") + dd'),
  };
}

test('shows each base in Properties before the work branch exists there, with no PR yet', async ({ page }) => {
  const { branch, repositories, prs } = await openRepositoryProperties(page, 'repo-bases');
  await expect(branch).toHaveText('feat/add-retry-sync-job');
  await expect(repositories).toHaveText(['sync from main', 'queue from release/2.x']);
  await expect(prs).toHaveText('None yet');
});

test('lists each part branch under just the repositories it touches in Properties', async ({ page }) => {
  const { repositories } = await openRepositoryProperties(page, 'repo-parts');
  await expect(repositories).toHaveText([
    'sync on feat/add-retry-sync-job', 'Part a on feat/add-retry-sync-job-a', 'Part b on feat/add-retry-sync-job-b',
    'queue on feat/add-retry-sync-job', 'Part a on feat/add-retry-sync-job-a',
  ]);
});

test('keeps each PR link with its state and CI in Properties, even in a narrow card', async ({ page }) => {
  const { card, prs } = await openRepositoryProperties(page, 'repo-prs', 600);
  const lines = prs.locator('.factory-wi-props__line');
  const docs = 'northwind-docs/synchronization-integration-compatibility-notes';
  await expect(lines).toHaveText([
    'northwind-labs/queue#812 · open · CI pending', 'sync#41 · draft · CI passing', docs + '#19 · merged · CI none',
  ]);
  const links = prs.getByRole('link');
  await expect(links).toHaveText(['northwind-labs/queue#812', 'sync#41', docs + '#19']);
  expect(await links.evaluateAll(nodes => nodes.map(node => node.getAttribute('href')))).toEqual([
    'https://github.com/northwind-labs/queue/pull/812', 'https://github.com/northwind-labs/sync/pull/41',
    'https://github.com/' + docs + '/pull/19',
  ]);
  const clipped = await card.locator('.factory-wi-props__list, .factory-wi-props__line, .factory-wi-props__line > *')
    .evaluateAll(nodes => nodes.filter(node => node.scrollWidth > node.clientWidth).map(node => node.textContent));
  expect(clipped).toEqual([]);
  const rows = await Promise.all((await lines.all()).map(box));
  expect(rows[1].y).toBeGreaterThanOrEqual(rows[0].y + rows[0].height);
  expect(rows[2].y).toBeGreaterThanOrEqual(rows[1].y + rows[1].height);
});

test("edits the Details tab's User story in its card with no Edit or Done, and folds it to its head", async ({ page }) => {
  await openDetails(page, 1440, 1610);
  const card = descriptionCard(page);
  await expect(card.getByRole('button', { name: /^(Edit|Done|click to edit)$/ })).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Versions', exact: true })).toBeVisible();
  const editor = card.getByRole('textbox', { name: 'Markdown' });
  await expect(editor).not.toBeFocused();
  await editor.click();
  await expect(editor).toBeFocused();
  const fold = card.getByRole('button', { name: 'User story', exact: true });
  await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await expect(editor).toBeHidden();
  await fold.click();
  await expect(editor).toBeVisible();
});

/* 1,200 by 700 is about the narrowest page of two columns: its side is
   455px wide. */
async function openNarrow(page: Page, scene = 'wi-asks') {
  await openScene(page, scene, 1200, 700);
  await expect(page.locator('.factory-wi__body')).toHaveCSS('flex-direction', 'row');
  await expect(page.locator('.factory-wi__doc .cm-content')).toBeVisible();
  return page.locator('.factory-wi__side');
}

function within(inner: { x: number; y: number; width: number; height: number }, outer: { x: number; y: number; width: number; height: number }) {
  return inner.x >= outer.x && inner.x + inner.width <= outer.x + outer.width
    && inner.y >= outer.y && inner.y + inner.height <= outer.y + outer.height;
}

test('keeps the toolbar and the note box at a selection whole inside the narrowest side column', async ({ page }) => {
  const side = await openNarrow(page);
  const toolbar = page.locator('.library-tray-toolbar');
  /* The first line, with no room above it. */
  await page.locator('.factory-wi__doc .cm-line').first().dblclick({ position: { x: 20, y: 8 } });
  await expect(toolbar).toBeVisible();
  await expect(toolbar.locator('kbd').first()).toBeHidden();
  expect(within(await box(toolbar), await box(side))).toBe(true);
  /* A line at the side's bottom edge, with no room under it. */
  await page.keyboard.press('Escape');
  const last = page.locator('.factory-wi__doc .cm-line', { hasText: 'ran the login test 50 times' });
  await last.evaluate(node => node.scrollIntoView({ block: 'end' }));
  await last.dblclick({ position: { x: 35, y: 8 } });
  await expect(toolbar).toBeVisible();
  expect(within(await box(toolbar), await box(side))).toBe(true);
  await toolbar.getByRole('button', { name: /^Note/ }).click();
  const add = page.getByRole('button', { name: 'Add note' });
  await expect(add).toBeVisible();
  expect(within(await box(add), await box(side))).toBe(true);
});

test("closes the block menu once its line scrolls out of the side column", async ({ page }) => {
  await openNarrow(page);
  await page.locator('.factory-wi__doc .cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('\n\n/');
  const menu = page.getByRole('listbox');
  await expect(menu).toBeVisible();
  const view = page.viewportSize()!;
  expect(within(await box(menu), { x: 0, y: 0, ...view })).toBe(true);
  await page.mouse.move(view.width - 50, view.height - 100);
  await page.mouse.wheel(0, -900);
  await expect(menu).toHaveCount(0);
});

test("keeps a line's address chip inside the side column", async ({ page }) => {
  const side = await openNarrow(page);
  await page.locator('.factory-wi__doc .cm-line').first().hover();
  const chip = page.locator('.factory-wi__doc [data-copy-line="1"]');
  await expect(chip).toBeVisible();
  const { x, width } = await box(side);
  expect((await box(chip)).x + (await box(chip)).width).toBeLessThanOrEqual(x + width);
});

test("keeps a line's address chip inside the side column while Cowork can't read the file", async ({ page }) => {
  await openScene(page, 'wi-asks&file=unreadable', 1200, 700);
  const text = page.locator('.factory-wi__doc .library-in-place > .markdown-content');
  await text.locator('p').first().hover();
  const chip = text.locator('[data-copy-line]').first();
  await expect(chip).toHaveCSS('opacity', '1');
  await expect(page.locator('.factory-wi__doc .cm-content')).toHaveCount(0);
  const [side, label] = [await box(page.locator('.factory-wi__side')), await box(chip)];
  expect(label.x + label.width).toBeLessThanOrEqual(side.x + side.width);
});

test("draws a checklist's boxes with no bullets while Cowork can't read the file", async ({ page }) => {
  await open(page, 1440, 1000, 'findings&file=unreadable');
  await showTab(page, 'Details');
  const items = descriptionCard(page).locator('.markdown-content li:has(> .library-passage input[type="checkbox"], > input[type="checkbox"])');
  await expect(items).toHaveCount(4);
  for (const item of await items.all()) await expect(item).toHaveCSS('list-style-type', 'none');
});

test("draws the note box over the tray's Send under a note of one line", async ({ page }) => {
  const side = await openNarrow(page, 'wi-asks&tray=note');
  await page.locator('.factory-wi__doc .cm-content').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Retry the slow call twice.');
  await page.locator('.factory-wi__doc .cm-line').first().dblclick({ position: { x: 20, y: 8 } });
  await page.locator('.library-tray-toolbar').getByRole('button', { name: /^Note/ }).click();
  const note = page.locator('.library-tray-note');
  await expect(note).toBeVisible();
  const send = side.getByRole('group', { name: /^Comments and notes/ }).getByRole('button', { name: /^Send/ }).first();
  expect(meets(await box(send), await box(note))).toBe(true);
  /* A disabled button takes no pointer, so the hit test needs it to. */
  const covered = await send.evaluate(button => {
    (button as HTMLElement).style.pointerEvents = 'auto';
    const over = document.querySelector('.library-tray-note')!.getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    const [left, right] = [Math.max(rect.left, over.left), Math.min(rect.right, over.right)];
    const [top, bottom] = [Math.max(rect.top, over.top), Math.min(rect.bottom, over.bottom)];
    return document.elementFromPoint((left + right) / 2, (top + bottom) / 2)?.closest('.library-tray-note') !== null;
  });
  expect(covered).toBe(true);
});

test("keeps the toolbar on one row in the Details tab's card at 1440px", async ({ page }) => {
  await openDetails(page, 1440, 900);
  await descriptionCard(page).locator('.cm-line').first().dblclick({ position: { x: 20, y: 8 } });
  const toolbar = descriptionCard(page).locator('.library-tray-toolbar');
  await expect(toolbar).toBeVisible();
  const tops = await toolbar.getByRole('button').evaluateAll(nodes => nodes.map(node => {
    const { top, height } = node.getBoundingClientRect();
    return Math.round(top + height / 2);
  }));
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
});

test('draws Comments and notes under the document only while it holds something', async ({ page }) => {
  await openNarrow(page);
  const tray = page.getByRole('group', { name: /^Comments and notes/ });
  await expect(tray).toHaveCount(0);
  await page.locator('.factory-wi__doc .cm-line').first().dblclick({ position: { x: 20, y: 8 } });
  await page.locator('.library-tray-toolbar').getByRole('button', { name: /^Note/ }).click();
  await page.keyboard.type('Which run?');
  await page.getByRole('button', { name: 'Add note' }).click();
  await expect(tray).toContainText('Which run?');
  const text = await box(page.locator('.factory-wi__doc .cm-content'));
  expect((await box(tray)).y).toBeGreaterThanOrEqual(text.y + text.height);
});

test('stacks an answered thread between the document and the tray, across the column', async ({ page }) => {
  await openNarrow(page, 'wi-asks&tray=thread');
  const thread = page.locator('.factory-wi__doc .library-thread-margin');
  await expect(thread).toContainText('The 2:14 AM run.');
  const text = await box(page.locator('.factory-wi__doc .cm-content'));
  const placed = await box(thread);
  expect(placed.y).toBeGreaterThanOrEqual(text.y + text.height);
  expect(placed.x).toBeCloseTo(text.x, 0);
  expect((await box(page.getByRole('group', { name: /^Comments and notes/ }))).y).toBeGreaterThanOrEqual(placed.y + placed.height);
});

test('draws one column under 900px of page, in the order the page holds its parts', async ({ page }) => {
  await open(page, 1000, 2400);
  expect((await box(page.locator('.factory-wi'))).width).toBeLessThan(900);
  await expect(page.locator('.factory-wi__body')).toHaveCSS('flex-direction', 'column');
  const domOrder = await page.locator(PARTS.join(', ')).evaluateAll((nodes, parts) =>
    nodes.map(node => parts.findIndex(part => node.matches(part))), PARTS);
  expect(domOrder).toEqual([0, 1, 2, 3, 4]);
  const tops = [];
  for (const part of PARTS) tops.push((await box(page.locator(part))).y);
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  /* The session window and the document's text sit on the page's 22px
     gutter, the cards and Details 12px in, and the agents run edge to edge. */
  const body = await box(page.locator('.factory-wi__body'));
  expect((await box(page.locator(PARTS[0]))).x).toBeCloseTo(body.x + 22, 0);
  expect((await box(page.locator('.factory-wi__doc > *').first())).x).toBeCloseTo(body.x + 22, 0);
  for (const part of [PARTS[3], PARTS[4]]) expect((await box(page.locator(part))).x).toBeCloseTo(body.x + 12, 0);
  expect((await box(page.locator(PARTS[2]))).x).toBeCloseTo(body.x, 0);
});

/* The Start card of Build's hand-off, on the tab that holds the start's checks. */
async function openStartCard(page: Page, scene: string, width?: number) {
  await openScene(page, scene, width);
  await page.locator('[data-factory-ask="next-build"]').getByRole('button', { name: /^Details/ }).click();
  const card = page.getByRole('dialog', { name: 'Start Build?' });
  await card.getByRole('tab', { name: 'Before Build starts', exact: true }).click();
  await expect(card.getByRole('group', { name: 'Repositories', exact: true })).toBeVisible();
  return card;
}
/* What the page sent of the work item's repositories, in order. */
const savedRepositories = (page: Page) => page.evaluate(() => (window as unknown as {
  fixtureRequests: { method: string; body: { repositories?: { resource_id: string }[] } }[];
}).fixtureRequests.filter(row => row.method === 'PATCH').map(row => row.body.repositories?.map(repository => repository.resource_id)));

test("shows the work item's repositories first on a later agent's Start card, in one column with their count", async ({ page }) => {
  const card = await openStartCard(page, 'wi-start-repositories');
  const row = card.locator('.factory-wi-repos-row');
  const chips = row.getByRole('listitem');
  await expect(chips).toHaveText(['cowork-server', 'cowork', 'docs']);
  const [label, first, add, count] = [await box(row.locator('.factory-wi-repos-row__label')), await box(chips.first()),
    await box(row.getByRole('button', { name: 'Add', exact: true })), await box(row.getByText('3 of 17', { exact: true }))];
  expect(label.width).toBe(88);
  expect(first.x - label.x).toBe(98);
  for (const part of [label, first, add]) expect([part.y, part.height]).toEqual([label.y, 28]);
  expect(count.x).toBe(first.x);
  expect(count.y - (first.y + first.height)).toBeCloseTo(4, 0);
  await expect(chips.first()).toHaveCSS('border-top-color', 'rgb(42, 57, 87)');
  await expect(chips.first()).toHaveCSS('border-radius', '8px');
  await expect(chips.first()).toHaveCSS('font-size', '12.5px');
  await expect(chips.first()).toHaveCSS('font-weight', '500');
  const [passed, permission] = [card.getByText('Build gets its own branch and its own copy of the code to work in.'),
    card.getByText('Build starts in Claude Code’s default mode, so its permission asks come to the Inbox.')];
  for (const line of [passed, permission]) await expect(line).toHaveCSS('color', 'rgb(138, 151, 174)');
  /* The panel's 10px runs between every two rows, with none for a check that has nothing to say. */
  const [line, start] = [await box(permission), await box(card.getByRole('textbox', { name: 'Start line' }))];
  expect(start.y - (line.y + line.height)).toBeCloseTo(10, 0);
});

test('opens the Start card on its repositories after a sign-off whose work item has none, and saves the picks once', async ({ page }) => {
  await openScene(page, 'wi-start-no-repository');
  await page.getByRole('region', { name: 'Stage', exact: true }).getByRole('button', { name: /^Start build/ }).click();
  const card = page.getByRole('dialog', { name: 'Start Build?' });
  await expect(card.getByText('Plan is signed off, and Cowork made no branch.')).toBeVisible();
  const row = card.locator('.factory-wi-repos-row');
  const question = row.getByText('Which repositories does Build need?');
  await expect(question).toHaveCSS('font-size', '13px');
  await expect(question).toHaveCSS('color', 'rgb(242, 246, 255)');
  await expect(row.getByText('0 of 17', { exact: true })).toBeVisible();
  const reason = row.getByText('Select a repository for this work item first. Start stays off until you do.');
  await expect(reason).toHaveCSS('font-size', '12.5px');
  await expect(reason).toHaveCSS('color', 'rgb(138, 151, 174)');
  await expect(card.getByRole('tab', { name: 'Before Build starts', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(card.getByRole('textbox', { name: 'Branch' })).toHaveCount(0);
  await expect(card.getByRole('button', { name: /^Start/ })).toBeDisabled();
  const add = row.getByRole('button', { name: 'Add', exact: true });
  await expect(add).toBeFocused();
  await add.click();
  for (const name of ['cowork', 'docs']) await page.getByRole('checkbox', { name, exact: true }).click();
  expect(await savedRepositories(page)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(card.getByRole('textbox', { name: 'Branch' })).toHaveValue('fix/flaky-login-test');
  await expect(row.getByRole('listitem')).toHaveText(['cowork', 'docs']);
  await expect(card.getByRole('button', { name: /^Start/ })).toBeEnabled();
  expect(await savedRepositories(page)).toEqual([['res-cowork', 'res-docs']]);
  /* A closed card stays closed: the click opened it once. */
  await card.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(card).toBeHidden();
  await page.waitForTimeout(500);
  await expect(card).toBeHidden();
});

/* 720px is the window's own minimum. */
test('keeps a 60-character repository name inside its chip, with its buttons in the row, in the narrowest window', async ({ page }) => {
  const card = await openStartCard(page, 'wi-start-long-repository', 720);
  const row = card.locator('.factory-wi-repos-row');
  const whole = await box(row);
  const chip = row.getByRole('listitem').first();
  const name = chip.locator('.factory-wi-repos__name');
  expect(await name.evaluate(node => node.scrollWidth > node.clientWidth && getComputedStyle(node).textOverflow)).toBe('ellipsis');
  const [chipBox, remove] = [await box(chip), await box(chip.getByRole('button'))];
  expect(remove.x + remove.width).toBeLessThanOrEqual(chipBox.x + chipBox.width);
  for (const button of await row.getByRole('button').all()) {
    const { x, y, width, height } = await box(button);
    expect(x + width).toBeLessThanOrEqual(whole.x + whole.width);
    expect(y + height / 2).toBeCloseTo(chipBox.y + chipBox.height / 2, 0);
  }
});
