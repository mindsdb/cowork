import { test, expect, type Locator, type Page } from '@playwright/test';
import { buttonRow } from './helpers/button-row';
import { axeViolations } from './helpers/axe';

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
/* Whether a button's words show whole on its one line: nothing of them is
   wider than the button, and they draw as one line box. */
const onOneLine = (locator: Locator) => locator.evaluate(element => {
  const words = document.createRange();
  words.selectNodeContents(element);
  const tops = new Set([...words.getClientRects()].filter(rect => rect.width > 0).map(rect => Math.round(rect.top)));
  return element.scrollWidth <= element.clientWidth && tops.size === 1;
});
/* Whether two boxes share any area. */
const overlap = (a: Awaited<ReturnType<typeof box>>, b: Awaited<ReturnType<typeof box>>) =>
  a.x < right(b) && b.x < right(a) && a.y < bottom(b) && b.y < bottom(a);

async function open(page: Page, query: string, width: number) {
  await page.goto(`/?part=${query}&width=${width}`);
  await expect(page.locator('body[data-ready]')).toBeAttached();
  // Inter swaps in when it loads (font-display: swap); measure after it has.
  await page.evaluate(() => document.fonts.ready);
}

async function shot(page: Page, name: string, area = page.getByTestId('pane')) {
  const dir = process.env.FACTORY_FIT_SHOTS;
  if (dir) await area.screenshot({ path: `${dir}/${name}.png` });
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
    for (const name of ['Open the agent', 'Stop']) {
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
    await expect(line).toHaveText('An approval for this plan came from outside this window. Cowork refused it, and the plan still needs you.');
    expect((await box(line)).y).toBeGreaterThanOrEqual(bottom(await box(page.locator('.factory-ask-row').first())) - 0.5);
    await expectInside(page.locator('.factory-ask-rows__list'));
  });
}

/* A 720px window leaves 373px beside the open sidebar. A modal can use
   the full window, while the choice and Properties must fit the pane. */
for (const [windowWidth, width] of [[1440, WIDE], [720, 373]] as const) {
  test(`optional Linear ticket keeps the choice, Build, Properties and consent visible at ${windowWidth}px`, async ({ page }) => {
    await page.setViewportSize({ width: windowWidth, height: 900 });
    const pane = page.getByTestId('pane');
    await open(page, 'optional-ticket&state=choice', width);
    const create = pane.getByRole('button', { name: 'Create the ticket', exact: true });
    const skip = pane.getByRole('button', { name: 'No ticket', exact: true });
    await expect(pane.getByRole('button', { name: /Create the ticket needs you/ })).toBeInViewport({ ratio: 1 });
    await expect(pane.getByRole('textbox', { name: 'Title' })).toHaveValue('Fix the flaky login test');
    await expect(pane.getByRole('textbox', { name: 'Description' })).toHaveValue(/## Why this matters/);
    await expect(create).toBeVisible();
    await expect(skip).toBeVisible();
    expect(Math.abs((await box(skip)).y - (await box(create)).y)).toBeLessThan(2);
    expect(await whole(create)).toBe(true);
    expect(await whole(skip)).toBe(true);
    await expectInside(pane);
    await shot(page, `optional-ticket-choice-${windowWidth}`);

    await open(page, 'optional-ticket&state=build', width);
    await expect(pane.locator('.factory-stage-row__ticket')).toHaveText(/Plan signed off.*No ticket.*Start Build/);
    const build = pane.locator('[data-factory-ask="next"]');
    const start = build.getByRole('button', { name: 'Start', exact: true });
    const defer = build.getByRole('button', { name: 'Not now' });
    const branch = build.getByRole('textbox', { name: 'Branch' });
    const account = build.getByRole('button', { name: /Claude · your sign-in/ });
    const model = build.getByRole('combobox', { name: 'Model' });
    const effort = build.getByRole('button', { name: 'Effort' });
    await expect(start).toBeEnabled();
    await expect(build.getByRole('heading', { name: 'Start Build?' })).toBeVisible();
    await expect(build.getByText(/signed plan is version 2 of the User story/)).toBeVisible();
    await expect(build.getByText('Plan suggests these picks')).toBeVisible();
    await expect(build.getByRole('group', { name: 'Repositories' })).toContainText('web');
    await expect(branch).toHaveValue('fix/flaky-login-test');
    await expect(model).toContainText('Opus 5.5');
    await expect(effort).toContainText(/Xhigh.*Suggested/i);
    for (const control of [branch, account, model, effort, build.getByRole('switch', { name: 'Ultracode' }), defer, start]) {
      await expect(control).toBeInViewport({ ratio: 1 });
    }
    expect(Math.abs((await box(defer)).y - (await box(start)).y)).toBeLessThan(2);
    await expectInside(build);
    await expectInside(pane);
    await shot(page, `optional-ticket-build-${windowWidth}`);
    const answers = await recordFitAnswers(page);
    await defer.click();
    await expect.poll(() => answers.jsonValue()).toEqual([{ askId: 'next', body: { decision: 'not_now', opened_seq: 5, memory_level: null } }]);

    await open(page, 'optional-ticket&state=linked', width);
    await expect(pane.getByRole('button', { name: /^Details/ })).toBeVisible();
    await expect(pane.locator('.factory-ask--ticket-start')).toHaveCount(0);

    await open(page, 'optional-ticket&state=properties', width);
    await expect(pane.getByText('No ticket', { exact: true })).toBeVisible();
    await expect(pane.getByText(/chose No ticket/)).toBeVisible();
    expect(await whole(create)).toBe(true);
    await expectInside(pane);
    await shot(page, `optional-ticket-properties-${windowWidth}`);
    await create.click();
    const dialog = page.getByRole('dialog', { name: 'Create a Linear ticket?' });
    await expect(dialog.getByText('Connection · Northwind Linear')).toBeVisible();
    const consent = dialog.getByText(/existing Findings.*sync both ways/);
    await expect(consent).toBeInViewport({ ratio: 1 });
    const confirm = dialog.getByRole('button', { name: 'Create the ticket' });
    await expect(confirm).toBeEnabled();
    expect(bottom(await box(consent))).toBeLessThan((await box(confirm)).y);
    await expectInside(dialog);
    await shot(page, `optional-ticket-confirm-${windowWidth}`, dialog);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(skip).toHaveCount(0);
    await expect(create).toBeEnabled();

    await open(page, 'optional-ticket&state=recovery', width);
    await expect(pane.getByText('Earlier creation unconfirmed')).toBeVisible();
    await expect(create).toHaveCount(0);
    await expectInside(pane);
    await shot(page, `optional-ticket-unconfirmed-${windowWidth}`);
    await pane.getByRole('button', { name: 'Review Linear ticket' }).click();
    const recovery = page.getByRole('dialog', { name: 'Review Linear ticket' });
    const link = recovery.getByRole('button', { name: 'Link and sync Findings' });
    await expect(link).toHaveAccessibleDescription(/Link NW-128 without changing its title or description.*sync both ways/);
    await expect(link).toBeInViewport({ ratio: 1 });
    await expectInside(recovery);
    await shot(page, `optional-ticket-link-${windowWidth}`, recovery);
    await recovery.getByRole('textbox', { name: 'Title' }).fill('Fix the flaky login test');
    await recovery.getByText('Current text in Linear').click();
    await expect(recovery.getByText('Keep the login test stable')).toBeVisible();
    const update = recovery.getByRole('button', { name: 'Update and link' });
    await expect(update).toHaveAccessibleDescription(/Replace the title of NW-128.*sync both ways/);
    await update.focus();
    await page.keyboard.press('Enter');
    await expect(update).toBeEnabled();
    await expect(update).toBeInViewport({ ratio: 1 });
    await expectInside(recovery);
    await shot(page, `optional-ticket-update-${windowWidth}`, recovery);
    await recovery.getByRole('button', { name: 'Cancel' }).click();
    await expect(pane.getByText('Earlier creation unconfirmed')).toBeVisible();
  });
}

/* Fit the actual host surfaces. A standalone ask list omits the stage's
   popover context, and cannot show whether an agent tab duplicates a draft. */
async function openAskPage(page: Page, scene: string, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.clock.setFixedTime(new Date('2026-12-04T12:00:00Z'));
  const session = '2ed04e18-0000-4000-8000-000000000001';
  const envelope = { session_id: session, harness: 'claude_code', source: 'hook', prompt_id: null, partial_fields: [] };
  const reply = scene.split('&')[0] === 'ticket' ? 'Here’s the ticket draft.' : 'Here are the three sub-issues I’d create.';
  const events = [
    { ...envelope, seq: 1, at: '2026-12-04T11:57:00Z', kind: 'turn.started',
      data: { turn_index: 1, opened_by: 'user', prompt: 'Add retry to the sync job.', spans: [] } },
    { ...envelope, seq: 2, at: '2026-12-04T11:58:00Z', kind: 'turn.ended',
      data: { turn_index: 1, reason: 'stop', reply, historical: false, restored: false, phantom: false } },
  ];
  // A healthy, idle sidecar stream and an empty local draft store on this test page.
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget {
      onopen?: () => void;
      constructor() { super(); queueMicrotask(() => this.onopen?.()); }
      close() {}
    } as unknown as typeof EventSource;
    Object.assign(window, { antontron: { ...window.antontron, factoryChatDrafts: {
      read: async () => ({ kind: 'read', text: '' }),
      write: async () => false,
    } } });
  });
  // Only the isolated browser fixture reads these sidecar responses.
  await page.route('**/api/v1/factory/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith(`/sessions/${session}/events`)) {
      return route.fulfill({ json: { items: events, as_of_seq: 40, epoch: 1, more: false } });
    }
    if (path.endsWith('/answers')) return route.fulfill({ json: { asks: [], next_before: null } });
    return route.fulfill({ status: 404, json: {} });
  });
  await open(page, 'ask-page&scene=' + scene, width);
  return reply;
}

