import { test, expect, type Page, type Locator } from '@playwright/test';

// The doc canvas in a real browser: a selection that starts inside an editable
// cannot leave it, so selecting across blocks, and editing over such a
// selection, needs the canvas's one editable root, which happy-dom cannot show.

type Op = { op: string; id?: string; set?: Record<string, unknown> };
const ops = (page: Page) => page.evaluate(() => (window as unknown as { docOps: Op[][] }).docOps);
const block = (page: Page, id: string) => page.locator(`[data-block-id="${id}"]`);
const leaf = (page: Page, id: string) => page.locator(`[data-block-id="${id}"] [data-doc-leaf="text"]`);

/** Drag from `at` characters into `from` to `to` characters into `into`, as a person would. */
async function drag(page: Page, from: Locator, at: number, into: Locator, to: number) {
  const point = async (el: Locator, offset: number) => el.evaluate((node, n) => {
    const text = node.firstChild!;
    const r = document.createRange();
    r.setStart(text, n);
    r.setEnd(text, n);
    const box = r.getBoundingClientRect();
    return { x: Math.round(box.left), y: box.top + box.height / 2 };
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
  // Let the canvas finish layout with its web fonts before measuring any
  // caret positions. A font swap mid-drag can shift the end by a character.
  await page.evaluate(async () => { await document.fonts.ready; });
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
  const lineStart = process.platform === 'darwin' ? 'Meta+ArrowLeft' : 'Home';
  await leaf(page, 'b_4').click();
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await expect(leaf(page, 'b_4')).toHaveText('Last paragraph here!');
  await page.keyboard.press(lineStart);
  await page.keyboard.press('Backspace');
  // The block above is a table: Backspace at the start joins nothing and leaves the markup alone.
  await expect(leaf(page, 'b_4')).toHaveText('Last paragraph here!');
  await expect(page.locator('[data-block-id="t_1b"]')).toHaveCount(1);
  await leaf(page, 'b_3').click();
  await page.keyboard.press(lineStart);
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

const lastOps = async (page: Page) => (await ops(page)).flat();

test('a key typed right behind a click is committed to the field clicked', async ({ page }) => {
  // No pause between the steps: the caret's selectionchange may come after the key.
  await leaf(page, 'b_1').click();
  await page.keyboard.type('1', { delay: 0 });
  await leaf(page, 'b_4').click();
  await page.keyboard.press('End', { delay: 0 });
  await page.keyboard.type('2', { delay: 0 });
  await expect.poll(async () => lastOps(page)).toEqual(expect.arrayContaining([
    expect.objectContaining({ op: 'update', id: 'b_4', set: { text: 'Last paragraph here2' } }),
  ]));
  expect(await lastOps(page)).toEqual(expect.arrayContaining([
    expect.objectContaining({ op: 'update', id: 'b_1', set: expect.objectContaining({ text: expect.stringContaining('1') }) }),
  ]));
});

test('a key typed right behind Enter lands in the new block and is committed', async ({ page }) => {
  await leaf(page, 'b_4').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter', { delay: 0 });
  await page.keyboard.type('N', { delay: 0 });
  await expect.poll(async () => (await lastOps(page)).filter((op) => op.op === 'update' && op.set?.text === 'N')).toHaveLength(1);
});

test("a selection from a callout's title into the next block keeps the title plain and empties the body", async ({ page }) => {
  const title = page.locator('[data-block-id="co"] [data-doc-leaf="title"]');
  await drag(page, title, 5, leaf(page, 'b_5'), 6);
  await page.keyboard.type('X');
  await expect(title).toHaveText('Note X');
  await expect(leaf(page, 'co')).toHaveText('');
  await expect(leaf(page, 'b_5')).toHaveText('callout item');
});

test('a click on a list mark puts the caret at the start of that item', async ({ page }) => {
  await page.locator('[data-block-id="b_5"] .doc-li__mark').click();
  await page.keyboard.type('Q');
  await expect(leaf(page, 'b_5')).toHaveText('QAfter callout item');
  await expect(leaf(page, 'b_1')).toHaveText('Alpha beta gamma delta');
});

test("a triple-click selects the block's text, and typing replaces it", async ({ page, browserName }) => {
  // Playwright's Firefox sends every click of a triple-click with detail 1: not even plain text gets selected.
  test.skip(browserName === 'firefox', 'multi-clicks are not reproduced by Playwright in Firefox');
  await leaf(page, 'b_4').click({ clickCount: 3 });
  expect(await page.evaluate(() => getSelection()!.toString())).toBe('Last paragraph here');
  await page.keyboard.type('X');
  await expect(leaf(page, 'b_4')).toHaveText('X');
});

test('keys on a focused to-do box work the box, not the text the caret was in', async ({ page }) => {
  await leaf(page, 'td').click();
  const blocks = await page.locator('[data-block-id]').count();
  await page.getByRole('checkbox').click();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-block-id]')).toHaveCount(blocks);
  await expect(leaf(page, 'td')).toHaveText('Todo item text');
  const done = (await lastOps(page)).filter((op) => op.id === 'td' && op.set && 'done' in op.set).map((op) => op.set!.done);
  expect(done).toEqual([true, false]);
});

test('a caret the browser leaves beside a to-do box types into the to-do', async ({ page }) => {
  await page.evaluate(() => {
    const row = document.querySelector('[data-block-id="td"] .doc-li')!;
    (document.querySelector('.doc-blocks') as HTMLElement).focus();
    const r = document.createRange();
    r.setStart(row, 0);
    r.collapse(true);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
  });
  await page.keyboard.type('K');
  await expect(leaf(page, 'td')).toHaveText('KTodo item text');
});

test('Tab goes on from the block the caret is in, not from the top of the page', async ({ page }) => {
  await leaf(page, 'b_4').click();
  await page.keyboard.press('Tab');
  const at = await page.evaluate(() => (document.activeElement as HTMLElement).closest('[data-block-id]')?.getAttribute('data-block-id'));
  expect(at).toBe('co');
});

test('a cut across a code block is refused: the clipboard could not keep the code', async ({ page }) => {
  await page.evaluate(() => {
    const from = document.querySelector('[data-block-id="td"] [data-doc-leaf]')!.firstChild!;
    const to = document.querySelector('[data-block-id="b_6"] [data-doc-leaf]')!.firstChild!;
    (document.querySelector('.doc-blocks') as HTMLElement).focus();
    const r = document.createRange();
    r.setStart(from, 4);
    r.setEnd(to, 4);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
  });
  // The code block in the selection shows as selected.
  await expect(page.locator('[data-block-id="cb"]')).toHaveClass(/doc-block--selected/);
  await page.keyboard.press('ControlOrMeta+x');
  await expect(page.locator('[data-block-id="cb"]')).toHaveCount(1);
  await expect(leaf(page, 'td')).toHaveText('Todo item text');
});

test('a double-click past the end of a block keeps the selection in that block', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'multi-clicks are not reproduced by Playwright in Firefox');
  const box = (await leaf(page, 'b_1').boundingBox())!;
  const end = await leaf(page, 'b_1').evaluate((el) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    const rect = r.getBoundingClientRect();
    return { x: rect.right, y: rect.top + rect.height / 2 };
  });
  await page.mouse.dblclick(Math.min(end.x + 40, box.x + box.width - 2), end.y);
  await page.keyboard.type('X');
  await expect(page.locator('[data-block-id="b_2"]')).toHaveCount(1);
  await expect(leaf(page, 'b_1')).toContainText('X');
});

