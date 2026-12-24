import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';

const BOARDS = [
  { name: 'WI-Findings-Doc', view: 'card', state: 'synced', height: 1000 },
  { name: 'Lib-FindingsDoc-Linear', view: 'library', state: 'synced', height: 920 },
  { name: 'Lib-FindingsDoc-Local', view: 'library', state: 'local', height: 920 },
  { name: 'Lib-FindingsDoc-Clash', view: 'library', state: 'conflict', height: 1300 },
  { name: 'Lib-Linear-SyncStates', view: 'states', state: 'synced', height: 1868 },
] as const;

const output = process.env.FINDINGS_SHOTS ?? resolve(__dirname, '../../test-results/findings-document');
const boardRoot = process.env.FINDINGS_BOARD_ROOT;
const title = 'Findings · Add retry to the sync job';
const clock = new Date('2026-12-01T11:02:00-05:00');

for (const { name, view, state, height } of BOARDS) {
  test(name, async ({ page }) => {
    mkdirSync(output, { recursive: true });
    await page.setViewportSize({ width: 1440, height });
    await page.clock.setFixedTime(clock);
    await page.goto(`/?scene=findings-document&view=${view}&sync=${state}`);
    if (view === 'card') {
      await page.getByRole('tab', { name: 'Details', exact: true }).click();
      const card = page.locator('.factory-wi-findings__row');
      await expect(card).toContainText(title);
      await expect(card).toContainText('On Linear with NW-128');
      await expect(card).toContainText('Last changed by Build, 10:52 AM');
      await expect(card).toContainText('Synced');
      const sections = page.locator('.factory-wi-findings__sections');
      await expect(sections.getByRole('button', { name: 'Decisions 3' })).toBeVisible();
      await expect(sections.getByRole('button', { name: 'Change log 3' })).toBeVisible();
      await expect(sections.getByRole('button', { name: 'Build’s findings 2' })).toBeVisible();
    } else if (view === 'states') {
      await expect(page.getByRole('heading', { name: 'The Linear chip' })).toBeVisible();
      for (const place of ['.library-linear-sync', '.factory-wi-findings__row']) {
        await expect(page.locator(place)).toHaveCount(6);
        for (const word of ['Synced', 'Syncing', 'Outdated', 'Sync failed', 'Not synced']) {
          await expect(page.locator(place).getByText(word, { exact: true })).toBeVisible();
        }
      }
    } else {
      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible({ timeout: 35_000 });
      await expect(page.locator('.library-linear-sync')).toContainText(state === 'local' ? 'Only in the Library' : 'NW-128');
      const link = page.getByText('Open in Linear', { exact: true });
      if (state === 'local') await expect(link).toHaveCount(0);
      else await expect(link).toBeVisible();
      if (state === 'conflict') {
        await expect(page.getByRole('button', { name: 'Apply my change' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Discard', exact: true })).toBeVisible();
      }
    }
    if (view === 'library') {
      await expect(page.getByText('Couldn’t load comments.')).toHaveCount(0);
      // Move focus from the keyboard-navigation title to the document, as on the reader boards.
      await page.getByRole('heading', { name: 'Signed plan', exact: true }).click();
    }
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(output, name + '-build.png'), animations: 'disabled' });
    if (view === 'card') {
      await page.locator('.factory-wi-findings__row').click();
      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
      await expect(page.locator('.library-linear-sync')).toContainText('NW-128');
    }
    if (!boardRoot) return;
    const current = join(boardRoot, 'round-nosw', name + '.dc.html');
    const original = join(boardRoot, 'round-r2docs', name + '.dc.html');
    // The boards use Google Fonts. Serve the same typeface from the desktop asset offline.
    await page.route('https://**/*', route => route.abort());
    await page.goto(pathToFileURL(existsSync(current) ? current : original).href);
    const font = readFileSync(resolve(__dirname, '../../src/renderer/public/fonts/InterVariable.woff2')).toString('base64');
    await page.addStyleTag({ content: `@font-face { font-family: Inter; src: url(data:font/woff2;base64,${font}); font-weight: 100 900; }` });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(output, name + '-board.png'), animations: 'disabled' });
  });
}
