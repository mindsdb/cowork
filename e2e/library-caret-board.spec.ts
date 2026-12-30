import { writeFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { WHERE_IT_STANDS } from './library-reader/caret-board-page';

/* Captures board WI-Edit-A1-Caret's findings page in the app's Dark
   look with the Normal style, with the caret at the end of the "Where it
   stands" paragraph: the editor's text column as build.png and the whole
   main column as build-full.png, both at device scale 2, and the styles a
   design comparison reads as build-styles.json. The open More menu is
   captured separately in build-menu.png. It then shows the
   page read-only and captures the reader's column as read.png, with the
   "Needs your word" box's styles as read-styles.json, since the box's rules
   are the reader's too. Set A1_SHOTS to a folder to run it. */

const shots = process.env.A1_SHOTS;
const WIDTH = Number(process.env.A1_WIDTH ?? 1280);

test.use({ deviceScaleFactor: 2 });

const editorBox = (page: Page) => page.getByRole('textbox', { name: 'Markdown', exact: true });

/* A point just right of the "Where it stands" paragraph's last word. */
async function paragraphEnd(page: Page) {
  return page.evaluate(() => {
    const content = document.querySelector('.cm-content[aria-label="Markdown"]')!;
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    let last: Text | null = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.textContent!.includes('how long the job waits in all')) last = node as Text;
    }
    if (!last) throw new Error('No "Where it stands" paragraph');
    const at = last.textContent!.indexOf('in all');
    const range = document.createRange();
    range.setStart(last, at);
    range.setEnd(last, at + 'in all'.length);
    const rect = range.getBoundingClientRect();
    /* Past the line's last character, so the click lands at the line's end. */
    return { x: rect.right + 24, y: rect.top + rect.height / 2 };
  });
}

