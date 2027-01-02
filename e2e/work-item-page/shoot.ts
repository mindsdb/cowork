import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/*
 * The build's shots of ENG-5776's work item page, one per board it pairs
 * with on the canvas, drawn by the fixture's wi- scenes
 * (visual-fixtures/factory-work-item-scenes.ts) in Cowork's Normal style in
 * Dark, as the fixture draws every scene, at the boards' clock: 11:02 AM on
 * Tue 1 Dec 2026, in the page's time zone (the config's). Each shot is
 * named after its board and lands in the folder WORK_ITEM_SHOTS names, else
 * in the repository's test-results/work-item-page-shots, which the run's own
 * output folder leaves alone. Run it with
 * `WORK_ITEM_SHOTS=<folder> npx playwright test --config e2e/config/playwright.work-item-page-shots.config.ts`,
 * which alone takes this file.
 */

const BOARD_TIME = new Date('2026-12-01T11:02:00-05:00');
const OUT = process.env.WORK_ITEM_SHOTS ?? resolve(__dirname, '../../test-results/work-item-page-shots');

type Tab = 'Overview' | 'Terminal' | 'Chat' | 'Details' | 'Activity';

interface Shot {
  board: string;
  scene: string;
  tab: Tab;
  /* The board's clock, when it is not BOARD_TIME. */
  time?: Date;
  width?: number;
  height?: number;
  /* What the board has open or scrolled before the shot. */
  before?: (page: Page) => Promise<void>;
}

const openAnswer = async (page: Page) => {
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'What Build asks' })).toBeVisible();
};

/* Send back's popover, opened from the end of the stage line. */
const openSendBack = async (page: Page) => {
  await page.getByRole('region', { name: 'Stage', exact: true }).getByRole('button', { name: /^Send back to / }).click();
  await expect(page.getByRole('dialog', { name: /^Note for / })).toBeVisible();
};

/* The sign-off's Details with its note box open. */
const openDetailsNote = async (page: Page) => {
  await page.getByRole('button', { name: 'Sign-off needs you. Open the sign-off’s details.' }).click();
  const details = page.getByRole('dialog', { name: /Sign-off/ });
  await details.getByRole('button', { name: /^Send back to / }).click();
  await expect(details.getByRole('textbox', { name: /^Note for / })).toBeFocused();
};

/* The page's More menu, then Close: the dialog as the close's check fills it. */
async function openClose(page: Page) {
  await page.locator('.factory-wi').getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: /^Close/ }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
}

