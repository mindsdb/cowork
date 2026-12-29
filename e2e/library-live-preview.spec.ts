import { test, expect, type Locator, type Page } from '@playwright/test';
import type { PageSave } from '../src/renderer/cowork/factory/library/pages';
import { PREVIEW_FILE, PREVIEW_LINES, previewFile } from './library-reader/preview-page';

/* The Library page draws its Markdown live. Its marks hide away from
   the user's caret, and closed blocks draw as widgets that open to source
   when the user's caret goes in. happy-dom lays nothing out and runs no
   input method, so where a click puts the caret, where typed and composed
   text lands, what a copy holds and where a drop goes need a real browser.
   `?editor=preview` opens the page preview-page.ts holds, a CRLF file with a
   byte order mark, and editor-pages.ts puts the hooks these tests call on
   `window`. Every test compares the saved body with the file's own bytes
   and only the characters the test meant to add. Set LIVE_PREVIEW_SHOTS to
   a folder to capture the read-only page and live preview with the table drawn and open. */

const shots = process.env.LIVE_PREVIEW_SHOTS;

const editorBox = (page: Page) => page.getByRole('textbox', { name: 'Markdown', exact: true });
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
      /* A line below the fold scrolls in first, so the click reaches it. */
      node.parentElement!.scrollIntoView({ block: 'nearest' });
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

/* Give keyboard focus to the editor without moving its initial caret. */
async function edit(page: Page, query = '') {
  await page.goto(`/?editor=preview${query}`);
  await expect(editorBox(page)).toBeVisible();
  await expect(editorBox(page)).not.toBeFocused();
  await editorBox(page).focus();
  await expect(editorBox(page)).toBeFocused();
  await expect(blocks(page)).toHaveCount(5);
}

/* Several edits can span an idle save. Check the base of each write and
   compare the final saved file with the expected bytes. */
async function saveBody(page: Page): Promise<string> {
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(async () => (await posts(page)).length).toBeGreaterThan(0);
  await expect(page.locator('.library-page-title').getByText('Saved', { exact: true })).toBeVisible();
  const saves: PageSave[] = await posts(page);
  expect(saves.map(save => save.base_version)).toEqual(saves.map((_, index) => index + 1));
  return saves.at(-1)!.body_markdown;
}

test('live preview draws the blocks and hides the marks, and Cmd-S and switching views post nothing', async ({ page }) => {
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
  const markdown = page.getByRole('button', { name: 'View Markdown', exact: true });
  await markdown.click();
  await expect(blocks(page)).toHaveCount(0);
  await expect(editor).toContainText('| Attempt');
  expect(await editorText(page)).toBe(PREVIEW_FILE.slice(1));
  await markdown.click();
  await expect(blocks(page)).toHaveCount(5);
  await expect(editor).toContainText('Last line.');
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

  /* The upper half opens the start of the fence. The midpoint can land
     on either side as the diagram takes the place of its source. */
  const diagram = block(page, 'mermaid');
  await diagram.click({ position: { x: 8, y: 8 } });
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

/* The vertical arrow keys stop at a closed block's near edge and open it,
   as the horizontal ones do: ArrowDown from the blank line above the table
   lands at the table's start, and ArrowUp from the blank line below it
   lands at the end of its last row. */
test('ArrowDown from the line above a closed table and ArrowUp from the line below it move the caret into the table and open it', async ({ page }) => {
  await edit(page);
  await clickText(page, 'Timings', 'end');
  await page.keyboard.press('ArrowDown');
  /* Home drops the column the heading's end set for the arrow keys. */
  await page.keyboard.press('Home');
  expect(await caret(page)).toEqual({ line: TABLE, column: 0 });
  await page.keyboard.press('ArrowDown');
  expect(await caret(page)).toEqual({ line: TABLE + 1, column: 0 });
  await expect(block(page, 'table')).toHaveCount(0);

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
  expect(await caret(page)).toEqual({ line: TABLE_END + 1, column: PREVIEW_LINES[TABLE_END].length });
  await expect(block(page, 'table')).toHaveCount(0);
});

/* A press at `at`, one pointer move by `move` and a release there. A real
   mouse sends a move during many clicks, at times one of no distance. */
async function pressAndMove(page: Page, at: { x: number; y: number }, move: { x: number; y: number }) {
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + move.x, at.y + move.y);
  await page.mouse.up();
}

/* The marks and the block under the pointer open once the button comes up.
   Opened on the press, they would move the text, and the move would select
   what lay between, for the next key to replace. */
for (const move of [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 1 }]) {
  test(`a click whose pointer moves by ${move.x}, ${move.y} selects nothing on a heading, a bold word or a block, and typing changes no other text`, async ({ page }) => {
    await edit(page);
    const typeX = async (line: number, column: number) => {
      expect(await page.evaluate(() => window.getSelection()!.toString())).toBe('');
      await page.keyboard.type('X');
      const typed = [...PREVIEW_LINES, ''];
      typed[line] = typed[line].slice(0, column) + 'X' + typed[line].slice(column);
      expect(await editorLines(page)).toEqual(typed);
      await page.keyboard.press('Backspace');
      expect(await editorText(page)).toBe(PREVIEW_FILE.slice(1));
    };
    await pressAndMove(page, await textEdge(page, 'mings', 'start'), move);
    await typeX(lineIndex('## Timings'), '## Ti'.length);
    await pressAndMove(page, await textEdge(page, 'old', 'start'), move);
    await typeX(INLINE, 'Some **b'.length);
    /* Where each block is pressed, as a share of its height, and the line
       that then holds the caret: at its end for a press in the lower half,
       and at its start for one in the upper half. The diagram's buttons sit
       under it and keep their own clicks, so its press goes near its top. */
    const presses: { kind: string; share: number; line: number }[] = [
      { kind: 'properties', share: 0.7, line: 4 },
      { kind: 'table', share: 0.7, line: TABLE_END },
      { kind: 'mermaid', share: 0.2, line: MERMAID },
      { kind: 'image', share: 0.7, line: lineIndex('![CI trace](../images/small.png)') },
      { kind: 'needsWord', share: 0.7, line: NEEDS_WORD_END },
    ];
    for (const { kind, share, line } of presses) {
      await block(page, kind).scrollIntoViewIfNeeded();
      const area = (await block(page, kind).boundingBox())!;
      await pressAndMove(page, { x: area.x + 6, y: area.y + area.height * share }, move);
      await expect(block(page, kind)).toHaveCount(0);
      await typeX(line, share < 0.5 ? 0 : PREVIEW_LINES[line].length);
    }
  });
}

