import { test, expect, type Locator, type Page } from '@playwright/test';

/* The selection toolbar, the notes' marks and the note box over the Library
   page's editor. happy-dom lays nothing out and draws no highlight, so where
   they sit, what a real mouse and keyboard do to them, and which words a
   mark covers need a real browser. `?editor=` names the page and `tray=1`
   answers the notes' routes as the sidecar does. */

const editorBox = (page: Page) => page.getByRole('textbox', { name: 'Markdown', exact: true });
const toolbar = (page: Page) => page.getByRole('toolbar', { name: 'Selection' });
const noteBox = (page: Page) => page.getByRole('dialog', { name: 'Note on the selection' });
const line = (page: Page, text: string) => editorBox(page).locator('.cm-line', { hasText: text });
const posts = (page: Page) => page.evaluate(() => window.posts.length);
const comments = (page: Page) => page.getByRole('group', { name: 'Comments and notes' });

async function edit(page: Page, name: string) {
  await page.goto(`/?editor=${name}&tray=1`);
  await expect(page.locator('.library-reader')).toBeVisible();
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(editorBox(page)).toBeFocused();
}

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (!found) throw new Error('The element has no layout box');
  return found;
}

/* The words the notes' marks cover, as the Custom Highlight API draws them. */
const marked = (page: Page) => page.evaluate(() =>
  [...CSS.highlights.get('library-tray') ?? []].map(range => (range as Range).toString()));

/* The words the browser shows as selected. */
const selected = (page: Page) => page.evaluate(() => String(getSelection()));

/* Where `words` sit on the screen, in the one text node that holds them. */
async function wordsBox(within: Locator, words: string) {
  return within.evaluate((element, text) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent!.indexOf(text);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + text.length);
      const { left, right, top, bottom } = range.getBoundingClientRect();
      return { left, right, top, bottom, middle: (top + bottom) / 2 };
    }
    throw new Error(`No text node holds ${text}`);
  }, words);
}

/* Drags over `words` as a hand does, and stops before the button is up. */
async function dragOver(page: Page, within: Locator, words: string) {
  const at = await wordsBox(within, words);
  await page.mouse.move(at.left + 1, at.middle);
  await page.mouse.down();
  await page.mouse.move((at.left + at.right) / 2, at.middle, { steps: 4 });
  await page.mouse.move(at.right, at.middle, { steps: 4 });
}

test('a drag shows the toolbar once the button is up, just under the words', async ({ page }) => {
  await edit(page, 'login');
  await dragOver(page, line(page, 'Part b is done'), 'session store');
  await expect.poll(() => selected(page)).toBe('session store');
  await expect(toolbar(page)).toHaveCount(0);
  await page.mouse.up();
  await expect(toolbar(page)).toBeVisible();
  const words = await wordsBox(line(page, 'Part b is done'), 'session store');
  const at = await box(toolbar(page));
  expect(at.y - words.bottom).toBeGreaterThan(0);
  expect(at.y - words.bottom).toBeLessThan(12);
});

test('the toolbar shows at a selection while another app’s window is in front', async ({ page }) => {
  await edit(page, 'login');
  await page.evaluate(() => { document.hasFocus = () => false; });
  await dragOver(page, line(page, 'Part b is done'), 'session store');
  await page.mouse.up();
  await expect(toolbar(page)).toBeVisible();
});

test('a triple-click keeps the toolbar at the paragraph it selects, and Highlight marks that paragraph alone', async ({ page }) => {
  await edit(page, 'login');
  const paragraph = line(page, 'Part b is done');
  await paragraph.click({ clickCount: 3 });
  await expect(toolbar(page)).toBeVisible();
  const text = await box(paragraph);
  expect((await box(toolbar(page))).y - (text.y + text.height)).toBeLessThan(12);
  await toolbar(page).getByRole('button', { name: /^Highlight/ }).click();
  const words = 'Part b is done. The header still arrives empty when the session store is down, so part a stays open.';
  await expect.poll(() => marked(page)).toEqual([words]);
  await expect(comments(page).getByText('1 note on this page')).toBeVisible();
  await expect(toolbar(page)).toHaveCount(0);
  expect(await posts(page)).toBe(0);
});

test('letters typed right after the Note keys land in the note, never over the selected words', async ({ page }) => {
  await edit(page, 'login');
  const before = await page.evaluate(() => window.editorText());
  await line(page, 'Keep both parts').click({ clickCount: 3 });
  await expect(toolbar(page)).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Shift+n');
  await page.keyboard.type('Why 50?');
  await expect(noteBox(page).getByRole('textbox', { name: 'Note' })).toHaveValue('Why 50?');
  expect(await page.evaluate(() => window.editorText())).toBe(before);
  await page.keyboard.press('Escape');
  await expect(noteBox(page)).toHaveCount(0);
  await expect(editorBox(page)).toBeFocused();
});