test("a fourth click still selects the block's text", async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'multi-clicks are not reproduced by Playwright in Firefox');
  await leaf(page, 'b_4').click({ clickCount: 4 });
  expect(await page.evaluate(() => getSelection()!.toString())).toBe('Last paragraph here');
});

test('Shift+Tab from the first block goes back past the page, to the title', async ({ page }) => {
  await leaf(page, 'b_1').click();
  for (let i = 0; i < 3; i += 1) await page.keyboard.press('Shift+Tab');
  const at = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    return el.classList.contains('doc-blocks') ? 'root' : el.closest('[data-block-id]') ? 'block' : 'outside';
  });
  expect(at).toBe('outside');
});

test("ArrowLeft at a to-do's start goes to the end of the block above", async ({ page }) => {
  await leaf(page, 'td').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('Z');
  await expect(leaf(page, 'b_5')).toHaveText('After callout itemZ');
});

test('a cut across a table is refused too', async ({ page }) => {
  await drag(page, leaf(page, 'b_3'), 5, leaf(page, 'b_4'), 5);
  await page.keyboard.press('ControlOrMeta+x');
  await expect(page.locator('[data-block-id="t_1b"]')).toHaveCount(1);
  await expect(leaf(page, 'b_3')).toHaveText('Item one two three');
});

test("a composition over a selection from a callout's title types after the title's head", async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'IME is driven through the Chrome DevTools Protocol');
  const title = page.locator('[data-block-id="co"] [data-doc-leaf="title"]');
  await drag(page, title, 5, leaf(page, 'b_5'), 6);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'k', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.insertText', { text: 'か' });
  await expect(title).toHaveText('Note か');
});

type Copy = { tab: string; blocks: { id: string; type: string; text?: string; title?: string }[]; wrote: boolean };
const copies = (page: Page) => page.evaluate(() => (window as unknown as { docCopies: Copy[] }).docCopies);
const copyButton = (page: Page) => page.getByRole('toolbar').getByRole('button', { name: 'Copy as Markdown' });
/** The one copy made so far, once it is written. */
async function onlyCopy(page: Page) {
  await expect.poll(async () => (await copies(page)).length).toBe(1);
  return (await copies(page))[0];
}
/** Select from an offset in the first text of one element to one in another's, as a script would. */
const select = (page: Page, from: [string, number], to: [string, number]) => page.evaluate(([[a, at], [b, bt]]) => {
  (document.querySelector('.doc-blocks') as HTMLElement).focus();
  const r = document.createRange();
  r.setStart(document.querySelector(a)!.firstChild!, at);
  r.setEnd(document.querySelector(b)!.firstChild!, bt);
  getSelection()!.removeAllRanges();
  getSelection()!.addRange(r);
}, [from, to]);

test('"Copy as Markdown" in the selection bar copies the edge blocks cut to the selection, other blocks whole', async ({ page }) => {
  // From "beta" in the paragraph, across the heading, list item and table, to "Last" in the next paragraph.
  await select(page, ['[data-block-id="b_1"] [data-doc-leaf]', 6], ['[data-block-id="b_4"] [data-doc-leaf]', 4]);
  await copyButton(page).click();
  const copy = await onlyCopy(page);
  expect(copy.tab).toBe('t_1');
  expect(copy.wrote).toBe(true);
  expect(copy.blocks.map((b) => [b.id, b.type, b.text])).toEqual([
    ['b_1', 'paragraph', 'beta gamma delta'],
    ['b_2', 'heading', 'Second heading'],
    ['b_3', 'bullet', 'Item one two three'],
    ['t_1b', 'table', undefined],
    ['b_4', 'paragraph', 'Last'],
  ]);
  // Copying changes nothing in the doc, and the selection stays.
  expect(await ops(page)).toEqual([]);
  expect(await page.evaluate(() => getSelection()!.toString())).toContain('Second heading');
});