test('a click at the middle of a block whose pointer moves down a pixel or two opens the block and selects nothing', async ({ page }) => {
  await edit(page);
  for (const kind of ['table', 'mermaid', 'image', 'needsWord']) {
    await block(page, kind).scrollIntoViewIfNeeded();
    if (kind === 'mermaid') await expect(block(page, kind).getByRole('button', { name: 'Zoom diagram' })).toBeVisible();
    const area = (await block(page, kind).boundingBox())!;
    await pressAndMove(page, { x: area.x + 6, y: area.y + area.height / 2 - 1 }, { x: 0, y: 2 });
    await expect(block(page, kind)).toHaveCount(0);
    expect(await page.evaluate(() => window.getSelection()!.toString())).toBe('');
  }
});

test('a drag across the table selects from where it began to where it ended, and the table opens once the button comes up', async ({ page }) => {
  await edit(page);
  const from = await textEdge(page, 'Timings', 'end');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  const area = (await block(page, 'table').boundingBox())!;
  await page.mouse.move(area.x + 40, area.y + area.height * 0.9, { steps: 8 });
  await expect(block(page, 'table')).toBeVisible();
  await page.mouse.up();
  await expect(block(page, 'table')).toHaveCount(0);
  await page.keyboard.press('Backspace');
  const left = [...PREVIEW_LINES.slice(0, TABLE - 1), ...PREVIEW_LINES.slice(TABLE_END + 1), ''];
  expect(await editorLines(page)).toEqual(left);
});

test.describe('on a Mac', () => {
  /* CodeMirror reads its Mac keys from the platform's name. */
  test.beforeEach(({ page }) => page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' });
  }));

  test('Ctrl-N and Ctrl-P go into a drawn table and open it, and Ctrl-T keeps the caret in it', async ({ page }) => {
    await edit(page);
    await clickText(page, 'Timings', 'end');
    await page.keyboard.press('Control+n');
    await page.keyboard.press('Control+n');
    expect((await caret(page)).line).toBe(TABLE + 1);
    await expect(block(page, 'table')).toHaveCount(0);
    for (let row = TABLE; row <= TABLE_END; row += 1) await page.keyboard.press('Control+n');
    await expect(block(page, 'table')).toBeVisible();
    await page.keyboard.press('Control+p');
    expect((await caret(page)).line).toBe(TABLE_END + 1);
    await expect(block(page, 'table')).toHaveCount(0);

    await page.keyboard.press('Home');
    for (let press = 0; press < 3; press += 1) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Control+t');
    expect((await caret(page)).line).toBe(TABLE_END + 1);
    await expect(block(page, 'table')).toHaveCount(0);
  });
});

