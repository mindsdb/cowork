import { expect, test, type Locator, type Page } from '@playwright/test';

/*
 * The work item page's Chat beside a scrollbar that takes width, as on Linux
 * and Windows, on the scenes of work-item-page.spec.ts. Playwright hides
 * every scrollbar by default, so this file starts a browser that shows them.
 */

test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

const SCROLLBAR_PX = 15;

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error('The part has no box.');
  return rect;
}

async function openChat(page: Page, scene: string, width: number) {
  await page.setViewportSize({ width, height: 960 });
  await page.clock.setFixedTime(new Date('2026-12-01T11:02:00-05:00'));
  await page.goto('/?scene=' + scene);
  await expect(page.locator('.factory-stage-row')).toBeVisible({ timeout: 60_000 });
  await page.addStyleTag({ content: `.factory-wi-session__chat .chat-scroller__box { scrollbar-width: auto; scrollbar-color: auto; overflow-y: scroll; }
    .factory-wi-session__chat .chat-scroller__box::-webkit-scrollbar { width: ${SCROLLBAR_PX}px; }` });
  await page.getByRole('tab', { name: 'Chat', exact: true }).click();
  await expect(page.locator('.factory-wi-session__chat .factory-ask')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

for (const [scene, agent] of [['wi-asks', 'a Claude Code'], ['wi-no-terminal-handoff', 'a Codex on MindsHub']] as const) {
  for (const width of [1440, 900]) {
    test(`keeps ${agent} agent's transcript, card and composer in one column at ${width}px`, async ({ page }) => {
      await openChat(page, scene, width);
      const chat = page.locator('.factory-wi-session__chat');
      const taken = await chat.locator('.chat-scroller__box').evaluate(node => (node as HTMLElement).offsetWidth - node.clientWidth);
      expect(taken).toBeGreaterThanOrEqual(SCROLLBAR_PX);
      const column = await box(chat.locator('.chat-scroller__content'));
      const card = await box(chat.locator('.factory-ask'));
      const composer = await box(chat.locator('.composer-frame'));
      for (const part of [card, composer]) {
        expect(Math.abs(part.x - column.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(part.x + part.width - column.x - column.width)).toBeLessThanOrEqual(1);
      }
      /* 12px from the card to the composer, and 22px from there to the pane's edge. */
      const pane = await box(page.locator('.factory-wi__session'));
      expect(Math.abs(composer.y - card.y - card.height - 12)).toBeLessThanOrEqual(1);
      expect(Math.abs(pane.y + pane.height - composer.y - composer.height - 22)).toBeLessThanOrEqual(1);
    });
  }
}