test("a copy keeps a callout's title plain and leaves out a block the selection only touches", async ({ page }) => {
  // The selection ends at the very start of the numbered item: none of its words.
  await select(page, ['[data-block-id="co"] [data-doc-leaf="title"]', 5], ['[data-block-id="b_5"] [data-doc-leaf]', 0]);
  await copyButton(page).click();
  expect((await onlyCopy(page)).blocks).toEqual([
    { id: 'co', type: 'callout', tone: 'info', title: '2*3 here', text: 'Callout body text' },
  ]);
});

test('a copy takes the words typed into a block before they are saved', async ({ page }) => {
  await leaf(page, 'b_4').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' now');
  await page.evaluate(() => {
    const from = document.querySelector('[data-block-id="t_1b"]')!;
    const to = document.querySelector('[data-block-id="b_4"] [data-doc-leaf]')!;
    const r = document.createRange();
    r.setStartBefore(from);
    r.setEnd(to, to.childNodes.length);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
  });
  await copyButton(page).click();
  expect((await onlyCopy(page)).blocks.at(-1)).toMatchObject({ id: 'b_4', text: 'Last paragraph here now' });
});

test('"Copy as Markdown" in a block\'s menu copies that block whole', async ({ page }) => {
  await page.locator('[data-block-id="b_2"]').hover();
  await page.getByRole('button', { name: /^Options for .*Second heading/ }).click();
  await page.getByRole('menuitem', { name: 'Copy as Markdown' }).click();
  expect((await onlyCopy(page)).blocks).toEqual([{ id: 'b_2', type: 'heading', level: 2, text: 'Second heading' }]);
});

test('the copy puts Markdown in text/plain and HTML in text/html', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'only Chromium lets the page read the clipboard back');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await drag(page, leaf(page, 'b_1'), 6, leaf(page, 'b_3'), 4);
  await copyButton(page).click();
  await onlyCopy(page);
  const got = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return { plain: await (await item.getType('text/plain')).text(), html: await (await item.getType('text/html')).text() };
  });
  expect(got.plain).toBe('beta gamma delta\n\nSecond heading\n\nItem');
  expect(got.html).toContain('<p>Second heading</p>');
});

test.describe('blocks the agent was asked to edit', () => {
  type Harness = { docAsks: { blockIds: string[] }[]; agentWrite: (id: string, text: string) => void };
  const asked = (page: Page) => page.evaluate(() => (window as unknown as Harness).docAsks);
  const agentWrites = (page: Page, id: string, text: string) => page.evaluate(
    ([i, t]) => (window as unknown as Harness).agentWrite(i, t), [id, text],
  );

  /** "Edit with agent" over a drag from the middle of b_1 into b_2. */
  async function askAboutFirstTwo(page: Page) {
    await drag(page, leaf(page, 'b_1'), 6, leaf(page, 'b_2'), 6);
    await page.getByRole('button', { name: /Edit with agent/ }).click();
    await page.getByRole('textbox', { name: 'Request for the agent' }).fill('Tighten this');
    await page.keyboard.press('Enter');
    await expect(block(page, 'b_1')).toHaveClass(/doc-block--locked/);
    await expect(block(page, 'b_2')).toHaveClass(/doc-block--locked/);
  }

  test('every block a selection touches locks, with a spinner, and takes no typing', async ({ page }) => {
    await askAboutFirstTwo(page);
    expect((await asked(page)).map((a) => a.blockIds)).toEqual([['b_1', 'b_2']]);
    await expect(page.getByRole('status', { name: 'The agent is editing this block' })).toHaveCount(2);
    await expect(block(page, 'b_3')).not.toHaveClass(/doc-block--locked/);

    // A click on it puts the caret nowhere: typed keys go to no block, the next one included.
    const before = (await ops(page)).length;
    await leaf(page, 'b_2').click();
    await page.keyboard.type('XYZ');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Enter');
    await expect(leaf(page, 'b_2')).toHaveText('Second heading');
    await expect(leaf(page, 'b_1')).toHaveText('Alpha beta gamma delta');
    await expect(leaf(page, 'b_3')).toHaveText('Item one two three');
    expect((await ops(page)).slice(before)).toEqual([]);
  });

  test('an edit from beside a locked block, or over a selection across it, leaves it as it is', async ({ page }) => {
    // Only the heading, from its block menu.
    await block(page, 'b_2').hover();
    await page.getByRole('button', { name: /Options for Heading 2/ }).click();
    await page.getByRole('menuitem', { name: 'Edit with agent…' }).click();
    await page.getByRole('textbox', { name: 'Request for the agent' }).fill('Rename it');
    await page.keyboard.press('Enter');
    await expect(block(page, 'b_2')).toHaveClass(/doc-block--locked/);
    await expect(block(page, 'b_1')).not.toHaveClass(/doc-block--locked/);

    // Backspace at the start of the next block: the first turns the item into a
    // paragraph, the second would join it into the locked heading.
    await leaf(page, 'b_3').click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Backspace');
    await expect(block(page, 'b_3')).toHaveClass(/doc-block--paragraph/);
    const before = (await ops(page)).length;
    await page.keyboard.press('Backspace');
    // A selection from the block above to the one below, across the locked one: typed over, deleted, cut, pasted.
    for (const key of ['Q', 'Delete', 'Enter', 'ControlOrMeta+x', 'ControlOrMeta+v']) {
      await drag(page, leaf(page, 'b_1'), 6, leaf(page, 'b_3'), 4);
      await page.keyboard.press(key);
    }
    await expect(leaf(page, 'b_1')).toHaveText('Alpha beta gamma delta');
    await expect(leaf(page, 'b_2')).toHaveText('Second heading');
    await expect(leaf(page, 'b_3')).toHaveText('Item one two three');
    expect((await ops(page)).slice(before)).toEqual([]);
  });

  test('the lock and the spinner go as the agent\'s write lands, and the block takes typing again', async ({ page }) => {
    await askAboutFirstTwo(page);
    await agentWrites(page, 'b_2', 'Tighter heading');
    await expect(block(page, 'b_2')).not.toHaveClass(/doc-block--locked/);
    await expect(block(page, 'b_1')).toHaveClass(/doc-block--locked/);
    await expect(page.getByRole('status', { name: 'The agent is editing this block' })).toHaveCount(1);
    await agentWrites(page, 'b_1', 'Alpha tight');
    await expect(page.getByRole('status', { name: 'The agent is editing this block' })).toHaveCount(0);

    await leaf(page, 'b_2').click();
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await expect(leaf(page, 'b_2')).toHaveText('Tighter heading!');
  });
});