/* The window's record of what the page asked window.open for, which
   host.openExternal calls outside Electron. */
interface OpenRecord {
  openedUrls: string[];
}

test('a click on an inline link opens its URL without moving the caret or changing any text', async ({ page, context }) => {
  await edit(page);
  const address = page.url();
  const opened: Page[] = [];
  context.on('page', added => opened.push(added));
  await page.evaluate(() => {
    const record = window as unknown as Window & OpenRecord;
    record.openedUrls = [];
    window.open = (url?: string | URL) => {
      record.openedUrls.push(String(url));
      return null;
    };
  });
  const inline = lineWith(page, /^Some /);
  await expect(inline).toHaveText('Some bold text, italic words, inline code and a link.');

  const before = await caret(page);
  await inline.getByRole('link', { name: 'link', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as Window & OpenRecord).openedUrls))
    .toEqual(['https://example.test/docs']);
  expect(await caret(page)).toEqual(before);
  await expect(inline).toHaveText('Some bold text, italic words, inline code and a link.');
  expect(opened).toEqual([]);
  expect(page.url()).toBe(address);
  await expect(editorBox(page)).toBeFocused();
  expect(await editorText(page)).toBe(PREVIEW_FILE.slice(1));
  expect(await posts(page)).toEqual([]);
});

/* A block's widget keeps its first and last child's margins inside its
   root, so the height CodeMirror measures is the height it draws, and a
   click that finds no text, on the empty line between the table and the
   diagram, lands on that line and opens nothing. */
test('a click on the empty line under a drawn table puts the caret there and leaves the diagram under it closed', async ({ page }) => {
  await edit(page);
  const blank = editorBox(page).locator('.cm-lp-block[data-lp-kind="table"] + .cm-line');
  await blank.scrollIntoViewIfNeeded();
  const area = (await blank.boundingBox())!;
  await page.mouse.click(area.x + 4, area.y + area.height / 2);
  expect(await caret(page)).toEqual({ line: TABLE_END + 2, column: 0 });
  await expect(block(page, 'mermaid')).toBeVisible();
  /* A line of text further down lands on its own line, as it does now. */
  await clickText(page, 'Last line.', 'end');
  expect(await caret(page)).toEqual({ line: PREVIEW_LINES.length, column: 'Last line.'.length });
  /* A click in the upper half puts the caret at the fence's start. */
  await block(page, 'mermaid').click({ position: { x: 8, y: 8 } });
  expect(await caret(page)).toEqual({ line: MERMAID + 1, column: 0 });
});

