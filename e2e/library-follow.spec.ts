import { expect, test, type Page } from '@playwright/test';

/* Build's first update replaces Clock test (version 5) with a long page.
   Start reading at section 9, well away from either end of the document. */
async function readFinding(page: Page, duplicate = false) {
  await page.goto('/?editor=findings');
  const content = page.locator('.cm-content[aria-label="Markdown"]');
  await expect(content).toBeVisible();
  const body = Array.from({ length: 50 }, (_, i) => {
    const heading = duplicate && (i === 9 || i === 32) ? 'Results' : 'Finding ' + i;
    return '## ' + heading + '\n\nThe result for ' + i + '.';
  }).join('\n\n');
  await page.evaluate(text => window.agentSaves(text), body);
  const outline = page.getByRole('navigation', { name: 'On this page' });
  const entries = outline.getByRole('button', { name: duplicate ? 'Results' : 'Finding 9', exact: true });
  await expect(entries).toHaveCount(duplicate ? 2 : 1);
  await page.evaluate(() => document.fonts.ready);
  await entries.first().click();
  await page.getByRole('tab', { name: 'Page', exact: true }).focus();
  const finding = content.locator('.cm-line').filter({ hasText: duplicate ? 'The result for 9.' : /Finding 9$/ });
  await expect(finding).toBeInViewport();
  if (duplicate) {
    /* Put the viewport's top edge inside the heading that will disappear.
       Its unique paragraph is the next available anchor. */
    await content.locator('.cm-line').filter({ hasText: /Results$/ }).first().evaluate(el => {
      const pane = el.closest('.cm-scroller')!;
      pane.scrollTop += el.getBoundingClientRect().top - pane.getBoundingClientRect().top + 4;
    });
  }
  const offset = () => finding.evaluate(el => el.getBoundingClientRect().top - el.closest('.cm-scroller')!.getBoundingClientRect().top);
  const start = await offset();
  const expectPlace = async (text: string) => {
    await expect.poll(() => page.evaluate(() => window.editorText())).toBe(text);
    await expect(finding).toBeInViewport();
    await expect.poll(async () => Math.abs(await offset() - start)).toBeLessThanOrEqual(1);
    await expect(content).not.toBeFocused();
    expect(await page.evaluate(() => window.posts)).toEqual([]);
  };
  return { body, expectPlace };
}

test('a clean page follows the passage across insertions, a diagram and changed line endings', async ({ page }) => {
  const { body, expectPlace } = await readFinding(page);
  const added = 'A new paragraph.\n\n'.repeat(28) + '```mermaid\ngraph TD\nA-->B\n```\n\n' + body;
  for (const text of [added, ('Another change.\n\n' + added).replaceAll('\n', '\r\n')]) {
    await page.evaluate(next => window.agentSaves(next), text);
    await expectPlace(text);
  }
});

test('returning from Activity keeps the passage after Build inserts text above it', async ({ page }) => {
  const { body, expectPlace } = await readFinding(page);
  await page.getByRole('tab', { name: 'Activity', exact: true }).click();
  const activity = page.getByRole('tabpanel', { name: 'Activity' });
  await expect(activity.getByText('Version 6', { exact: true })).toBeVisible();
  const updated = 'A new paragraph.\n\n'.repeat(28) + body;
  await page.evaluate(next => window.agentSaves(next), updated);
  await expect(activity.getByText('Version 7', { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Page', exact: true }).click();
  await expectPlace(updated);
});

test('deleting the visible duplicate heading keeps its paragraph in place', async ({ page }) => {
  const { body, expectPlace } = await readFinding(page, true);
  const updated = 'A new paragraph.\n\n'.repeat(28) + body.replace('## Results\n\n', '');
  await page.evaluate(next => window.agentSaves(next), updated);
  await expectPlace(updated);
});

test('the Markdown shortcut leaves the mode unchanged in a diff and a clash', async ({ page }) => {
  await page.goto('/?editor=findings');
  const content = page.locator('.cm-content[aria-label="Markdown"]');
  await content.focus();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('End');
  await page.keyboard.type(' My update.');
  await page.evaluate(() => window.agentSaves());
  const toggle = page.getByRole('button', { name: 'View Markdown', exact: true });
  for (const name of ['Show diff', 'Merge']) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect(toggle).toBeDisabled();
    await page.keyboard.press('ControlOrMeta+Shift+m');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await page.getByRole('button', { name: name === 'Merge' ? 'Back to the draft' : name, exact: true }).click();
    await expect(toggle).toBeEnabled();
  }
  await page.keyboard.press('ControlOrMeta+Shift+m');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
});
