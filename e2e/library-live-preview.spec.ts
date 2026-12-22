import { test, expect, type Page } from '@playwright/test';
import type { PageSave } from '../src/renderer/cowork/factory/library/pages';
import { PREVIEW_FILE, PREVIEW_LINES, previewFile } from './library-reader/preview-page';

/* The Library page's Edit view draws its Markdown live: marks hide away from
   the user's caret, and closed blocks draw as widgets that open to source
   when the user's caret goes in. happy-dom lays nothing out and runs no
   input method, so where a click puts the caret, where typed and composed
   text lands, what a copy holds and where a drop goes need a real browser.
   `?editor=preview` opens the page preview-page.ts holds, a CRLF file with a
   byte order mark, and editor-pages.ts puts the hooks these tests call on
   `window`. Every test compares the saved body with the file's own bytes
   and only the characters the test meant to add. Set LIVE_PREVIEW_SHOTS to
   a folder to keep captures of Read, Edit and Edit with the table open. */

const shots = process.env.LIVE_PREVIEW_SHOTS;

const editorBox = (page: Page) => page.getByRole('textbox', { name: 'Markdown', exact: true });
const option = (page: Page, name: 'Read' | 'Edit') =>
  page.getByRole('group', { name: 'View' }).getByRole('button', { name, exact: true });
const blocks = (page: Page) => editorBox(page).locator('.cm-lp-block');
const block = (page: Page, kind: string) => editorBox(page).locator(`.cm-lp-block[data-lp-kind="${kind}"]`);
const editorText = (page: Page) => page.evaluate(() => window.editorText());
const editorLines = async (page: Page) => (await editorText(page)).split('\r\n');
const caret = (page: Page) => page.evaluate(() => window.editorCaret());
const posts = (page: Page) => page.evaluate(() => window.posts);
const lineWith = (page: Page, start: RegExp) => editorBox(page).locator('.cm-line').filter({ hasText: start });

/* One insertion: at `column` of the line whose index is `line`. */
interface Insertion {
  line: number;
  column: number;
  text: string;
}

/* The page's file with each insertion made, as a save should post it. */
function fileWith(...insertions: Insertion[]): string {
  const lines = [...PREVIEW_LINES];
  const ordered = [...insertions].sort((a, b) => b.line - a.line || b.column - a.column);
  for (const { line, column, text } of ordered) lines[line] = lines[line].slice(0, column) + text + lines[line].slice(column);
  return previewFile(lines);
}

const lineIndex = (text: string) => {
  const index = PREVIEW_LINES.indexOf(text);
  if (index < 0) throw new Error(`No line ${text}`);
  return index;
};
const HEADING = lineIndex('# Live preview');
const INLINE = lineIndex('Some **bold** text, *italic* words, `inline code` and a [link](https://example.test/docs).');
const BULLET = lineIndex('- First bullet');
const TABLE = lineIndex('| Attempt | Wait  | Result  |');
const TABLE_END = lineIndex('| 2       |  2 s  | timeout |');
const MERMAID = lineIndex('```mermaid');
const NEEDS_WORD = lineIndex('## Needs your word');
const NEEDS_WORD_END = lineIndex('Each of these waits on you in the Inbox, and your answer is written back here.');

/* Where on screen a piece of text the editor shows sits: the middle of its
   first or last character's outer edge, so a click there puts the caret
   before or after it. The text must sit in one text node outside widgets,
   and `occurrence` counts from 0. */
async function textEdge(page: Page, text: string, edge: 'start' | 'end', occurrence = 0) {
  return page.evaluate(({ text, edge, occurrence }) => {
    const content = document.querySelector('.cm-content[aria-label="Markdown"]')!;
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT, {
      acceptNode: node => (node.parentElement?.closest('.cm-lp-widget, .cm-widgetBuffer') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    let seen = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent!.indexOf(text);
      if (at < 0) continue;
      if (seen++ < occurrence) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + text.length);
      const rect = range.getBoundingClientRect();
      return { x: edge === 'start' ? rect.left + 1 : rect.right - 1, y: rect.top + rect.height / 2 };
    }
    throw new Error(`The editor shows no ${text}`);
  }, { text, edge, occurrence });
}

async function clickText(page: Page, text: string, edge: 'start' | 'end', occurrence = 0) {
  const { x, y } = await textEdge(page, text, edge, occurrence);
  await page.mouse.click(x, y);
}

