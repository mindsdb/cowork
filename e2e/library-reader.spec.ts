import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { TRAY_ATTENTION_REASONS, TRAY_REASONS, type TrayReason } from '../src/shared/factory-contract';
import type { LibraryThread, ThreadChange } from '../src/renderer/cowork/factory/library/threadModel';
import { SUPPORTED_LOCALES } from '../src/shared/i18n/locales';
import { buttonRow } from './helpers/button-row';

/* happy-dom has no layout, so whether the reader keeps its place when a new
   version adds blocks above it, and whether the page's end still scrolls
   into view under a load error, need a real browser. */

test('a new version keeps the block the reader was at in place and names who saved it', async ({ page }) => {
  await page.goto('/?scenario=saved');
  await expect(page.locator('body[data-ready="1"]')).toBeAttached();
  const { before, after } = await page.evaluate(() => (window as unknown as { placement: { before: number; after: number } }).placement);
  expect(Math.abs(after - before), `Finding 9 moved from ${before}px to ${after}px`).toBeLessThanOrEqual(1);
  await expect(page.getByRole('status').filter({ hasText: 'Plan saved version 4' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Finding 9', exact: true })).toBeInViewport();
});

test('an open heading keeps its place, and the block under it copies its new line after a save', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  const outline = page.getByRole('navigation', { name: 'On this page' });
  const entry = outline.getByRole('button', { name: 'Finding 9', exact: true });
  const heading = page.getByRole('heading', { name: 'Finding 9', exact: true });
  await entry.click();
  await expect(entry).toHaveAttribute('aria-current', 'location');
  const oldLine = Number(await heading.getAttribute('data-line'));
  const offset = () => heading.evaluate(el => el.getBoundingClientRect().top - el.closest('.library-reader')!.getBoundingClientRect().top);
  const before = await offset();

  await page.evaluate(() => (window as unknown as { saveVersion(): void }).saveVersion());
  await expect(page.getByRole('status').filter({ hasText: 'saved version 4' })).toBeVisible();
  await expect(entry).toHaveAttribute('aria-current', 'location');
  await expect.poll(async () => Math.abs(await offset() - before)).toBeLessThanOrEqual(1);
  const newLine = Number(await heading.getAttribute('data-line'));
  expect(newLine).toBeGreaterThan(oldLine);
  /* A heading offers only its Copy address chip; the block under it carries the line label. */
  await expect(page.getByRole('button', { name: `Copy address to line ${newLine}`, exact: true })).toHaveCount(0);
  await page.locator(`.library-reader p[data-line="${newLine + 2}"]`).hover();
  await page.getByRole('button', { name: `Copy address to line ${newLine + 2}`, exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toMatch(new RegExp(`\\(library:page-findings#L${newLine + 2}\\)$`));
  await heading.hover();
  await page.getByRole('button', { name: `Copy address to Finding 9, line ${newLine}`, exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('[Finding 9](library:page-findings#doc-finding-9)');
});

test('the page\'s end scrolls into view while a load error shows above the reader', async ({ page }) => {
  await page.goto('/?scenario=failed');
  await expect(page.locator('body[data-ready="1"]')).toBeAttached();
  await expect(page.getByRole('tabpanel', { name: 'Page' }).getByRole('alert')).toContainText('Couldn’t load this page.');
  const last = page.locator('.library-reader [data-line]').last();
  await expect(last).toContainText('The planner reads file 24 of the checkout');
  await expect(last).toBeInViewport({ ratio: 1 });
  /* The reader's end leaves room for its last heading to reach the reader's
     top, and no more, past the column's bottom padding. */
  const top = await page.getByRole('heading', { name: 'Finding 24', exact: true }).evaluate(heading =>
    heading.getBoundingClientRect().top - heading.closest('.library-reader')!.getBoundingClientRect().top);
  expect(Math.abs(top)).toBeLessThanOrEqual(1);
});

/* Where the first mark's number sits against the mark's last line box: the
   digits' ink, from the canvas's measure of the number's own font, beside the
   tops of the line's capitals, its tallest lowercase ascender and its
   lowercase letters, and the bottom of the line above. */
interface NumberPlace {
  left: number;
  lineEnd: number;
  lineTop: number;
  /* The top of the first line of the block that holds the mark's end, so a
     lower lineTop means the mark sits on a wrapped line. */
  blockTop: number;
  inkTop: number;
  inkBottom: number;
  capTop: number;
  /* The top of the tallest of l, d, b, h and k. */
  ascenderTop: number;
  xTop: number;
  lineAbove: number;
  /* 1 where the canvas measures glyph ink in whole pixels, else 0. Chromium
     on Linux hints Inter and measures the hinted glyphs, at 2x as at 1x:
     its 14 px H is 11 px tall there and 10.19 px on macOS, its 10 px digits
     8 px and 7.28 px. The layout, the line's top and the number's lift, is
     the same on both. */
  inkStep: number;
}

function numberPlace(page: Page): Promise<NumberPlace> {
  return page.evaluate(() => {
    const range = [...CSS.highlights.get('library-tray')!][0] as Range;
    const line = [...range.getClientRects()].filter(rect => rect.width > 0).at(-1)!;
    const text = getComputedStyle(range.endContainer.parentElement!);
    const context = document.createElement('canvas').getContext('2d')!;
    context.font = `${text.fontWeight} ${text.fontSize} ${text.fontFamily}`;
    const baseline = line.top + context.measureText('x').fontBoundingBoxAscent;
    const capitals = context.measureText('H').actualBoundingBoxAscent;
    const ascenders = Math.max(...['l', 'd', 'b', 'h', 'k'].map(glyph => context.measureText(glyph).actualBoundingBoxAscent));
    const lowercase = context.measureText('x').actualBoundingBoxAscent;
    const block = document.createRange();
    block.selectNodeContents(range.endContainer.parentElement!.closest('p, li, td, th, h1, h2, h3, h4, h5, h6')!);
    const number = document.querySelector('.library-tray-mark-number')!;
    const digits = getComputedStyle(number);
    context.font = `${digits.fontWeight} ${digits.fontSize} ${digits.fontFamily}`;
    const measured = context.measureText(number.textContent!);
    const glyphs = document.createRange();
    glyphs.selectNodeContents(number);
    const box = glyphs.getClientRects()[0];
    const numberBaseline = box.top + measured.fontBoundingBoxAscent;
    return {
      left: box.left, lineEnd: line.right, lineTop: line.top,
      blockTop: Math.min(...[...block.getClientRects()].filter(rect => rect.width > 0).map(rect => rect.top)),
      inkTop: numberBaseline - measured.actualBoundingBoxAscent,
      inkBottom: numberBaseline + measured.actualBoundingBoxDescent,
      capTop: baseline - capitals,
      ascenderTop: baseline - ascenders,
      xTop: baseline - lowercase,
      lineAbove: line.top - (parseFloat(text.lineHeight) - line.height),
      inkStep: [capitals, ascenders, lowercase, measured.actualBoundingBoxAscent].every(Number.isInteger) ? 1 : 0,
    };
  });
}

/* What a number's digits must end above: within half a pixel of the line's
   cap top and of its tallest ascender, so they keep clear of a capital or an
   l, d, b, h or k after the mark, or only the line's lowercase letters and
   punctuation. */
type Clears = 'capitals' | 'lowercase';

/* The number starts at the mark's end and rises into the leading, and its
   digits start at least half a pixel below the line above. Body text,
   lists, quotes and table cells leave room for the digits above the
   capitals and ascenders. A heading's tighter leading doesn't, so there the
   digits end above its lowercase letters and dip into its capitals and
   ascenders. Where the canvas measures ink in whole pixels (inkStep), each
   bound allows one more pixel. At the top, that pixel is the measure's
   rounding: the line above's ink still ends 3 px or more above the digits.
   At the bottom, it is ink Linux draws at 1x: the hinted digits' bottom
   pixel row is the hinted capitals' and ascenders' top row, where on macOS
   that row holds only the capital's 18% fringe. */
function expectRaisedAtEnd(place: NumberPlace, clears: Clears) {
  const where = JSON.stringify(place);
  expect(Math.abs(place.left - place.lineEnd), where).toBeLessThanOrEqual(2);
  if (clears === 'capitals') {
    expect(place.inkBottom, `cap top: ${where}`).toBeLessThanOrEqual(place.capTop + 0.5 + place.inkStep);
    expect(place.inkBottom, `ascender top: ${where}`).toBeLessThanOrEqual(place.ascenderTop + 0.5 + place.inkStep);
  } else {
    expect(place.inkBottom, where).toBeLessThanOrEqual(place.xTop + place.inkStep);
  }
  expect(place.inkTop, where).toBeGreaterThanOrEqual(place.lineAbove + 0.5 - place.inkStep);
}

/* Selects the first run of `words` in the focused reader. */
async function selectPassage(page: Page, words: string) {
  const reader = page.locator('.library-reader');
  await reader.evaluate((el, target) => {
    (el as HTMLElement).focus();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = (node as Text).data.indexOf(target);
      if (at === -1) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + target.length);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      return;
    }
  }, words);
}

async function highlight(page: Page, words: string) {
  await selectPassage(page, words);
  await page.keyboard.press('ControlOrMeta+Shift+h');
}

/* The tray: the Comments and notes card in the page's 360 px right panel,
   which shows by default. The panel's toggle opens it when it's closed. */
async function openTray(page: Page): Promise<Locator> {
  await expect(page.locator('.library-page')).toBeVisible();
  const panel = page.locator('.library-panel');
  if (!await panel.isVisible()) await page.locator('.library-page .factory-pills-row__actions button[aria-expanded]').click();
  await expect(panel).toBeVisible();
  expect((await panel.boundingBox())!.width).toBe(360);
  return panel.locator('[data-tray]');
}

/* The tray's Sent fold's toggle, which names Sent and its count of open sends. */
const sentToggle = (tray: Locator) => tray.locator('[data-tray-sent] button[aria-expanded]').first();

/* Unfolds the tray's Sent, which lists the sends that left the tray. */
async function unfoldSent(tray: Locator) {
  const toggle = sentToggle(tray);
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
}

/* The count of notes in the tray, beside the Comments and notes card's title. */
const noteCount = (page: Page) => page.locator('.library-panel .factory-panel-card__count');

/* The tray's Send, at the end of the heading of its notes. */
const sendButton = (tray: Locator) => tray.locator('.library-tray-head button');

/* happy-dom has no CSS Custom Highlight API and lays nothing out, so the
   marks Chromium paints, the numbers placed after them, the page text they
   leave alone and the right panel that holds the tray need a real browser. */
test('a highlight marks its passage without changing the page text, and the mark follows a new version', async ({ page }) => {
  await page.goto('/?tray=1');
  const passage = 'adds about 36 ms';
  const reader = page.locator('.library-reader');
  await expect(reader.locator('p', { hasText: passage })).toBeVisible();
  /* The page's own text: the reader's column without the page's lines above it. */
  const text = () => reader.evaluate(el => {
    const column = el.firstElementChild!.cloneNode(true) as Element;
    column.querySelector('.library-reader-head')?.remove();
    return column.textContent;
  });
  const before = await text();
  expect(before).toContain(passage);
  await highlight(page, passage);
  await expect(noteCount(page)).toHaveText('1');
  const marked = () => page.evaluate(() => Array.from(CSS.highlights.get('library-tray') ?? [], range => range.toString()));
  await expect.poll(marked).toEqual([passage]);
  expect(await text()).toBe(before);
  await expect(reader.locator('mark')).toHaveCount(0);

  const number = reader.locator('.library-tray-mark-number');
  await expect(number).toHaveText('1');
  await expect(number).toHaveCSS('font-size', '10px');
  await expect(number).toHaveCSS('font-weight', '600');
  expectRaisedAtEnd(await numberPlace(page), 'capitals');
  expect(await reader.evaluate((el, layer) => el.firstElementChild!.contains(el.querySelector(layer)), '.library-tray-mark-numbers'))
    .toBe(false);
  /* A selection over the whole reader copies the page's text, never a number. */
  const copied = await reader.evaluate(el => {
    getSelection()!.selectAllChildren(el);
    const all = getSelection()!.toString();
    getSelection()!.removeAllRanges();
    return all;
  });
  expect(copied.trimEnd()).toMatch(/what the planner sees\.$/);

  await page.evaluate(() => (window as unknown as { saveVersion(): void }).saveVersion());
  await expect(page.getByRole('heading', { name: 'Summary', exact: true })).toBeVisible();
  await expect.poll(marked).toEqual([passage]);
  await expect.poll(async () => { const place = await numberPlace(page); return Math.abs(place.left - place.lineEnd); })
    .toBeLessThanOrEqual(2);
  const settled = await numberPlace(page);
  const tray = await openTray(page);
  await expect(tray.getByText('1 note on this page')).toBeVisible();
  await expect(tray.getByText(/^planner-reads\.md:\d+$/)).toBeVisible();
  /* The head's Send names the writer it goes to, as R8-Reader-Linear-v3
     draws it, and no writer picker or empty footer shows under the notes. */
  await expect(sendButton(tray)).toHaveText(/^Send to \S/);
  await expect(tray.getByRole('combobox')).toHaveCount(0);
  await expect(tray.locator('.library-tray-footer')).toHaveCount(0);

  /* The right panel that holds the tray runs full height at the window's
     right edge, beside the main column, whose pills row ends in its toggle. */
  const panel = page.locator('.library-panel');
  const docked = (await panel.boundingBox())!;
  const shell = (await page.getByTestId('main').boundingBox())!;
  expect(docked).toEqual({ x: shell.width - 360, y: shell.y, width: 360, height: shell.height });
  const toggle = page.getByRole('button', { name: 'Details', exact: true });
  const button = (await toggle.boundingBox())!;
  expect(button.x + button.width).toBeLessThanOrEqual(docked.x);

  /* Closing the panel widens the text column from 698 to 988 px, and a
     740 px window then narrows it to 518 px, so the page's lines wrap anew
     and the number follows the mark's new end. */
  await toggle.click();
  await expect(panel).toHaveCount(0);
  await page.setViewportSize({ width: 740, height: 720 });
  await expect.poll(async () => { const place = await numberPlace(page); return Math.abs(place.left - place.lineEnd); })
    .toBeLessThanOrEqual(2);
  const after = await numberPlace(page);
  expect(after.lineEnd !== settled.lineEnd || after.lineTop !== settled.lineTop).toBe(true);
  expectRaisedAtEnd(after, 'capitals');
});

/* The number's raise follows each line's own leading, so it holds on a
   heading's tight lines as on body text's, wherever the mark wraps. */
const BLOCKS: [string, string, Clears][] = [
  ['a wrapped heading', 'meant to stop', 'lowercase'], ['a list item', 'large checkout', 'capitals'],
  ['a quote', 'kept in memory', 'capitals'], ['a table cell', 'the cached copy', 'capitals'],
];
for (const [block, passage, clears] of BLOCKS) {
  const below = clears === 'capitals' ? 'the capitals and ascenders' : 'the lowercase letters';
  test(`a mark's number at the end of ${block} clears the line above and ${below}`, async ({ page }) => {
    await page.goto('/?tray=blocks');
    await expect(page.locator('.library-reader')).toContainText(passage);
    await highlight(page, passage);
    await expect(page.locator('.library-reader .library-tray-mark-number')).toHaveText('1');
    const place = await numberPlace(page);
    expect(place.lineTop, 'the mark sits on a wrapped line').toBeGreaterThan(place.blockTop + 1);
    expectRaisedAtEnd(place, clears);
  });
}

/* An `rgb()` or `color(srgb …)` value, as 0–255 channels. */
function channels(color: string): number[] {
  const srgb = color.match(/^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)/);
  if (srgb) return srgb.slice(1, 4).map(value => Math.round(Number(value) * 255));
  return (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
}

/* The same value's alpha, 1 for an opaque one. */
function alpha(color: string): number {
  const srgb = color.match(/^color\(srgb [\d.]+ [\d.]+ [\d.]+ \/ ([\d.]+)\)/);
  if (srgb) return Number(srgb[1]);
  const rgba = color.match(/^rgba\([\d.]+, [\d.]+, [\d.]+, ([\d.]+)\)/);
  return rgba ? Number(rgba[1]) : 1;
}

/* Whether a color is the boards' value within a channel's rounding. */
function expectColor(color: string, [red, green, blue, opacity]: readonly [number, number, number, number], what: string) {
  const [r, g, b] = channels(color);
  expect([Math.abs(r - red), Math.abs(g - green), Math.abs(b - blue)].every(off => off <= 1), `${what}: ${color}`).toBe(true);
  expect(Math.abs(alpha(color) - opacity), `${what}: ${color}`).toBeLessThanOrEqual(0.01);
}

/* E-Sends-Back's colors: the row's --line border, the returned row's amber
   attention border (.sdi.att) and the state line's cyan-300 (.sdi .sx.c). */
const BOARD_LINE = [0x1E, 0x2A, 0x44, 1] as const;
const BOARD_ATTENTION = [251, 191, 36, 0.35] as const;
const BOARD_CYAN = [0x67, 0xE8, 0xF9, 1] as const;

/* A Sent row's head and state line as E-Sends-Back's .sdi .t1 and .sdi .sx
   draw them: flex lines with their items centered, 8 px and 6 px apart. */
async function expectBoardRow(row: Locator) {
  const lines = await row.locator(':scope > p').evaluateAll(elements => elements.map(element => {
    const style = getComputedStyle(element);
    return { display: style.display, align: style.alignItems, gap: style.columnGap, size: style.fontSize };
  }));
  expect(lines.slice(0, 2)).toEqual([
    { display: 'flex', align: 'center', gap: '8px', size: '12px' },
    { display: 'flex', align: 'center', gap: '6px', size: '12.5px' },
  ]);
}

test('Sent resolves an answered send, and a returned send\'s reason shows again after a reload', async ({ page }) => {
  await page.goto('/?tray=sends&theme=dark');
  const lost = 'Plan may not have read Cowork’s message: its session ended or restarted first, or Cowork lost track of '
    + 'the send. Check its tab first, if it’s open, and send your notes again only if the message isn’t there.';
  const tray = await openTray(page);
  await expect(tray.getByText(lost)).toBeVisible();
  await expect(tray.getByText('Is the hash read cached too?')).toBeVisible();
  await expect(tray.getByRole('button', { name: 'Send anyway' })).toHaveCount(0);

  /* A note's actions are the shared text links, in the dark theme's accent, and follow a changed accent. */
  const remove = tray.getByRole('button', { name: 'Remove note 1' });
  const cyan = channels(await remove.evaluate(el => getComputedStyle(el).color));
  expect(cyan.slice(0, 3)).toEqual([0x5A, 0xCB, 0xDA]);
  await page.evaluate(() => document.body.style.setProperty('--accent', 'rgb(240, 80, 40)'));
  expect(channels(await remove.evaluate(el => getComputedStyle(el).color))).not.toEqual(cyan);
  await page.evaluate(() => document.body.style.removeProperty('--accent'));

  await page.reload();
  await openTray(page);
  await expect(tray.getByText(lost)).toBeVisible();

  await expect(sentToggle(tray)).toHaveText(/^Sent\s*2$/);
  await unfoldSent(tray);
  const answered = tray.locator('[data-send-id="send-answered"]');
  await expect(answered).toContainText('Answered');
  /* The returned send's row names its return, with no Resolve, and Sent counts it. */
  const returned = tray.locator('[data-send-id="send-returned"]');
  await expect(returned).toContainText('Plan may not have read Cowork’s message: its session ended or restarted first, '
    + 'or Cowork lost track of the send. Your notes are back in the tray.');
  await expect(returned.getByRole('button', { name: 'Resolve' })).toHaveCount(0);
  await answered.getByRole('button', { name: 'Resolve' }).click();
  await expect(sentToggle(tray)).toHaveText(/^Sent\s*1$/);
  const folded = tray.getByRole('button', { name: /Resolved/ });
  await expect(folded).toHaveAttribute('aria-expanded', 'false');
  await expect(answered).toBeHidden();
  await folded.click();
  await expect(answered).toBeVisible();
  await expect(answered.getByRole('button', { name: 'Resolve' })).toHaveCount(0);
  await expect(noteCount(page)).toHaveText('1');
});

/* The tray's reasons, its screen, watch and stop words, and Sent's row
   words and buttons in a locale's factory catalog. */
interface TrayWords {
  reasons: Record<string, string>;
  screen: Record<string, string>;
  watch: { restarted: string; restartedAsk: string; restartedWorking: string; hooks: string };
  stopped: { cleared: string; leftover: string };
  sent: { notDelivered: string; resolve: string; takeBack: string };
}

function trayWords(locale: string): TrayWords {
  const file = path.join(__dirname, '../src/shared/i18n/locales', locale, 'factory.json');
  return (JSON.parse(readFileSync(file, 'utf8')) as { tray: TrayWords }).tray;
}

/* The Agents row's words for each watch cause, which the watch words name. */
function watchCauses(locale: string): Record<string, string> {
  const file = path.join(__dirname, '../src/shared/i18n/locales', locale, 'factoryAgents.json');
  return (JSON.parse(readFileSync(file, 'utf8')) as { watch: { causes: Record<string, string> } }).watch.causes;
}

/* The lines an element's text takes in its own box, and in a box `share`
   percent as wide with the text set at its font's own advances, from the
   distinct tops of its line boxes. */
function textLines(element: Element, share: number): { full: number; narrow: number } {
  const box = element as HTMLElement;
  const lines = () => {
    const range = document.createRange();
    range.selectNodeContents(box);
    return new Set([...range.getClientRects()].filter(rect => rect.width > 0).map(rect => Math.round(rect.top))).size;
  };
  const full = lines();
  box.style.maxWidth = `${share}%`;
  box.style.textRendering = 'geometricPrecision';
  const narrow = lines();
  box.style.maxWidth = '';
  box.style.textRendering = '';
  return { full, narrow };
}

/* Every reason a send comes back with, the words for a send that failed,
   the screen check's words, no_input_state's words for each watch cause and,
   after a sidecar restart, for each row state that has its own step, and the
   words for a send Cowork's Stop cut short fit the 360 px right panel's
   Comments and notes card in 5 lines or fewer in every locale: in the
   tray's footer, and taken_back, not_delivered, stopped_by_hook and
   taken_back_by_user on the send's row under Sent. The card's body is
   about 310 px wide, narrower than the tray's old 400 px dock, where the same
   words took 4 lines or fewer. Each also fits in a box
   95% as wide as the one it gets, set at its font's own advances
   (geometricPrecision), so the bound holds for a font or a platform that
   sets the text up to 5% wider than those advances. Chromium on Linux, at
   1x, rounds each glyph's advance to a whole pixel, which sets Inter up to
   about 5% wider than its advances, by size and weight (a 12.5 px pangram:
   277 px, against 265.5 px on macOS and with geometricPrecision on Linux). The full box measures
   that rounded text, so CI's Linux run checks it as Linux users see it.
   The Latin text is in the bundled Inter. The CJK text falls back to a
   system font, which differs from one OS to another. On CI's Linux runner,
   ja and ko fall back to WenQuanYi Zen Hei, a Chinese font, which needs a
   97% box for ja's input_not_clear words and a 96% box for ko's leftover
   stop words. Noto Sans CJK JP and KR, which Ubuntu and Fedora set those
   locales in, fit both in the 95% box, as macOS's Hiragino Sans and Apple
   SD Gothic Neo do, so on Linux Japanese and Korean words get a 97% box.
   Chinese words keep the 95% box there: WenQuanYi Zen Hei is a Chinese
   font, and they fit it. */
const MAX_REASON_LINES = 5;
/* Japanese and Korean words: kana or Hangul, which Chinese text has none of. */
const KANA_OR_HANGUL = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/* The reasons a send comes back to the tray with. A `needs_attention`
   send's own reasons show on its Sent row (stalledLine), never in the
   footer, and `tab_gone` is both. A missing checkout keeps the send Proposed. */
const NOTICE_REASONS = TRAY_REASONS.filter(reason =>
  reason !== 'checkout_unavailable' && (reason === 'tab_gone' || !(TRAY_ATTENTION_REASONS as readonly TrayReason[]).includes(reason)));
/* Desktop main's failures with words of their own, and those words' key. */
const FAILURES = [['unavailable', 'failed'], ['page_check_failed', 'page_check_failed']] as const;
/* The reasons whose send gets a row under Sent, and that row's words. */
const SENT_ROW_WORDS: Record<string, (words: TrayWords) => string> = {
  taken_back: words => words.reasons.taken_back,
  not_delivered: words => words.sent.notDelivered,
  stopped_by_hook: words => words.reasons.stopped_by_hook,
  taken_back_by_user: words => words.reasons.taken_back_by_user,
};
const sentRowWords = (words: TrayWords, reason: string): string | null => SENT_ROW_WORDS[reason]?.(words) ?? null;
/* One blocker for each of the screen words: a dialog takes the menu's. */
const SCREEN_HOLDS = [
  ['menu', 'menuOrDialog'], ['mode', 'mode'], ['unrecognized', 'unrecognized'], ['unread', 'unread'],
  ['insert_unseen', 'insertUnseen'], ['interrupting_enter', 'interruptingEnter'], ['prompt_hooks', 'promptHooks'],
  ['no_mirror', 'noMirror'], ['mirror_dropped', 'mirrorDropped'], ['host_gone', 'hostGone'],
] as const;
/* The Inbox snapshot's watch causes: each other than a sidecar restart takes
   the hooks words with the Agents row's words for it. A sidecar restart
   takes the restart words for the writer's row state, or the needs_you
   restart words for a writer with an open blocking ask whatever its row. */
const WATCH_CAUSES = ['trust_declined', 'managed_hooks_only', 'all_hooks_off', 'agent_view_disabled', 'no_hooks'] as const;
const RESTART_STATES = [
  ['idle', 'restarted'], ['working', 'restartedWorking'], ['needs_you', 'restartedAsk'], ['idle&ask=permission', 'restartedAsk'],
] as const;
const STOPS = ['cleared', 'leftover'] as const;

async function fitsTheTray(element: Locator, words: string, what: string) {
  await expect(element).toHaveText(words);
  await element.page().evaluate(() => document.fonts.ready);
  const share = process.platform === 'linux' && KANA_OR_HANGUL.test(words) ? 97 : 95;
  const { full, narrow } = await element.evaluate(textLines, share);
  expect(full, what).toBeLessThanOrEqual(MAX_REASON_LINES);
  expect(narrow, `${what}, ${share}% wide`).toBeLessThanOrEqual(MAX_REASON_LINES);
}

const named = (text: string) => text.replaceAll('{agent}', 'Plan');
const footerWords = (tray: Locator) => tray.locator('.library-tray-footer [role="status"] span');

for (const locale of SUPPORTED_LOCALES) {
  test(`a proposed send with a missing checkout offers the coordinator in Reopen's place, on one line, in ${locale}`, async ({ page }) => {
    const file = path.join(__dirname, '../src/shared/i18n/locales', locale, 'factoryLibrary.json');
    const words = JSON.parse(readFileSync(file, 'utf8')).traySent.reopenOff.checkout_unavailable as string;
    await page.goto(`/?tray=delivery&checkout=missing&lang=${locale}`);
    const tray = await openTray(page);
    await unfoldSent(tray);
    const row = tray.locator('[data-send-id="send-proposed"]');
    await fitsTheTray(row.locator('[data-reopen-off="checkout_unavailable"]'), named(words), 'missing checkout in Proposed');
    /* Send to the coordinator, Resolve and ⋯, whose menu holds the Reopen that is off. */
    const buttons = row.getByRole('button');
    await expect(buttons).toHaveCount(3);
    await expect(buttons.first()).toBeEnabled();
    expect(await buttonRow(buttons, row)).toEqual({ answers: 2, lines: 1, heights: [28], inside: true, wrapped: [] });
    await buttons.last().click();
    await expect(page.getByRole('menuitem').first()).toBeDisabled();
  });

  test(`every reason a send comes back with wraps to ${MAX_REASON_LINES} lines or fewer in ${locale}`, async ({ page }) => {
    const words = trayWords(locale);
    for (const reason of NOTICE_REASONS) {
      await page.goto(`/?tray=sends&reason=${reason}&lang=${locale}`);
      const tray = await openTray(page);
      await fitsTheTray(footerWords(tray), named(words.reasons[reason]), `${reason} in the footer`);
      const row = sentRowWords(words, reason);
      if (row === null) continue;
      await unfoldSent(tray);
      await fitsTheTray(tray.locator('[data-send-id="send-returned"] p').nth(1), named(row), `${reason} on its Sent row`);
    }
  });

  test(`a failed send's words wrap to ${MAX_REASON_LINES} lines or fewer in ${locale}`, async ({ page }) => {
    const words = trayWords(locale);
    for (const [failure, key] of FAILURES) {
      await page.goto(`/?tray=sends&failed=${failure}&lang=${locale}`);
      const tray = await openTray(page);
      await sendButton(tray).click();
      await fitsTheTray(footerWords(tray), words.reasons[key], `the ${failure} words in the footer`);
    }
  });

  test(`the screen check's words wrap to ${MAX_REASON_LINES} lines or fewer in ${locale}`, async ({ page }) => {
    const words = trayWords(locale);
    for (const [blocker, kind] of SCREEN_HOLDS) {
      await page.goto(`/?tray=sends&screen=${blocker}&lang=${locale}`);
      const tray = await openTray(page);
      await sendButton(tray).click();
      await fitsTheTray(footerWords(tray), named(words.screen[kind]), `the ${kind} words in the footer`);
    }
    /* A typing the screen check stopped because the input didn't match what Cowork typed. */
    await page.goto(`/?tray=sends&typing=other_words&lang=${locale}`);
    const tray = await openTray(page);
    await sendButton(tray).click();
    await fitsTheTray(footerWords(tray), named(words.screen.otherWords), 'the otherWords words in the footer');
  });

  test(`Resolve and Back to tray stay inside their Sent row in ${locale}`, async ({ page }) => {
    const words = trayWords(locale);
    await page.goto(`/?tray=back&lang=${locale}`);
    const tray = await openTray(page);
    await unfoldSent(tray);
    await expect(tray.locator('[data-send-id="send-open"] [data-take-back]')).toHaveText(words.sent.takeBack);
    await page.evaluate(() => document.fonts.ready);
    for (const width of ['', '95%']) {
      const fits = await tray.locator('[data-send-id="send-open"]').evaluate((row, maxWidth) => {
        (row as HTMLElement).style.maxWidth = maxWidth;
        const style = getComputedStyle(row);
        const box = row.getBoundingClientRect();
        const left = box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
        const right = box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
        const buttons = [...row.querySelectorAll<HTMLElement>('[data-resolve], [data-take-back]')].map(button => {
          const at = button.getBoundingClientRect();
          return {
            inside: at.left >= left - 0.5 && at.right <= right + 0.5, clipped: button.scrollWidth > button.clientWidth,
            height: Math.round(at.height),
          };
        });
        (row as HTMLElement).style.maxWidth = '';
        return buttons;
      }, width);
      /* A label that wrapped inside its button would make the button taller than Cowork's 28 px. */
      const fit = { inside: true, clipped: false, height: 28 };
      expect(fits, `${width || 'full'} width`).toEqual([fit, fit]);
    }
  });

  test(`the watch and stop words wrap to ${MAX_REASON_LINES} lines or fewer in ${locale}`, async ({ page }) => {
    const words = trayWords(locale);
    const causes = watchCauses(locale);
    for (const cause of WATCH_CAUSES) {
      await page.goto(`/?tray=sends&reason=no_input_state&watch=${cause}&lang=${locale}`);
      const tray = await openTray(page);
      await fitsTheTray(footerWords(tray), named(words.watch.hooks.replace('{cause}', causes[cause])),
        `the watch words for ${cause} in the footer`);
    }
    for (const [state, kind] of RESTART_STATES) {
      await page.goto(`/?tray=sends&reason=no_input_state&watch=sidecar_restarted&state=${state}&lang=${locale}`);
      const tray = await openTray(page);
      await fitsTheTray(footerWords(tray), named(words.watch[kind]), `the restart words for a ${state} writer in the footer`);
    }
    for (const stop of STOPS) {
      await page.goto(`/?tray=sends&stopped=${stop}&lang=${locale}`);
      const tray = await openTray(page);
      await sendButton(tray).click();
      await fitsTheTray(footerWords(tray), named(words.stopped[stop]), `the ${stop} stop words in the footer`);
    }
  });
}

/* Back to tray on an open send's row returns its notes to the tray: the
   notes show them, marked on the page, with the return's words first in
   the footer, and the send keeps its row under Sent with those words and
   no buttons. */
test('Back to tray returns a send\'s notes to the tray\'s notes and keeps its row under Sent', async ({ page }) => {
  await page.goto('/?tray=back&theme=dark');
  const words = trayWords('en');
  const tray = await openTray(page);
  await unfoldSent(tray);
  await expect(sentToggle(tray)).toHaveText(/^Sent\s*2$/);
  /* Each open send past sending offers Back to tray after Resolve, at Cowork's small button size. */
  await expect(tray.locator('[data-send-id="send-answered"] [data-take-back]')).toBeVisible();
  const row = tray.locator('[data-send-id="send-open"]');
  const resolve = row.getByRole('button', { name: 'Resolve', exact: true });
  const back = row.getByRole('button', { name: 'Back to tray', exact: true });
  const [resolveBox, backBox] = [(await resolve.boundingBox())!, (await back.boundingBox())!];
  expect([resolveBox.height, backBox.height]).toEqual([28, 28]);
  expect(backBox.y).toBe(resolveBox.y);
  expect(Math.abs(backBox.x - resolveBox.x - resolveBox.width - 6)).toBeLessThanOrEqual(0.5);
  /* The open row keeps the --line border, and its state line takes the boards' cyan. */
  await expectBoardRow(row);
  expectColor(await row.evaluate(el => getComputedStyle(el).borderTopColor), BOARD_LINE, 'the open row\'s border');
  expectColor(await row.locator(':scope > p').nth(1).evaluate(el => getComputedStyle(el).color), BOARD_CYAN, 'the open row\'s state line');

  /* Sent folds, and focus goes to the heading of the notes, where they came back. */
  await back.click();
  await expect(sentToggle(tray)).toHaveAttribute('aria-expanded', 'false');
  await expect(tray.locator('[data-tray-notes]')).toBeFocused();
  await expect(tray.getByText('2 notes on this page')).toBeVisible();
  await expect(noteCount(page)).toHaveText('2');
  const returned = named(words.reasons.taken_back_by_user);
  const footer = tray.locator('.library-tray-footer');
  await expect(footer.locator(':scope > :first-child')).toHaveAttribute('role', 'status');
  await fitsTheTray(footerWords(tray), returned, 'the Back to tray words in the footer');
  const marked = () => page.evaluate(() => Array.from(CSS.highlights.get('library-tray') ?? [], range => range.toString()));
  await expect.poll(marked).toEqual(['adds about 24 ms', 'adds about 36 ms']);
  await expect(page.locator('.library-reader .library-tray-mark-number')).toHaveText(['1', '2']);

  await unfoldSent(tray);
  await expect(sentToggle(tray)).toHaveText(/^Sent\s*2$/);
  await expect(row).toHaveAttribute('data-returned', 'taken_back_by_user');
  await fitsTheTray(row.locator('p').nth(1), returned, 'the Back to tray words on the Sent row');
  await expect(row.getByRole('button')).toHaveCount(0);
  /* The taken-back row draws the board's amber attention border. */
  await expectBoardRow(row);
  expectColor(await row.evaluate(el => getComputedStyle(el).borderTopColor), BOARD_ATTENTION, 'the taken-back row\'s border');
  await expect(tray.locator('[data-open-sends] [data-send-id]')).toHaveText([/./, /./]);

  /* After a reload, the notes list names the return and the sends list still
     lists the send. The fixture keeps no state across a reload, so the page
     that starts with such a send stands in for it. */
  await page.goto('/?tray=sends&reason=taken_back_by_user&theme=dark');
  await openTray(page);
  await expect(footerWords(tray)).toHaveText(returned);
  await unfoldSent(tray);
  await expect(sentToggle(tray)).toHaveText(/^Sent\s*2$/);
  const kept = tray.locator('[data-send-id="send-returned"]');
  await expect(kept).toHaveAttribute('data-returned', 'taken_back_by_user');
  await expect(kept).toContainText(returned);
  await expect(kept.getByRole('button')).toHaveCount(0);

  /* A send that came back on its own lists as returned while its note is in
     the tray, with the same head, state line and amber border. */
  await page.goto('/?tray=sends&reason=stopped_by_hook&theme=dark');
  await openTray(page);
  await unfoldSent(tray);
  const stopped = tray.locator('[data-send-id="send-returned"]');
  await expect(stopped).toContainText(named(words.reasons.stopped_by_hook));
  await expectBoardRow(stopped);
  expectColor(await stopped.evaluate(el => getComputedStyle(el).borderTopColor), BOARD_ATTENTION, 'the returned row\'s border');
});

async function growReaderHeader(page: Page) {
  await page.locator('.library-reader-head').evaluate(el => {
    const spacer = document.createElement('div');
    spacer.style.height = '40px';
    el.prepend(spacer);
  });
}

test('a growing header moves the toolbar above the selection when it no longer fits below', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 980 });
  await page.goto('/?tray=1');
  const reader = page.locator('.library-reader');
  await expect(reader).toContainText('adds about 36 ms');
  await page.evaluate(() => document.fonts.ready);
  await selectPassage(page, 'adds about 36 ms');
  const toolbar = page.getByRole('toolbar', { name: 'Selection' });
  await expect(toolbar).toBeVisible();
  /* Leave half the header growth under the toolbar. The passage's exact
     position varies with the warning above the text and the system fonts. */
  const height = await toolbar.evaluate(el => Math.ceil(el.getBoundingClientRect().bottom
    + window.innerHeight - el.closest('.library-reader')!.getBoundingClientRect().bottom + 20));
  await page.setViewportSize({ width: 1280, height });
  await expect.poll(() => toolbar.evaluate(el => el.getBoundingClientRect().top
    - getSelection()!.getRangeAt(0).getBoundingClientRect().bottom)).toBeCloseTo(6, 0);
  await growReaderHeader(page);
  await expect.poll(() => toolbar.evaluate(el => getSelection()!.getRangeAt(0).getBoundingClientRect().top
    - el.getBoundingClientRect().bottom)).toBeCloseTo(6, 0);
});

/* The page's lines sit in a header inside the reader's column, above the
   text, and the title row sits above the reader. The selection toolbar, the
   marks' numbers and an open note box must still sit where they belong, and
   a header that grows later must carry the numbers, the toolbar and the note
   box with the page, the note box with its typed words. */
test('a header that grows leaves the toolbar, the numbers and the note box in place, and a selection in the title shows no toolbar', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 980 });
  await page.goto('/?tray=1');
  const reader = page.locator('.library-reader');
  await expect(reader).toContainText('adds about 36 ms');
  const title = page.locator('.library-page-title h1');
  await expect(page.locator('.library-reader-head')).toHaveCount(1);

  /* A selection in the title alone shows no toolbar. */
  await title.evaluate(el => getSelection()!.selectAllChildren(el));
  await expect(page.getByRole('toolbar', { name: 'Selection' })).toHaveCount(0);

  const passage = 'adds about 36 ms';
  /* Selects the passage in the page, or with `measure` gives its bottom edge and leaves the selection be. */
  const find = (measure: boolean) => reader.evaluate((el, [target, only]) => {
    const walker = document.createTreeWalker(el.querySelector('.library-reader-head')!.nextElementSibling!, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = (node as Text).data.indexOf(target as string);
      if (at === -1) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + (target as string).length);
      if (only) return range.getBoundingClientRect().bottom;
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      return null;
    }
    return null;
  }, [passage, measure] as const);
  const select = () => find(false);
  await select();
  const toolbar = page.getByRole('toolbar', { name: 'Selection' });
  /* The toolbar's top edge sits 6 px under the selection's bottom. */
  const gap = () => toolbar.evaluate(el => el.getBoundingClientRect().top - getSelection()!.getRangeAt(0).getBoundingClientRect().bottom);
  await expect.poll(gap).toBeCloseTo(6, 0);

  /* A header that grows, as when an alert shows in it, moves the selection and the toolbar follows. */
  await growReaderHeader(page);
  /* Until the toolbar follows, at the next frame, the selection sits 34 px under the toolbar's top. */
  await expect.poll(gap).toBeCloseTo(6, 0);

  /* An open note box sits 8 px under its passage and follows it down with the words typed in it. */
  await reader.focus();
  await select();
  await page.keyboard.press('ControlOrMeta+Shift+n');
  const noteBox = page.getByRole('dialog', { name: 'Note on the selection' });
  const field = noteBox.getByRole('textbox', { name: 'Note' });
  await expect(field).toBeFocused();
  await page.keyboard.type('Is this cached too?');
  const below = async () => (await noteBox.boundingBox())!.y - (await find(true))!;
  expect(Math.abs(await below() - 8)).toBeLessThanOrEqual(1);
  /* The box's top in the reader's scrolled content. Typing scrolls the box
     into view, and Chromium's scroll anchoring then keeps the passage still
     on screen while the header grows above it, so the box moves in the
     content and stays 8 px under the passage on screen. */
  const contentTop = () => noteBox.evaluate(el => {
    const scroller = el.closest('.library-reader')!;
    return el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  });
  const before = await contentTop();
  await growReaderHeader(page);
  await expect.poll(async () => await contentTop() - before).toBeGreaterThanOrEqual(39);
  expect(await contentTop() - before).toBeLessThanOrEqual(41);
  expect(Math.abs(await below() - 8)).toBeLessThanOrEqual(1);
  await expect(field).toHaveValue('Is this cached too?');
  await expect(field).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(noteBox).toHaveCount(0);

  await highlight(page, passage);
  await expect(reader.locator('.library-tray-mark-number')).toHaveText('1');
  expectRaisedAtEnd(await numberPlace(page), 'capitals');
  await growReaderHeader(page);
  await expect.poll(async () => { const place = await numberPlace(page); return place.inkTop + place.inkStep - place.lineAbove; })
    .toBeGreaterThanOrEqual(0.5);
  expectRaisedAtEnd(await numberPlace(page), 'capitals');
});