// Record answers from the fixture's callback in this page, without sending them to a service.
async function recordFitAnswers(page: Page) {
  return page.evaluateHandle(() => {
    const answers: unknown[] = [];
    window.addEventListener('factory-fit-answer', event => answers.push((event as CustomEvent).detail));
    return answers;
  });
}

for (const host of ['chat', 'stage']) {
  test(`the full ticket sign-off label fits a narrow ${host} and signs off once`, async ({ page }) => {
    await openAskPage(page, 'ticket&linear' + (host === 'stage' ? '&stage' : ''), 373);
    const answers = await recordFitAnswers(page);
    const sign = page.getByRole('button', { name: 'Sign off and view ticket draft' });
    await expect(sign).toBeVisible();
    expect(await whole(sign.locator('.truncate'))).toBe(true);
    await sign.click();
    await expect.poll(() => answers.jsonValue()).toEqual([{ askId: 'ticket', body: { decision: 'sign_off', opened_seq: 15 } }]);
  });
}

test('repeated sub-issues show the whole proposal and require the approval shortcut in Answer', async ({ page }) => {
  await openAskPage(page, 'sub-issues&repeated', SPLIT);
  const answers = await recordFitAnswers(page);
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  const popup = page.getByRole('dialog', { name: 'What Build asks' });
  await expect(popup.getByRole('heading', { name: 'Build is asking repeatedly' })).toBeVisible();
  const parts = popup.getByRole('article').getByRole('listitem');
  await expect(parts).toHaveText([
    'a · Retry the fetch with backoff. Changes the sync worker for NW-128.',
    'b · Make the row write safe to repeat. Changes the sync worker for NW-128.',
    'c · Log each retry with its wait. Changes the sync worker for NW-128.',
  ]);
  await expect(parts.last()).toBeVisible();
  const create = popup.getByRole('button', { name: 'Create the sub-issues' });
  await expect(create.locator('kbd')).toHaveCount(1);
  await create.press('Enter');
  expect(await answers.jsonValue()).toEqual([]);
  await shot(page, 'repeated-sub-issues-preview', popup);
  const shortcut = await create.getAttribute('aria-keyshortcuts');
  expect(shortcut).toMatch(/^(Control|Meta)\+Enter$/);
  await create.press(shortcut!);
  await expect.poll(() => answers.jsonValue()).toEqual([{ askId: 'sub-issues', body: { decision: 'allow_once' } }]);
});

test('a repeated refused plan has one accessible warning inside Details and one under the steps after closing', async ({ page }) => {
  await openAskPage(page, 'refusal&repeated', SPLIT);
  const stage = page.getByRole('region', { name: 'Stage' });
  const warning = stage.getByRole('note');
  await expect(warning).toContainText('Cowork refused it');
  await stage.getByRole('button', { name: 'Answer', exact: true }).click();
  await page.getByRole('dialog', { name: 'What Build asks' }).getByRole('button', { name: /^Details/ }).click();
  const details = page.getByRole('dialog', { name: /Plan approval/i });
  await expect(details.getByRole('note')).toContainText('Cowork refused it');
  await expect(page.getByRole('note')).toHaveCount(1);
  await shot(page, 'repeated-plan-refusal-details', details);
  await details.getByRole('button', { name: 'Close' }).click();
  await expect(warning).toBeVisible();
  await expect(page.getByRole('note')).toHaveCount(1);
});

test('an empty Chat revision can be completed in Terminal and survives the return to Chat', async ({ page }) => {
  await openAskPage(page, 'ticket', WIDE);
  const answers = await recordFitAnswers(page);
  const chat = page.getByRole('log').locator('[data-factory-ask="ticket"]');
  await chat.getByRole('button', { name: 'Send back to Plan' }).click();
  await expect(chat.getByRole('textbox', { name: 'Note for Plan’s new run' })).toHaveValue('');
  await page.getByRole('tab', { name: 'Terminal' }).click();
  await page.locator('.factory-agent-tab__cards').getByRole('button', { name: 'Send back to Plan' }).click();
  const editor = page.getByRole('dialog', { name: 'Note for Plan’s new run' });
  const send = editor.getByRole('button', { name: 'Run Plan again' });
  await expect(send).toBeDisabled();
  const revision = 'Cover recovery after a timeout.';
  await editor.getByRole('textbox', { name: 'Note for Plan’s new run' }).fill(revision);
  await expect(send).toBeEnabled();
  await shot(page, 'terminal-revision-editor');
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: 'Chat' }).click();
  await expect(chat.getByRole('textbox', { name: 'Note for Plan’s new run' })).toHaveValue(revision);
  expect(await answers.jsonValue()).toEqual([]);
  await chat.getByRole('button', { name: 'Run Plan again' }).click();
  await expect.poll(() => answers.jsonValue()).toEqual([{ askId: 'ticket', body: { decision: 'send_back', opened_seq: 15, note: revision } }]);
});