test.describe('a chart\'s data', () => {
  const openData = async (page: Page, id: string) => {
    await page.goto('/?doc=charts');
    await block(page, id).hover();
    await block(page, id).getByRole('button', { name: 'Data' }).click();
  };
  const retype = async (page: Page, cell: Locator, text: string) => {
    await cell.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(text);
  };

  test('a number typed with a pause keeps its digits, and the chart draws it', async ({ page }) => {
    await openData(page, 'own');
    const own = block(page, 'own');
    const cell = own.getByRole('textbox', { name: 'Value, row 4' });
    await retype(page, cell, '1.0');
    await expect.poll(async () => (await ops(page)).length).toBe(1);
    await page.keyboard.type('5');
    await expect(cell).toHaveText('1.05');
    await own.getByRole('button', { name: 'Chart', exact: true }).click();
    expect((await ops(page)).at(-1)).toEqual([{ op: 'update', id: 'own', set: { x: ['Q1', 'Q2', 'Q3', 'Q4'], series: [{ name: 'Value', values: [12, 18, 15, 1.05] }] } }]);
    await expect(own.getByRole('img', { name: 'New chart' })).toBeVisible();
  });

  test('a chart drawn from a table edits that table; select-all stays in the cell', async ({ page }) => {
    await openData(page, 'linked');
    const cell = (id: string) => block(page, id).getByRole('textbox', { name: 'Revenue, row 2' });
    await retype(page, cell('linked'), '400');
    await page.keyboard.press('Enter');
    await expect(cell('tbl')).toHaveText('400');
    await expect(leaf(page, 'b_1')).toHaveText('Sales by month');
    await expect(block(page, 'linked').getByRole('textbox', { name: 'Owner, row 1' })).toHaveCount(0);
  });

  test('a chart keeps its numbers, to edit in Data, when its table is deleted', async ({ page }) => {
    await page.goto('/?doc=charts');
    const linked = block(page, 'linked');
    const drawn = () => linked.getByRole('img', { name: 'Revenue and cost' }).innerHTML();
    const before = await drawn();
    await block(page, 'tbl').hover();
    await page.getByRole('button', { name: /^Options for .*table/i }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await expect(block(page, 'tbl')).toHaveCount(0);
    expect(await ops(page)).toEqual([[{ op: 'delete', target: ['tbl'] }]]);
    expect(await drawn()).toBe(before);
    await linked.hover();
    await linked.getByRole('button', { name: 'Data' }).click();
    await retype(page, linked.getByRole('textbox', { name: 'Revenue, row 2' }), '400');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await ops(page)).length).toBe(2);
    expect((await ops(page)).at(-1)).toMatchObject([{ op: 'update', id: 'linked', set: { series: [{ name: 'Revenue' }, { name: 'Cost' }] } }]);
  });

  test('a narrow chart keeps its title readable and its tools inside', async ({ page }) => {
    for (const width of [400, 480, 560, 700]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/?doc=charts');
      const chart = block(page, 'linked').locator('figure');
      await chart.hover();
      const title = (await chart.locator('.doc-chart__title').boundingBox())!;
      const tools = (await chart.locator('.doc-chart__tools').boundingBox())!;
      const box = (await chart.boundingBox())!;
      expect(title.width).toBeGreaterThan(110);
      expect(tools.x).toBeGreaterThanOrEqual(box.x);
      expect(tools.x + tools.width).toBeLessThanOrEqual(box.x + box.width);
      await chart.getByRole('button', { name: 'Data' }).click();
      await expect(chart.getByRole('table')).toBeVisible();
    }
  });

  test('a cell of plain text gets no formatting, a doc table\'s cell does', async ({ page }) => {
    await openData(page, 'own');
    const bold = page.getByRole('button', { name: 'Bold' });
    const onTheWord = { position: { x: 20, y: 16 } };
    await block(page, 'tbl').getByRole('textbox', { name: 'Owner, row 1', exact: true }).dblclick(onTheWord);
    await expect(bold).toBeVisible();
    await block(page, 'own').getByRole('textbox', { name: 'Label, row 1', exact: true }).dblclick(onTheWord);
    expect(await page.evaluate(() => window.getSelection()!.toString())).toBe('Q1');
    await expect(bold).toHaveCount(0);
  });

  test('a column renamed through another one\'s name keeps its header', async ({ page }) => {
    await openData(page, 'linked');
    const header = block(page, 'linked').getByRole('textbox', { name: 'Column name' }).nth(1);
    await retype(page, header, 'Cost');
    await page.waitForTimeout(700);
    await page.keyboard.type(' 2');
    await page.keyboard.press('Enter');
    expect((await ops(page)).flat()).toEqual([{ op: 'update_column', table: 'tbl', col: 'c_r', name: 'Cost 2' }]);
  });
});

const picture = (page: Page, id: string) => block(page, id).getByRole('img', { name: 'Diagram' });
type Themes = { setDocTheme: (theme: Record<string, unknown> | null) => void };
const setDocTheme = (page: Page, theme: Record<string, unknown> | null) => page.evaluate(
  (t) => (window as unknown as Themes).setDocTheme(t), theme,
);