const threadFixture = '/?tray=threads&theme=dark&item=1';
const pageTitle = 'Why the planner re-reads every file';
const writerReply = 'The planner hashes both files again on every turn. Caching the hash removes the extra read.';

async function openThreadTray(page: Page) {
  const tray = await openTray(page);
  await unfoldSent(tray);
  return tray;
}

/* This capture also runs on the previous reader with the same fixture records. */
test('the writer thread fixture opens the findings page and its Answered row', async ({ page }) => {
  await page.goto(threadFixture);
  await expect(page.locator('.library-reader')).toContainText('adds about 24 ms');
  const shots = process.env.LIBRARY_THREAD_SHOTS;
  if (shots) {
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.screenshot({ path: `${shots}/reader.png` });
  }
  const tray = await openThreadTray(page);
  await expect(tray.locator('[data-send-id="send-answered"]')).toContainText('Answered');
  if (shots) await page.screenshot({ path: `${shots}/sent.png` });
});

test('a margin comment opens from Comments and notes, follows edits and reattaches in a narrow reader', async ({ page }) => {
  const rows: LibraryThread[] = [];
  const writes: string[] = [];
  await page.route('**/factory/library/pages/page-findings/threads**', async route => {
    const request = route.request();
    if (request.method() === 'GET') return route.fulfill({ json: rows });
    if (request.method() === 'POST') {
      const { anchor, text } = request.postDataJSON() as { anchor: LibraryThread['anchor']; text: string };
      rows.push({
        thread_id: 'comment', page_id: 'page-findings', anchor, state: 'open', revision: 1, to: 'writer',
        entries: [{ author: 'user', text, created_at: '2026-12-03T12:00:00Z', send_id: null }], send_ids: [], resolve_wait: null,
      });
      writes.push('comment');
      return route.fulfill({ status: 201, json: rows[0] });
    }
    const { action, revision, anchor, version, line } = request.postDataJSON() as {
      action: ThreadChange | 'move'; revision: number; version: number; line?: number; anchor?: LibraryThread['anchor'];
    };
    const row = rows[0];
    expect(revision).toBe(row.revision);
    if (action === 'move') {
      row.matched_version = version;
      row.matched_line = line;
    } else {
      row.revision++;
      row.state = ({ resolve: 'resolved', reopen: 'open', orphan: 'orphaned', reanchor: 'open' } as const)[action];
      if (anchor) {
        row.anchor = anchor;
        row.matched_line = anchor.block_line;
        row.matched_version = anchor.version;
      }
    }
    writes.push(action);
    return route.fulfill({ json: row });
  });
  await page.goto(threadFixture + '&margin=1');
  const reader = page.locator('.library-reader');
  await expect(reader.locator('[data-send-thread="send-answered"]')).toBeVisible();
  await selectPassage(page, 'adds about 24 ms');
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  const text = 'Does the cache survive a restart?';
  await page.getByRole('textbox', { name: 'Comment' }).fill(text);
  await page.getByRole('button', { name: 'Add comment' }).click();
  const card = reader.locator('article[data-send-thread="comment"]');
  await expect(card).toContainText(text);
  await expect(card.getByRole('combobox', { name: 'To' })).toContainText('Plan');
  await card.getByRole('button', { name: 'Resolve', exact: true }).click();
  await expect(reader.getByRole('button', { name: 'Resolved (1)' })).toHaveAttribute('aria-expanded', 'false');
  await openTray(page);
  await reader.evaluate(el => { el.scrollTop = el.scrollHeight; });
  const panel = page.locator('.library-panel');
  await panel.getByRole('button', { name: 'Open the thread · adds about 24 ms' }).click();
  await expect(card).toBeFocused();
  await expect(card).toBeInViewport();
  await card.getByRole('button', { name: 'Reopen', exact: true }).click();
  const reply = card.getByRole('button', { name: 'Reply' });
  await expect(reply).toBeEnabled();

  const saveNext = () => page.evaluate(() => (window as unknown as { saveVersion(): void }).saveVersion());
  await saveNext();
  await expect(page.getByRole('heading', { name: 'Summary', exact: true })).toBeVisible();
  await expect.poll(() => writes).toContain('move');
  await expect(reply).toBeEnabled();
  await saveNext();
  await card.getByRole('button', { name: 'Select new text' }).click();
  await page.setViewportSize({ width: 880, height: 630 });
  await selectPassage(page, 'adds about 36 ms');
  await page.getByRole('button', { name: 'Attach here' }).click();
  await expect(reply).toBeEnabled();
  expect(rows[0].anchor).toMatchObject({ quote: 'adds about 36 ms', version: 5 });
  expect(writes).toEqual(['comment', 'resolve', 'reopen', 'move', 'orphan', 'reanchor']);
  await card.scrollIntoViewIfNeeded();
  await expect(reply).toBeInViewport({ ratio: 1 });
  const recipient = card.getByRole('combobox', { name: 'To' });
  await expect(recipient).toBeInViewport({ ratio: 1 });
  await expect.poll(() => recipient.evaluate(el =>
    [...el.querySelectorAll('span')].every(span => span.scrollWidth <= span.clientWidth + 1))).toBe(true);
  await expect.poll(() => card.evaluate(el => {
    const reader = el.closest('.library-reader')!;
    const box = el.getBoundingClientRect();
    return reader.scrollWidth <= reader.clientWidth + 1 && el.scrollWidth <= el.clientWidth + 1 &&
      [...el.querySelectorAll('textarea, button, [role="combobox"]')].every(control => {
        const rect = control.getBoundingClientRect();
        return rect.left >= box.left && rect.right <= box.right;
      });
  })).toBe(true);
});