test('opening a link scrolls to the table without taking focus, and a click below it lets you type there', async ({ page }) => {
  await page.goto(`/?editor=preview&frame=1280x480&line=${TABLE + 1}`);
  await expect(block(page, 'table')).toBeInViewport();
  await expect(editorBox(page)).not.toBeFocused();
  await editorBox(page).locator('.cm-lp-block[data-lp-kind="table"] + .cm-line').click();
  await expect(editorBox(page)).toBeFocused();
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

/* An image dropped on a drawn block goes in on a line of its own outside
   the block, past a blank line, so the table keeps every row. */
test('an image dropped on the table\'s widget goes in as a link line through the image paste, and the table keeps its lines', async ({ page }) => {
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

test.describe('the block menu', () => {
  const menu = (page: Page) => page.locator('.cm-block-menu');
  const rows = (page: Page) => page.getByRole('listbox', { name: 'Blocks' }).getByRole('option');
  const activeRow = (page: Page) => page.getByRole('option', { selected: true });
  const box = async (locator: Locator) => {
    const found = await locator.boundingBox();
    if (!found) throw new Error('Nothing is drawn there');
    return found;
  };
  const frame = (page: Page) => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

  /* Puts the caret on a new empty line, a blank line under the page's last
     text. In a short window the first click scrolls that text in, and the
     blocks that draw on the way can move it from under the click. */
  async function newLine(page: Page) {
    await expect(async () => {
      await clickText(page, 'Last line.', 'end');
      expect(await caret(page)).toEqual({ line: PREVIEW_LINES.length, column: 'Last line.'.length });
    }).toPass();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
  }

  test('"/" opens it under the line, a filter and Enter write a table in the file\'s line breaks, and the text goes in its first cell', async ({ page }) => {
    await edit(page);
    await newLine(page);
    await page.keyboard.type('/');
    await expect(rows(page)).toHaveCount(9);
    await frame(page);
    const line = await box(lineWith(page, /^\/Type to filter blocks$/));
    const popup = await box(menu(page));
    /* 6px from the line's text, whose box is a few pixels less than the line. */
    const gap = popup.y >= line.y + line.height ? popup.y - line.y - line.height : line.y - popup.y - popup.height;
    expect(gap).toBeGreaterThanOrEqual(2);
    expect(gap).toBeLessThanOrEqual(6);
    expect(Math.abs(popup.x - line.x)).toBeLessThanOrEqual(1);
    expect(popup.width).toBe(300);
    /* The caret stands after the "/", before the hint. */
    const cursor = await box(page.locator('.cm-cursor-primary'));
    const hint = await box(page.locator('.cm-block-menu-placeholder'));
    expect(cursor.x).toBeLessThanOrEqual(hint.x + 1);
    await page.keyboard.type('ta');
    await expect(rows(page)).toHaveCount(2);
    await expect(page.locator('.cm-block-menu-placeholder')).toBeHidden();
    await rows(page).filter({ hasText: 'Table' }).hover();
    await expect(activeRow(page)).toContainText('Table');
    await page.keyboard.press('Enter');
    await expect(menu(page)).toHaveCount(0);
    await page.keyboard.type('Try');
    expect(await saveBody(page)).toBe(previewFile([...PREVIEW_LINES, '', '| Try |  |', '| --- | --- |']));
  });

  test('keys pressed with no wait after "/" reach the menu, and a click on a row keeps the focus in the text', async ({ page }) => {
    await edit(page);
    await newLine(page);
    await page.keyboard.type('/');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.keyboard.type('One');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/');
    await rows(page).filter({ hasText: 'Quote' }).click();
    await expect(editorBox(page)).toBeFocused();
    await page.keyboard.type('Two');
    expect((await editorLines(page)).slice(PREVIEW_LINES.length - 1)).toEqual(['Last line.', '', '- One', '', '> Two', '']);
  });

  test('a short window keeps the menu inside it, over the outline, with the active row in view', async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 440 });
    await edit(page);
    // Let the diagram above the caret finish resizing before the menu
    // starts watching for its line to scroll out of view.
    await expect(block(page, 'mermaid').getByRole('button', { name: 'Zoom diagram' })).toBeVisible({ timeout: 15_000 });
    await newLine(page);
    await page.keyboard.type('/');
    await expect(rows(page)).toHaveCount(9);
    await page.keyboard.press('ArrowUp');
    await expect(activeRow(page)).toContainText('Image');
    await frame(page);
    const popup = await box(menu(page));
    expect(popup.y).toBeGreaterThanOrEqual(0);
    expect(popup.y + popup.height).toBeLessThanOrEqual(440);
    const list = await box(page.getByRole('listbox', { name: 'Blocks' }));
    const row = await box(activeRow(page));
    expect(row.y).toBeGreaterThanOrEqual(list.y - 0.5);
    expect(row.y + row.height).toBeLessThanOrEqual(list.y + list.height + 0.5);
    /* Nothing of the page draws over the menu's corners or its middle. */
    const covered = await page.evaluate(({ x, y, width, height }) => [
      [x + 14, y + 14], [x + width - 14, y + 14], [x + 14, y + height - 14], [x + width - 14, y + height - 14], [x + width / 2, y + height / 2],
    ].filter(([left, top]) => !document.elementFromPoint(left, top)?.closest('.cm-block-menu')), popup);
    expect(covered).toEqual([]);
    /* The filtered menu is only as tall as its rows, still beside its line. */
    await page.keyboard.type('quo');
    await expect(rows(page)).toHaveCount(1);
    await frame(page);
    const short = await box(menu(page));
    const line = await box(lineWith(page, /^\/quo/));
    expect(short.height).toBeLessThan(160);
    expect(Math.min(Math.abs(short.y - line.y - line.height), Math.abs(line.y - short.y - short.height))).toBeLessThanOrEqual(7);
  });

  test('a menu shortened above its line stays beside it through a filter and a scroll, with the active row in view', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 700 });
    await edit(page);
    const scroller = page.locator('.cm-live-preview .cm-scroller');
    /* Scrolls the menu's line to `top` px from the window's top. */
    const lineTo = async (line: Locator, top: number) => {
      const from = (await box(line)).y;
      await scroller.evaluate((element, by) => { element.scrollTop += by; }, from - top);
      await frame(page);
      await frame(page);
      expect(Math.abs((await box(line)).y - top)).toBeLessThanOrEqual(2);
    };
    const blank = editorBox(page).locator('.cm-lp-block[data-lp-kind="mermaid"] + .cm-line');
    await blank.scrollIntoViewIfNeeded();
    /* The diagram replaces a taller source block. Measure the line below
       it only after CodeMirror has the rendered height. */
    await expect(block(page, 'mermaid').getByRole('button', { name: 'Zoom diagram' })).toBeVisible({ timeout: 15_000 });
    await frame(page);
    const area = await box(blank);
    await page.mouse.click(area.x + 4, area.y + area.height / 2);
    await lineTo(blank, 400);
    await page.keyboard.type('/');
    await expect(rows(page)).toHaveCount(9);
    await frame(page);
    const line = lineWith(page, /^\//);
    const gap = async () => {
      const at = await box(line);
      const popup = await box(menu(page));
      return at.y - popup.y - popup.height;
    };
    const full = (await box(menu(page))).height;
    expect(await gap()).toBeLessThanOrEqual(7);

    await page.keyboard.press('ArrowUp');
    await expect(activeRow(page)).toContainText('Image');
    await lineTo(line, 330);
    expect((await box(menu(page))).height).toBeLessThan(full);
    const list = await box(page.getByRole('listbox', { name: 'Blocks' }));
    const row = await box(activeRow(page));
    expect(row.y + row.height).toBeLessThanOrEqual(list.y + list.height + 0.5);

    await page.keyboard.type('quo');
    await expect(rows(page)).toHaveCount(1);
    await lineTo(line, 470);
    expect(await gap()).toBeGreaterThanOrEqual(0);
    expect(await gap()).toBeLessThanOrEqual(7);
  });

  test('scrolling its line out of view closes it, and Enter is a plain line break again', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 440 });
    await edit(page);
    await newLine(page);
    await page.keyboard.type('/');
    await expect(rows(page)).toHaveCount(9);
    await page.locator('.cm-live-preview .cm-scroller').evaluate(scroller => { scroller.scrollTop -= 10; });
    await frame(page);
    await expect(rows(page)).toHaveCount(9);
    await page.locator('.cm-live-preview .cm-scroller').evaluate(scroller => { scroller.scrollTop = 0; });
    await expect(menu(page)).toHaveCount(0);
    await page.keyboard.press('Enter');
    expect((await editorLines(page)).slice(PREVIEW_LINES.length - 1)).toEqual(['Last line.', '', '/', '', '']);
  });

  test('an input method composes the filter, and the menu follows it', async ({ page }) => {
    await edit(page);
    const cdp = await page.context().newCDPSession(page);
    await newLine(page);
    await page.keyboard.type('/');
    await cdp.send('Input.imeSetComposition', { text: 'q', selectionStart: 1, selectionEnd: 1 });
    await cdp.send('Input.imeSetComposition', { text: 'quo', selectionStart: 3, selectionEnd: 3 });
    await expect(rows(page)).toHaveCount(1);
    await expect(lineWith(page, /^\/quo/)).toBeVisible();
    await cdp.send('Input.insertText', { text: 'quo' });
    await expect(rows(page)).toHaveText(/Quote/);
    await page.keyboard.press('Enter');
    await page.keyboard.type('Three');
    expect((await editorLines(page)).slice(PREVIEW_LINES.length - 1)).toEqual(['Last line.', '', '> Three', '']);
  });
});

