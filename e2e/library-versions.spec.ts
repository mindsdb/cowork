import { test, expect, type Locator } from '@playwright/test';
import { SUPPORTED_LOCALES } from '../src/shared/i18n/locales';
import { buttonRow } from './helpers/button-row';

/* A quiet stream lets the fixture show the list read when the window opens. */
test('shows a project watcher stop and the file and writer notices in the reader', async ({ page }) => {
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget {
      onopen?: () => void;
      constructor() { super(); queueMicrotask(() => this.onopen?.()); }
      close() {}
    } as unknown as typeof EventSource;
  });
  await page.goto('/?watcher=stopped&theme=dark');
  await expect(page.getByText(/Cowork stopped watching/)).toBeVisible();
  await page.goto('/?watcher=link&theme=dark');
  await page.getByRole('button', { name: 'Clock test', exact: true }).click();
  await expect(page.getByText("This file is a link, so Cowork doesn't read it.")).toBeVisible();
  await expect(page.locator('.library-reader')).toContainText('The clock drifts by 2 s an hour.');
  await page.locator('.library-reader').getByText('The clock drifts by 2 s an hour.').click();
  await expect(page.getByRole('textbox', { name: 'Markdown' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'View Markdown' })).toHaveCount(0);
  await page.goto('/?watcher=suspected&theme=dark');
  await page.getByRole('button', { name: 'Clock test', exact: true }).click();
  await page.getByRole('tab', { name: 'Activity' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Activity' })
    .getByText('Your editor · changed outside Cowork, possibly by start-12')).toBeVisible();
});

/* happy-dom applies no style sheet, so whether the diff tints each edited
   paragraph as its own change, and whether Activity and its diff take the
   reader's place, need a real browser. */

/* How many runs of tinted lines one side of the diff shows. */
async function tintedRuns(rows: Locator): Promise<number> {
  const tinted = await rows.evaluateAll(elements => elements.map(element => {
    const color = getComputedStyle(element).backgroundColor;
    return color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent';
  }));
  return tinted.filter((on, index) => on && !tinted[index - 1]).length;
}

/* The text column takes a wide pane, and the Activity list keeps its 640 px
   maximum beside it. */
test('keeps the Activity list at 640 px at most in a wide pane', async ({ page }) => {
  await page.setViewportSize({ width: 3493, height: 900 });
  await page.goto('/?versions=1');
  await page.getByRole('tab', { name: 'Activity' }).click();
  const list = page.getByRole('tabpanel', { name: 'Activity' }).locator('ol').first();
  await expect(list.getByRole('listitem')).toHaveCount(4);
  expect((await list.boundingBox())!.width).toBe(640);
});

/* The Versions panel is 330px wide, the narrowest place that lists versions.
   A run of saves offers all three: Compare, Restore and ⋯ with Show diff. */
for (const lang of SUPPORTED_LOCALES) {
  test(`keeps a run's Compare, Restore and ⋯ on one line in the Versions panel, in ${lang}`, async ({ page }) => {
    await page.goto(`/?versions=runs&panel=1&lang=${lang}`);
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    const panel = page.getByRole('complementary');
    expect((await panel.boundingBox())!.width).toBe(330);
    /* The run the user typed, versions 5 to 7, under two later versions. */
    await panel.getByRole('listitem').nth(2).getByRole('button').first().click();
    const buttons = panel.locator('.btn.icon').locator('..').getByRole('button');
    await expect(buttons).toHaveCount(3);
    expect(await buttonRow(buttons, panel)).toEqual({ answers: 2, lines: 1, heights: [28], inside: true, wrapped: [] });
    /* No label is cut, and none runs past its button. */
    expect(await buttons.evaluateAll(all => all.every(button => button.scrollWidth <= button.clientWidth))).toBe(true);
  });
}