test('the writer thread follows the first sent passage across edits and resolves in the tray', async ({ page }) => {
  await page.goto(threadFixture);
  const thread = page.locator('article[data-send-thread="send-answered"]');
  await expect(thread).toHaveCount(1);
  await expect(thread).toContainText(writerReply);
  const marked = () => page.evaluate(() => Array.from(CSS.highlights.get('library-tray-sent-passage') ?? [],
    range => ({ quote: range.toString(), line: range.startContainer.parentElement?.closest('[data-line]')?.getAttribute('data-line') })));
  await expect.poll(marked).toEqual([{ quote: 'adds about 24 ms', line: '11' }, { quote: 'adds about 36 ms', line: '15' }]);

  const tray = await openThreadTray(page);
  const sent = tray.locator('[data-send-id="send-answered"]');
  await expect(sent).toContainText(writerReply);
  const reader = page.locator('.library-reader');
  await reader.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(thread).not.toBeInViewport();
  await sent.getByRole('button', { name: 'Open the thread' }).click();
  await expect(thread).toBeInViewport();
  await expect(thread).toBeFocused();

  const saveNext = () => page.evaluate(() => (window as unknown as { saveVersion(): void }).saveVersion());
  await saveNext();
  await expect.poll(marked).toEqual([{ quote: 'adds about 24 ms', line: '17' }, { quote: 'adds about 36 ms', line: '21' }]);
  await thread.getByRole('button', { name: 'Plan saved version 3' }).click();
  const history = page.getByRole('dialog', { name: pageTitle });
  await expect(history).toContainText('Version 3');
  /* The old version's text centers in its dialog. Only a Library page puts
     the column on the main column's 22 px edge. */
  const gaps = await history.locator('.library-reader-column').evaluate(column => {
    const reader = column.closest('.library-reader')!;
    const left = column.getBoundingClientRect().left - reader.getBoundingClientRect().left - reader.clientLeft;
    return { left, right: reader.clientWidth - left - column.getBoundingClientRect().width };
  });
  expect(gaps.left).toBeGreaterThan(22);
  expect(Math.abs(gaps.left - gaps.right)).toBeLessThanOrEqual(1);
  await expect(history.getByRole('heading', { name: 'Summary', exact: true })).toHaveCount(0);
  await expect(history).toContainText('adds about 24 ms');
  await page.keyboard.press('Escape');

  await saveNext();
  await expect(page.getByRole('heading', { name: 'Text changed since' })).toBeVisible();
  await expect.poll(marked).toEqual([{ quote: 'adds about 36 ms', line: '17' }]);
  await thread.getByRole('button', { name: 'Version 3', exact: true }).click();
  await expect(history).toContainText('adds about 24 ms');
  await page.keyboard.press('Escape');

  await thread.getByRole('button', { name: 'Resolve', exact: true }).click();
  await expect(thread).toBeHidden();
  /* The page's own fold; the tray's Resolved fold counts the send too. */
  const resolved = page.getByLabel('Page', { exact: true }).getByRole('button', { name: /Resolved.*1/ });
  await expect(resolved).toHaveAttribute('aria-expanded', 'false');
  const reopenedTray = await openThreadTray(page);
  const resolvedSends = reopenedTray.getByRole('button', { name: /Resolved/ });
  await resolvedSends.click();
  await expect(sent).toBeVisible();
  await expect(sent.getByRole('button', { name: 'Resolve', exact: true })).toHaveCount(0);
});