test('captures the read-only page and live preview with the table drawn and open', async ({ page }) => {
  test.skip(!shots, 'Set LIVE_PREVIEW_SHOTS to a folder to keep the captures');
  await page.setViewportSize({ width: 1280, height: 1100 });
  /* The main column alone, with nothing focused: the right panel's reads
     have no answer in this fixture. */
  const capture = async (name: string) => {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.locator('.library-page__col').screenshot({ path: `${shots}/${name}.png` });
  };
  await page.goto('/?editor=preview&readonly');
  const reader = page.locator('.library-reader');
  await expect(reader.getByRole('img', { name: 'CI trace', exact: true })).toBeVisible();
  await expect(reader.getByRole('button', { name: 'Zoom diagram' })).toBeVisible({ timeout: 15_000 });
  await page.evaluate(() => document.fonts.ready);
  await capture('read');

  await page.goto('/?editor=preview');
  await expect(editorBox(page)).toBeVisible();
  await expect(editorBox(page)).not.toBeFocused();
  await expect(block(page, 'image').getByRole('img', { name: 'CI trace', exact: true })).toBeVisible();
  await expect(block(page, 'mermaid').getByRole('button', { name: 'Zoom diagram' })).toBeVisible();
  await capture('edit-preview');

  await block(page, 'table').click({ position: { x: 8, y: 8 } });
  await expect(block(page, 'table')).toHaveCount(0);
  await expect(lineWith(page, /^\| Attempt/)).toBeVisible();
  await page.locator('.library-page__col').screenshot({ path: `${shots}/edit-table-source.png` });
});
