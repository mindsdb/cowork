import { test, expect, type Page, type Locator } from '@playwright/test';

// The doc canvas in a real browser: a selection that starts inside an editable
// cannot leave it, so selecting across blocks, and editing over such a
// selection, needs the canvas's one editable root, which happy-dom cannot show.

const ops = (page: Page) => page.evaluate(() => (window as unknown as { docOps: unknown[][] }).docOps);
const leaf = (page: Page, id: string) => page.locator(`[data-block-id="${id}"] [data-doc-leaf="text"]`);

/** Drag from `at` characters into `from` to `to` characters into `into`, as a person would. */
async function drag(page: Page, from: Locator, at: number, into: Locator, to: number) {
  const point = async (el: Locator, offset: number) => el.evaluate((node, n) => {
    const text = node.firstChild!;
    const r = document.createRange();
    r.setStart(text, n);
    r.setEnd(text, n);
    const box = r.getBoundingClientRect();
    return { x: box.left + 1, y: box.top + box.height / 2 };
  }, offset);
  const a = await point(from, at);
  const b = await point(into, to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 12 });
  await page.mouse.up();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(leaf(page, 'b_1')).toHaveText('Alpha beta gamma delta');
});

test('a drag from the middle of one block into the middle of another selects across them', async ({ page }) => {
  await drag(page, leaf(page, 'b_1'), 6, leaf(page, 'b_3'), 4);
  const selected = await page.evaluate(() => window.getSelection()!.toString());
  expect(selected).toContain('beta gamma delta');
  expect(selected).toContain('Second heading');
  expect(selected).toContain('Item');
  expect(selected).not.toContain('one two');
});

test('Shift+Down carries a selection on into the next blocks', async ({ page }) => {
  await leaf(page, 'b_1').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  const selected = await page.evaluate(() => window.getSelection()!.toString());
  expect(selected).toContain('Alpha beta gamma delta');
  expect(selected).toContain('Second heading');
});

test('typing over a selection across blocks replaces it, as one doc change', async ({ page }) => {
  await drag(page, leaf(page, 'b_1'), 6, leaf(page, 'b_3'), 4);
  await page.keyboard.type('X');
  await expect(leaf(page, 'b_1')).toHaveText('Alpha X one two three');
  await expect(page.locator('[data-block-id="b_2"]')).toHaveCount(0);
  await expect(page.locator('[data-block-id="b_3"]')).toHaveCount(0);
  expect((await ops(page)).at(-1)).toEqual([
    { op: 'update', id: 'b_1', set: { text: 'Alpha X one two three' } },
    { op: 'delete', target: ['b_2', 'b_3'] },
  ]);
  // The caret is after what was typed, and typing goes on there.
  await page.keyboard.type('Y');
  await expect(leaf(page, 'b_1')).toHaveText('Alpha XY one two three');
});

test('Backspace over a selection that runs across the table takes the table with it', async ({ page }) => {
  await drag(page, leaf(page, 'b_3'), 5, leaf(page, 'b_4'), 5);
  await page.keyboard.press('Backspace');
  await expect(leaf(page, 'b_3')).toHaveText('Item paragraph here');
  await expect(page.locator('[data-block-id="t_1b"]')).toHaveCount(0);
});

test('Enter over a selection across blocks keeps the last block with what followed', async ({ page }) => {
  await drag(page, leaf(page, 'b_1'), 6, leaf(page, 'b_3'), 4);
  await page.keyboard.press('Enter');
  await expect(leaf(page, 'b_1')).toHaveText('Alpha ');
  await expect(leaf(page, 'b_3')).toHaveText(' one two three');
  await page.keyboard.type('Z');
  await expect(leaf(page, 'b_3')).toHaveText('Z one two three');
});

test('typing in one block, and Backspace at its start, work as before', async ({ page }) => {
  await leaf(page, 'b_4').click();
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await expect(leaf(page, 'b_4')).toHaveText('Last paragraph here!');
  await page.keyboard.press('Home');
  await page.keyboard.press('Backspace');
  // The block above is a table: Backspace at the start joins nothing and leaves the markup alone.
  await expect(leaf(page, 'b_4')).toHaveText('Last paragraph here!');
  await expect(page.locator('[data-block-id="t_1b"]')).toHaveCount(1);
  await leaf(page, 'b_3').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Backspace');
  await expect(page.locator('[data-block-id="b_3"] .doc-li')).toHaveCount(0);
});

test('Cmd+B still bolds words selected in one block, even when an outer handler took the key from the app', async ({ page }) => {
  // DocPane prevents the default of Cmd+B in the capture phase, before the canvas sees it.
  await page.evaluate(() => document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'b') e.preventDefault();
  }, true));
  await page.evaluate(() => {
    const text = document.querySelector('[data-block-id="b_4"] [data-doc-leaf]')!.firstChild!;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 4);
    (document.querySelector('.doc-blocks') as HTMLElement).focus();
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  await page.keyboard.press('ControlOrMeta+b');
  await expect(page.locator('[data-block-id="b_4"] [data-doc-leaf] :is(b, strong)')).toHaveText('Last');
});

test("a table cell keeps its own editing inside the page's editable root", async ({ page }) => {
  const cell = page.getByRole('textbox', { name: 'Name, row 1' });
  await cell.click();
  await page.keyboard.press('End');
  await page.keyboard.type('s');
  await expect(cell).toHaveText('Appless');
  await page.keyboard.press('Backspace');
  await expect(cell).toHaveText('Apples');
});