/* The computed styles the pair compares, read from the editor's DOM. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const pick = (el: Element | null, pseudo?: string, props: string[] = []) => {
      if (!el) return null;
      const cs = getComputedStyle(el, pseudo);
      return Object.fromEntries(props.map(p => [p, cs.getPropertyValue(p)]));
    };
    const TEXT = ['font-family', 'font-size', 'line-height', 'color', 'font-weight'];
    const BOX = ['margin-top', 'margin-bottom', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
      'border-top-width', 'border-top-style', 'border-top-color', 'border-radius', 'background-color'];
    const content = document.querySelector('.cm-content[aria-label="Markdown"]')!;
    const lines = Array.from(content.querySelectorAll(':scope > .cm-line, :scope > .cm-lp-block'));
    const line = (start: string) => lines.find(l => (l.textContent ?? '').startsWith(start)) ?? null;
    const rect = (el: Element | null) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top * 10) / 10, bottom: Math.round(r.bottom * 10) / 10, left: Math.round(r.left * 10) / 10, width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10 };
    };
    const order = ['You asked', 'What I found', 'The fixture', 'Where it stands', 'It is confirmed', 'What I recommend',
      'Answer the three', 'Needs your word', 'Should each', 'How I checked', 'I listed', 'I fetched'];
    const blocks = order.map(start => ({ start, el: line(start) ?? lines.find(l => l.textContent?.includes(start)) ?? null }));
    /* The gap between two blocks' text, as the board's flex gap and margins
       leave it: a line's top and bottom padding are part of the gap, as a
       block widget's heading margin is. */
    const textBox = (el: Element) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const heading = el.classList.contains('cm-lp-block') ? el.querySelector('h2') : null;
      const top = heading ? heading.getBoundingClientRect().top : r.top + parseFloat(cs.paddingTop);
      return { top, bottom: r.bottom - parseFloat(cs.paddingBottom) };
    };
    const gaps = blocks.slice(1).map((b, i) => {
      const prev = blocks[i].el, cur = b.el;
      return { between: `${blocks[i].start} → ${b.start}`, gap: prev && cur ? Math.round((textBox(cur).top - textBox(prev).bottom) * 10) / 10 : null };
    });
    const section = content.querySelector('[data-needs-word-section]');
    const nywItems = Array.from(content.querySelectorAll('li[data-needs-word]'));
    const bullet = content.querySelector('.cm-lp-bullet');
    const bulletLine = bullet?.closest('.cm-line') ?? null;
    const bulletLines = Array.from(content.querySelectorAll('.cm-line')).filter(l => l.querySelector('.cm-lp-bullet'));
    /* The left edge of each row a line wraps to, from its text's client rects. */
    const rowLefts = (el: Element) => {
      const r = document.createRange();
      r.selectNodeContents(el);
      const rows = new Map<number, number>();
      for (const rect of Array.from(r.getClientRects())) {
        if (rect.width === 0) continue;
        const top = Math.round(rect.top);
        rows.set(top, Math.min(rows.get(top) ?? Infinity, Math.round(rect.left * 10) / 10));
      }
      return [...rows.values()];
    };
    const cursor = document.querySelector('.cm-cursor-primary, .cm-cursor');
    const scroller = document.querySelector('.cm-live-preview .cm-scroller');
    const bulletText = bulletLine ? (() => {
      const walker = document.createTreeWalker(bulletLine, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.parentElement?.closest('.cm-lp-bullet')) continue;
        const t = n.textContent ?? '';
        const at = t.search(/\S/);
        if (at < 0) continue;
        const r = document.createRange(); r.setStart(n, at); r.setEnd(n, at + 1);
        return r.getBoundingClientRect().left;
      }
      return null;
    })() : null;
    return {
      editor: pick(document.querySelector('.cm-live-preview'), undefined, ['background-color', 'color', 'font-size']),
      scroller: pick(scroller, undefined, TEXT),
      content: { ...pick(content, undefined, [...TEXT, 'padding-top', 'padding-left', 'padding-right', 'caret-color']), rect: rect(content) },
      column: rect(document.querySelector('.library-reader-column') ?? content.closest('.cm-editor')),
      lineRect: rect(line('You asked')),
      paragraph: { ...pick(line('You asked'), undefined, [...TEXT, 'padding-left', 'padding-right']), rect: rect(line('You asked')) },
      h2: { ...pick(line('What I found'), undefined, [...TEXT, 'margin-top', 'margin-bottom', 'padding-top', 'padding-bottom']), rect: rect(line('What I found')) },
      gaps,
      layout: {
        main: rect(document.querySelector('.library-page__col')),
        outline: rect(document.querySelector('.library-contents')),
        reader: rect(document.querySelector('.library-reader')),
      },
      nywHeading: { ...pick(section?.closest('.cm-lp-block')?.querySelector('h2') ?? null, undefined, [...TEXT, 'margin-top', 'margin-bottom']), rect: rect(section?.closest('.cm-lp-block')?.querySelector('h2') ?? null) },
      nywLis: { textLeft: nywItems[0] ? rect(nywItems[0])!.left : null, gapRows: nywItems.slice(1).map((li, i) => Math.round((li.getBoundingClientRect().top - nywItems[i].getBoundingClientRect().bottom) * 10) / 10) },
      nyw: { ...pick(section, undefined, BOX), rect: rect(section), block: rect(section?.closest('.cm-lp-block') ?? null) },
      nywList: pick(section?.querySelector('ul') ?? null, undefined, ['padding-left', 'margin-top', 'margin-bottom', 'display', 'gap', 'row-gap', 'list-style-type']),
      nywItem: { ...pick(nywItems[0] ?? null, undefined, [...TEXT, 'margin-top', 'margin-bottom', 'padding-left']), rect: rect(nywItems[0] ?? null), rects: nywItems.map(rect) },
      nywDotAnswered: pick(nywItems.find(li => li.getAttribute('data-needs-word') !== 'open') ?? null, '::before', ['width', 'height', 'top', 'left', 'margin-top', 'background-color', 'border-radius']),
      nywDotOpen: pick(nywItems.find(li => li.getAttribute('data-needs-word') === 'open') ?? null, '::before', ['width', 'height', 'top', 'left', 'margin-top', 'background-color', 'border-radius']),
      nywStrong: pick(section?.querySelector('strong, b') ?? null, undefined, ['font-weight', 'color']),
      nywNote: { ...pick(section?.querySelector('[data-needs-word-note]') ?? null, undefined, [...TEXT, 'margin-top']), rect: rect(section?.querySelector('[data-needs-word-note]') ?? null) },
      bulletLine: { ...pick(bulletLine, undefined, [...TEXT, 'padding-left', 'text-indent']), rect: rect(bulletLine), textLeft: bulletText },
      bulletMarker: { ...pick(bullet, undefined, ['color', 'font-size', 'margin-left', 'margin-right', 'width', 'display']), rect: rect(bullet) },
      bulletRows: bulletLines.map(l => ({ rect: rect(l), rowLefts: rowLefts(l) })),
      bulletGaps: bulletLines.slice(1).map((l, i) => Math.round((textBox(l).top - textBox(bulletLines[i]).bottom) * 10) / 10),
      code: pick(content.querySelector('.cm-lp-inline-code'), undefined, ['font-family', 'font-size', 'color', 'background-color', 'border-radius', 'padding-top', 'padding-left', 'padding-right', 'border-top-width']),
      cursor: { ...pick(cursor, undefined, ['border-left-width', 'border-left-color', 'margin-left', 'height', 'clip-path']), rect: rect(cursor) },
    };
  });
}