test('compares an older version with the head as one change per edited paragraph, in the reader’s place under Activity', async ({ page }) => {
  await page.goto('/?versions=1');
  const reader = page.getByRole('tabpanel', { name: 'Page' });
  await expect(reader.getByRole('textbox', { name: 'Markdown' })).toBeVisible();
  await expect(reader).toContainText('The clock drifts by 2 s an hour.');
  const readerBox = await reader.boundingBox();
  await page.getByRole('tab', { name: 'Activity' }).click();
  const panel = page.getByRole('tabpanel', { name: 'Activity' });
  await expect(panel.getByRole('listitem')).toHaveCount(4);
  /* Activity's list takes the reader's place, from the pills' line down. */
  await expect(reader).toBeHidden();
  const panelBox = await panel.boundingBox();
  expect(panelBox!.x).toBe(readerBox!.x);
  expect(panelBox!.y).toBe(readerBox!.y);
  await panel.getByRole('button', { name: /^Version 3/ }).click();
  const compare = panel.getByRole('button', { name: 'Compare with yours' });
  const row = await buttonRow(compare.locator('..').getByRole('button'), panel);
  expect(row).toEqual({ answers: 2, lines: 1, heights: [28], inside: true, wrapped: [] });
  await compare.click();

  const before = page.locator('.cm-merge-a');
  const after = page.locator('.cm-merge-b');
  await expect(page.getByRole('textbox', { name: 'Version 4 · Build' })).toContainText('The clock drifts by 2 s an hour.');
  /* The lines after the last change fold into one row on each side. Enter on
     the right side's row opens them on both and keeps focus in the diff. */
  const folded = page.getByRole('button', { name: '4 unchanged lines' });
  await expect(folded).toHaveCount(2);
  await expect(page.getByRole('textbox', { name: 'Version 3 · Your editor' })).not.toContainText('Checked on the build host.');
  await folded.last().focus();
  await page.keyboard.press('Enter');
  await expect(folded).toHaveCount(0);
  /* The diff's region takes focus by script; its Tab stop is the right side's text. */
  await expect(page.locator('section[tabindex="-1"]').filter({ has: before })).toBeFocused();
  await expect(page.getByRole('textbox', { name: 'Version 3 · Your editor' })).toContainText('Checked on the build host.');
  await expect(page.getByRole('textbox', { name: 'Version 4 · Build' })).toContainText('Checked on the build host.');
  await expect(reader).toBeHidden();
  for (const side of [before, after]) {
    expect(await tintedRuns(side.locator('.cm-line'))).toBe(2);
  }
  await expect(after.locator('.cm-changedText')).toHaveText([' by 2 s an hour', ' interval, which is 1024 s']);

  /* Closing the diff shows the list again, with focus on Activity's view. */
  await page.getByRole('button', { name: 'Close the diff' }).click();
  await expect(panel.getByRole('button', { name: /^Version 3/ })).toBeVisible();
  await expect(panel).toBeFocused();
  await page.getByRole('tab', { name: 'Page' }).click();
  await expect(reader).toBeVisible();
});

test('shows a run of the user’s saves as one entry, and its whole change in one diff', async ({ page }) => {
  await page.goto('/?versions=runs');
  const card = page.getByRole('group', { name: 'Activity' });
  await expect(card.locator('.library-activity__what')).toHaveText([
    'You edited the page · version 9', /^Build Add the second check on the build host/, 'You edited the page · version 7',
  ]);
  /* Build's long summary cuts off, so its entry's time stays inside the card. */
  const long = card.getByRole('listitem').nth(1);
  expect(await long.locator('.library-activity__what').evaluate(line => line.scrollWidth > line.clientWidth)).toBe(true);
  const [cardBox, timeBox] = [await card.boundingBox(), await long.locator('time').boundingBox()];
  expect(timeBox!.x + timeBox!.width).toBeLessThan(cardBox!.x + cardBox!.width);
  await page.getByRole('tab', { name: 'Activity' }).click();
  const panel = page.getByRole('tabpanel', { name: 'Activity' });
  await expect(panel.getByRole('listitem').locator('span > span:first-child')).toHaveText([
    'Version 9', 'Version 8', 'Version 7', 'Version 4', 'Version 3', 'Version 2', 'Version 1',
  ]);
  /* The run that holds the head offers its diff and nothing else. An earlier
     run offers it in its ⋯ menu. */
  await panel.getByRole('button', { name: /^Version 9/ }).click();
  await expect(panel.getByRole('button', { name: 'Show diff' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Compare with yours' })).toHaveCount(0);
  const older = panel.getByRole('button', { name: /^Version 7/ });
  await older.click();
  /* The picked entry has a fill of its own, once the pointer has left it. */
  await page.mouse.move(0, 0);
  const fill = (row: Locator) => row.evaluate(element => getComputedStyle(element).backgroundColor);
  await expect(older).toHaveAttribute('aria-pressed', 'true');
  expect(await fill(older)).not.toBe(await fill(panel.getByRole('button', { name: /^Version 9/ })));
  await expect(older.getByText('You · edited the page')).toHaveCSS('font-size', '12px');
  await panel.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Show diff' }).click();
  await expect(page.getByRole('textbox', { name: 'Version 7 · You' })).toContainText('It drifts at night.');
  await expect(page.getByRole('textbox', { name: 'Version 4 · Build' })).not.toContainText('It drifts');
  expect(await tintedRuns(page.locator('.cm-merge-b .cm-line'))).toBe(1);
});
