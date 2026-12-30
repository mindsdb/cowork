import { expect, test, type Locator, type Page } from '@playwright/test';
import type { BranchPhase } from '../src/shared/factory-branch';
import type { LaunchResult } from '../src/shared/factory-launch';
import type { FixtureStart } from '../src/renderer/visual-fixtures/factory-build-start';

/*
 * Build's start on the work item page, from the click on Plan's "Start
 * build" to its end, on the wi-start-build scene at 11:02 AM on Tue 1 Dec
 * 2026. The page's own code runs the start; `window.fixtureStart` stands in
 * for the sidecar and desktop main (visual-fixtures/factory-build-start.ts).
 * With WORK_ITEM_SHOTS set to a folder, each state's picture lands there.
 */

declare global {
  interface Window {
    fixtureStart: FixtureStart;
  }
}

const TIME = new Date('2026-12-01T11:02:00-05:00');
const LONG_NAME = 'northwind-customer-portal-authentication-service-shared-test';
const GIT_WORDS = 'ERROR: Repository not found.\nfatal: Could not read from remote repository.\n\n'
  + 'Please make sure you have the correct access rights\nand the repository exists.';
const failure = (names: Record<string, string>): LaunchResult => ({ ok: false, refusal: { code: 'branch_refused', refusal: {
  error: 'git_failed', failures: Object.entries(names).map(([name, git]) => ({ resource_id: 'res-mindsdb/' + name, repo: 'mindsdb/' + name, git })) as never,
} } });
const TWO_FAILED = failure({ 'cowork-server': 'The remote did not answer in time', docs: GIT_WORDS });

test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(180_000);
  const page = await browser.newPage({ baseURL: testInfo.project.use.baseURL });
  await page.goto('/?scene=wi-start-build');
  await expect(page.locator('.factory-stage-row')).toBeVisible({ timeout: 170_000 });
  await page.close();
});

const stage = (page: Page) => page.getByRole('region', { name: 'Stage', exact: true });
const line = (page: Page) => page.locator('.factory-stage-row__words');
const lines = (page: Page) => page.getByRole('list', { name: 'Build’s start in each repository' });
const row = (page: Page) => page.locator('.factory-ask-row').filter({ hasText: 'Build didn’t start' });
const counts = (page: Page) => page.evaluate(() => window.fixtureStart.counts);