test('captures board WI-Edit-A1-Caret\'s page with a caret, Dark and Normal', async ({ page }) => {
  test.skip(!shots, 'Set A1_SHOTS to a folder to keep the captures');
  await page.setViewportSize({ width: WIDTH, height: 1100 });
  await page.goto('/?editor=caret-board&theme=dark');
  await expect(editorBox(page)).toBeVisible();
  await expect(editorBox(page)).not.toBeFocused();
  await page.evaluate(() => document.fonts.ready);
  await expect(editorBox(page).locator('[data-needs-word-section]')).toBeVisible();
  const { x, y } = await paragraphEnd(page);
  await page.mouse.click(x, y);
  const caret = await page.evaluate(() => window.editorCaret());
  const lineNo = 1 + (await page.evaluate(() => window.editorText())).split('\n').findIndex(l => l.startsWith('It is confirmed'));
  expect(caret).toEqual({ line: lineNo, column: WHERE_IT_STANDS.length });
  /* The pointer leaves the text, so no hover state shows, and the caret's blink is caught while it shows. */
  await page.mouse.move(1, 1);
  await page.addStyleTag({ content: '.cm-cursorLayer { animation: none !important; visibility: visible !important; }' });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const styles = await measure(page);
  writeFileSync(`${shots}/build-styles.json`, JSON.stringify({ width: WIDTH, caret, ...styles }, null, 2));
  await page.locator('.cm-live-preview .cm-content').screenshot({ path: `${shots}/build.png` });
  await page.locator('.library-page__col').screenshot({ path: `${shots}/build-full.png` });

  await page.locator('.library-page-title').getByRole('button', { name: 'More actions' }).click();
  const menu = page.getByRole('menu');
  await expect(menu.getByText('View Markdown', { exact: true })).toBeVisible();
  await expect(menu.getByText('Mark unread', { exact: true })).toBeVisible();
  await page.mouse.move(1, 1);
  await page.screenshot({ path: `${shots}/build-menu.png` });

  await page.goto('/?editor=caret-board&theme=dark&readonly');
  const column = page.locator('.library-reader .library-reader-column');
  await expect(column.locator('[data-needs-word-section]')).toBeVisible();
  await page.mouse.move(1, 1);
  const read = await column.evaluate(col => {
    const box = col.querySelector('[data-needs-word-section]')!;
    const items = Array.from(box.querySelectorAll('li[data-needs-word]'));
    const note = box.querySelector('[data-needs-word-note]')!;
    const rect = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top * 10) / 10, left: Math.round(r.left * 10) / 10, width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10 };
    };
    const cs = getComputedStyle(box);
    const dot = getComputedStyle(items[0], '::before');
    const noteCs = getComputedStyle(note);
    return {
      column: rect(col),
      box: { rect: rect(box), border: cs.borderTopColor, background: cs.backgroundColor, padding: cs.padding, radius: cs.borderRadius },
      list: { paddingLeft: getComputedStyle(box.querySelector('ul')!).paddingLeft, marginBottom: getComputedStyle(box.querySelector('ul')!).marginBottom },
      items: items.map(rect),
      dot: { width: dot.width, height: dot.height, top: dot.top, left: dot.left, color: dot.backgroundColor },
      note: { rect: rect(note), color: noteCs.color, fontSize: noteCs.fontSize, lineHeight: noteCs.lineHeight, marginTop: noteCs.marginTop },
    };
  });
  writeFileSync(`${shots}/read-styles.json`, JSON.stringify(read, null, 2));
  await column.screenshot({ path: `${shots}/read.png` });
});