test.describe('a Mermaid diagram', () => {
  const open = async (page: Page, theme = 'light') => {
    await page.goto(`/?doc=diagrams&theme=${theme}`);
    await expect(picture(page, 'er')).toBeVisible();
  };
  const switchTo = async (page: Page, id: string, name: 'Diagram' | 'Code') => {
    await block(page, id).hover();
    await block(page, id).getByRole('button', { name, exact: true }).click();
  };

  test('shows as an image of its own size, never as markup', async ({ page }) => {
    await open(page);
    const size = await picture(page, 'flow').evaluate((el: HTMLImageElement) => ({ natural: el.naturalWidth, width: el.width, height: el.height }));
    expect(size.natural).toBeGreaterThan(200);
    expect(size.width).toBe(size.natural);
    expect(size.height).toBeGreaterThan(80);
    expect(await block(page, 'flow').locator('.doc-diagram svg').count()).toBe(0);
  });

  test('the switch shows on hover, and the code has its full height', async ({ page }) => {
    await open(page);
    const tools = block(page, 'flow').locator('.doc-code__switch');
    await expect(tools).toHaveCSS('opacity', '0');
    await expect(block(page, 'flow').locator('.doc-code__bar')).toBeHidden();
    await block(page, 'flow').hover();
    await expect(tools).toHaveCSS('opacity', '1');
    await expect(tools).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await switchTo(page, 'flow', 'Code');
    const code = block(page, 'flow').getByRole('textbox', { name: 'Code' });
    const box = await code.evaluate((el: HTMLTextAreaElement) => ({ shown: el.clientHeight, needed: el.scrollHeight }));
    expect(box.shown).toBeGreaterThan(90);
    expect(box.shown).toBeGreaterThanOrEqual(box.needed);
    await expect(block(page, 'flow').getByRole('button', { name: 'Code', exact: true })).toBeFocused();
  });

  test('the switch shows when a key brings the focus to it', async ({ page }) => {
    await open(page);
    await page.mouse.move(0, 0);
    const tools = block(page, 'flow').locator('.doc-code__switch');
    await expect(tools).toHaveCSS('opacity', '0');
    await block(page, 'flow').getByRole('button', { name: 'Diagram', exact: true }).focus();
    await expect(tools).toHaveCSS('opacity', '1');
  });

  test('a picture wider than the column is scaled, not cut or squeezed', async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 800 });
    await open(page);
    const size = await picture(page, 'flow').evaluate((el: HTMLImageElement) => ({
      shown: el.width / el.height, natural: el.naturalWidth / el.naturalHeight,
      width: el.width, full: el.naturalWidth, room: el.parentElement!.clientWidth,
    }));
    expect(size.full).toBeGreaterThan(size.room);
    expect(size.width).toBeLessThanOrEqual(size.room);
    expect(size.shown).toBeCloseTo(size.natural, 1);
  });

  test('in a narrow pane the switch leaves room for the language and the error', async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 800 });
    await open(page);
    const error = (await block(page, 'bad').getByRole('status').boundingBox())!;
    expect(error.width).toBeGreaterThan(150);
    await switchTo(page, 'flow', 'Code');
    const language = block(page, 'flow').getByRole('combobox', { name: 'Code language' });
    expect(await language.evaluate((el: HTMLInputElement) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  });

  test('an edit of the code changes the picture', async ({ page }) => {
    await open(page);
    const before = await picture(page, 'flow').getAttribute('src');
    await switchTo(page, 'flow', 'Code');
    await block(page, 'flow').getByRole('textbox', { name: 'Code' }).fill('flowchart LR\n  A[Replaced]');
    await switchTo(page, 'flow', 'Diagram');
    await expect(picture(page, 'flow')).not.toHaveAttribute('src', before!);
    expect(decodeURIComponent((await picture(page, 'flow').getAttribute('src'))!)).toContain('Replaced');
    expect((await ops(page)).at(-1)).toEqual([{ op: 'update', id: 'flow', set: { code: 'flowchart LR\n  A[Replaced]' } }]);
  });

  test('a mistake shows its place and the code, with the switch in sight', async ({ page }) => {
    await open(page);
    await expect(block(page, 'bad').getByRole('status')).toContainText('Parse error on line 2');
    await expect(block(page, 'bad').locator('pre')).toContainText('A[Start --> ((');
    await page.mouse.move(0, 0);
    await expect(block(page, 'bad').locator('.doc-code__switch')).toHaveCSS('opacity', '1');
  });

  test('settings inside a source reach no other host', async ({ page }) => {
    const outside: string[] = [];
    page.on('request', (r) => { if (r.url().includes('outside.test')) outside.push(r.url()); });
    await open(page);
    await expect(picture(page, 'init')).toBeVisible();
    expect(outside).toEqual([]);
  });

  test('inserted from the menu it draws at once', async ({ page }) => {
    await open(page);
    await leaf(page, 'b_2').click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/diagram');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('img', { name: 'Diagram' })).toHaveCount(4);
  });

  test('a dark diagram is drawn dark', async ({ page }) => {
    await open(page, 'dark');
    const row = await picture(page, 'er').evaluate(async (el: HTMLImageElement) => {
      const svg = new DOMParser().parseFromString(decodeURIComponent(el.src.slice(el.src.indexOf(',') + 1)), 'image/svg+xml');
      return [...svg.querySelectorAll('.row-rect-odd path, .row-rect-even path')].map((p) => p.getAttribute('fill')).filter((f) => f && f !== 'none');
    });
    expect(row.length).toBeGreaterThan(0);
    for (const fill of row) {
      const light = Number(/hsl\([^,]+,[^,]+,\s*([\d.]+)%/.exec(fill!)?.[1] ?? 0);
      expect(light).toBeLessThan(40);
    }
    await page.screenshot({ path: test.info().outputPath('dark.png'), fullPage: true });
  });

  test('a theme given to the doc redraws its diagrams in the theme\'s colours', async ({ page }) => {
    await open(page);
    const source = async () => decodeURIComponent((await picture(page, 'flow').getAttribute('src'))!);
    expect(await source()).not.toContain('rgb(30, 31, 34)');
    await setDocTheme(page, { name: 'Custom', font: 'inter', text: '#ffcc00', background: '#1e1f22', pageWidth: 760, tabs: 'left' });
    await expect.poll(source).toContain('rgb(30, 31, 34)'); // a box is filled with the page's background
    expect(await source()).toContain('rgb(255, 204, 0)');
    expect(await source()).not.toContain('color(srgb');
    await expect(picture(page, 'er')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('doc-theme.png'), fullPage: true });
    await setDocTheme(page, null);
    await expect.poll(source).not.toContain('rgb(30, 31, 34)');
  });

  test("a mind map's labels are in the middle of their shapes", async ({ page }) => {
    await page.goto('/?doc=mindmap');
    await expect(picture(page, 'mindmap')).toBeVisible();
    const offsets = await picture(page, 'mindmap').evaluate((el: HTMLImageElement) => {
      const holder = document.body.appendChild(document.createElement('div'));
      holder.innerHTML = decodeURIComponent(el.src.slice(el.src.indexOf(',') + 1));
      const middle = (part: Element) => { const box = part.getBoundingClientRect(); return box.x + box.width / 2; };
      return Object.fromEntries([...holder.querySelectorAll('.mindmap-node')].map((node) => {
        const label = node.querySelector('text')!;
        return [label.textContent!.trim(), Math.abs(middle(label) - middle(node.querySelector('.label-container, .node-bkg')!))];
      }));
    });
    expect(Object.keys(offsets).sort()).toEqual(['Hexagon', 'Plain', 'Product launch', 'Rounded', 'Square']);
    for (const [name, offset] of Object.entries(offsets)) expect(offset, name).toBeLessThan(2);
  });
});