async function checkLongTicket(page: Page) {
  await open(page, 'ask-page&scene=ticket&long=1', SPLIT);
  const card = page.getByRole('log').locator('[data-factory-ask="ticket"]');
  const draft = card.locator('.factory-ask__summary[role="region"]');
  const first = draft.getByRole('heading', { name: 'Add retry to the sync job', exact: true });
  const last = draft.getByText(/Team Northwind/);
  await expect(draft).toHaveAttribute('tabindex', '0');
  expect(await draft.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(200);
  await draft.focus();
  await draft.press('Home');
  await expect(draft).toHaveClass(/is-cut-end/);
  await expect(draft).not.toHaveClass(/is-cut-start/);
  await expect(draft).toHaveCSS('overflow-y', 'auto');
  expect((await box(first)).y).toBeGreaterThanOrEqual((await box(draft)).y - 1);
  expect(bottom(await box(first))).toBeLessThanOrEqual(bottom(await box(draft)) + 1);
  await shot(page, 'H-Ticket-owed-520-start');
  await draft.press('End');
  await expect(draft).toHaveClass(/is-cut-start/);
  await expect(draft).not.toHaveClass(/is-cut-end/);
  expect((await box(last)).y).toBeGreaterThanOrEqual((await box(draft)).y - 1);
  expect(bottom(await box(last))).toBeLessThanOrEqual(bottom(await box(draft)) + 1);
  await expect(card.getByRole('button', { name: /^More actions/ })).toBeVisible();
  await shot(page, 'H-Ticket-owed-520-end');
}

for (const width of [WIDE, SPLIT]) {
  for (const scene of ['ticket', 'sub-issues'] as const) {
    test(`the hosted ${scene} draft follows the agent's message in a ${width}px pane`, async ({ page }) => {
      const reply = await openAskPage(page, scene, width);
      const transcript = page.getByRole('log');
      const message = transcript.getByText(reply, { exact: true });
      const card = transcript.locator(`[data-factory-ask="${scene}"]`);
      await expect(message).toBeVisible();
      await expect(card).toBeVisible();
      await expect(page.getByText(/Couldn’t load your unsent text|Reconnecting… this chat/)).toHaveCount(0);
      expect((await box(card)).y).toBeGreaterThanOrEqual(bottom(await box(message)) - 1);
      const strip = page.locator('.factory-agent-tab__cards');
      await expect(strip.locator('[data-factory-ask]')).toHaveCount(0);
      if (scene === 'ticket') {
        await expect(card).toContainText('Acceptance criteria');
        await expect(card).toContainText('A retry never writes a row twice.');
        await expect(card.getByRole('button', { name: 'Start build' })).toBeVisible();
        await expect(card.getByRole('button', { name: /^More actions/ })).toBeVisible();
      } else {
        const heading = card.getByText('Reaches other people · the sub-issues', { exact: true });
        await expect(heading).toHaveCSS('color', 'rgb(253, 230, 138)');
        await expect(heading).toHaveCSS('line-height', '18px');
        await expect(card).toContainText('1 min');
        const rows = card.getByRole('listitem');
        await expect(rows).toHaveCount(3);
        await expect(rows.first()).toContainText('a · Retry the fetch with backoff. Changes');
        const firstRow = await box(rows.first());
        let previousBottom = firstRow.y;
        for (const row of await rows.all()) {
          await expect(row).toHaveCSS('display', 'list-item');
          await expect(row).toHaveCSS('list-style-type', 'disc');
          await expect(row).toHaveCSS('line-height', '20.25px');
          await expect(row.locator('strong')).toHaveCSS('font-weight', '500');
          const rect = await box(row);
          expect(Math.abs(rect.x - firstRow.x)).toBeLessThan(1);
          expect(rect.y).toBeGreaterThanOrEqual(previousBottom - 1);
          previousBottom = bottom(rect);
        }
        await expect(card).not.toContainText('Parent:');
        await expect(card.getByRole('button', { name: 'Create the sub-issues' })).toBeVisible();
      }
      await shot(page, `${scene === 'ticket' ? 'H-Ticket-owed' : 'H-SubIssues'}-${width}`);
      await page.getByRole('tab', { name: 'Terminal' }).click();
      await expect(strip.locator(`[data-factory-ask="${scene}"]`)).toBeVisible();
      await page.getByRole('tab', { name: 'Chat' }).click();
      await expect(card).toBeVisible();
      await expect(page.locator(`[data-factory-ask="${scene}"]`)).toHaveCount(1);
      if (scene === 'ticket' && width === SPLIT) await checkLongTicket(page);
    });
  }

  test(`the agent's handoff row sits above its Terminal in a ${width}px pane`, async ({ page }) => {
    await openAskPage(page, 'terminal', width);
    const row = page.locator('.factory-agent-tab__cards [data-factory-ask="terminal"]');
    const terminal = page.getByRole('tabpanel', { name: 'Terminal' });
    await expect(row).toContainText('Build added the retries and covered them with tests.');
    await expect(row).toHaveCSS('line-height', '19.5px');
    await expect(row.getByRole('button', { name: 'Open draft PR' })).toBeVisible();
    await expect(row.getByRole('button', { name: /^More actions/ })).toBeVisible();
    expect(bottom(await box(row))).toBeLessThanOrEqual((await box(terminal)).y + 1);
    await shot(page, `R14-AgentTerm-k3-Waiting-eng5502-owed-${width}`);
  });

  test(`the stage Answer popover shows one repeated permission row in a ${width}px pane`, async ({ page }) => {
    await openAskPage(page, 'repeated', width);
    await page.getByRole('button', { name: 'Answer', exact: true }).click();
    const group = page.locator('.factory-stage-row__answers .factory-asks__repeated');
    await expect(group).toContainText('11 asks are waiting.');
    const row = group.locator('.factory-ask-row');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Permission');
    await expect(row).toContainText('pnpm vitest run test/api/sessions.test.ts');
    await expect(row).toContainText('Answer this in the Terminal tab');
    await expect(row).toHaveCSS('border-top-width', '0px');
    await expect(row.getByRole('button', { name: 'Open Terminal' })).toHaveCount(0);
    await expectInside(group);
    await shot(page, `D-AskingRepeatedly-${width}`);
    await row.getByRole('button', { name: /Details/ }).click();
    const details = page.getByRole('dialog', { name: /Permission/ });
    await expect(details).toContainText('pnpm vitest run test/api/sessions.test.ts');
    await details.getByRole('button', { name: 'Close' }).click();
    await expect(details).toHaveCount(0);
    await expect(row).toBeVisible();
  });

  test(`the stage's refusal shows under its steps before Answer opens in a ${width}px pane`, async ({ page }) => {
    await openAskPage(page, 'refusal', width);
    const stage = page.getByRole('region', { name: 'Stage' });
    const line = stage.getByRole('note');
    await expect(line).toHaveText('An approval for this plan came from outside this window. Cowork refused it, and the plan still needs you.');
    await expect(line).toHaveCSS('color', 'rgb(252, 165, 165)');
    await expect(line).toHaveCSS('border-top-color', 'rgba(239, 68, 68, 0.3)');
    await expect(line).toHaveCSS('background-color', 'rgba(239, 68, 68, 0.08)');
    await expect(line).toHaveCSS('padding', '8px 10px');
    await expect(line).toHaveCSS('font-size', '12.5px');
    await expect(line).toHaveCSS('border-radius', '8px');
    await expect(line.locator('svg')).toBeVisible();
    const rect = await box(line);
    expect(rect.y).toBeGreaterThanOrEqual(bottom(await box(stage.getByRole('list', { name: 'Build’s steps' }))) - 1);
    if (width === WIDE) expect(rect.width).toBeLessThan((await box(stage)).width - 1);
    await expectInside(stage);
    await shot(page, `C-Refusals-Line-${width}`);
    await stage.getByRole('button', { name: 'Answer', exact: true }).click();
    await expect(page.locator('.factory-stage-row__answers')).toBeVisible();
    await expect(page.getByText('An approval for this plan came from outside this window.', { exact: false }).filter({ visible: true })).toHaveCount(1);
  });
}

for (const width of [WIDE, SPLIT]) {
  for (const tab of ['open', 'done']) {
    test(`the Work items list's ${tab} rows in a ${width}px pane show each time whole`, async ({ page }) => {
      /* 7 AM in New York, so an item added 20 minutes ago was added today. */
      await page.clock.setFixedTime(new Date('2026-12-04T12:00:00Z'));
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

test('dragging across an Inbox title selects its text, and a plain click opens its work item', async ({ page }) => {
  await open(page, 'work&tab=open', WIDE);
  const title = page.getByRole('button', { name: /^Keep the nightly import/ });
  const row = page.getByRole('listitem').filter({ has: title });
  await expect(row).toHaveCSS('cursor', 'pointer');

  /* Aim at the glyphs themselves, so font metrics and the truncated title's width do not set the drag. */
  const selectedWords = 'the nightly';
  const drag = await title.evaluate((button, words) => {
    const text = document.createTreeWalker(button, NodeFilter.SHOW_TEXT).nextNode()!;
    const start = text.textContent!.indexOf(words);
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, start + words.length);
    const { left, right, top, height } = range.getBoundingClientRect();
    return { start: left + 0.5, end: right - 0.5, y: top + height / 2 };
  }, selectedWords);
  await page.mouse.move(drag.start, drag.y);
  await page.mouse.down();
  await page.mouse.move(drag.end, drag.y, { steps: 12 });
  await page.mouse.up();
  await expect(row).toBeVisible();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(selectedWords);
  await shot(page, 'inbox-selected-title', row);

  await title.click();
  await expect(page.getByRole('heading', { name: /^Keep the nightly import/ })).toBeVisible();
});

/* Each row of the Agents list: where its button sits, how tall its first line
   and its chip are, and what doesn't fit. */
const agentRows = (page: Page) => page.locator('.factory-agents__row').evaluateAll(rows => rows.map(row => {
  const at = (selector: string) => row.querySelector<HTMLElement>(selector);
  const button = at('.factory-agents__act .btn');
  const chip = at('.factory-state-chip')!;
  const line = at('.factory-agents__context')!;
  const edge = row.getBoundingClientRect();
  return {
    id: row.getAttribute('data-session-id'),
    line: at('.factory-row__line')!.getBoundingClientRect().height,
    chip: chip.getBoundingClientRect().height,
    button: button && [button.getBoundingClientRect().left - edge.left, button.offsetWidth, button.offsetHeight].map(Math.round).join(' '),
    cut: Boolean(button && button.scrollWidth > button.clientWidth),
    overlaps: at('.factory-agents__state')!.lastElementChild!.getBoundingClientRect().right > line.getBoundingClientRect().left
      || chip.getBoundingClientRect().right > line.getBoundingClientRect().left,
    past: at('.factory-agents__menu')!.getBoundingClientRect().right > edge.right,
  };
}));

/* The widest pane, a split, and the smallest window's pane. */
for (const { width, button } of [{ width: 1376, button: '1238 84 28' }, { width: 720, button: '582 84 28' }, { width: 452, button: '338 72 28' }]) {
  for (const language of ['en', 'de', 'fr', 'it']) for (const cost of ['', '&cost=1']) {
    test(`the Agents list keeps every button in one column in a ${width}px pane, in ${language}${cost && ', with Show cost on'}`, async ({ page }) => {
      await page.addInitScript(lang => localStorage.setItem('cowork.language', lang), language);
      await open(page, 'agents' + cost, width);
      await expect(page.locator('html')).toHaveAttribute('lang', language);
      await expect(page.locator('.factory-agents__cost')).toHaveCount(cost ? 14 : 0);
      await shot(page, `agents-${width}-${language}${cost && '-cost'}`);
      const rows = await agentRows(page);
      expect(rows.length).toBe(15);
      expect([...new Set(rows.map(row => row.button).filter(Boolean))]).toEqual([button]);
      for (const { id, button: _, ...row } of rows) {
        expect.soft(row, id!).toEqual({ line: 44, chip: 22, cut: false, overlaps: false, past: false });
      }
      await expectInside(page.locator('.factory-agents'));
    });
  }
}

/* Just above each width at which the list drops a part or narrows its names. */
for (const width of [1011, 970, 721, 690]) for (const language of ['en', 'de', 'fr', 'it', 'ja']) {
  test(`the Agents list leaves its line and its attempts link room in a ${width}px pane with Show cost on, in ${language}`, async ({ page }) => {
    /* The fixture's rows are dated back from the page's clock, the oldest by
       30 hours. While that lands in the year before, its date prints the
       year and the state column widens, so the page keeps a fixed clock. */
    await page.clock.setFixedTime(new Date('2026-12-04T12:00:00Z'));
    await page.addInitScript(lang => localStorage.setItem('cowork.language', lang), language);
    await open(page, 'agents&cost=1', width);
    await shot(page, `agents-${width}-${language}-cost`);
    const widths = await page.locator('.factory-agents__context').evaluateAll(lines => lines.map(line => line.clientWidth));
    expect(Math.min(...widths)).toBeGreaterThanOrEqual(100);
    const attempts = await page.locator('.factory-agents__attempts').first().evaluate(link => [link.clientWidth, link.scrollWidth]);
    expect(attempts[0]).toBeGreaterThanOrEqual(Math.min(80, attempts[1]));
    await expectInside(page.locator('.factory-agents'));
  });
}

/* The longest line a pause shows: Cowork couldn't ask for the note because of a dialog. */
const LONGEST_PAUSE_LINE = 'Pause not finished: a dialog in its terminal keeps Cowork from asking for its note';

for (const width of [WIDE, SPLIT]) {
  test(`a pausing coordinator's row in a ${width}px Agents list holds its longest line on its hover and Stop in the button column`, async ({ page }) => {
    await open(page, 'agents&coordinator=pausing', width);
    await shot(page, `agents-coordinator-pausing-${width}`);
    const row = page.locator('.factory-agents__coordinator');
    await expect(row.locator('.factory-agents__line')).toHaveAttribute('title', LONGEST_PAUSE_LINE);
    const button = row.getByRole('button', { name: 'Stop Coordinator' });
    await expect(button).toBeVisible();
    expect(await onOneLine(button)).toBe(true);
    await expectInside(row);
  });
}

test('an earlier attempt opens under its step with Open in the button column', async ({ page }) => {
  await open(page, 'agents', 1376);
  await page.getByRole('button', { name: '1 earlier attempt' }).click();
  await shot(page, 'agents-attempt');
  const attempt = (await agentRows(page)).find(row => row.id === 'attempt')!;
  expect(attempt).toEqual({ id: 'attempt', line: 44, chip: 22, button: '1238 84 28', cut: false, overlaps: false, past: false });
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

/* A token's payload, as far as the footer reads it. */
const ACCOUNT_TOKEN = ['{}', JSON.stringify({ sub: 'user-1', name: 'Alexandra Morgan-Fitzgerald', activate_organization: { id: 'org-1', name: 'Northwind Traders' } }), '']
  .map(part => Buffer.from(part).toString('base64url')).join('.');

/* The side bar is 268px wide in a 1,100px window and 344px in a 1,440px one. */
for (const [window, sidebar] of [[1100, 268], [1440, 344]] as const) {
  for (const [state, token, query, names] of [
    ['signed in', ACCOUNT_TOKEN, 'foot', [/Alexandra/, 'Use the light theme', /^Terminal/]],
    ['signed out', null, 'foot', ['Settings', 'Use the light theme', /^Terminal/]],
    ["signed out with Cowork's service stopped", null, 'foot&offline', [/^Backend/, 'Settings', 'Use the light theme', /^Terminal/]],
  ] as const) {
    test(`the side bar's footer keeps its buttons on one line at ${sidebar}px, ${state}`, async ({ page }) => {
      await page.addInitScript(value => { Object.assign(globalThis, { antontron: { getAccessToken: async () => value } }); }, token);
      await page.setViewportSize({ width: window, height: 900 });
      await open(page, query, 1080);
      const row = page.locator('.anton-sidebar__footer-row').filter({ has: page.getByRole('button', { name: /^Terminal/ }) });
      for (const name of names) await expect(row.getByRole('button', { name })).toBeVisible();
      await shot(page, `foot-${sidebar}-${state.replace(/\W+/g, '-')}`, page.locator('.anton-sidebar__footer'));
      expect((await box(page.locator('aside'))).width).toBe(sidebar);

      const buttons = await Promise.all(names.map(name => box(row.getByRole('button', { name }))));
      buttons.slice(1).forEach((next, index) => {
        expect(next.x).toBeGreaterThanOrEqual(right(buttons[index]));
        expect(Math.abs(next.y + next.height / 2 - buttons[index].y - buttons[index].height / 2)).toBeLessThanOrEqual(1);
      });
      await expectInside(row);

      /* Terminal looks like the button beside it, at rest and under the pointer, and stays lit while its panel shows. */
      const look = (name: string | RegExp) => row.getByRole('button', { name }).evaluate(element => {
        const { backgroundColor, color, width, height, borderTopWidth, borderTopLeftRadius } = getComputedStyle(element);
        return { backgroundColor, color, width, height, borderTopWidth, borderTopLeftRadius };
      });
      /* Colors fade in over the hover's transition; compare them once it ends. */
      const settled = async (name: string | RegExp) => {
        await row.getByRole('button', { name }).evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
        return look(name);
      };
      const rest = await settled('Use the light theme');
      expect(rest.backgroundColor).toBe('rgba(0, 0, 0, 0)');
      expect(await settled(/^Terminal/)).toEqual(rest);
      await row.getByRole('button', { name: 'Use the light theme' }).hover();
      const hovered = await settled('Use the light theme');
      expect(hovered.backgroundColor).not.toBe(rest.backgroundColor);
      await row.getByRole('button', { name: /^Terminal/ }).hover();
      expect(await settled(/^Terminal/)).toEqual(hovered);
      await row.getByRole('button', { name: /^Terminal/ }).click();
      await page.mouse.move(0, 0);
      expect(await settled(/^Terminal/)).toEqual(hovered);
    });
  }
}

test("a hosted agent's Chat gives each prompt its line in the rail", async ({ page }) => {
  await open(page, 'chat', WIDE);
  const entries = page.locator('.factory-chat-outline__entry');
  await expect(entries).toHaveCount(3);
  for (const entry of await entries.all()) {
    const line = await box(entry.locator('.factory-chat-outline__line'));
    expect(line.width).toBeGreaterThan(60);
    expect(overlap(line, await box(entry.locator('.factory-chat-outline__time')))).toBe(false);
  }
  await expectInside(page.locator('.factory-chat-outline'));
});

test("a hosted agent's Chat in a split hides the Prompts rail and gives Send its whole place", async ({ page }) => {
  await open(page, 'chat', SPLIT);
  await expect(page.locator('.factory-chat-outline')).toBeHidden();
  await shot(page, 'chat-520');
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

test("a hosted agent's reply shows Copy beside its time on hover, with nothing in the transcript moving, and the last reply's stays", async ({ page }) => {
  await open(page, 'chat&replies=1', WIDE);
  const replies = page.locator('.factory-chat__reply');
  await expect(replies).toHaveCount(3);
  const actions = replies.nth(1).locator('.turn-actions');
  await expect(actions).toHaveCSS('opacity', '0');
  await expect(replies.last().locator('.turn-actions')).toHaveCSS('opacity', '1');
  const transcript = page.getByRole('log');
  const places = () => transcript.evaluate(element => [element.scrollTop, element.scrollHeight]);
  const before = await places();
  await replies.nth(1).hover();
  await expect(actions).toHaveCSS('opacity', '1');
  await page.mouse.move(0, 0);
  await expect(actions).toHaveCSS('opacity', '0');
  await actions.getByRole('button', { name: 'Copy response' }).focus();
  await expect(actions).toHaveCSS('opacity', '1');
  expect(await places()).toEqual(before);
  /* The time keeps its 8px under the text, on the actions' middle line. */
  const text = await box(replies.nth(1).locator('.markdown-content'));
  const time = await box(replies.nth(1).locator('.factory-chat__time'));
  const copy = await box(actions);
  expect(time.y - bottom(text)).toBeCloseTo(8, 0);
  expect(copy.y + copy.height / 2).toBeCloseTo(time.y + time.height / 2, 0);
});

/* Both orders the app's builds load Tailwind in: the web build before the
   app's own CSS, as this fixture does, and the desktop app after it. */
const TAILWIND_ORDERS = ['before', 'after'] as const;
async function orderTailwind(page: Page, order: typeof TAILWIND_ORDERS[number]) {
  if (order === 'after') await page.evaluate(() => { document.head.append(document.querySelector('style[data-vite-dev-id$="/tailwind.css"]')!); });
}
/* A composer's pick at rest, as Cowork's own .meta-pill draws it. */
async function expectComposerPick(pick: Locator) {
  await expect(pick).toHaveCSS('height', '28px');
  await expect(pick).toHaveCSS('font-size', '13px');
  await expect(pick).toHaveCSS('border-top-left-radius', '8px');
  await expect(pick).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
  await expect(pick).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
}

for (const order of TAILWIND_ORDERS) {
  test(`every pick in the coordinator's composer is 28px with no border at rest, with Tailwind ${order} the app's CSS`, async ({ page }) => {
    for (const state of ['none', 'running']) {
      await open(page, `coordinator&state=${state}&turns=1`, WIDE);
      await orderTailwind(page, order);
      const picks = page.locator('.factory-coordinator-picks > .meta-pill');
      await expect(picks).toHaveCount(3);
      for (const pick of await picks.all()) await expectComposerPick(pick);
    }
  });

  test(`every pick in a hosted agent's composer is 28px with no border at rest, with Tailwind ${order} the app's CSS`, async ({ page }) => {
    await open(page, 'chat', WIDE);
    await orderTailwind(page, order);
    const picks = page.locator('.factory-hosted-chat__composer .composer-toolbar .meta-pill');
    await expect(picks).toHaveCount(3);
    for (const pick of await picks.all()) await expectComposerPick(pick);
  });

  test(`an engine agent's picks sit in its composer's toolbar as 28px pills with no border, with Tailwind ${order} the app's CSS`, async ({ page }) => {
    await open(page, 'engine', WIDE);
    await orderTailwind(page, order);
    const toolbar = page.locator('.composer-frame .code-composer__actions');
    const picks = toolbar.locator('.code-composer__picks > .meta-pill');
    await expect(picks).toHaveCount(2);
    for (const pick of await picks.all()) await expectComposerPick(pick);
    /* One line, with Send at its end. */
    const send = await box(toolbar.getByRole('button', { name: 'Send follow-up' }));
    const effort = await box(picks.last());
    expect(effort.y + effort.height / 2).toBeCloseTo(send.y + send.height / 2, 0);
    expect(right(effort)).toBeLessThanOrEqual(send.x);
  });

  test(`Code mode's new task draws the shared frame and its focus border, with Tailwind ${order} the app's CSS`, async ({ page }) => {
    await open(page, 'code-task', WIDE);
    await orderTailwind(page, order);
    const composer = page.getByRole('region', { name: 'Create coding task' });
    const accent = await page.evaluate(() => {
      const probe = Object.assign(document.createElement('i'), { style: 'color: var(--accent)' });
      document.body.append(probe);
      return getComputedStyle(probe).color;
    });
    await expect(composer).toHaveCSS('border-top-left-radius', '16px');
    await composer.getByRole('textbox', { name: 'Coding task' }).focus();
    await expect(composer).toHaveCSS('border-top-color', accent);
    await composer.getByRole('textbox', { name: 'Coding task' }).blur();
    await expect(composer).not.toHaveCSS('border-top-color', accent);
  });
}

for (const width of [WIDE, SPLIT, 360]) {
  for (const lang of ['en', 'de']) {
    test(`a working engine agent's composer in a ${width}px pane, in ${lang}, cuts no pick and puts nothing over its buttons`, async ({ page }) => {
      await page.addInitScript(saved => localStorage.setItem('cowork.language', saved), lang);
      await open(page, 'engine&status=running', width);
      await expect(page.locator('html')).toHaveAttribute('lang', lang);
      const frame = page.locator('.composer-frame');
      /* Text in the box shows the queue pick and its button beside Stop. */
      await frame.getByRole('textbox').fill('1');
      const parts = frame.locator('.code-composer__actions').locator('button, [role="combobox"]');
      await expect(parts).toHaveCount(7);
      await shot(page, `engine-${width}-${lang}`);
      for (const pick of await frame.locator('.code-composer__picks > .meta-pill, .code-composer__picks .truncate').all()) expect(await whole(pick)).toBe(true);
      const outer = await box(frame);
      const boxes = await Promise.all((await parts.all()).map(box));
      for (const [index, part] of boxes.entries()) {
        expect(part.x).toBeGreaterThanOrEqual(outer.x);
        expect(right(part)).toBeLessThanOrEqual(right(outer));
        expect(bottom(part)).toBeLessThanOrEqual(bottom(outer));
        for (const other of boxes.slice(index + 1)) expect(overlap(part, other)).toBe(false);
      }
    });
  }
}

/* The coordinator's page fits Factory's pane, which scrolls: the pane has
   nothing of its own to scroll, the composer's foot meets the pane's bottom,
   and the right panel's divider runs the pane's full height where it shows.
   An absolutely positioned part of the chat, such as an open ask card's
   screen-reader status line, stays inside the chat's own scroll box. */
async function openCoordinator(page: Page, query: string, width: number) {
  await open(page, `coordinator&${query}`, width);
  const params = new URLSearchParams(query);
  if (params.get('state') === 'none') await expect(page.getByText('No coordinator yet.')).toBeVisible();
  else await expect(page.getByText(/^Line 40: /)).toBeAttached();
  if (params.get('ask') === '1') await expect(page.locator('.factory-ask [role="status"]')).toBeAttached();
}

async function expectCoordinatorFits(page: Page) {
  const pane = page.getByTestId('coordinator-pane');
  expect(await pane.evaluate(element => element.scrollHeight - element.clientHeight), 'the pane has nothing to scroll').toBe(0);
  const paneBox = await box(pane);
  expect(bottom(await box(page.locator('.factory-coordinator-foot')))).toBeCloseTo(bottom(paneBox), 0);
  const details = page.locator('.factory-coordinator-page__details');
  if (await details.isVisible()) expect((await box(details)).height).toBeCloseTo(paneBox.height, 0);
}

for (const width of [WIDE, SPLIT]) {
  for (const height of [800, 1200]) {
    for (const state of ['none', 'running', 'stopped', 'stopping'] as const) {
      const asks = state === 'running' ? '&ask=1' : '';
      test(`the coordinator's page ${state === 'none' ? 'with no coordinator' : `with its coordinator ${state}`} fits a ${width} by ${height}px pane, with its composer at the foot${asks ? ' under an open question' : ''}`, async ({ page }) => {
        await openCoordinator(page, `state=${state}&height=${height}${state === 'none' ? '' : '&turns=40'}${asks}`, width);
        await shot(page, `coordinator-${state}-${width}x${height}`);
        await expectCoordinatorFits(page);
      });
    }
  }

  /* A pause's longest line shows whole on its own row under the title row,
     inside the main column, and Stop, the title row's last part, shows
     whole inside the row's padding. */
  test(`the coordinator's page in a ${width}px pane shows a pause's longest line whole under the title row, and Stop inside that row`, async ({ page }) => {
    await openCoordinator(page, 'state=stopping&height=800&turns=40', width);
    const title = page.locator('.factory-coordinator-page__title');
    await expect(title.locator('.factory-coordinator-page__state')).toHaveText('Pausing');
    const line = page.locator('.factory-coordinator-page__stop-line');
    await expect(line).toHaveText(LONGEST_PAUSE_LINE);
    expect(await whole(line)).toBe(true);
    expect((await box(line)).y).toBeGreaterThanOrEqual(bottom(await box(title)) - 0.5);
    expect(right(await box(line))).toBeLessThanOrEqual(right(await box(title)) + 0.5);
    const button = title.getByRole('button', { name: 'Stop Coordinator' });
    await expect(button).toBeVisible();
    expect(await onOneLine(button)).toBe(true);
    const padding = await title.evaluate(element => parseFloat(getComputedStyle(element).paddingRight));
    expect(right(await box(button))).toBeLessThanOrEqual(right(await box(title)) - padding + 0.5);
    await expectInside(title);
  });
}

test("the wheel over the coordinator's composer and its right panel moves nothing while a question is open at the end of a long chat", async ({ page }) => {
  await openCoordinator(page, 'state=running&height=800&turns=40&ask=1', WIDE);
  const pane = page.getByTestId('coordinator-pane');
  for (const over of [page.locator('.factory-coordinator-foot'), page.locator('.factory-coordinator-page__details')]) {
    const { x, y, width, height } = await box(over);
    await page.mouse.move(x + width / 2, y + height - 4);
    await page.mouse.wheel(0, 2000);
    await page.waitForTimeout(100);
    expect(await pane.evaluate(element => element.scrollTop)).toBe(0);
  }
  await expectCoordinatorFits(page);
});

test("a long note queued for the coordinator, with a question open, still leaves the narrow pane nothing to scroll", async ({ page }) => {
  await openCoordinator(page, 'state=running&height=800&turns=40&ask=1&queue=1', SPLIT);
  await expect(page.locator('.factory-send-queue--panel')).toBeVisible();
  await expectCoordinatorFits(page);
});

test("a long coordinator chat scrolls to its first message inside the page, and keeps the composer at the pane's foot", async ({ page }) => {
  await openCoordinator(page, 'state=running&height=800&turns=40&ask=1', WIDE);
  const transcript = page.getByRole('log');
  expect(await transcript.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
  await transcript.evaluate(element => { element.scrollTop = 0; });
  const first = await box(page.getByText(/^Line 1: /));
  const shown = await box(transcript);
  expect(first.y).toBeGreaterThanOrEqual(shown.y);
  expect(bottom(first)).toBeLessThanOrEqual(bottom(shown));
  await expectCoordinatorFits(page);
});

test("a hosted agent's long Chat keeps what its transcript positions inside the Chat, so the pane around it has nothing to scroll", async ({ page }) => {
  await open(page, 'chat&prompts=30', WIDE);
  await expect(page.getByText(/^Prompt 30: /).first()).toBeAttached();
  const transcript = page.getByRole('log');
  expect(await transcript.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
  /* A status line at the transcript's end, as a card's or a copy's sr-only one sits there. */
  await transcript.evaluate(element => {
    const line = document.createElement('div');
    Object.assign(line, { className: 'sr-only', textContent: 'Copied' });
    line.setAttribute('role', 'status');
    element.querySelector('.chat-scroller__content')!.append(line);
  });
  const pane = page.getByTestId('chat-pane');
  expect(await pane.evaluate(element => element.scrollHeight - element.clientHeight), 'the pane has nothing to scroll').toBe(0);
});

/* The side bar's project switcher, at the side bar's narrowest (240px). */
for (const [query, label] of [['sidebar&name=long&elsewhere=1', 'the longest name and a wait elsewhere'], ['sidebar', 'a short name']] as const) {
  test(`The side bar's project switcher keeps its tile, name, dot and chevron inside the side bar, with ${label}`, async ({ page }) => {
    await open(page, query, 240);
    const sidebar = page.getByTestId('sidebar');
    const trigger = sidebar.locator('[data-factory-project-switcher]');
    await expect(trigger).toBeVisible();
    await expectInside(sidebar);
    const chevron = await box(trigger.locator('svg').last());
    expect(right(chevron)).toBeLessThanOrEqual(right(await box(trigger)));
    if (query.includes('elsewhere')) {
      const dot = await box(trigger.locator('[data-factory-project-elsewhere]'));
      expect(right(dot)).toBeLessThanOrEqual(chevron.x);
    }
    /* The switcher sits below New work item and above the footer's line, over the account row. */
    expect((await box(trigger)).y).toBeGreaterThan(bottom(await box(sidebar.getByRole('button', { name: /^New work item/ }))));
    expect(bottom(await box(trigger))).toBeLessThanOrEqual((await box(sidebar.locator('.anton-sidebar__footer'))).y);
    const dir = process.env.FACTORY_FIT_SHOTS;
    if (dir) await sidebar.screenshot({ path: `${dir}/sidebar-${query.includes('long') ? 'long' : 'short'}.png` });

    await trigger.click();
    const menu = page.getByRole('menu', { name: 'Project' });
    await expect(menu).toBeVisible();
    /* From the foot of the side bar, the menu opens upward, inside the window. */
    expect(bottom(await box(menu))).toBeLessThanOrEqual((await box(trigger)).y);
    expect((await box(menu)).y).toBeGreaterThanOrEqual(0);
    await expect(menu.getByRole('menuitem', { name: /settings$/ })).toBeVisible();
    /* The menu is exactly as wide as the switcher. */
    expect((await box(menu)).width).toBeCloseTo((await box(trigger)).width, 0);
    expect((await box(menu)).x).toBeCloseTo((await box(trigger)).x, 0);
    for (const item of await menu.getByRole('menuitem').all()) expect(right(await box(item))).toBeLessThanOrEqual(right(await box(menu)) + 0.5);
    if (dir) await page.screenshot({ path: `${dir}/sidebar-menu-${query.includes('long') ? 'long' : 'short'}.png`, clip: { x: 0, y: 100, width: 560, height: 440 } });
  });
}

/* A hand-off's Details foot wraps by group, as WI-HandOff-FixRow draws it:
   the picks start the foot, and a fix or Not now, Start and ⋯ keep one line at
   its right, so they always end the foot's last line at the right edge and
   no button starts a line at the left. The other fixes and Not now are in ⋯.
   `below` says whether the buttons take a line under the picks' first line,
   and is null where the fonts' widths decide: a fix fits beside the picks at
   900px by a few pixels on macOS, and not on Linux. */
for (const { popup, fixes, kept, below, picksWrap } of [
  { popup: 900, fixes: 1, kept: false, below: null, picksWrap: false },
  { popup: 900, fixes: 2, kept: false, below: null, picksWrap: false },
  { popup: 900, fixes: 0, kept: false, below: false, picksWrap: false },
  { popup: 800, fixes: 0, kept: false, below: true, picksWrap: false },
  { popup: 640, fixes: 1, kept: false, below: true, picksWrap: true },
  { popup: 900, fixes: 1, kept: true, below: false, picksWrap: false },
]) {
  const name = `${popup}px, ${fixes} fix${fixes === 1 ? '' : 'es'}${kept ? ', kept start' : ''}`;
  test(`a hand-off's Details foot at ${name} keeps its buttons at the right end of its last line`, async ({ page }) => {
    // A desktop shell whose launcher passes every check, and a project with no repository, so only the scene's refusals show.
    await page.addInitScript(() => {
      Object.assign(window, { antontron: { factoryLaunch: {
        supportsHostedClaude: () => true, heldSetup: async () => null, readMemory: async () => null,
        preflight: async () => [], projectChecks: async () => [], agents: async () => [],
      } } });
    });
    await page.route('**/api/v1/coding/projects/**', route => route.fulfill({ json: { id: 'p1', name: 'northwind', resources: [] } }));
    await open(page, `details-foot&popup=${popup}&fixes=${fixes}${kept ? '&kept=1' : ''}`, 1080);
    const foot = page.locator('.factory-ask-details__actions');
    const start = foot.getByRole('button', { name: /^Start/ });
    await expect(start).toBeVisible();
    await expect(foot.locator('.factory-ask-details__fix')).toHaveCount(Math.min(fixes, 1));
    await expect(foot.getByRole('button', { name: 'Not now' })).toHaveCount(kept || fixes ? 0 : 1);
    await expect(foot.getByRole('button', { name: 'More actions' })).toHaveCount(fixes > (kept ? 1 : 0) ? 1 : 0);
    await shot(page, `details-foot-${popup}-${fixes}${kept ? '-kept' : ''}`, page.getByTestId('popup'));
    const edges = await foot.evaluate(element => {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      const left = box.left + parseFloat(style.paddingLeft);
      const right = box.right - parseFloat(style.paddingRight);
      const picks = element.querySelector('.factory-start__agent-picks')!;
      const pills = [...picks.children].filter(pill => getComputedStyle(pill).position !== 'absolute')
        .map(pill => pill.getBoundingClientRect()).filter(rect => rect.width > 1 && rect.height > 1);
      /* The picks' lines: an item that starts below a line's bottom opens the next one. */
      const lines: { top: number; bottom: number; left: number }[] = [];
      for (const rect of [...pills].sort((a, b) => a.top - b.top)) {
        const line = lines.at(-1);
        if (line && rect.top < line.bottom - 1) Object.assign(line, { bottom: Math.max(line.bottom, rect.bottom), left: Math.min(line.left, rect.left) });
        else lines.push({ top: rect.top, bottom: rect.bottom, left: rect.left });
      }
      const buttons = [...element.querySelectorAll('.factory-ask-details__buttons > button')].map(button => button.getBoundingClientRect());
      const lastBottom = Math.max(...[...element.querySelectorAll('button, .factory-start__runs-on')].map(item => item.getBoundingClientRect().bottom));
      return {
        left, right, lastBottom,
        lastButton: buttons.at(-1)!, firstButton: buttons[0],
        pickLines: lines.length, picksBottom: lines[0].bottom, pickLefts: lines.map(line => line.left),
      };
    });
    /* The buttons end the foot's last line at its right edge. */
    expect(Math.abs(edges.lastButton.right - edges.right)).toBeLessThanOrEqual(1);
    expect(Math.abs(edges.lastButton.bottom - edges.lastBottom)).toBeLessThanOrEqual(1);
    /* The buttons share the picks' line only when both fit, and then never start it. */
    const under = edges.firstButton.top >= edges.picksBottom;
    if (below !== null) expect(under).toBe(below);
    if (under) expect(edges.firstButton.left).toBeGreaterThan(edges.left + 1);
    /* The picks wrap only in a narrow popup, and each picks line starts at the left. */
    expect(edges.pickLines > 1).toBe(picksWrap);
    for (const pickLeft of edges.pickLefts) expect(Math.abs(pickLeft - edges.left)).toBeLessThanOrEqual(1);
    await expectInside(foot);
  });
}

/* The shared parts board's Button row: at most two buttons, then ⋯, on one
   line at one height, inside the row, at a narrow pane's width and at a
   wide one's, also with the longer words of another language. At 300px, the
   narrowest, the longest languages' primaries may end in an ellipsis. */
for (const layout of ['rows', 'cards'] as const) for (const [width, languages] of [[300, ['es', 'it']], [400, ['en', 'de']], [860, ['en', 'de']]] as const) for (const language of languages) {
  test(`every ask's buttons keep one line and one height as ${layout} in a ${width}px pane, in ${language}`, async ({ page }) => {
    await page.addInitScript(lang => localStorage.setItem('cowork.language', lang), language);
    await open(page, `button-rows&layout=${layout}`, width);
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    await expect(page.locator('[data-row="handoff"] .factory-ask__next-picks').first()).toContainText('Opus');
    await shot(page, `button-rows-${layout}-${width}-${language}`);
    const rows = await page.locator('[data-row]').evaluateAll(sections => sections.map(section => {
      /* The row that shows: a row keeps its card's own in Details, hidden. */
      const line = [...section.querySelectorAll('.factory-ask__buttons, .code-decision-tray__actions, :has(> button.icon[aria-haspopup="menu"])')]
        .find(element => element.checkVisibility() && element.getBoundingClientRect().height > 0)!;
      const edge = section.getBoundingClientRect();
      const buttons = [...line.querySelectorAll<HTMLElement>('button')];
      const boxes = buttons.map(button => button.getBoundingClientRect());
      return {
        name: section.getAttribute('data-row'),
        /* The picks pill is joined to the primary, so the two count as one. */
        answers: buttons.filter(button => !button.matches('.icon, .factory-ask__next-picks')).length,
        lines: new Set(boxes.map(({ top }) => Math.round(top))).size,
        heights: [...new Set(boxes.map(({ height }) => height))],
        inside: boxes.every(({ left, right: end }) => left >= edge.left && end <= edge.right),
        wrapped: buttons.filter(button => {
          const words = document.createRange();
          words.selectNodeContents(button);
          return words.getBoundingClientRect().height > button.getBoundingClientRect().height;
        }).map(button => button.textContent),
        primaryWhole: [...line.querySelectorAll('.btn.primary, .btn.primary > .truncate')].every(words => words.scrollWidth <= words.clientWidth),
      };
    }));
    expect(rows.length).toBeGreaterThanOrEqual(9);
    for (const { name, answers, ...row } of rows) {
      expect.soft(answers, name!).toBeLessThanOrEqual(2);
      expect.soft(row, name!).toEqual({ lines: 1, heights: [28], inside: true, wrapped: [], primaryWhole: width === 300 ? expect.any(Boolean) : true });
    }
  });
}

for (const width of [400, 860]) for (const language of ['en', 'de']) {
  test(`the standards' buttons keep one line and one height in a ${width}px pane, in ${language}`, async ({ page }) => {
    await page.addInitScript(lang => localStorage.setItem('cowork.language', lang), language);
    await open(page, 'button-rows&layout=others', width);
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    const standards = page.locator('.factory-standards__row--wide');
    await expect(standards).toHaveCount(3);
    await shot(page, `button-rows-others-${width}-${language}`);
    for (const row of await standards.all()) {
      expect.soft(await buttonRow(row.getByRole('button'), row)).toEqual({ answers: 2, lines: 1, heights: [28], inside: true, wrapped: [] });
      /* What the standard is keeps room to read beside the buttons, or over them. */
      expect.soft((await box(row.getByRole('heading'))).width).toBeGreaterThan(150);
    }
  });
}

/* What holds the next agent's start takes a line each under the sign-off's
   buttons. A long one wraps inside the pane, and never pushes a button to a
   second line or out of the row. */
for (const layout of ['rows', 'cards'] as const) for (const [width, language] of [[300, 'en'], [300, 'es'], [400, 'de'], [860, 'en']] as const) {
  test(`a sign-off's warnings wrap under its one line of buttons as ${layout} in a ${width}px pane, in ${language}`, async ({ page }) => {
    await page.addInitScript(lang => {
      localStorage.setItem('cowork.language', lang);
      /* The desktop's checks: the user's shell sets the effort, and the project's skills are off. */
      Object.assign(window, { antontron: { factoryLaunch: {
        supportsHostedClaude: () => true, supportsEngine: () => true, readPermission: async () => null, heldSetup: async () => null, readMemory: async () => null,
        agents: async () => [], onOpened: () => () => {},
        preflight: async () => [{ code: 'effort_env_exported', level: 'warning' }],
        projectChecks: async () => [{ code: 'factory_plugin_disabled', level: 'warning' }],
      } } });
    }, language);
    await open(page, `next-agent-checks&layout=${layout}`, width);
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    const section = page.locator('[data-row="sign-off"]');
    const lines = section.locator('.factory-ask__next-checks:visible');
    await expect(lines.getByRole('listitem')).toHaveCount(2);
    await shot(page, `next-agent-checks-${layout}-${width}-${language}`);
    const buttons = section.locator('.factory-ask__buttons:visible').first();
    const { lines: rows, heights, inside, wrapped } = await buttonRow(buttons.locator('button'), section);
    expect({ rows, heights, inside, wrapped }).toEqual({ rows: 1, heights: [28], inside: true, wrapped: [] });
    expect((await box(lines)).y).toBeGreaterThanOrEqual(bottom(await box(buttons)));
    await expectInside(page.getByTestId('pane'));
  });
}

/* An action in ⋯ that moves the focus on keeps it there, over the menu's own
   return of the focus to ⋯. */
test('the ⋯ menu opens the note, Details and Stop here with the focus inside each, and says why an action is off', async ({ page }) => {
  await open(page, 'button-rows', 860);
  /* A Linear ask is a card in a list of rows too. */
  const row = (name: string) => page.locator(`[data-row="${name}"]`).locator('.factory-ask-row, article').first();
  const pick = async (name: string, item: string | RegExp) => {
    await row(name).getByRole('button', { name: /^More actions/ }).click();
    await page.getByRole('menuitem', { name: item }).click();
    await expect(page.getByRole('menu')).toHaveCount(0);
  };
  const dialog = page.getByRole('dialog');
  await pick('permission', 'Deny with a note');
  await expect(dialog.getByRole('textbox', { name: 'Tell the agent what to do instead' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await pick('linear', 'Edit the draft');
  await expect(row('linear').getByRole('textbox', { name: 'Title' })).toBeFocused();
  await pick('handoff', 'Stop here');
  const stop = page.getByRole('dialog', { name: 'Stop here?' });
  await expect(stop).toBeVisible();
  expect(await stop.evaluate(element => element.contains(document.activeElement))).toBe(true);
  await stop.getByRole('button', { name: 'Keep working' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row('handoff').getByRole('button', { name: /^More actions/ })).toBeFocused();
  /* A held permission's ⋯ says why, whole. */
  await row('permission-held').getByRole('button', { name: /^More actions/ }).click();
  const off = page.getByRole('menuitem', { name: /^Deny with a note/ });
  await expect(off).toHaveAttribute('aria-disabled', 'true');
  await expect(off).toContainText('Answer Build’s earlier ask first.');
  await shot(page, 'more-menu-off', page.getByRole('menu'));
  for (const words of await off.locator('span').all()) expect.soft(await whole(words)).toBe(true);
});

/* A work item's Terminal in a panel `height` px tall, with `items` texts in
   its agent's send queue while another agent holds its folder: the foot
   under it, since the hidden Chat's composer shows the queue too. The
   launcher stub stands in for desktop main, which the page reads as it
   loads. */
async function sessionFoot(page: Page, { items, height, width, more = '' }: { items: number; height: number; width: number; more?: string }) {
  await hostTerminal(page, 'b0000000-0000-4000-8000-000000000001', { held: true });
  await open(page, `session-foot&items=${items}&height=${height}${more}`, width);
  const foot = page.locator('.factory-wi-session__foot');
  await expect(foot.getByRole('button', { name: 'Resume agent' })).toBeAttached();
  await expect(foot.locator('[data-queued-id]')).toHaveCount(items);
  await expect(page.locator('.factory-agent__terminal .xterm')).toBeAttached();
  await shot(page, `session-foot-${items}-${width}x${height}${more.replace(/\W+/g, '-')}`);
  return foot;
}

/* Desktop main's launcher as it hosts a Claude Code tab for `sessionId`,
   whose folder another agent holds when `held`. The page reads it as it
   loads. */
async function hostTerminal(page: Page, sessionId: string, { held = false } = {}) {
  await page.addInitScript(({ sessionId, held }) => {
    const quiet = () => () => {};
    const agent = {
      sessionId, launchSeq: 1, name: 'build-3b2f6a9e', flowAgent: 'build', workItemId: null,
      harness: 'claude_code', cliVersion: '2.1.337', model: 'claude-opus-5-5', effort: 'high', ultracode: false, permissionMode: null,
      cwd: '/work/fix-flaky-login-test', commit: null, running: true, exitCode: null,
    };
    const opened = new Set<(next: typeof agent) => void>();
    const agentTab: AgentTab = {
      written: [],
      pageDelay: 0,
      relaunch: () => {
        agent.launchSeq += 1;
        for (const listener of opened) listener({ ...agent });
      },
    };
    Object.assign(window, { agentTab, antontron: { ...window.antontron, factoryLaunch: {
      agents: async () => [{ ...agent }],
      page: async () => {
        await new Promise(done => { setTimeout(done, agentTab.pageDelay); });
        return { items: [], firstSeq: 1, nextSeq: 1, status: 'running', exitCode: null };
      },
      worktreeAuthority: async () => ({ kind: 'ok', value: !held ? { authorized: true } : {
        authorized: false, held_by: 'review-3b2f6a9e', holder_session_id: 'b0000000-0000-4000-8000-000000000002', holder_busy: false,
        holder_background: false, holder_state_since: null,
      } }),
      setVisible: async () => {}, resize: () => {}, write: (_id: string, data: string) => { agentTab.written.push(data); },
      onData: quiet, onExit: quiet, onRelaunched: quiet,
      onOpened: (listener: (next: typeof agent) => void) => { opened.add(listener); return () => opened.delete(listener); },
    } } });
  }, { sessionId, held });
}

/* The hosted agent's process, as a test reads and drives it: the keys that
   reached it, how long its buffer takes to read, in ms, and a relaunch under
   the next launch number. */
interface AgentTab { written: string[]; pageDelay: number; relaunch(): void }
declare global { interface Window { agentTab: AgentTab } }

/* Letters this much wider wrap an ask's buttons at 400px onto one more line,
   as CI's Linux does with none. */
const WIDE_LETTERS = 0.3;

/* A held message under an agent's Terminal and the ask it may wait on, over
   that Terminal: the Terminal gives its rows first, so both show. */
for (const [width, height, spacing] of [[900, 650, 0], [520, 700, 0], [400, 760, 0], [400, 760, WIDE_LETTERS]] as const) {
  test(`a queued message leaves the agent's open ask whole over its Terminal in a ${width} by ${height}px pane${spacing ? ', in wide letters' : ''}`, async ({ page }) => {
    await hostTerminal(page, '2ed04e18-0000-4000-8000-000000000001');
    await openAskPage(page, `terminal&height=${height}&queue=Run+the+unit+tests.&spacing=${spacing}`, width);
    await expect(page.locator('.factory-agent__terminal .xterm')).toBeAttached();
    const cards = await box(page.locator('.factory-agent-tab__cards'));
    const row = await box(page.locator('.factory-agent-tab__cards [data-factory-ask="terminal"]'));
    const bar = await box(page.locator('.factory-send-queue--terminal'));
    const reason = await box(page.locator('.factory-send-queue--terminal .factory-send-queue__line'));
    await shot(page, `agent-ask-over-queue-${width}x${height}${spacing ? '-wide' : ''}`);
    expect(row.y).toBeGreaterThanOrEqual(cards.y);
    expect(bottom(row)).toBeLessThanOrEqual(bottom(cards) + 1);
    expect(bottom(reason)).toBeLessThanOrEqual(bottom(bar));
    expect(bottom(bar)).toBeLessThanOrEqual(height);
    expect((await box(page.locator('.factory-agent__terminal'))).height, 'the Terminal keeps its least height')
      .toBeGreaterThanOrEqual(8 * 21 + 2 * 14 + 2 - 1);
  });
}

/* The bar is the foot's first child and keeps its content's height, so the
   foot scrolls the rest: a bar that shrank drew its items past its border,
   and a block over it pushed the reason line under the foot's edge. */
for (const height of [360, 420, 520]) {
  for (const width of [400, 620]) {
    test(`a held item in a work item's Terminal foot shows why it waits in a ${width} by ${height}px panel`, async ({ page }) => {
      const foot = await sessionFoot(page, { items: 1, height, width });
      expect((await box(foot.locator('.factory-send-queue__text'))).height, 'the words keep three lines').toBeGreaterThanOrEqual(3 * 18.75 - 1);
      const reason = foot.getByText('Waits while Factory holds Build back.');
      expect(bottom(await box(reason))).toBeLessThanOrEqual(bottom(await box(foot)));
      expect(bottom(await box(reason)), 'the shortest panel lets the foot run past it').toBeLessThanOrEqual(height);
    });

    test(`three queued items stay inside the bar's border in a ${width} by ${height}px panel`, async ({ page }) => {
      const foot = await sessionFoot(page, { items: 3, height, width });
      const last = foot.locator('[data-queued-id]').last();
      expect(bottom(await box(last))).toBeLessThanOrEqual(bottom(await box(foot.locator('.factory-send-queue--terminal'))));
    });
  }
}

/* A held item at a Terminal's foot (R14-QueueReason): its words whole, then
   why it waits, then its one row of buttons, with nothing cut and nothing
   between the words and the reason. Words past eight lines scroll in their
   own box, and in a short panel the box keeps fewer lines, so the reason
   and the buttons stay in view. */
for (const { name, width, height, more, lines, whole } of [
  { name: 'shows whole at 400px', width: 400, height: 760, more: '', lines: null, whole: true },
  { name: 'shows whole at 400px in wide letters', width: 400, height: 760, more: `&spacing=${WIDE_LETTERS}`, lines: null, whole: true },
  { name: 'shows whole at 860px', width: 860, height: 760, more: '', lines: null, whole: true },
  { name: 'scrolls its words past eight lines', width: 400, height: 860, more: '&words=long', lines: 8, whole: false },
  { name: 'keeps three lines of its words in a short panel', width: 400, height: 450, more: '&words=long', lines: 3, whole: false },
]) {
  test(`a held item in a work item's Terminal foot ${name}`, async ({ page }) => {
    const foot = await sessionFoot(page, { items: 1, height, width, more: `&hold=dialog${more}` });
    const words = foot.locator('.factory-send-queue__text');
    const size = await words.evaluate(element => ({ shown: element.clientHeight, all: element.scrollHeight }));
    /* How many lines whole words take is the font's to say, within the box's three to eight. */
    expect(size.shown).toBeGreaterThanOrEqual((lines ?? 3) * 18.75 - 1);
    expect(size.shown).toBeLessThanOrEqual((lines ?? 8) * 18.75 + 1);
    expect(size.all <= size.shown + 1).toBe(whole);
    const reason = await box(foot.getByText('Waits until Cowork finds the input box in Build’s tab.', { exact: false }));
    const off = await box(foot.getByText('Send now stays off while a permission or trust dialog is open.'));
    expect(reason.y - bottom(await box(words))).toBeCloseTo(4, 0);
    expect(off.y).toBeCloseTo(bottom(reason), 0);
    const sendNow = await box(foot.getByRole('button', { name: 'Send now' }));
    const menu = await box(foot.getByRole('button', { name: 'More for this message' }));
    expect(menu.y).toBe(sendNow.y);
    expect([sendNow.height, menu.height, menu.width]).toEqual([28, 28, 28]);
    if (width === 400) expect(sendNow.y).toBeGreaterThanOrEqual(bottom(off));
    const end = bottom(await box(foot));
    expect(bottom(off)).toBeLessThanOrEqual(end);
    expect(bottom(menu), 'the buttons need no scroll').toBeLessThanOrEqual(end);
    expect(end, 'the foot stays inside the panel').toBeLessThanOrEqual(height + 1);
    await expectInside(foot);
    expect(await axeViolations(page, '.factory-send-queue')).toEqual([]);
    /* Words that scroll are a tab stop, so the keyboard can scroll them;
       words that fit take none. */
    expect(await words.getAttribute('tabindex')).toBe(whole ? null : '0');
    if (whole) return;
    await words.focus();
    await page.keyboard.press('End');
    await expect.poll(() => words.evaluate(element => element.scrollTop + element.clientHeight >= element.scrollHeight - 1)).toBe(true);
  });
}

/* Where the keyboard goes as a page with an agent's Terminal opens. Claude
   Code's permission prompt takes Enter as Yes, so a key pressed for the
   window must never reach an agent the user didn't turn to. Each case
   presses Enter once the terminal takes input, and reads what the agent's
   process got. */
test.describe("the keyboard and an agent's Terminal", () => {
  const terminal = (page: Page) => page.locator('.factory-agent__terminal:visible');
  /* The terminal draws its replay and stops being inert, which is when it may take focus. */
  const loaded = async (page: Page) => {
    await expect(terminal(page).locator('.xterm')).toBeVisible();
    await expect(page.locator('.factory-agent__terminal[inert]')).toHaveCount(0);
  };
  const press = async (page: Page, name: string) => { await page.getByRole('navigation', { name: 'Side bar' }).getByRole('button', { name, exact: true }).click(); };
  const pill = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });
  const notify = (page: Page, target: string) => page.evaluate(detail => { window.dispatchEvent(new CustomEvent('fixture-notify', { detail })); }, target);
  const relaunch = async (page: Page) => {
    const before = await terminal(page).locator('.xterm').elementHandle();
    await page.evaluate(() => { window.agentTab.relaunch(); });
    await expect.poll(() => before!.evaluate(element => element.isConnected)).toBe(false);
    await loaded(page);
  };
  /* The Enters the agent got from one press now. */
  const enters = async (page: Page) => {
    await page.evaluate(() => { window.agentTab.written.length = 0; });
    await page.keyboard.press('Enter');
    /* A submitted line waits for its receipt before the process gets it. */
    await page.waitForTimeout(150);
    return page.evaluate(() => window.agentTab.written.filter(data => data.includes('\r')).length);
  };
  const start = async (page: Page, coordinator = false) => {
    await hostTerminal(page, 'b0000000-0000-4000-8000-000000000001');
    await open(page, `terminal-focus${coordinator ? '&coordinator' : ''}`, 1400);
  };

  type Steps = (page: Page) => Promise<void>;
  const STRAY: ReadonlyArray<readonly [string, Steps, boolean?]> = [
    ["a work item's page opens on Overview", async page => { await press(page, 'Open work item'); }],
    ["an agent's page opens on its Terminal", async page => { await press(page, "Open agent's Terminal"); }],
    ["the coordinator's page opens on its Terminal", async page => { await press(page, "Open coordinator's Terminal"); }, true],
    ["a notification opens an agent's Terminal", async page => { await notify(page, 'agent'); }],
    ["a notification opens the agent's page whose Terminal held the keyboard", async page => {
      await press(page, "Open agent's Terminal");
      await loaded(page);
      await terminal(page).click();
      await notify(page, 'agent');
    }],
    ["a notification opens the work item's page whose Terminal held the keyboard", async page => {
      await press(page, 'Open work item');
      await loaded(page);
      await terminal(page).click();
      await notify(page, 'workItem');
    }],
    ['the agent relaunches while the keyboard is on a pill', async page => {
      await press(page, 'Open work item');
      await loaded(page);
      await pill(page, 'Overview').click();
      await relaunch(page);
    }],
    ['the pills are walked with the arrow keys', async page => {
      await press(page, 'Open work item');
      await loaded(page);
      await pill(page, 'Overview').click();
      await page.keyboard.press('ArrowRight');
    }],
    ['the user goes back to a page whose Terminal is loaded', async page => {
      await press(page, "Open agent's Terminal");
      await loaded(page);
      await press(page, 'Open Agents');
      await press(page, "Open agent's Terminal");
    }],
  ];
  for (const [name, steps, coordinator] of STRAY) {
    test(`gives the agent no Enter when ${name}`, async ({ page }) => {
      await start(page, coordinator);
      await steps(page);
      await loaded(page);
      expect(await enters(page)).toBe(0);
    });
  }

  const WANTED: ReadonlyArray<readonly [string, Steps, boolean?]> = [
    ['a click in the Terminal', async page => {
      await press(page, 'Open work item');
      await loaded(page);
      await terminal(page).click();
    }],
    ['a click in the Terminal while it loads', async page => {
      await page.evaluate(() => { window.agentTab.pageDelay = 1200; });
      await press(page, "Open agent's Terminal");
      const loading = page.locator('.factory-agent__terminal[inert]');
      await expect(loading).toBeVisible();
      const { x, y, width, height } = (await loading.boundingBox())!;
      await page.mouse.click(x + width / 2, y + height / 2);
    }],
    ["the Terminal pill on a work item's page, whose Terminal is loaded", async page => {
      await press(page, 'Open work item');
      await loaded(page);
      await pill(page, 'Terminal').click();
    }],
    ["the Terminal pill on a work item's page, back from Details", async page => {
      await press(page, 'Open work item');
      await loaded(page);
      await pill(page, 'Details').click();
      await pill(page, 'Terminal').click();
    }],
    ["the Terminal pill that already shows", async page => {
      await press(page, "Open agent's Terminal");
      await loaded(page);
      await pill(page, 'Terminal').click();
    }],
    ["the Terminal pill on an agent's page, whose Terminal loads", async page => {
      await press(page, 'Open agent');
      await pill(page, 'Terminal').click();
    }],
    ["the Terminal pill on the coordinator's page", async page => {
      await press(page, 'Open coordinator');
      await pill(page, 'Terminal').click();
    }, true],
    ['Enter on the Terminal pill', async page => {
      await press(page, 'Open work item');
      await loaded(page);
      await pill(page, 'Overview').click();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');
    }],
    ['a relaunch of the agent the user was typing to', async page => {
      await press(page, 'Open work item');
      await loaded(page);
      await terminal(page).click();
      await relaunch(page);
    }],
  ];
  for (const [name, steps, coordinator] of WANTED) {
    test(`gives the agent the Enter after ${name}`, async ({ page }) => {
      await start(page, coordinator);
      await steps(page);
      await loaded(page);
      expect(await enters(page)).toBe(1);
    });
  }

  /* The key that presses the pill moves the keyboard while it's still down, so it must stop at the pill. */
  for (const key of ['Enter', 'Space']) {
    test(`keeps the ${key} that presses the Terminal pill from the agent`, async ({ page }) => {
      await start(page);
      await press(page, 'Open work item');
      await loaded(page);
      await pill(page, 'Overview').click();
      await page.keyboard.press('ArrowRight');
      await page.evaluate(() => { window.agentTab.written.length = 0; });
      await page.keyboard.press(key, { delay: 60 });
      await page.waitForTimeout(150);
      await expect(terminal(page).locator('textarea')).toBeFocused();
      expect(await page.evaluate(() => window.agentTab.written.filter(data => /[\r ]/.test(data)))).toEqual([]);
    });
  }
});