test('a note on words just typed saves the page first, and its mark covers those words', async ({ page }) => {
  await edit(page, 'login');
  await line(page, 'Keep both parts').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Then ship it.');
  await dragOver(page, line(page, 'Keep both parts'), 'ship it');
  await page.mouse.up();
  await page.keyboard.press('ControlOrMeta+Shift+n');
  await page.keyboard.type('When?');
  expect(await posts(page)).toBe(0);
  await noteBox(page).getByRole('button', { name: 'Add note' }).click();
  await expect(noteBox(page)).toHaveCount(0);
  expect(await posts(page)).toBe(1);
  await expect.poll(() => marked(page)).toEqual(['ship it']);
});

test('a mark follows its words as lines are typed above it, and draws again after they scroll away and back', async ({ page }) => {
  await edit(page, 'crlf');
  const words = 'the light turned amber';
  /* Line 40 is past the first screen, so it is scrolled to first. */
  const scroller = page.locator('.cm-scroller');
  await scroller.hover();
  await expect(async () => {
    await page.mouse.wheel(0, 200);
    await expect(line(page, words)).toBeInViewport({ timeout: 200 });
  }).toPass();
  await dragOver(page, line(page, words), words);
  await page.mouse.up();
  await expect(toolbar(page)).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Shift+h');
  await expect.poll(() => marked(page)).toEqual([words]);
  await page.keyboard.press('ControlOrMeta+End');
  await expect(line(page, 'Line 200')).toBeInViewport();
  await expect.poll(() => marked(page)).toEqual([]);
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.type('Read this first. ');
  await scroller.hover();
  await expect(async () => {
    await page.mouse.wheel(0, 200);
    await expect(line(page, words)).toBeInViewport({ timeout: 200 });
  }).toPass();
  await expect.poll(() => marked(page)).toEqual([words]);
  /* The note's number sits at the end of its words. */
  const number = await box(page.locator('.library-tray-mark-number'));
  const end = await wordsBox(line(page, words), words);
  expect(Math.abs(number.x - end.right)).toBeLessThan(12);
  expect(Math.abs(number.y - end.top)).toBeLessThan(16);
});

test('a note on a table’s words made in Read marks the same words on the drawn table in Edit', async ({ page }) => {
  await page.goto('/?editor=blocks&tray=1');
  const cell = page.locator('.library-reader td', { hasText: 'timeout' });
  const at = await wordsBox(cell, 'timeout');
  await page.mouse.dblclick((at.left + at.right) / 2, at.middle);
  await expect(toolbar(page)).toBeVisible();
  await toolbar(page).getByRole('button', { name: /^Highlight/ }).click();
  await expect.poll(() => marked(page)).toEqual(['timeout']);
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(editorBox(page)).toBeFocused();
  await expect(editorBox(page).locator('.cm-lp-block td', { hasText: 'timeout' })).toBeVisible();
  await expect.poll(() => marked(page)).toEqual(['timeout']);
});

test('the toolbar over the last visible line sits above it, and stays inside a narrow page', async ({ page }) => {
  await page.setViewportSize({ width: 560, height: 700 });
  await edit(page, 'crlf');
  const scroller = await box(page.locator('.cm-scroller'));
  await page.mouse.dblclick(scroller.x + 120, scroller.y + scroller.height - 24);
  await expect(toolbar(page)).toBeVisible();
  const at = await box(toolbar(page));
  expect(at.y).toBeGreaterThanOrEqual(scroller.y);
  expect(at.y + at.height).toBeLessThanOrEqual(scroller.y + scroller.height);
  expect(at.x).toBeGreaterThanOrEqual(scroller.x);
  expect(at.x + at.width).toBeLessThanOrEqual(scroller.x + scroller.width);
});

test('the Text menu gives the selected line a style and hands focus back to the text', async ({ page }) => {
  await edit(page, 'login');
  await line(page, 'Keep both parts').click({ clickCount: 3 });
  await toolbar(page).getByRole('button', { name: 'Text style: Text' }).click();
  await expect(page.getByRole('menuitemradio')).toHaveText(['Text', 'Heading', 'Numbered list', 'Checklist', 'Quote']);
  await page.getByRole('menuitemradio', { name: 'Checklist' }).click();
  await expect(editorBox(page)).toBeFocused();
  expect(await page.evaluate(() => window.editorText())).toContain('\n- [ ] Keep both parts, and run');
  await expect(toolbar(page).getByRole('button', { name: 'Text style: Checklist' })).toBeVisible();
});