test.describe('the colours of a Mermaid diagram', () => {
  // The names' tones: __fixtures__/docs-diagram/contract.json.
  const GREEN = { light: ['#e1f3e6', '#1c6236'], dark: ['#173826', '#9fdcb2'] };
  const svg = async (page: Page, id: string) => (
    decodeURIComponent((await picture(page, id).getAttribute('src'))!).toLowerCase());
  const open = async (page: Page, theme = 'light') => {
    await page.goto(`/?doc=colors&theme=${theme}`);
    // The doc's last diagram: once it shows, all have been drawn.
    await expect(picture(page, 'runaway')).toBeVisible();
  };

  for (const theme of ['light', 'dark'] as const) {
    test(`a colour name and a pie's slices show in ${theme}`, async ({ page }) => {
      await open(page, theme);
      for (const color of GREEN[theme]) expect(await svg(page, 'named')).toContain(color);
      const slices = [...(await svg(page, 'pie')).matchAll(/<path[^>]*?fill="([^"]+)"[^>]*?class="piecircle"/g)].map((m) => m[1]);
      expect(new Set(slices).size).toBe(3);
      await page.screenshot({ path: test.info().outputPath(`colors-${theme}.png`), fullPage: true });
    });
  }

  test('a colour name follows the doc\'s theme', async ({ page }) => {
    await open(page);
    await setDocTheme(page,
      { name: 'Custom', font: 'inter', text: '#e6e6e6', background: '#1e1f22', pageWidth: 760, tabs: 'left' });
    await expect.poll(() => svg(page, 'named')).toContain(GREEN.dark[0]);
  });

  test('colours in the source win', async ({ page }) => {
    await open(page);
    for (const color of ['#2f6bff', '#ff8a3d', '#20a67a']) expect(await svg(page, 'pie_own')).toContain(color);
    const own = await svg(page, 'own_class');
    expect(own).toContain('#2f6bff');
    expect(own).toContain('#ff8a3d');
    expect(own).not.toContain(GREEN.light[0]);
  });

  test('an address among the colours is never asked for, and a runaway source draws at once', async ({ page }) => {
    const outside: string[] = [];
    await page.route('https://outside.test/**', (route) => { outside.push(route.request().url()); return route.abort(); });
    await open(page);
    await expect(picture(page, 'address')).toBeVisible();
    expect(outside).toEqual([]);
    expect((await svg(page, 'runaway')).length).toBeLessThan(100_000);
  });
});