const SHOTS: Shot[] = [
  { board: 'WI-A3-Overview', scene: 'wi-asks', tab: 'Overview', before: openAnswer },
  { board: 'WI-A6-Terminal', scene: 'wi-asks', tab: 'Terminal' },
  { board: 'WI-A6-Chat', scene: 'wi-asks', tab: 'Chat' },
  { board: 'WI-A4-Working', scene: 'wi-working', tab: 'Overview' },
  /* The hand-off boards: Plan's sign-off with Build's picks open from the
     line's pill, Build's sign-off, and Plan's Send back note and Stop here
     confirm. */
  {
    board: 'WI-A5-HandOff', scene: 'wi-handoff', tab: 'Overview',
    before: async page => {
      await page.getByRole('button', { name: /’s picks: / }).click();
      await expect(page.getByRole('dialog', { name: 'Build’s picks' })).toBeVisible();
    },
  },
  {
    board: 'WI-A2-Steps', scene: 'wi-design-stop', tab: 'Overview',
    before: async page => {
      await page.getByRole('button', { name: 'Answer', exact: true }).click();
      await expect(page.getByRole('dialog', { name: 'What Plan asks' })).toBeVisible();
    },
  },
  /* The two shots show the seven completed steps folded and expanded. */
  { board: 'WI-A5-HandOff-Long', scene: 'wi-handoff-long', tab: 'Overview' },
  {
    board: 'WI-A5-HandOff-Long-Fold', scene: 'wi-handoff-long', tab: 'Overview', width: 1200,
    before: async page => {
      await page.getByRole('button', { name: /steps done$/ }).click();
      await expect(page.getByRole('dialog', { name: 'Build’s steps' })).toBeVisible();
    },
  },
  { board: 'WI-SendBack-Plan', scene: 'wi-handoff', tab: 'Overview', before: openSendBack },
  { board: 'WI-SendBack-Build', scene: 'wi-handoff-long', tab: 'Overview', before: openSendBack },
  { board: 'WI-SendBack-Review', scene: 'wi-review-sign-off', tab: 'Overview', before: openSendBack },
  { board: 'WI-SendBack-Review-Narrow', scene: 'wi-review-sign-off', tab: 'Overview', width: 720, before: openSendBack },
  { board: 'WI-SendBack-Details', scene: 'wi-review-sign-off', tab: 'Overview', before: openDetailsNote },
  { board: 'WI-SendBack-Details-Narrow', scene: 'wi-review-sign-off', tab: 'Overview', width: 720, before: openDetailsNote },
  {
    board: 'WI-Pick-A-StopHere-eng5777', scene: 'wi-handoff', tab: 'Overview',
    before: async page => {
      await page.getByRole('region', { name: 'Stage', exact: true }).getByRole('button', { name: /^More actions/ }).click();
      await page.getByRole('menuitem', { name: 'Stop here' }).click();
      await expect(page.getByRole('dialog', { name: 'Stop here?' })).toBeVisible();
    },
  },
  { board: 'WI-A2-Stopped', scene: 'wi-stopped', tab: 'Overview' },
  /* ENG-6132's boards: Build after the user's Pause. */
  { board: 'WI-Pausing-StopsTurn', scene: 'wi-pausing-turn', tab: 'Overview' },
  { board: 'WI-Pausing-Note', scene: 'wi-pausing-note', tab: 'Overview' },
  { board: 'WI-Pause-NotFinished', scene: 'wi-pause-not-finished', tab: 'Overview' },
  { board: 'WI-Paused', scene: 'wi-paused', tab: 'Overview' },
  /* Review ended without a hand-off at 11:13 AM, on the board's 11:14 AM. */
  { board: 'WI-Linear-a5-Rerun-eng4813', scene: 'rerun', tab: 'Overview', time: new Date('2026-12-01T11:14:00-05:00') },
  { board: 'WI-A2-Chat', scene: 'wi-no-terminal', tab: 'Overview' },
  { board: 'WI-A2-Details', scene: 'wi-asks', tab: 'Details', height: 1480 },
  {
    board: 'WI-Pick-A-Scrolled', scene: 'wi-asks', tab: 'Overview', height: 1640,
    /* The side scrolled past the document's end, to the cards under it. */
    before: async page => {
      await page.locator('.factory-wi__side').evaluate((side: HTMLElement) => {
        const doc = side.querySelector<HTMLElement>('.factory-wi__doc');
        side.scrollTop = doc ? doc.offsetTop + doc.offsetHeight - side.offsetTop : side.scrollHeight;
      });
    },
  },
  {
    board: 'WI-Pick-A-Menus2', scene: 'wi-asks', tab: 'Overview',
    before: async page => {
      await page.locator('.factory-wi').getByRole('button', { name: 'More' }).click();
      await expect(page.getByRole('menu')).toBeVisible();
    },
  },
  /* The sync job's Build split into parts, on the Details tab, as each board draws it. */
  { board: 'WI-Linear-a5-Parts-eng5362', scene: 'parts', tab: 'Details', height: 1530 },
  {
    board: 'C-Parts', scene: 'parts-failed', tab: 'Details', height: 1790,
    before: async page => {
      await page.getByRole('button', { name: /^Details/ }).click();
      await expect(page.getByText('1 of 3 parts done')).toBeVisible();
    },
  },
  { board: 'C-PartsLinear', scene: 'parts-linear', tab: 'Details', height: 1000 },
  /* Build sent back with a note: the strip at the top of the left pane, over
     Your answers on this work item on Activity, and over the session window
     on Overview, where it sits in the same place. */
  {
    board: 'WI-SentBack-Strip', scene: 'wi-sent-back', tab: 'Activity',
    before: async page => {
      await expect(page.getByRole('region', { name: 'Your answers on this work item' }).getByRole('listitem')).toHaveCount(4);
    },
  },
  { board: 'WI-SentBack-Strip-Overview', scene: 'wi-sent-back', tab: 'Overview' },
  { board: 'R10-Close-States-eng5781', scene: 'wi-review-sign-off', tab: 'Overview', height: 1040, before: openClose },
  /* Build signed off, before Review starts: no board draws it. */
  { board: 'Stages-SignedOff', scene: 'wi-signed-off', tab: 'Overview' },
  { board: 'Stages-SignedOff-Details', scene: 'wi-signed-off', tab: 'Details' },
];

/* The first load compiles the page's modules on a cold server. */
test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(180_000);
  const page = await browser.newPage({ baseURL: testInfo.project.use.baseURL });
  await page.goto('/?scene=wi-asks');
  await expect(page.locator('.factory-stage-row')).toBeVisible({ timeout: 170_000 });
  await page.close();
});

for (const shot of SHOTS) {
  test(shot.board, async ({ page }) => {
    await page.setViewportSize({ width: shot.width ?? 1440, height: shot.height ?? 960 });
    await page.clock.setFixedTime(shot.time ?? BOARD_TIME);
    await page.goto('/?scene=' + shot.scene);
    await expect(page.locator('.factory-stage-row')).toBeVisible({ timeout: 20_000 });
    /* The document opens in place for typing once it loads. */
    if (shot.scene.startsWith('wi-')) {
      await expect(page.locator('.factory-wi__doc .cm-editor')).toContainText('Change log');
      if (shot.scene !== 'wi-no-terminal') await expect(page.locator('.xterm-rows')).toContainText('●', { timeout: 10_000 });
    }
    if (shot.tab !== 'Overview') await page.getByRole('tab', { name: shot.tab, exact: true }).click();
    await page.evaluate(() => document.fonts.ready);
    await shot.before?.(page);
    /* Lets the terminal and the popovers settle after the last change. */
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${OUT}/${shot.board}.png` });
  });
}