/* Opens the page and switches it to Edit, where the editor takes focus. */
async function edit(page: Page, query = '') {
  await page.goto(`/?editor=preview${query}`);
  await expect(page.locator('.library-reader')).toBeVisible();
  await option(page, 'Edit').click();
  await expect(editorBox(page)).toBeFocused();
  await expect(blocks(page)).toHaveCount(5);
}

/* Saves with Cmd-S and answers the one body the page posted. */
async function saveBody(page: Page): Promise<string> {
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(async () => (await posts(page)).length).toBe(1);
  await expect(page.getByText('Saved, version 2', { exact: true })).toBeVisible();
  const [save]: PageSave[] = await posts(page);
  return save.body_markdown;
}

test('Edit draws the blocks and hides the marks, and Cmd-S and Read right after opening post nothing', async ({ page }) => {
  await edit(page);
  const editor = editorBox(page);
  expect(await blocks(page).evaluateAll(found => found.map(element => (element as HTMLElement).dataset.lpKind)))
    .toEqual(['properties', 'table', 'mermaid', 'image', 'needsWord']);
  await expect(block(page, 'image').getByRole('img', { name: 'CI trace', exact: true })).toBeVisible();
  await expect(block(page, 'table').locator('table')).toBeVisible();
  /* A heading's `#`, emphasis stars, code ticks and a link's brackets and
     address hide; math keeps every character. */
  await expect(lineWith(page, /^Live preview$/)).toHaveClass(/\bcm-lp-h1\b/);
  await expect(lineWith(page, /^Some /)).toHaveText('Some bold text, italic words, inline code and a link.');
  await expect(lineWith(page, /^The cost/)).toHaveText('The cost is $$a_1 * b_2$$ per retry.');
  await expect(editor.locator('.cm-lp-bullet')).toHaveCount(2);
  await expect(editor.locator('input.cm-lp-task')).toHaveCount(2);
  expect(await editor.locator('input.cm-lp-task').evaluateAll(boxes => boxes.map(box => (box as HTMLInputElement).checked)))
    .toEqual([false, true]);
  for (const mark of ['# ', '**', '`', '](', '| Attempt', '```', '[q1]', 'title:']) await expect(editor).not.toContainText(mark);
  /* The caret code put at the top moved out of the front matter, past it. */
  expect(await caret(page)).toEqual({ line: 6, column: 0 });
  expect(await editorText(page)).toBe(PREVIEW_FILE.slice(1));

  await page.keyboard.press('ControlOrMeta+s');
  await option(page, 'Read').click();
  await expect(page.locator('.library-reader')).toContainText('Last line.');
  expect(await posts(page)).toEqual([]);
});