test.describe('a doc edited together', () => {
  type Edit = [ops: Record<string, unknown>[], steps?: Record<string, unknown>[]];
  const others = (page: Page, ...edit: Edit) => page.evaluate(([ops, steps]) => {
    (window as unknown as { othersEdit: (o: unknown[], s: unknown[]) => void }).othersEdit(ops, steps ?? []);
  }, edit as [unknown[], unknown[]?]);
  const typed = (id: string, edit: unknown[]) => ({ op: 'text', id, field: 'text', edit });

  test.beforeEach(async ({ page }) => {
    await page.goto('/?together');
    await expect(leaf(page, 'b_1')).toHaveText('Alpha beta gamma delta');
  });

  test('typing goes on in the same place while others write around it', async ({ page }) => {
    await leaf(page, 'b_1').click();
    await page.keyboard.press('Home');
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
    for (const [i, key] of [...'one two three'].entries()) {
      await page.keyboard.type(key);
      if (i % 3 === 0) await others(page, [typed('b_1', ['x'])]);
    }
    await expect(leaf(page, 'b_1')).toHaveText(/^x{5}Alpha one two threebeta gamma delta$/);
  });

  test('others\' edits leave the focus on a button', async ({ page }) => {
    await leaf(page, 'b_1').click();
    await page.evaluate(() => {
      const button = document.createElement('button');
      document.body.append(button);
      button.focus();
    });
    const focused = () => page.evaluate(() => document.activeElement?.tagName);
    const split = { id: 'b_new', type: 'paragraph' };
    await others(page, [typed('b_1', ['x'])]);
    await expect(leaf(page, 'b_1')).toHaveText(/^xAlpha/);
    expect(await focused()).toBe('BUTTON');
    await others(page, [{ op: 'split', id: 'b_1', at: 1, block: split }], [{ split: 'b_1', at: 1, block: split }]);
    await expect(leaf(page, 'b_new')).toHaveText(/^Alpha/);
    expect(await focused()).toBe('BUTTON');
  });

  test('a line begun with Shift+Enter stays while others write above it', async ({ page }) => {
    const shown = () => leaf(page, 'b_1').evaluate((el) => (el as HTMLElement).innerText);
    await leaf(page, 'b_1').click();
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+Enter');
    await others(page, [typed('b_1', ['x'])]);
    await page.keyboard.type('two');
    expect(await shown()).toMatch(/^xAlpha beta gamma delta\ntwo\n?$/);
    await page.keyboard.press('Home');
    await others(page, [typed('b_1', ['x'])]);
    await page.keyboard.type('and ');
    expect(await shown()).toMatch(/^xxAlpha beta gamma delta\nand two\n?$/);
  });

  test('bold turned off stays off when others write before the next letter', async ({ page }) => {
    await leaf(page, 'b_1').click();
    await page.keyboard.press('End');
    await page.keyboard.press('ControlOrMeta+b');
    await page.keyboard.type('bold');
    await others(page, [typed('b_1', ['x'])]);
    await page.keyboard.type('er');
    await page.keyboard.press('ControlOrMeta+b');
    await others(page, [typed('b_1', ['x'])]);
    await page.keyboard.type(' plain');
    expect(await leaf(page, 'b_1').evaluate((el) => [...el.querySelectorAll('b, strong')].map((b) => b.textContent))).toEqual(['bolder']);
    await expect(leaf(page, 'b_1')).toHaveText('xxAlpha beta gamma deltabolder plain');
  });

  test('a link goes on its words though others write while its address is typed', async ({ page }) => {
    await leaf(page, 'b_1').dblclick({ position: { x: 5, y: 10 } });
    await page.locator('.doc-float').getByRole('button', { name: /link/i }).click();
    await page.keyboard.type('example.com');
    await others(page, [typed('b_1', ['So '])]);
    await page.keyboard.press('Enter');
    await expect(leaf(page, 'b_1').getByRole('link')).toHaveText(/^Alpha ?$/);
    await expect(leaf(page, 'b_1')).toHaveText('So Alpha beta gamma delta');
  });

  test('a selection keeps its words while others write before them', async ({ page }) => {
    await leaf(page, 'b_1').dblclick({ position: { x: 5, y: 10 } });
    expect(await page.evaluate(() => window.getSelection()!.toString().trim())).toBe('Alpha');
    await others(page, [typed('b_1', ['So '])]);
    expect(await page.evaluate(() => window.getSelection()!.toString().trim())).toBe('Alpha');
    await others(page, [typed('b_3', ['Not here '])]);
    expect(await page.evaluate(() => window.getSelection()!.toString().trim())).toBe('Alpha');
  });

  test('the caret goes with its words into the block others split off, and typing follows', async ({ page }) => {
    await leaf(page, 'b_1').click();
    await page.keyboard.press('End');
    const split = { id: 'b_new', type: 'paragraph' };
    await others(page, [{ op: 'split', id: 'b_1', at: 11, block: split }], [{ split: 'b_1', at: 11, block: split }]);
    await page.keyboard.type('!');
    await expect(leaf(page, 'b_1')).toHaveText('Alpha beta');
    await expect(leaf(page, 'b_new')).toHaveText('gamma delta!');
    await others(page, [{ op: 'merge', from: 'b_new', to: 'b_1', at: 11, len: 12 }], [{ merge: 'b_new', to: 'b_1', at: 11, len: 12, tail: 0 }]);
    await page.keyboard.type('?');
    await expect(leaf(page, 'b_1')).toHaveText('Alpha beta gamma delta!?');
  });

  test('text an input method is composing is left alone until it is done', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'composing needs the DevTools protocol');
    await leaf(page, 'b_1').click();
    await page.keyboard.press('End');
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
    await others(page, [typed('b_1', ['So '])]);
    await expect(leaf(page, 'b_1')).toHaveText('Alpha beta gamma deltaに');
    await cdp.send('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 });
    await cdp.send('Input.insertText', { text: '日本' });
    await expect(leaf(page, 'b_1')).toHaveText('So Alpha beta gamma delta日本');
  });
});