test('the writer thread and Sent row render a reply as inactive Markdown', async ({ page }) => {
  await page.goto(threadFixture + '&markup=1');
  const thread = page.locator('article[data-send-thread="send-answered"]');
  const tray = await openThreadTray(page);
  for (const view of [thread, tray.locator('[data-send-id="send-answered"]')]) {
    await expect(view.locator('strong').filter({ hasText: /^24 ms$/ })).toHaveCount(1);
    await expect(view.locator('pre code')).toContainText('{}');
    await expect(view.locator('b').filter({ hasText: 'Raw markup' })).toHaveCount(0);
    await expect(view.locator('form, input, canvas, iframe')).toHaveCount(0);
  }
});

test('the writer thread fits beside its passage in a 600 pixel pane with the right panel closed', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 800 });
  await page.goto(threadFixture);
  /* The panel would leave the text half the pane, so a pane under 720 px
     opens the page with it closed. */
  const toggle = page.getByRole('button', { name: 'Details', exact: true });
  await expect(page.locator('.library-reader')).toBeVisible();
  const pane = await page.locator('.library-page').evaluate(element => element.clientWidth);
  expect(pane).toBeLessThan(720);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.library-panel')).toHaveCount(0);
  const card = page.locator('article[data-send-thread="send-answered"]');
  await expect(card).toContainText(writerReply);
  await card.scrollIntoViewIfNeeded();
  const placement = () => card.evaluate(el => {
    const reader = el.closest('.library-reader')!;
    const first = Array.from(CSS.highlights.get('library-tray-sent-passage') ?? [])[0] as Range | undefined;
    if (!first) return null;
    const marked = first.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return {
      below: Math.abs(box.top - marked.top), beside: box.left >= marked.right,
      fits: box.right <= reader.getBoundingClientRect().right + 1 && reader.scrollWidth <= reader.clientWidth + 1,
    };
  });
  await expect.poll(async () => {
    const box = await placement();
    return box !== null && box.below <= 8 && box.beside && box.fits;
  }).toBe(true);

  /* The user's toggle still opens the panel, at half the pane. */
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect((await page.locator('.library-panel').boundingBox())!.width).toBe(pane / 2);
});