async function open(page: Page, { width = 1440, height = 960, many = false } = {}) {
  await page.setViewportSize({ width, height });
  await page.clock.setFixedTime(TIME);
  await page.goto('/?scene=wi-start-build' + (many ? '&repositories=many' : ''));
  await expect(stage(page).getByRole('button', { name: /^Start build/ })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.factory-wi__doc')).toContainText('Change log');
  await expect(page.locator('.factory-wi-session__terminal .xterm-rows')).toContainText('●');
  await page.evaluate(() => document.fonts.ready);
}

/* The start, once desktop main launches it with its repositories at `phases`. */
async function run(page: Page, phases: BranchPhase[]) {
  await stage(page).getByRole('button', { name: /^Start build/ }).click();
  await page.evaluate(next => { window.fixtureStart.run(next); window.fixtureStart.answer(); }, phases);
  await expect.poll(async () => (await counts(page)).launches).toBe(1);
  await expect(lines(page)).toBeVisible();
}

async function fail(page: Page, result: LaunchResult) {
  await page.evaluate(end => window.fixtureStart.end(end), result);
  await expect(row(page)).toBeVisible();
}

async function shoot(page: Page, name: string) {
  const folder = process.env.WORK_ITEM_SHOTS;
  if (!folder) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${folder}/${name}.png` });
}

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error('The part has no box.');
  return rect;
}
const css = (locator: Locator, names: string[]) => locator.evaluate((element, wanted) => {
  const style = getComputedStyle(element);
  return Object.fromEntries(wanted.map(name => [name, style.getPropertyValue(name)]));
}, names);

test('reads as a start in progress in the click’s own frame, before the sign-off is answered', async ({ page }) => {
  await open(page);
  const painted = await stage(page).getByRole('button', { name: /^Start build/ }).evaluate((button: HTMLButtonElement) => {
    button.click();
    const words = (selector: string) => [...document.querySelectorAll(selector)].map(element => element.textContent);
    return new Promise(resolve => { requestAnimationFrame(() => resolve([words('.factory-stage-row__words'), words('.factory-stage-start__name')])); });
  });
  expect(painted).toEqual([['Build·Working·Checking 3 repositories'], ['cowork-server', 'cowork', 'docs']]);
  expect((await counts(page)).launches).toBe(0);
  await expect(stage(page).getByRole('button')).toHaveCount(1);
  await expect(page.locator('.factory-wi-title__state')).toHaveText('Working');
  await expect(page.getByRole('list', { name: 'In progress' }).getByRole('button', { name: /Fix the flaky login test/ })).toBeVisible();
  await expect(page.locator('.factory-ask-rows')).toBeHidden();
  await shoot(page, 'start-checking');
});

test('draws one line for each repository, and keeps Not now off with its reason', async ({ page }) => {
  await open(page);
  /* The session's distance under the row, which the hidden row of the ask must not change. */
  const gap = async () => {
    const above = await box(stage(page));
    return (await box(page.locator('.factory-wi-session'))).y - above.y - above.height;
  };
  const before = await gap();
  await run(page, ['making', 'making', 'waiting']);
  expect(await gap()).toBeCloseTo(before, 0);
  await expect(line(page)).toHaveText('Build·Working·Making the branch in 3 repositories');
  await expect(lines(page).getByRole('listitem')).toHaveText(['cowork-serverMaking the branch', 'coworkMaking the branch', 'docsWaiting']);
  await expect(lines(page).getByRole('progressbar').first()).toHaveAccessibleName('cowork-server: Making the branch');
  expect(await css(lines(page).getByRole('listitem').first(), ['grid-template-columns', 'column-gap', 'font-size', 'line-height']))
    .toMatchObject({ 'grid-template-columns': /^112px 160px /, 'column-gap': '12px', 'font-size': '12.5px', 'line-height': '18.125px' } as never);
  await stage(page).getByRole('button', { name: 'More actions' }).click();
  const off = page.getByRole('menuitem', { name: /^Not now/ });
  await expect(off).toHaveAttribute('aria-disabled', 'true');
  await expect(off).toContainText('This is off while Build starts.');
  await shoot(page, 'start-running');
});

test('reads the run about twice a second, and stops as the start ends', async ({ page }) => {
  await open(page);
  await run(page, ['checking', 'checking', 'checking']);
  const before = (await counts(page)).reads;
  await page.waitForTimeout(2_000);
  const during = (await counts(page)).reads - before;
  expect(during).toBeGreaterThanOrEqual(2);
  expect(during).toBeLessThanOrEqual(5);
  await fail(page, TWO_FAILED);
  await page.waitForTimeout(700);
  const ended = (await counts(page)).reads;
  await page.waitForTimeout(1_500);
  expect((await counts(page)).reads).toBe(ended);
});

test('shows every failed repository with Git’s words, on the row and on the card', async ({ page }) => {
  await open(page);
  await run(page, ['failed', 'waiting', 'failed']);
  await fail(page, TWO_FAILED);
  await expect(line(page)).toHaveText('Build·Needs you·Cowork couldn’t make the branch in 2 repositories.');
  await expect(stage(page).getByRole('button', { name: 'More actions', exact: true })).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Needs you' }).getByRole('button', { name: /Fix the flaky login test/ })).toContainText('Build didn’t start');
  await expect(row(page).getByRole('group', { name: / failed$/ })).toHaveCount(2);
  await expect(row(page).getByRole('button', { name: /^Retry/ })).toBeEnabled();
  await expect(page.getByText('Cowork couldn’t make the branch in 2 repositories.', { exact: true })).toHaveCount(1);
  await shoot(page, 'start-failed');

  await row(page).getByRole('button', { name: /^Details/ }).click();
  const card = page.getByRole('dialog', { name: /^Start Build/ });
  await expect(card.getByRole('tab', { name: /^Before Build starts/ })).toHaveAttribute('aria-selected', 'true');
  await expect(card.getByText('Build didn’t start. Fix what Git says, or remove the repositories that failed, then click Retry.')).toBeVisible();
  await expect(card.getByRole('group', { name: / failed$/ })).toHaveCount(2);
  /* The check can't reach the two that failed either, and the card says that once. */
  await expect(card.getByText(/couldn’t reach/)).toHaveCount(0);
  await expect(card.getByRole('button', { name: /^Retry/ })).toBeEnabled();
  await shoot(page, 'start-card-failed');
});

test('Retry on the row starts Build again, and the last failure leaves', async ({ page }) => {
  await open(page);
  await run(page, ['failed', 'waiting', 'waiting']);
  await fail(page, TWO_FAILED);
  await page.evaluate(() => window.fixtureStart.run(['checking', 'waiting', 'waiting']));
  const retry = row(page).getByRole('button', { name: /^Retry/ });
  await expect(retry).toBeEnabled();
  await retry.focus();
  await retry.press('Enter');
  await expect.poll(async () => (await counts(page)).launches).toBe(2);
  await expect(line(page)).toHaveText('Build·Working·Checking 3 repositories');
  await expect(page.getByRole('group', { name: / failed$/ })).toHaveCount(0);
  await expect(stage(page)).toBeFocused();
  await expect(lines(page).getByRole('listitem').first()).toHaveText('cowork-serverChecking the remote');
});

const STARTED = { ok: true, agent: { sessionId: 'login-build', workItemId: null } } as unknown as LaunchResult;
const removes = (page: Page, name: string) => row(page).getByRole('button', { name: `Remove ${name} from this work item` });

test('one dead remote shows on the row, and Remove and then Retry start Build on the others', async ({ page }) => {
  await open(page);
  await run(page, ['done', 'done', 'failed']);
  await fail(page, failure({ docs: GIT_WORDS }));
  await expect(line(page)).toHaveText('Build·Needs you·Cowork couldn’t make the branch in docs.');
  await expect(row(page).getByRole('group', { name: 'docs failed' })).toContainText('Repository not found.');
  await removes(page, 'docs').click();
  await expect(page.getByRole('group', { name: / failed$/ })).toHaveCount(0);
  await expect(line(page)).toHaveText('Build·Needs you·This work item’s repositories changed. Click Retry to start Build on them.');
  expect((await counts(page)).launches).toBe(1);
  await page.locator('.factory-ask-row').getByRole('button', { name: /^Retry/ }).click();
  await expect.poll(async () => (await counts(page)).launches).toBe(2);
  await page.evaluate(() => window.fixtureStart.run(['making', 'waiting']));
  await expect(lines(page).getByRole('listitem')).toHaveText(['cowork-serverMaking the branch', 'coworkWaiting']);
  await page.evaluate(end => window.fixtureStart.end(end), STARTED);
  /* Build runs, and its own row takes the place of its start. */
  await expect(line(page)).toHaveText('Build·Build plan·Working');
  await expect(stage(page).getByRole('button', { name: 'Pause Build' })).toBeVisible();
  await expect(lines(page)).toHaveCount(0);
  await expect(page.locator('.factory-ask-rows')).toBeHidden();
});

test('goes on from a warning the click went past, through two failed repositories, to the agent', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.clock.setFixedTime(TIME);
  await page.goto('/?scene=wi-start-build&checks=skills');
  const warning = stage(page).locator('.factory-ask__next-checks:visible');
  await expect(warning).toContainText('This project’s skills are off.', { timeout: 20_000 });
  await stage(page).getByRole('button', { name: /^Start anyway/ }).click();
  await expect(line(page)).toHaveText('Build·Working·Checking 3 repositories');
  await expect(warning).toHaveCount(0);
  await page.evaluate(() => { window.fixtureStart.run(['failed', 'waiting', 'failed']); window.fixtureStart.answer(); });
  await expect.poll(async () => (await counts(page)).launches).toBe(1);
  await fail(page, TWO_FAILED);

  /* From the card: the focus stays in it, and the other failed repository stays. */
  await row(page).getByRole('button', { name: /^Details/ }).click();
  const card = page.getByRole('dialog', { name: /^Start Build/ });
  await card.getByRole('button', { name: 'Remove cowork-server from this work item' }).focus();
  await page.keyboard.press('Enter');
  await expect(card.getByRole('group', { name: / failed$/ })).toHaveCount(1);
  await expect(card.getByRole('group', { name: 'docs failed' })).toBeVisible();
  await page.waitForTimeout(300);
  expect(await card.evaluate(dialog => dialog.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
  await expect(line(page)).toHaveText('Build·Needs you·Cowork couldn’t make the branch in docs.');
  await removes(page, 'docs').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('group', { name: / failed$/ })).toHaveCount(0);
  await page.waitForTimeout(300);
  await expect(page.locator('.factory-ask-row')).toBeFocused();
  expect((await counts(page)).launches).toBe(1);
});

test('keeps every name, button and word in its own line at the narrowest window', async ({ page }) => {
  /* The app's least window is 720px wide (app.ts), and the side bar takes its part of it. */
  await open(page, { width: 720, height: 960, many: true });
  await run(page, ['checking', 'checking', 'checking', 'checking']);
  const list = lines(page);
  await expect(list.getByRole('listitem')).toHaveCount(7);
  const [first, sixth, frame] = await Promise.all([box(list.getByRole('listitem').first()), box(list.getByRole('listitem').nth(5)), box(list)]);
  /* Five lines show, and the sixth starts under the list's end. */
  expect(sixth.y).toBeGreaterThanOrEqual(frame.y + frame.height);
  expect(frame.height).toBeCloseTo(5 * first.height + 4 * 8, 0);
  const name = list.getByText(LONG_NAME);
  expect(await name.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
  expect(await list.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  for (const phase of await list.locator('.factory-stage-start__phase').all()) {
    expect((await box(phase)).height).toBeLessThan(20);
    expect(await phase.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  }
  const words = await box(line(page));
  const menu = await box(stage(page).getByRole('button', { name: 'More actions' }));
  expect(words.x + words.width).toBeLessThanOrEqual(menu.x);
  expect(Math.abs(words.y + words.height / 2 - menu.y - menu.height / 2)).toBeLessThan(2);
  await shoot(page, 'start-running-narrow');

  await fail(page, failure({ [LONG_NAME]: `fatal: unable to access 'https://github.com/mindsdb/${LONG_NAME}.git/': Could not resolve host: github.com`, docs: GIT_WORDS }));
  const block = page.getByRole('group', { name: LONG_NAME + ' failed' });
  const remove = block.getByRole('button');
  expect((await box(remove)).height).toBeCloseTo(28, 0);
  const failed = await box(block);
  const button = await box(remove);
  expect(button.x + button.width).toBeLessThanOrEqual(failed.x + failed.width + 0.5);
  expect(Math.abs(button.y - (await box(block.getByText('Failed', { exact: true }))).y)).toBeLessThan(10);
  expect(await row(page).evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await block.scrollIntoViewIfNeeded();
  await shoot(page, 'start-failed-narrow');
});

/* An agent of a harness without a terminal draws the hand-off's card at the
   end of its Chat too, and the start swaps that card for taller ones. */
test("keeps an agent's Chat at its end while the start's cards change over", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.clock.setFixedTime(TIME);
  await page.goto('/?scene=wi-start-build&plan=codex_engine&checks=two');
  await page.getByRole('tab', { name: 'Chat', exact: true }).click();
  const chat = page.locator('.factory-wi-session__chat');
  const left = () => chat.locator('.chat-scroller__box').evaluate(node => Math.round(node.scrollHeight - node.scrollTop - node.clientHeight));
  const start = chat.getByRole('button', { name: /^Start anyway/ });
  await expect(start).toBeInViewport({ ratio: 1 });
  await expect.poll(left).toBe(0);
  await start.press('Enter');
  await page.evaluate(() => { window.fixtureStart.run(['making', 'making', 'waiting']); window.fixtureStart.answer(); });
  await expect(chat.getByRole('button', { name: /^Preparing/ })).toBeVisible();
  /* The sign-off's button had the focus and left with its card. */
  await expect(chat.locator('article[data-factory-ask]').filter({ has: page.getByRole('button', { name: /^Preparing/ }) })).toBeFocused();
  await expect(lines(page)).toContainText('cowork-server');
  await expect.poll(left).toBe(0);
  await page.evaluate(end => window.fixtureStart.end(end), TWO_FAILED);
  await expect(chat.getByRole('button', { name: 'Remove docs from this work item' })).toBeVisible();
  await expect.poll(left).toBe(0);
  await shoot(page, 'start-chat-failed');
});

for (const [width, height] of [[1440, 700], [900, 600]] as const) {
  test(`keeps the question for a repository in view in an agent's Chat at ${width} by ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.clock.setFixedTime(TIME);
    await page.goto('/?scene=wi-start-no-repository&plan=codex_engine');
    await page.getByRole('tab', { name: 'Chat', exact: true }).click();
    const chat = page.locator('.factory-wi-session__chat');
    await chat.getByRole('button', { name: /^Start build/ }).click();
    const add = chat.getByRole('button', { name: 'Add', exact: true });
    await expect(add).toBeFocused();
    /* The card's checks arrive after the focus and make it taller. */
    await page.waitForTimeout(600);
    const view = await box(chat.locator('.chat-scroller__box'));
    const { y, height: tall } = await box(add);
    expect(y).toBeGreaterThanOrEqual(view.y);
    expect(y + tall).toBeLessThanOrEqual(view.y + view.height);
  });
}