test.describe('others\' carets', () => {
  const cursor = (block: string, anchor: number, head = anchor, field: string | null = 'text') => ({ rev: 1, block, field, anchor, head });
  const here = (page: Page, ...cursors: unknown[]) => page.evaluate((all) => {
    (window as unknown as { othersHere: (p: unknown[]) => void }).othersHere(
      all.map((c, i) => ({ id: `${i}`, userId: `u${i}`, name: `Person ${i}`, cursor: c, locked: [] })));
  }, cursors);
  /** Where the page has the letter at `at` of a field, and where the mark is, in px. */
  const places = (page: Page, id: string, at: number, mark = '.doc-cursors__caret') => page.evaluate(([block, offset, selector]) => {
    const el = document.querySelector(`[data-doc-leaf="text"][data-block="${block}"]`)!;
    const range = document.createRange();
    range.setStart(el.firstChild!, offset as number);
    const box = (r: DOMRect) => [Math.round(r.left), Math.round(r.top)];
    return { letter: box(range.getClientRects()[0] as DOMRect), mark: box(document.querySelector(selector as string)!.getBoundingClientRect()) };
  }, [id, at, mark]);
  const near = ({ letter, mark }: { letter: number[]; mark: number[] }) => {
    expect(Math.abs(letter[0] - mark[0])).toBeLessThanOrEqual(2);
    expect(Math.abs(letter[1] - mark[1])).toBeLessThanOrEqual(2);
  };
  const told = (page: Page) => page.evaluate(() => (window as unknown as { docCarets: Record<string, unknown>[] }).docCarets.at(-1));

  test.beforeEach(async ({ page }) => {
    await page.goto('/?together');
    await expect(leaf(page, 'b_1')).toHaveText('Alpha beta gamma delta');
  });

  test('stand in the words they are in while this page types before them', async ({ page }) => {
    await here(page, cursor('b_1', 11));
    near(await places(page, 'b_1', 11));
    await expect(page.locator('.doc-cursors__name')).toHaveText('Person 0');
    await leaf(page, 'b_1').click();
    await page.keyboard.press('Home');
    await page.keyboard.type('Oh, ');
    near(await places(page, 'b_1', 15));
    await expect(leaf(page, 'b_1')).toHaveText('Oh, Alpha beta gamma delta');
  });

  test('show the words selected, a frame around a table, and nothing for a block of another tab', async ({ page }) => {
    await here(page, cursor('b_1', 6, 10), cursor('t_1b', 0, 0, null), cursor('elsewhere', 1), null);
    await expect(page.locator('.doc-cursors__words')).toHaveCount(1);
    await expect(page.locator('.doc-cursors__caret')).toHaveCount(1);
    await expect(page.locator('.doc-cursors__frame')).toHaveCount(1);
    near(await places(page, 'b_1', 6, '.doc-cursors__words'));
  });

  test('take no clicks and are no part of the text', async ({ page }) => {
    await here(page, cursor('b_1', 3));
    const { mark } = await places(page, 'b_1', 3);
    await page.mouse.click(mark[0], mark[1] + 8);
    await page.keyboard.type('X');
    await expect(leaf(page, 'b_1')).toHaveText('AlpXha beta gamma delta');
  });

  test('are told where this page\'s caret is: a selection, one over blocks, a table, and not the chat', async ({ page }) => {
    await leaf(page, 'b_1').click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+ArrowRight');
    await expect.poll(() => told(page)).toMatchObject({ block: 'b_1', field: 'text', anchor: 0, head: 1 });
    await page.keyboard.press('Shift+ArrowDown');
    await expect.poll(() => told(page)).toMatchObject({ block: 'b_2', field: 'text', anchor: 0 });
    await page.locator('[data-block-id="t_1b"] td').first().click();
    await expect.poll(() => told(page)).toMatchObject({ block: 't_1b', field: null });
    await page.evaluate(() => {
      const chat = document.createElement('textarea');
      document.body.append(chat);
      chat.focus();
    });
    await page.waitForTimeout(150);
    expect(await told(page)).toMatchObject({ block: 't_1b' });
  });
});

test.describe('blocks others\' agents take', () => {
  const savedOps = (page: Page) => page.evaluate(() => JSON.stringify((window as unknown as { docOps: unknown[] }).docOps));
  const lock = (page: Page, ...ids: string[]) => page.evaluate((all) => {
    (window as unknown as { othersLock: (ids: string[]) => void }).othersLock(all);
  }, ids);

  test.beforeEach(async ({ page }) => {
    await page.goto('/?together');
    await expect(leaf(page, 'b_1')).toHaveText('Alpha beta gamma delta');
  });

  test('keep what was typed in them, and the keys after that go nowhere', async ({ page }) => {
    await leaf(page, 'b_1').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' typed');
    await lock(page, 'b_1');
    await page.keyboard.type('MORE');
    await page.waitForTimeout(700);
    await expect(leaf(page, 'b_1')).toHaveText('Alpha beta gamma delta typed');
    await expect(leaf(page, 'b_2')).toHaveText('Second heading');
    const saved = await savedOps(page);
    expect(saved).toContain('typed');
    expect(saved).not.toContain('MORE');
    await lock(page);
    await leaf(page, 'b_1').click();
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await expect(leaf(page, 'b_1')).toHaveText('Alpha beta gamma delta typed!');
  });

  test('save a table cell someone is typing in', async ({ page }) => {
    await page.locator('[data-block-id="t_1b"] td').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' and pears');
    await lock(page, 't_1b');
    await page.keyboard.type('MORE');
    await page.waitForTimeout(700);
    await expect(page.locator('[data-block-id="t_1b"]')).toContainText('and pears');
    const saved = await savedOps(page);
    expect(saved).toContain('and pears');
    expect(saved).not.toContain('MORE');
  });

  test('save a cell typed in through the chart drawn from a table that closes', async ({ page }) => {
    await page.goto('/?together&doc=charts');
    const chart = page.locator('[data-block-id="linked"]');
    await chart.hover();
    await chart.getByText('Data', { exact: true }).click();
    await chart.locator('td', { hasText: 'Jan' }).first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' typed');
    await lock(page, 'tbl');
    await page.keyboard.type('MORE');
    await page.waitForTimeout(700);
    const saved = await savedOps(page);
    expect(saved).toContain('Jan typed');
    expect(saved).not.toContain('MORE');
  });

  test('leave typing in the others alone', async ({ page }) => {
    await leaf(page, 'b_3').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' four');
    await lock(page, 'b_1', 't_1b');
    await page.keyboard.type(' five');
    await expect(leaf(page, 'b_3')).toHaveText('Item one two three four five');
  });
});