test('the notes go to the selected recipient and an answered start line opens an editable draft', async ({ page }) => {
  await page.goto('/?tray=delivery&item=1');
  const panel = page.locator('[data-tray]');
  await panel.locator('.library-tray-options summary').click();
  await expect(panel.getByRole('radio', { name: /The agent on Fix the flaky login test/ })).toBeChecked();
  await panel.getByRole('radio', { name: /^Coordinator/ }).check();
  await panel.getByRole('radio', { name: 'New work item from these notes' }).check();
  await panel.getByRole('textbox', { name: 'Add a summary (optional)' }).fill('Find the repeated file read.');
  await panel.getByRole('button', { name: 'Send to Coordinator' }).click();
  await expect(panel.locator('[data-send-id="send-new"]')).toContainText('Coordinator');
  const stalled = panel.locator('[data-send-id="send-stalled"]');
  await stalled.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Send to the coordinator' }).click();
  await expect(stalled).toContainText('To Coordinator');
  await panel.locator('[data-send-id="send-answered"]').getByRole('button', { name: 'New work item' }).click();
  await expect(page.getByRole('textbox').first()).toHaveValue('Cache the planner’s file hashes for the duration of each turn.');
});

test("the writer's context in Properties and a note's long file name wrap inside the panel's cards", async ({ page }) => {
  await page.goto('/?tray=delivery&item=1&file=long&context=unknown');
  const inside = async (part: Locator, card: Locator) => {
    expect(await part.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const [partBox, cardBox] = await Promise.all([part.boundingBox(), card.boundingBox()]);
    expect(partBox!.x + partBox!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width);
  };
  const props = page.locator('.library-props');
  const sentence = props.locator('dd > small');
  await expect(sentence).not.toBeEmpty();
  await inside(sentence, props);
  await inside(props.getByRole('button', { name: 'Retry' }), props);
  const tray = page.locator('[data-tray]');
  const file = tray.getByText(/^2026-12-16-planner-reads-pg_[0-9a-f]+\.md:\d+$/);
  await expect(file).toBeVisible();
  await inside(file, tray);
});

test('a Codex engine send above its formatted limit stays in the tray', async ({ page }) => {
  await page.goto('/?tray=delivery&item=1&oversize=1');
  const panel = page.locator('[data-tray]');
  await expect(panel.getByRole('status')).toContainText(/The message is/);
  await expect(panel.getByRole('button', { name: /^Send to/ })).toBeDisabled();
});