/* Captures board WI-Edit-A3-Blocks' state on the same page: "/" typed on a
   new empty line under the "What I recommend" paragraph, in the page's Dark
   and light looks, with the menu's styles as menu-styles.json. */
for (const theme of ['dark', 'light'] as const) {
  test(`captures board WI-Edit-A3-Blocks' block menu, ${theme} and Normal`, async ({ page }) => {
    test.skip(!shots, 'Set A1_SHOTS to a folder to keep the captures');
    /* Tall enough for the whole menu to open under its line, as the board draws it. */
    await page.setViewportSize({ width: WIDTH, height: 1300 });
    await page.goto(`/?editor=caret-board&theme=${theme}`);
    await expect(editorBox(page)).toBeVisible();
    await expect(editorBox(page)).not.toBeFocused();
    await page.evaluate(() => document.fonts.ready);
    const paragraph = editorBox(page).locator('.cm-line').filter({ hasText: 'match your answers.' });
    await paragraph.click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/');
    const menu = page.locator('.cm-block-menu');
    await expect(menu.getByRole('option')).toHaveCount(9);
    await page.mouse.move(1, 1);
    await page.addStyleTag({ content: '.cm-cursorLayer { animation: none !important; visibility: visible !important; }' });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const styles = await menu.evaluate((popup) => {
      const read = (selector: string | null, props: readonly string[]) => {
        const element = selector ? popup.querySelector(selector) : popup;
        if (!element) throw new Error(`The menu has no ${selector}`);
        const computed = getComputedStyle(element);
        const { width, height } = element.getBoundingClientRect();
        return { width, height, ...Object.fromEntries(props.map(prop => [prop, computed.getPropertyValue(prop)])) };
      };
      const box = ['background-color', 'border-top-width', 'border-top-color', 'border-top-left-radius', 'box-shadow', 'padding'];
      const text = ['color', 'font-size', 'font-weight', 'font-family', 'padding'];
      return {
        menu: read(null, box), title: read('.cm-block-menu-title', text), active: read('[aria-selected="true"]', [...box, ...text, 'gap']),
        row: read('[aria-selected="false"]', [...box, ...text, 'gap']), activeIcon: read('[aria-selected="true"] svg', ['color']),
        icon: read('[aria-selected="false"] svg', ['color']), hint: read('kbd', text), footer: read('.cm-block-menu-footer', [...text, 'border-top-color', 'margin-top']),
      };
    });
    writeFileSync(`${shots}/menu-styles-${theme}.json`, JSON.stringify(styles, null, 2));
    await page.locator('.library-page__col').screenshot({ path: `${shots}/menu-full-${theme}.png` });
    await page.screenshot({ path: `${shots}/menu-window-${theme}.png` });
  });
}