test('typing lands where the caret shows: after a heading, after bold text, after a bullet, in a table ArrowRight opened and in a clicked block', async ({ page }) => {
  await edit(page);

  /* The end of the heading's text: the `#` shows while the caret is on its line. */
  await clickText(page, 'Live preview', 'end');
  await expect(lineWith(page, /Live preview/)).toHaveText('# Live preview');
  await page.keyboard.type('x');
  expect((await editorLines(page))[HEADING]).toBe('# Live previewx');
  await page.keyboard.press('Backspace');
  expect((await editorLines(page))[HEADING]).toBe('# Live preview');

  /* Just after the bold word's last letter: inside its closing stars. */
  await clickText(page, 'bold', 'end');
  expect(await caret(page)).toEqual({ line: INLINE + 1, column: 'Some **bold'.length });
  await expect(lineWith(page, /^Some /)).toContainText('**bold**');
  await page.keyboard.type('Z');

  /* Just after the bullet: the item's text starts there. */
  await clickText(page, 'First bullet', 'start');
  expect(await caret(page)).toEqual({ line: BULLET + 1, column: 2 });
  await page.keyboard.type('Q');

  /* From the blank line above the table, ArrowRight goes into the table's
     first line, which opens it as source. */
  await clickText(page, 'Timings', 'end');
  await page.keyboard.press('ArrowDown');
  expect(await caret(page)).toEqual({ line: TABLE, column: 0 });
  await expect(block(page, 'table')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  expect(await caret(page)).toEqual({ line: TABLE + 1, column: 0 });
  await expect(block(page, 'table')).toHaveCount(0);
  await expect(lineWith(page, /^\| Attempt/)).toHaveText(PREVIEW_LINES[TABLE]);
  await page.keyboard.type('T');

  /* A click on the diagram opens its fence, with the caret at its start. */
  const diagram = block(page, 'mermaid');
  const area = await diagram.boundingBox();
  await diagram.click({ position: { x: 8, y: area!.height / 2 } });
  await expect(diagram).toHaveCount(0);
  await expect(lineWith(page, /^```mermaid$/)).toBeVisible();
  expect(await caret(page)).toEqual({ line: MERMAID + 1, column: 0 });
  await page.keyboard.type('M');

  expect(await saveBody(page)).toBe(fileWith(
    { line: INLINE, column: 'Some **bold'.length, text: 'Z' },
    { line: BULLET, column: 2, text: 'Q' },
    { line: TABLE, column: 0, text: 'T' },
    { line: MERMAID, column: 0, text: 'M' },
  ));
});

/* Known defect: ArrowDown and ArrowUp step over a closed block's widget to
   the line past it, so the vertical arrow keys never open a block. From
   the blank line above the table, ArrowDown lands on the blank line below
   it (line 25), and ArrowUp from there lands back on line 20; the Mermaid
   and image blocks behave the same. Remove test.fail() once the arrow keys
   open the block. */
test('ArrowDown from the line above a closed table and ArrowUp from the line below it move the caret into the table and open it', async ({ page }) => {
  test.fail();
  await edit(page);
  await clickText(page, 'Timings', 'end');
  await page.keyboard.press('ArrowDown');
  /* Home drops the column the heading's end set for the arrow keys. */
  await page.keyboard.press('Home');
  expect(await caret(page)).toEqual({ line: TABLE, column: 0 });
  await page.keyboard.press('ArrowDown');
  expect.soft(await caret(page)).toEqual({ line: TABLE + 1, column: 0 });
  await expect.soft(block(page, 'table')).toHaveCount(0);

  /* The empty line under the table, by keys alone: ArrowRight from the
     line above opens the table, and ArrowDown walks its rows and out. */
  await page.keyboard.press('ControlOrMeta+Home');
  await clickText(page, 'Timings', 'end');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  for (let row = TABLE; row <= TABLE_END; row += 1) await page.keyboard.press('ArrowDown');
  expect(await caret(page)).toEqual({ line: TABLE_END + 2, column: 0 });
  await expect(block(page, 'table')).toBeVisible();
  await page.keyboard.press('ArrowUp');
  expect.soft(await caret(page)).toEqual({ line: TABLE_END + 1, column: 0 });
  await expect.soft(block(page, 'table')).toHaveCount(0);
});

/* Known defect: the table's widget draws the reader's table inside a
   `div.my-4`, whose 16 px top and bottom margins collapse through the
   widget's root. CodeMirror measures the root at 123.5 px, without them, so
   its height map puts every line under the table 32 px above where it
   draws. A click on a line of text still lands on it, but a click that
   finds no text goes by the height map and lands further down: a click on
   the empty line between the table and the diagram (line 25) puts the
   caret at line 26, the fence's start, and opens the diagram. A click on the
   diagram's widget fails the same way: the editor's own mousedown maps it
   32 px off, into the fence's lines, which opens the block and unmounts the
   widget before its click handler runs, so the caret lands at line 29,
   column 3, the closing fence's end, and not at the fence's start. Remove
   test.fail() once a click under a drawn table lands where it hits. */
test('a click on the empty line under a drawn table puts the caret there and leaves the diagram under it closed', async ({ page }) => {
  test.fail();
  await edit(page);
  const blank = editorBox(page).locator('.cm-lp-block[data-lp-kind="table"] + .cm-line');
  await blank.scrollIntoViewIfNeeded();
  const area = (await blank.boundingBox())!;
  await page.mouse.click(area.x + 4, area.y + area.height / 2);
  expect.soft(await caret(page)).toEqual({ line: TABLE_END + 2, column: 0 });
  await expect.soft(block(page, 'mermaid')).toBeVisible();
  /* A line of text further down lands on its own line, as it does now. */
  await clickText(page, 'Last line.', 'end');
  expect.soft(await caret(page)).toEqual({ line: PREVIEW_LINES.length, column: 'Last line.'.length });
  /* A click on the diagram puts the caret at its fence's start. */
  const diagram = block(page, 'mermaid');
  await diagram.click({ position: { x: 8, y: (await diagram.boundingBox())!.height / 2 } });
  expect.soft(await caret(page)).toEqual({ line: MERMAID + 1, column: 0 });
});

test('Edit opened with the table at the reader\'s top puts the caret after the table, and typing lands there', async ({ page }) => {
  await page.goto('/?editor=preview&frame=1280x480');
  const reader = page.locator('.library-reader');
  await expect(reader.locator('table')).toBeVisible();
  /* Scrolls the reader so the table's block starts at its top edge. */
  const top = await reader.evaluate((element, line) => {
    const table = element.querySelector<HTMLElement>(`[data-reader-body] [data-line="${line}"]`);
    if (!table) throw new Error('The reader has no block at the table\'s line');
    element.scrollTop += table.getBoundingClientRect().top - element.getBoundingClientRect().top;
    return Number(table.dataset.line);
  }, TABLE + 1);
  expect(top).toBe(TABLE + 1);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await option(page, 'Edit').click();
  await expect(editorBox(page)).toBeFocused();
  /* The line after the table's last line, with the table still drawn. */
  expect(await caret(page)).toEqual({ line: TABLE_END + 2, column: 0 });
  await expect(blocks(page)).toHaveCount(5);
  await page.keyboard.type('A');
  expect(await saveBody(page)).toBe(fileWith({ line: TABLE_END + 1, column: 0, text: 'A' }));
});

test('the outline\'s Needs your word puts the caret after the section\'s box, and typing lands there', async ({ page }) => {
  await edit(page);
  await page.getByRole('navigation', { name: 'On this page' }).getByRole('button', { name: 'Needs your word', exact: true }).click();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(editorBox(page)).toBeFocused();
  expect(await caret(page)).toEqual({ line: NEEDS_WORD_END + 2, column: 0 });
  await expect(block(page, 'needsWord')).toBeVisible();
  await page.keyboard.type('B');
  const lines = await editorLines(page);
  expect(lines.slice(NEEDS_WORD, NEEDS_WORD_END + 1)).toEqual(PREVIEW_LINES.slice(NEEDS_WORD, NEEDS_WORD_END + 1));
  expect(await saveBody(page)).toBe(fileWith({ line: NEEDS_WORD_END + 1, column: 0, text: 'B' }));
});

test('an input method composes beside hidden bold marks and inside a bold word, and the text keeps every mark', async ({ page }) => {
  await edit(page);
  const cdp = await page.context().newCDPSession(page);
  const inline = lineWith(page, /^Some /);

  /* Before "text", one space after the bold word's hidden closing stars. */
  await clickText(page, 'text,', 'start');
  expect(await caret(page)).toEqual({ line: INLINE + 1, column: 'Some **bold** '.length });
  await expect(inline).toHaveText('Some bold text, italic words, inline code and a link.');
  await cdp.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.imeSetComposition', { text: 'にほん', selectionStart: 3, selectionEnd: 3 });
  await cdp.send('Input.insertText', { text: '日本' });
  await expect(inline).toHaveText('Some bold 日本text, italic words, inline code and a link.');
  expect((await editorLines(page))[INLINE]).toBe('Some **bold** 日本text, *italic* words, `inline code` and a [link](https://example.test/docs).');

  /* Between "bo" and "ld", where the caret shows the bold word's stars. */
  await clickText(page, 'bo', 'end');
  expect(await caret(page)).toEqual({ line: INLINE + 1, column: 'Some **bo'.length });
  await cdp.send('Input.imeSetComposition', { text: 'u', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.imeSetComposition', { text: 'ü', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.insertText', { text: 'ü' });
  await expect(inline).toContainText('**boüld**');

  expect(await saveBody(page)).toBe(fileWith(
    { line: INLINE, column: 'Some **bo'.length, text: 'ü' },
    { line: INLINE, column: 'Some **bold** '.length, text: '日本' },
  ));
});

test.describe('copy', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  test('a selection across hidden marks copies the Markdown with its marks and CRLF breaks', async ({ page }) => {
    await edit(page);
    const inline = lineWith(page, /^Some /);
    const area = await inline.boundingBox();
    /* The end of the line, then up to the heading's start. */
    await inline.click({ position: { x: area!.width - 4, y: area!.height / 2 } });
    await page.keyboard.press('Shift+ArrowUp');
    await page.keyboard.press('Shift+ArrowUp');
    await page.keyboard.press('Shift+Home');
    await page.keyboard.press('ControlOrMeta+c');
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toBe(PREVIEW_LINES.slice(HEADING, INLINE + 1).join('\r\n'));
    expect(await editorText(page)).toBe(PREVIEW_FILE.slice(1));
  });
});

/* Known defect: the drop lands at the table's end, and the image paste
   writes the link there with no line break, so it joins the table's last
   row: `| 2       |  2 s  | timeout |![ci-failure](../images/<name>.png)`.
   Remove test.fail() once a drop on a block writes its link on a line of
   its own outside the block. */
test('an image dropped on the table\'s widget goes in as a link line through the image paste, and the table keeps its lines', async ({ page }) => {
  test.fail();
  await edit(page);
  const table = block(page, 'table');
  await table.evaluate(async element => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 48;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#f87171';
    context.fillRect(0, 0, 64, 48);
    const blob = await new Promise<Blob>(resolve => canvas.toBlob(made => resolve(made!), 'image/png'));
    const data = new DataTransfer();
    data.items.add(new File([blob], 'ci-failure.png', { type: 'image/png' }));
    const { left, top, width, height } = element.getBoundingClientRect();
    const at = { clientX: left + width / 2, clientY: top + height / 2, bubbles: true, cancelable: true, dataTransfer: data };
    element.dispatchEvent(new DragEvent('dragover', at));
    element.dispatchEvent(new DragEvent('drop', at));
  });
  await expect.poll(() => page.evaluate(() => window.imagePosts.length)).toBe(1);
  await expect.poll(async () => (await editorText(page)).includes('](../images/')).toBe(true);
  const lines = await editorLines(page);
  const linkLine = lines.findIndex(line => line.includes('](../images/'));
  expect(lines[linkLine]).toMatch(/^!\[ci-failure\]\(\.\.\/images\/[0-9a-f]{32}\.png\)$/);
  /* The table's lines stay whole, together and between blank lines, and
     nothing else changed but the link's line and any blank line beside it. */
  const rows = PREVIEW_LINES.slice(TABLE, TABLE_END + 1);
  const at = lines.findIndex(line => line === rows[0]);
  expect(lines.slice(at, at + rows.length)).toEqual(rows);
  expect([lines[at - 1], lines[at + rows.length]]).toEqual(['', '']);
  const collapsed = (text: readonly string[]) => text.filter((line, index) => line !== '' || text[index - 1] !== '');
  expect(collapsed(lines.filter((_, index) => index !== linkLine))).toEqual(collapsed([...PREVIEW_LINES, '']));
});

test('ArrowRight and ArrowLeft cross a bold word one character a press, and its stars show while the caret is in it', async ({ page }) => {
  await edit(page);
  const inline = lineWith(page, /^Some /);
  await clickText(page, 'Some', 'start');
  expect(await caret(page)).toEqual({ line: INLINE + 1, column: 0 });
  const span = { from: 'Some '.length, to: 'Some **bold**'.length };
  const walk = async (key: 'ArrowRight' | 'ArrowLeft', presses: number) => {
    const steps: { column: number; stars: boolean }[] = [];
    for (let press = 0; press < presses; press += 1) {
      await page.keyboard.press(key);
      const { column } = await caret(page);
      steps.push({ column, stars: (await inline.textContent())!.includes('**bold**') });
    }
    return steps;
  };
  const expected = (columns: number[]) => columns.map(column => ({ column, stars: column >= span.from && column <= span.to }));
  const right = Array.from({ length: span.to + 2 }, (_, index) => index + 1);
  expect(await walk('ArrowRight', right.length)).toEqual(expected(right));
  const left = [...right].reverse().slice(1).concat(0);
  expect(await walk('ArrowLeft', left.length)).toEqual(expected(left));
  expect(await editorText(page)).toBe(PREVIEW_FILE.slice(1));
});

test('captures Read, Edit and Edit with the table open for review', async ({ page }) => {
  test.skip(!shots, 'Set LIVE_PREVIEW_SHOTS to a folder to keep the captures');
  await page.setViewportSize({ width: 1280, height: 1100 });
  /* The main column alone, with nothing focused: the right panel's reads
     have no answer in this fixture. */
  const capture = async (name: string) => {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.locator('.library-page__col').screenshot({ path: `${shots}/${name}.png` });
  };
  await page.goto('/?editor=preview');
  const reader = page.locator('.library-reader');
  await expect(reader.getByRole('img', { name: 'CI trace', exact: true })).toBeVisible();
  await expect(reader.getByRole('button', { name: 'Zoom diagram' })).toBeVisible({ timeout: 15_000 });
  await page.evaluate(() => document.fonts.ready);
  await capture('read');

  await option(page, 'Edit').click();
  await expect(editorBox(page)).toBeFocused();
  await expect(block(page, 'image').getByRole('img', { name: 'CI trace', exact: true })).toBeVisible();
  await expect(block(page, 'mermaid').getByRole('button', { name: 'Zoom diagram' })).toBeVisible();
  await capture('edit-preview');

  await block(page, 'table').click({ position: { x: 8, y: 8 } });
  await expect(block(page, 'table')).toHaveCount(0);
  await expect(lineWith(page, /^\| Attempt/)).toBeVisible();
  await page.locator('.library-page__col').screenshot({ path: `${shots}/edit-table-source.png` });
});
