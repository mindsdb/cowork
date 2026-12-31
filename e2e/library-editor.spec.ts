import { test, expect, type Page } from '@playwright/test';
import type { PageVersionDetail } from '../src/renderer/cowork/factory/library/pages';
import enLibrary from '../src/shared/i18n/locales/en/factoryLibrary.json';
import frLibrary from '../src/shared/i18n/locales/fr/factoryLibrary.json';
import deLibrary from '../src/shared/i18n/locales/de/factoryLibrary.json';
import jaLibrary from '../src/shared/i18n/locales/ja/factoryLibrary.json';
import enShell from '../src/shared/i18n/locales/en/shell.json';
import frShell from '../src/shared/i18n/locales/fr/shell.json';
import deShell from '../src/shared/i18n/locales/de/shell.json';
import jaShell from '../src/shared/i18n/locales/ja/shell.json';
import { box, button, editorBox, nextFrames } from './helpers/library-page';

/* happy-dom runs no CodeMirror input and lays nothing out, so whether the
   Library page's editor takes typed keys, saves the file's exact bytes on
   Cmd-S, and takes in a version someone else saved while the user edits,
   needs a real browser and the real LibraryPage. library-follow.spec.ts
   holds what stays in place on screen as such a version comes in.
   editor-pages.ts answers the page's routes as the sidecar does and puts the
   hooks these tests call on `window`. Its page drops focus from a button a
   mouse clicks a frame later, as the app's shell does, so a click here leaves
   focus where it leaves it in the app. */

/* Where the window keeps Clock test's draft, by the version it builds on. */
const DRAFT_KEY = 'cowork:library-page-draft:page-clock:';

const titleRow = (page: Page) => page.locator('.library-page-title');
const savedMark = (page: Page) => titleRow(page).getByText('Saved', { exact: true });
const savingMark = (page: Page) => titleRow(page).getByText('Saving…', { exact: true });
const firstLine = (page: Page) => editorBox(page).locator('.cm-line').first();
const storedDraft = (page: Page, version = 5) => page.evaluate(key => localStorage.getItem(key), DRAFT_KEY + version);
const postedBases = (page: Page) => page.evaluate(() => window.posts.map(post => post.base_version));
/* The editor's text as its document holds it: live preview hides marks and
   draws blocks, so the DOM's text is no longer the source. */
const editorText = (page: Page) => page.evaluate(() => window.editorText());

/* The shell blurs the button that a click pressed a frame later. */
const afterShellBlur = nextFrames;

/* Whether the page took each Cmd-S the test pressed: its handler prevents
   the key's default. */
interface SaveKeyProbe {
  saveKeysTaken: boolean[];
}

async function watchSaveKeys(page: Page) {
  await page.evaluate(() => {
    const probe = window as unknown as SaveKeyProbe;
    probe.saveKeysTaken = [];
    window.addEventListener('keydown', event => {
      if (event.key.toLowerCase() === 's' && (event.metaKey || event.ctrlKey)) probe.saveKeysTaken.push(event.defaultPrevented);
    });
  });
}
const saveKeysTaken = (page: Page) => page.evaluate(() => (window as unknown as SaveKeyProbe).saveKeysTaken);

/* What the page records of its status regions: each region as it mounts,
   with the animation frames run so far and whether it mounted empty, and the
   frames run so far when a line first arrives in it. */
interface StatusProbe {
  frames: number;
  statusLog: { region: Element; mounted: number; empty: boolean; filled?: number }[];
}

/* Counts the animation frames the page runs, and logs every status region
   that mounts and when its first line arrives. The count goes up first in
   each frame, ahead of any callback a region asked for after it mounted. */
async function watchStatusRegions(page: Page) {
  await page.evaluate(() => {
    const probe = window as unknown as StatusProbe;
    probe.frames = 0;
    probe.statusLog = Array.from(document.querySelectorAll('[role="status"]'), region =>
      ({ region, mounted: 0, empty: region.childNodes.length === 0 }));
    const tick = () => {
      probe.frames += 1;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          const regions = [...(node.matches('[role="status"]') ? [node] : []), ...node.querySelectorAll('[role="status"]')];
          for (const region of regions) {
            probe.statusLog.push({ region, mounted: probe.frames, empty: region.childNodes.length === 0 });
          }
        }
        const entry = probe.statusLog.find(logged => logged.region === record.target);
        if (entry && entry.filled === undefined && record.addedNodes.length > 0) entry.filled = probe.frames;
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
}

/* Give the editor keyboard focus without changing its initial selection. */
async function edit(page: Page, path: string) {
  await page.goto(path);
  await expect(editorBox(page)).toBeVisible();
  await expect(editorBox(page)).not.toBeFocused();
  await editorBox(page).focus();
  await expect(editorBox(page)).toBeFocused();
}

/* The clash between Clock test's last paragraph and Build's change of it. */
const clashLine = (page: Page) => editorBox(page).locator('.library-clash-line');
const YOUR_SENTENCE = ' Then log it every hour.';
const BUILD_SENTENCE = ' Checked again on the build host.';

/* Types a sentence at the end of Clock test's last paragraph, where Build's
   next version adds one of its own, so the two clash. */
async function openClash(page: Page) {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('End');
  await page.keyboard.type(YOUR_SENTENCE);
  await page.evaluate(() => window.agentSaves());
  await expect(clashLine(page)).toHaveCount(1);
}

/* Keep the same stored versions and images while reopening the last version
   in the reader, as when the file on disk becomes unreadable. */
async function readSavedVersion(page: Page) {
  await page.keyboard.press('ControlOrMeta+s');
  await expect(savedMark(page)).toBeVisible();
  await page.evaluate(() => window.closePage());
  await expect(editorBox(page)).toHaveCount(0);
  await page.evaluate(() => window.openPage(true));
  await expect(page.locator('.library-reader')).toBeVisible();
}

for (const [name, text, base] of [
  ['findings', 'Set the poll interval to 64 s and watch the drift for a day.', 5],
  ['note', 'Start with the runner that failed last.', 2],
] as const) {
  test(`the ${name} page opens unfocused and a click lets you type and save in place`, async ({ page }) => {
    await page.goto(`/?editor=${name}`);
    const editor = editorBox(page);
    await expect(editor).toContainText(text);
    await expect(editor).not.toBeFocused();
    await expect(page.locator('.library-reader')).toHaveCount(0);
    await expect(page.getByRole('group', { name: 'View', exact: true })).toHaveCount(0);
    for (const label of ['Read', 'Edit', 'Save', 'Done', 'Mark unread']) await expect(button(page, label)).toHaveCount(0);
    await editor.locator('.cm-line', { hasText: text }).click();
    await expect(editor).toBeFocused();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('Saved from the editor.');
    await expect(button(page, 'Save')).toHaveCount(0);
    await expect(savedMark(page)).toBeVisible();
    expect(await postedBases(page)).toEqual([base]);
    await expect(editor).toBeFocused();
    await page.evaluate(() => window.closePage());
    await expect(editor).toHaveCount(0);
    await page.evaluate(() => window.openPage());
    await expect(editor).toContainText('Saved from the editor.');
    await expect(editor).not.toBeFocused();
    expect(await postedBases(page)).toEqual([base]);
  });
}

test('Z opens a reminder on the page and types a letter once the editor takes focus', async ({ page }) => {
  await page.goto('/?editor=findings');
  await expect(editorBox(page)).toBeVisible();
  await page.keyboard.press('z');
  await expect(page.locator('body')).toHaveAttribute('data-reminded', 'page-clock');
  await page.evaluate(() => { delete document.body.dataset.reminded; });
  await firstLine(page).click();
  await page.keyboard.press('End');
  await page.keyboard.press('z');
  expect(await editorText(page)).toMatch(/^# Clock testz\n/);
  await expect(page.locator('body')).not.toHaveAttribute('data-reminded');
});

test('reading, scrolling and moving the caret do not write, and saving waits 1.5 seconds from the last edit and the response', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.goto('/?editor=crlf');
  const editor = editorBox(page);
  await expect(editor).toBeVisible();
  await page.locator('.cm-scroller').hover();
  await page.mouse.wheel(0, 600);
  await expect.poll(() => page.locator('.cm-scroller').evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await expect(editor).not.toBeFocused();
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('ArrowLeft');
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  await page.clock.runFor(1_600);
  expect(await postedBases(page)).toEqual([]);
  await page.evaluate(() => window.holdNextSave());
  await page.keyboard.type('x');
  await page.clock.runFor(1_000);
  await expect(savingMark(page)).toBeVisible();
  await page.keyboard.type('y');
  await page.clock.runFor(1_499);
  expect(await postedBases(page)).toEqual([]);
  await page.clock.runFor(1);
  await expect.poll(() => postedBases(page)).toEqual([1]);
  await expect(savingMark(page)).toBeVisible();
  await expect(savedMark(page)).toHaveCount(0);
  await page.evaluate(() => window.releaseSave());
  await page.clock.runFor(100);
  await expect(savedMark(page)).toBeVisible();
  await page.clock.runFor(2_000);
  expect(await postedBases(page)).toEqual([1]);
  expect(await page.evaluate(() => window.posts[0].body_markdown)).toContain('xy');
  await page.clock.resume();
});

test('leaving with a pending edit flushes it even before the idle delay', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await edit(page, '/?editor=findings');
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  await page.keyboard.type('Before leaving. ');
  expect(await postedBases(page)).toEqual([]);
  await page.evaluate(() => window.closePage());
  await expect(editorBox(page)).toHaveCount(0);
  await expect.poll(() => postedBases(page)).toEqual([5]);
  await page.clock.runFor(2_000);
  await page.clock.resume();
  await page.evaluate(() => window.openPage());
  await expect(editorBox(page)).toContainText('Before leaving.');
  expect(await postedBases(page)).toEqual([5]);
  expect(await storedDraft(page)).toBeNull();
});

test('the Markdown button, menu and keyboard shortcut share the document, selection and undo history', async ({ page }) => {
  await edit(page, '/?editor=findings');
  const editor = editorBox(page);
  const node = await editor.elementHandle();
  const before = await editorText(page);
  const toggle = button(page, 'View Markdown');
  const actions = page.locator('.factory-pills-row__actions').getByRole('button');
  await expect(actions).toHaveCount(2);
  await expect(actions.first()).toHaveAccessibleName('View Markdown');
  await expect(actions.last()).toHaveAccessibleName('Details');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(toggle).toHaveAttribute('aria-keyshortcuts', /^(Control|Meta)\+Shift\+M$/);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('x');
  const caret = await page.evaluate(() => window.editorCaret());
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(firstLine(page)).toHaveText('# Clock test');
  await expect(page.locator('.cm-lp-block')).toHaveCount(0);
  await titleRow(page).getByRole('button', { name: 'More actions' }).click();
  const menu = page.getByRole('menu');
  await expect(menu.getByText('Mark unread', { exact: true })).toHaveCount(0);
  const source = menu.getByRole('menuitem', { name: /View Markdown/ });
  await expect(source).toContainText(/(?:Ctrl\+Shift\+|⌘⇧)M/);
  await source.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(firstLine(page)).toHaveText('Clock test');
  await editor.focus();
  await page.keyboard.press('ControlOrMeta+Shift+m');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('ControlOrMeta+Shift+m');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  expect(await node!.evaluate(el => el.isConnected)).toBe(true);
  expect(await page.evaluate(() => window.editorCaret())).toEqual(caret);
  expect(await editorText(page)).toBe(before + 'x');
  await page.keyboard.press('ControlOrMeta+z');
  expect(await editorText(page)).toBe(before);
});

test('Mark unread is available from the menu on a read page', async ({ page }) => {
  await page.goto('/?editor=login');
  await expect(editorBox(page)).toBeVisible();
  await expect(button(page, 'Mark unread')).toHaveCount(0);
  await titleRow(page).getByRole('button', { name: 'More actions' }).click();
  const menu = page.getByRole('menu');
  await expect(menu).toContainText(/Remind me later.*Mark unread.*Copy address/s);
  await menu.getByText('Mark unread', { exact: true }).click();
  await expect(page.locator('body')).toHaveAttribute('data-marked-unread', 'page-login');
  expect(await postedBases(page)).toEqual([]);
});

test('a Library link opens the linked page without editing either document', async ({ page }) => {
  await page.goto('/?editor=findings&links');
  const editor = editorBox(page);
  await expect(editor).not.toBeFocused();
  await editor.getByRole('link', { name: 'Other finding', exact: true }).click();
  await expect(titleRow(page).getByRole('heading')).toHaveText('Why the planner re-reads every file');
  await expect(page.locator('.library-reader')).toBeVisible();
  expect(await postedBases(page)).toEqual([]);
});

test('an untouched page follows a newer version without taking focus or saving it again', async ({ page }) => {
  await page.goto('/?editor=findings');
  await expect(editorBox(page)).toContainText('The clock drifts');
  await page.evaluate(() => window.agentSaves());
  await expect(editorBox(page)).toContainText('Checked again on the build host.');
  await expect(editorBox(page)).not.toBeFocused();
  await expect(clashLine(page)).toHaveCount(0);
  expect(await postedBases(page)).toEqual([]);
});

test('a clash holds the edit out of every save: after a pause, on Cmd-S and when leaving', async ({ page }) => {
  await page.clock.install();
  await openClash(page);
  await expect(titleRow(page)).toContainText(enLibrary.edit.waitsOnClash);
  /* Each wait is longer than the 1.5 s that an edit waits before it saves. */
  await page.clock.fastForward(2_000);
  await page.keyboard.type(' And on Sunday.');
  await page.clock.fastForward(2_000);
  await page.keyboard.press('ControlOrMeta+s');
  await page.clock.fastForward(2_000);
  await expect(clashLine(page)).toHaveCount(1);
  await expect(titleRow(page)).toContainText(enLibrary.edit.waitsOnClash);
  expect(await postedBases(page)).toEqual([]);
  await page.evaluate(() => window.closePage());
  await expect(editorBox(page)).toHaveCount(0);
  await page.clock.fastForward(2_000);
  expect(await postedBases(page)).toEqual([]);
  expect(await storedDraft(page, 6)).toContain('Then log it every hour. And on Sunday.');
});

test('Retry sends the unconfirmed edit again with its original id and clears the local draft on success', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.evaluate(() => window.failNextSave('network'));
  await page.keyboard.type('Try again. ');
  const failure = titleRow(page).getByText('Not saved: Cowork can’t reach the Library', { exact: true });
  await expect(failure).toBeVisible();
  expect(await storedDraft(page)).toContain('Try again.');
  await titleRow(page).getByRole('button', { name: 'Retry' }).click();
  await expect(savedMark(page)).toBeVisible();
  await expect(failure).toHaveCount(0);
  const posts = await page.evaluate(() => window.posts);
  expect(posts).toHaveLength(2);
  expect(posts[1]).toEqual(posts[0]);
  expect(posts[1].body_markdown).toBe(await editorText(page));
  expect(await storedDraft(page)).toBeNull();
});

test('the editor draws the image until clicked, and the saved version reads the file again', async ({ page }) => {
  const markdown = '![CI trace](../images/small.png)';
  const fileReads = () => page.evaluate(() => (window as unknown as { imageRequests: string[] }).imageRequests);
  const image = page.getByRole('img', { name: 'CI trace', exact: true });
  /* The image's URL and width once its bytes decode, which fails on a revoked URL. */
  const decoded = () => image.evaluate(async element => {
    const img = element as HTMLImageElement;
    await img.decode();
    return { src: img.src, width: img.naturalWidth };
  });
  await page.goto('/?editor=image&readonly');
  await expect(image).toBeVisible();
  const first = await decoded();
  expect(first).toEqual({ src: expect.stringMatching(/^blob:/), width: 120 });
  expect(await fileReads()).toEqual(['images/small.png']);
  await page.evaluate(() => window.makeWritable());

  const editor = editorBox(page);
  await expect(editor).toBeVisible();
  await expect(editor).not.toBeFocused();
  const drawn = editor.locator('.cm-lp-block[data-lp-kind="image"]').getByRole('img', { name: 'CI trace', exact: true });
  await expect(drawn).toBeVisible();
  await expect(editor).not.toContainText(markdown);
  expect(await editorText(page)).toBe('# Screens from the CI run\n\nBefore the trace.\n\n' + markdown + '\n\nThe upload step failed.\n');
  /* A click puts the caret in the image's line, which shows its Markdown. */
  await drawn.click();
  await expect(drawn).toHaveCount(0);
  await expect(editor.locator('.cm-line').filter({ hasText: 'CI trace' })).toHaveText(markdown);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('Checked on the CI runner.');
  /* The caret left the image's line, so it draws again. */
  await expect(drawn).toBeVisible();
  const readsBeforeRead = (await fileReads()).length;

  await readSavedVersion(page);
  await expect(page.locator('.library-reader')).toContainText('Checked on the CI runner.');
  await expect.poll(() => page.evaluate(() => window.posts.map(post => post.body_markdown))).toEqual([
    '# Screens from the CI run\n\nBefore the trace.\n\n' + markdown + '\n\nThe upload step failed.\nChecked on the CI runner.',
  ]);
  /* The page reads the saved version and asks for the image again, since a
     save can rewrite its file in place. */
  await expect.poll(async () => (await fileReads()).length).toBeGreaterThan(readsBeforeRead);
  await expect.poll(() => image.getAttribute('src')).not.toBe(first.src);
  const again = await decoded();
  expect(again).toEqual({ src: expect.stringMatching(/^blob:/), width: 120 });
  expect(new Set(await fileReads())).toEqual(new Set(['images/small.png']));
});

test('Cmd-S saves the file\'s own bytes, its byte order mark and CRLF line breaks, with only the changed word new', async ({ page }) => {
  await edit(page, '/?editor=crlf');
  await page.keyboard.press('ControlOrMeta+Home');
  for (let line = 1; line < 40; line += 1) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  for (let letter = 0; letter < 'amber'.length; letter += 1) await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.type('violet');
  await expect(editorBox(page).locator('.cm-line').filter({ hasText: 'Line 40:' }))
    .toHaveText('- Line 40: the clock read 40 ms, and the light turned violet.');

  await page.evaluate(() => window.holdNextSave());
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => page.evaluate(() => window.posts.length)).toBe(1);
  await expect(savingMark(page)).toBeVisible();
  await expect(savedMark(page)).toHaveCount(0);
  await page.evaluate(() => window.releaseSave());
  await expect(savedMark(page)).toBeVisible();

  const posted = await page.evaluate(async () => {
    const response = await fetch('/api/v1/factory/library/pages/page-line-endings/versions/1');
    const stored: PageVersionDetail = await response.json();
    const [save] = window.posts;
    const sent = Array.from(new TextEncoder().encode(save.body_markdown));
    const expected = Array.from(new TextEncoder().encode(stored.body_markdown.replace('amber', 'violet')));
    return {
      base: save.base_version,
      storedHoldsAmberOnce: stored.body_markdown.split('amber').length === 2,
      byteOrderMark: save.body_markdown.startsWith('﻿'),
      crlfLines: save.body_markdown.split('\r\n').length - 1,
      otherLineBreaks: /\r(?!\n)|(?<!\r)\n/.test(save.body_markdown),
      sameLength: sent.length === expected.length,
      firstDifferentByte: sent.findIndex((byte, index) => byte !== expected[index]),
    };
  });
  expect(posted).toEqual({
    base: 1, storedHoldsAmberOnce: true, byteOrderMark: true, crlfLines: 200, otherLineBreaks: false,
    sameLength: true, firstDifferentByte: -1,
  });
});

test('h, n, ] and Shift-C typed in the editor go into the text and open nothing', async ({ page }) => {
  await edit(page, '/?editor=findings');
  const opened = page.locator([
    '[role="dialog"]', '[role="alertdialog"]', '[role="menu"]', '[role="listbox"]', '[role="tooltip"]',
    '[role="region"]', '[role="complementary"]', '[aria-expanded="true"]',
  ].join(', '));
  const before = await opened.count();
  await page.keyboard.press('ControlOrMeta+Home');
  for (const key of ['h', 'n', ']', 'Shift+C']) await page.keyboard.press(key);

  await expect(firstLine(page)).toHaveText('hn]C# Clock test');
  await expect(editorBox(page)).toBeFocused();
  await expect(opened).toHaveCount(before);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('menu')).toHaveCount(0);
});

test('a version Build saves while you type joins the text by itself, and Cmd-Z takes back your typing alone', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+Home');
  const top = (await box(firstLine(page))).y;
  await page.keyboard.type('A note');
  await page.evaluate(() => window.agentSaves());
  await page.keyboard.type(' from you. ');
  await expect.poll(() => editorText(page)).toContain('watch the drift for a day.' + BUILD_SENTENCE);
  await expect(firstLine(page)).toHaveText('A note from you. # Clock test');
  expect(await page.evaluate(() => window.editorCaret())).toEqual({ line: 1, column: 'A note from you. '.length });
  /* No line over the text names the version, so the text stays where it is. */
  expect((await box(firstLine(page))).y).toBe(top);
  await expect(clashLine(page)).toHaveCount(0);

  /* The second Cmd-Z has nothing of the user's left to take back. */
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.press('ControlOrMeta+z');
  const joined = await editorText(page);
  expect(joined).toMatch(/^# Clock test\n/);
  expect(joined).toContain(BUILD_SENTENCE);
  await page.keyboard.type('Typed again. ');
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => page.evaluate(() => window.posts.at(-1)?.body_markdown)).toBe('Typed again. ' + joined);
  expect((await postedBases(page))[0]).toBe(6);
});

test('a save that raced Build takes Build\'s version in, and one more save holds both', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.evaluate(() => window.holdNextSave());
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.type('A note from you. ');
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => postedBases(page)).toEqual([5]);
  await page.evaluate(() => {
    window.agentSaves();
    window.releaseSave();
  });
  await expect.poll(() => postedBases(page)).toEqual([5, 7]);
  await expect(savedMark(page)).toBeVisible();
  const text = await editorText(page);
  expect(text).toMatch(/^A note from you\. # Clock test\n/);
  expect(text).toContain(BUILD_SENTENCE);
  expect(await page.evaluate(() => window.posts[1].body_markdown)).toBe(text);
});

/* Chromium updates its accessibility tree once a frame, as the frame renders,
   so a line a screen reader reads as news arrives in a region that a frame
   already rendered empty. The region asks for two frames after it mounts and
   then shows the line: the first renders it empty. The race line shows over
   the reader, which takes the editor's place, region and all, once the file
   takes no more saves. */
test('a save that raced Build renders its status region empty in a frame before the race line arrives', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.evaluate(() => window.holdNextSave());
  await page.keyboard.type('A note from you. ');
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => postedBases(page)).toEqual([5]);
  await watchStatusRegions(page);
  await page.evaluate(() => {
    window.agentSaves();
    window.makeReadOnly();
    window.releaseSave();
  });
  const region = await page.getByRole('status').filter({ hasText: '2 versions were saved at once, 6 and 7. Both are kept.' })
    .elementHandle();
  await expect(page.locator('.library-reader')).toBeVisible();
  const logged = await region!.evaluate(element => {
    const entry = (window as unknown as StatusProbe).statusLog.find(found => found.region === element);
    return entry && { mounted: entry.mounted, empty: entry.empty, filled: entry.filled };
  });
  expect(logged).toBeDefined();
  expect(logged!.empty).toBe(true);
  expect(logged!.filled).toBeGreaterThanOrEqual(logged!.mounted + 2);
});

test('a clash shows both paragraphs side by side in the text, under a line that says who saved what', async ({ page }) => {
  await openClash(page);
  await expect(clashLine(page)).toContainText(
    'Build saved version 6 while you were typing. Its change to this paragraph clashes with yours.');
  const ours = page.getByRole('group', { name: 'Your text · not saved', exact: true });
  const theirs = page.getByRole('group', { name: 'Version 6 · Build', exact: true });
  await expect(ours.locator('.library-clash__yours')).toHaveText('Set the poll interval to 64 s and watch the drift for a day.' + YOUR_SENTENCE);
  await expect(theirs).toContainText('Set the poll interval to 64 s and watch the drift for a day.' + BUILD_SENTENCE);
  const [line, left, right] = [await box(clashLine(page)), await box(ours.locator('.library-clash__yours')), await box(theirs)];
  expect(left.y).toBeGreaterThan(line.y + line.height);
  expect(right.y).toBeGreaterThan(line.y + line.height);
  expect(right.x).toBeGreaterThanOrEqual(left.x + left.width - 1);
  expect(right.y).toBeLessThan(left.y + left.height);
  expect(left.y).toBeLessThan(right.y + right.height);
});

/* The shell drops focus from a button that a mouse clicked, a frame later. */
for (const { name, kept, dropped } of [
  { name: 'Keep yours', kept: YOUR_SENTENCE, dropped: BUILD_SENTENCE },
  { name: 'Use Build’s', kept: BUILD_SENTENCE, dropped: YOUR_SENTENCE },
]) {
  test(`${name} closes the clash and gives the text the focus, so the next keys land there and one save goes out`, async ({ page }) => {
    await openClash(page);
    await button(page, name).click();
    await expect(clashLine(page)).toHaveCount(0);
    await afterShellBlur(page);
    await expect(editorBox(page)).toBeFocused();
    await page.keyboard.press('End');
    await page.keyboard.type(' Typed on.');
    await page.keyboard.press('ControlOrMeta+s');
    await expect(savedMark(page)).toBeVisible();
    const text = await editorText(page);
    expect(text).toContain('watch the drift for a day.' + kept + ' Typed on.\n');
    expect(text).not.toContain(dropped);
    const posts = await page.evaluate(() => window.posts);
    expect(posts.map(post => post.base_version)).toEqual([6]);
    expect(posts[0].body_markdown).toBe(text);
  });
}

test('Show diff puts both versions side by side and hands focus to Back to the draft, which brings the clash and the caret back', async ({ page }) => {
  await openClash(page);
  const caret = await page.evaluate(() => window.editorCaret());
  await button(page, 'Show diff').click();
  const [left, right] = [
    await box(page.getByRole('heading', { name: 'Your draft', exact: true })),
    await box(page.getByRole('heading', { name: 'Version 6 · Build', exact: true })),
  ];
  expect(right.x).toBeGreaterThanOrEqual(left.x + left.width - 1);
  expect(Math.abs(right.y - left.y)).toBeLessThanOrEqual(1);
  await expect(editorBox(page)).toBeHidden();
  await expect(page.locator('.cm-merge-a .cm-clashLine')).toContainText('watch the drift for a day.' + YOUR_SENTENCE);
  await expect(page.locator('.cm-merge-b .cm-clashLine')).toContainText('watch the drift for a day.' + BUILD_SENTENCE);

  /* Focus enters the region that the diff's line names. */
  await afterShellBlur(page);
  await expect(page.getByRole('region', { name: 'You and Build changed the same lines. Each clash is marked.', exact: true })
    .getByRole('button', { name: 'Back to the draft', exact: true })).toBeFocused();
  await watchSaveKeys(page);
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => saveKeysTaken(page)).toEqual([true]);
  await page.keyboard.press('Enter');
  await expect(editorBox(page)).toBeFocused();
  await expect(clashLine(page)).toBeVisible();
  expect(await page.evaluate(() => window.editorCaret())).toEqual(caret);
  await page.keyboard.type(' Typed on.');
  expect(await editorText(page)).toContain(YOUR_SENTENCE + ' Typed on.\n');
  expect(await postedBases(page)).toEqual([]);
});

test('a clash that opens leaves focus in another pane the user clicked, so the next keys land there', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('End');
  await page.keyboard.type(YOUR_SENTENCE);
  /* A text box outside the page stands in for the workspace's other pane. */
  await page.evaluate(() => {
    const other = document.createElement('textarea');
    other.setAttribute('aria-label', 'Other pane');
    other.style.cssText = 'position:fixed;right:0;bottom:0;width:200px;height:60px';
    document.body.append(other);
  });
  const other = page.getByRole('textbox', { name: 'Other pane', exact: true });
  await other.click();
  await page.keyboard.type('abc');
  await page.evaluate(() => window.agentSaves());
  await expect(clashLine(page)).toBeVisible();
  await afterShellBlur(page);
  await expect(other).toBeFocused();
  await page.keyboard.type(' d');
  await expect(other).toHaveValue('abc d');
  await expect(clashLine(page)).toBeVisible();
});

test('Retry on a version that couldn\'t be read gives the text the focus, so the next keys and Cmd-S save it with that version', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.type('A note from you. ');
  /* Build's version builds on version 3, whose text the page reads first. */
  await page.evaluate(() => {
    window.failVersionReads(true);
    window.agentSaves(window.editorText().replace('A note from you. ', '').replace('2 s an hour', '3 s an hour'), undefined, 3);
  });
  const failed = page.getByText(/Couldn't load the versions to merge\. Try again\.$/);
  await expect(failed).toBeVisible();
  await expect(titleRow(page)).toContainText(enLibrary.edit.waitForMerge);
  expect(await postedBases(page)).toEqual([]);
  await page.evaluate(() => window.failVersionReads(false));
  await button(page, 'Retry').click();
  await expect(editorBox(page)).toContainText('3 s an hour');
  await expect(failed).toBeHidden();
  await afterShellBlur(page);
  await expect(editorBox(page)).toBeFocused();
  await page.keyboard.type('Typed on. ');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(savedMark(page)).toBeVisible();
  await expect(firstLine(page)).toHaveText('A note from you. Typed on. # Clock test');
  expect((await postedBases(page))[0]).toBe(6);
  expect(await page.evaluate(() => window.posts.at(-1)?.body_markdown)).toBe(await editorText(page));
});

for (const [name, control] of [
  ['the right panel\'s toggle', (page: Page) => button(page, 'Details')],
  ['the Page tab', (page: Page) => page.getByRole('tab', { name: 'Page', exact: true })],
] as const) {
  test(`${name} keeps focus after a click, so Cmd-S with no other click saves the draft`, async ({ page }) => {
    await edit(page, '/?editor=findings');
    await page.keyboard.press('ControlOrMeta+Home');
    await page.keyboard.type('A note from you. ');
    await control(page).click();
    await afterShellBlur(page);
    await expect(control(page)).toBeFocused();
    await page.keyboard.press('ControlOrMeta+s');
    await expect(savedMark(page)).toBeVisible();
    expect(await postedBases(page)).toEqual([5]);
  });
}

test('Details keeps focus after a failed autosave, so Cmd-S retries the draft without another click', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.type('A note from you. ');
  await page.evaluate(() => window.failNextSave('network'));
  await button(page, 'Details').click();
  await expect(page.getByText('Not saved: Cowork can’t reach the Library', { exact: true })).toBeVisible();
  await afterShellBlur(page);
  await expect(button(page, 'Details')).toBeFocused();
  await expect(button(page, 'Retry')).toBeVisible();
  await expect(firstLine(page)).toHaveText('A note from you. # Clock test');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(savedMark(page)).toBeVisible();
  expect(await postedBases(page)).toEqual([5, 5]);
});

test('Details keeps focus after a click, and the page takes Cmd-S there with nothing left to save', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.type('A note from you. ');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(savedMark(page)).toBeVisible();
  await button(page, 'Details').click();
  await afterShellBlur(page);
  await expect(button(page, 'Details')).toBeFocused();
  await watchSaveKeys(page);
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => saveKeysTaken(page)).toEqual([true]);
  expect(await postedBases(page)).toEqual([5]);
});

test('a selection from Build\'s heading into its clash copies the lines without the clash label', async ({ page }) => {
  await openClash(page);
  await button(page, 'Show diff').click();
  const heading = page.getByRole('heading', { name: 'Version 6 · Build', exact: true });
  const theirClash = page.locator('.cm-merge-b .cm-clashLine').last();
  await expect(theirClash).toBeVisible();
  /* The label is still read before the clash. */
  await expect(page.locator('.cm-merge-b').getByText('Clash:')).toHaveCount(1);

  const [from, to] = [await box(heading), await box(theirClash)];
  await page.mouse.move(from.x + 1, from.y + from.height / 2);
  await page.mouse.down();
  /* The clash's line wraps, so the drag ends on its last row. */
  await page.mouse.move(to.x + to.width - 2, to.y + to.height - 4, { steps: 8 });
  await page.mouse.up();
  const copied = await page.evaluate(() => getSelection()?.toString() ?? '');
  expect(copied).toContain('Checked again on the build host.');
  expect(copied).not.toContain('Clash:');
});

test('a draft outlives a reload, opens restored with Discard, and Discard opens the stored text', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.type('Kept across a reload. ');
  await expect.poll(() => storedDraft(page)).toContain('Kept across a reload. # Clock test');

  await page.reload();
  await expect(editorBox(page)).toBeVisible();
  await expect(editorBox(page)).not.toBeFocused();
  const restored = page.getByText(/^Unsaved draft restored from /);
  await expect(restored).toBeVisible();
  await expect(firstLine(page)).toHaveText('Kept across a reload. # Clock test');

  await button(page, 'Discard').click();
  await expect(restored).toBeHidden();
  await expect(editorBox(page)).toBeFocused();
  /* The heading draws as one, its `# ` hidden, and the source keeps it. */
  await expect(firstLine(page)).toHaveText('Clock test');
  await expect(firstLine(page)).toHaveClass(/\bcm-lp-h1\b/);
  expect(await editorText(page)).toMatch(/^# Clock test\n\n/);
  await expect(editorBox(page)).not.toContainText('Kept across a reload.');
  await expect.poll(() => storedDraft(page)).toBeNull();
  expect(await page.evaluate(() => window.posts.length)).toBe(0);
});

test('a save refused for want of the window proof says why, offers Retry and keeps the draft', async ({ page }) => {
  await edit(page, '/?editor=findings&proof=missing');
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.type('Refused but kept. ');
  await page.keyboard.press('ControlOrMeta+s');

  const notSaved = page.getByText('Not saved: this window can’t prove it may write', { exact: true });
  await expect(notSaved).toBeVisible();
  await expect(button(page, 'Retry')).toBeVisible();
  await expect(firstLine(page)).toHaveText('Refused but kept. # Clock test');
  await expect.poll(() => storedDraft(page)).toContain('Refused but kept. # Clock test');

  await button(page, 'Retry').click();
  await expect.poll(() => page.evaluate(() => window.posts.length)).toBe(2);
  await expect(notSaved).toBeVisible();
  expect(await storedDraft(page)).toContain('Refused but kept. # Clock test');
});

test('an edit outside Cowork while you edit joins the text, and its label names it', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.type('Typed before the outside edit. ');
  await page.evaluate(() => window.outsideEdit());
  const changed = editorBox(page).locator('.library-changed');
  await expect(changed).toHaveText(/watch the drift for a day\. Your editor, just now: Edited in another app\.$/);
  expect(await editorText(page)).toContain('Typed before the outside edit. ');
  await expect(editorBox(page)).toBeFocused();
});

const right = (found: { x: number; width: number }) => found.x + found.width;
const bottom = (found: { y: number; height: number }) => found.y + found.height;
const center = (found: { y: number; height: number }) => found.y + found.height / 2;

/* Leaves the page's right panel closed. A pane under 720 px opens the page
   with the panel closed, and its toggle opens it at half the pane, so the
   toggle stays in the main column, then closes it again. A wider pane
   opens the page with the panel, which the toggle closes. */
async function closePanel(page: Page, frame: number) {
  const panel = page.locator('.library-panel');
  const toggle = page.locator('.library-page .factory-pills-row__actions button[aria-expanded]');
  if (frame < 720) {
    await expect(panel).toHaveCount(0);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    expect((await box(panel)).width).toBe(frame / 2);
    expect(right(await box(toggle))).toBeLessThanOrEqual(right(await box(page.locator('.library-page__col'))) + 0.5);
  }
  await toggle.click();
  await expect(panel).toHaveCount(0);
}

/* A split workspace can leave the main column just 300 px. Check the
   localized save text and Retry in the title, including long failures. */
for (const { locale, library, shell, frame, panelOpen, failure, line } of [
  {
    locale: 'en', library: enLibrary, shell: enShell, frame: 885, panelOpen: false, failure: 'network',
    line: enLibrary.edit.notSaved.replace('{reason}', enLibrary.edit.reasons.unreachable),
  },
  {
    locale: 'en', library: enLibrary, shell: enShell, frame: 885, panelOpen: true, failure: 'network',
    line: enLibrary.edit.notSaved.replace('{reason}', enLibrary.edit.reasons.unreachable),
  },
  {
    locale: 'fr', library: frLibrary, shell: frShell, frame: 885, panelOpen: true, failure: 405,
    line: frLibrary.edit.notSaved.replace('{reason}', frLibrary.edit.reasons.outdated),
  },
  {
    locale: 'de', library: deLibrary, shell: deShell, frame: 440, panelOpen: false, failure: 405,
    line: deLibrary.edit.notSaved.replace('{reason}', deLibrary.edit.reasons.outdated),
  },
  {
    locale: 'ja', library: jaLibrary, shell: jaShell, frame: 300, panelOpen: false, failure: null,
    line: jaLibrary.edit.quietSaved,
  },
] as const) {
  const pane = `a ${frame} px pane${panelOpen ? ' beside the right panel' : ''}`;
  test(`the ${locale} save text fits beside the title or below it in ${pane}`, async ({ page }) => {
    await page.goto(`/?editor=findings&frame=${frame}x782&locale=${locale}`);
    const editor = page.getByRole('textbox', { name: library.edit.editorLabel, exact: true });
    await expect(editor).toBeVisible();
    if (!panelOpen) await closePanel(page, frame);
    await expect(page.locator('.library-panel')).toHaveCount(panelOpen ? 1 : 0);
    await editor.focus();
    const row = titleRow(page);
    const more = row.getByRole('button', { name: shell.ui.actionBar.moreActions, exact: true });
    const status = row.locator('[aria-live="polite"]');
    await expect(status).toHaveText(library.edit.quietSaved);
    const rightEdge = right(await box(more));
    if (failure !== null) await page.evaluate(mode => window.failNextSave(mode), failure);
    await page.keyboard.type('x');
    await expect(status).toHaveText(library.edit.quietSaving);
    expect(right(await box(more))).toBeCloseTo(rightEdge, 0);
    await page.keyboard.press('ControlOrMeta+s');
    await expect(status).toHaveText(line);
    expect(right(await box(more))).toBeCloseTo(rightEdge, 0);
    await expect(row.getByRole('button')).toHaveCount(failure === null ? 1 : 2);
    await expect(button(page, library.markUnread)).toHaveCount(0);
    const shown = await status.evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const holder = element.parentElement!;
      const style = getComputedStyle(holder);
      /* Retry extends into the vertical margin. Only a clipping parent
         cuts off that ink. The bounds below also check the neighboring controls. */
      return {
        lines: [...range.getClientRects()].map(({ x, y, width, height }) => ({ x, y, width, height })),
        clipped: (style.overflowX !== 'visible' && holder.scrollWidth > holder.clientWidth)
          || (style.overflowY !== 'visible' && holder.scrollHeight > holder.clientHeight),
      };
    });
    expect(shown.clipped).toBe(false);
    expect(shown.lines.length).toBeGreaterThan(0);
    const retry = row.getByRole('button', { name: library.retry, exact: true });
    if (failure === null) await expect(retry).toHaveCount(0);
    else await expect(retry).toBeVisible();
    const spans = failure === null ? shown.lines : [...shown.lines, await box(retry)];
    const main = await box(page.locator('.library-page__col'));
    const pills = await box(page.getByRole('tablist'));
    const title = await box(row);
    const neighbors = [await box(row.locator('.library-page-title__lead')), await box(more)];
    for (const span of spans) {
      for (const neighbor of neighbors) {
        expect(right(span) <= neighbor.x || right(neighbor) <= span.x
          || bottom(span) <= neighbor.y || bottom(neighbor) <= span.y).toBe(true);
      }
      expect(span.y).toBeGreaterThanOrEqual(title.y);
      expect(bottom(span)).toBeLessThanOrEqual(pills.y);
      expect(span.x).toBeGreaterThanOrEqual(main.x + 22 - 0.5);
      expect(right(span)).toBeLessThanOrEqual(right(main) - 22 + 0.5);
    }
    expect(await page.locator('.library-page').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  });
}

/* The editor and read-only reader share a left edge and outline. A1 leaves
   28 px before the outline. The reader needs 40 px for line labels. */
for (const { frame, rail } of [{ frame: 1093, rail: 160 }, { frame: 1573, rail: 230 }]) {
  test(`the editor keeps the reader’s left edge and outline in a ${frame} px pane beside the right panel`, async ({ page }) => {
    await page.goto(`/?editor=login&frame=${frame}x782&readonly`);
    await expect(page.locator('.library-reader')).toBeVisible();
    const outline = page.getByRole('navigation', { name: 'On this page' });
    const entries = () => outline.getByRole('button').allTextContents();
    const main = await box(page.locator('.library-page__col'));
    const column = await box(page.locator('.library-reader-column'));
    const readOutline = await box(outline);
    const readEntries = await entries();
    expect(main.width).toBe(frame - 360);
    expect(readOutline.width).toBe(rail);
    expect(column.x - main.x).toBe(22);
    expect(column.width).toBe(frame - 360 - 22 - 40 - rail);

    await page.goto(`/?editor=login&frame=${frame}x782`);
    await expect(editorBox(page)).toBeVisible();
    await expect(editorBox(page)).not.toBeFocused();
    const editColumn = await box(page.locator('.library-page-edit'));
    const editor = await box(page.locator('.library-page-edit .cm-editor'));
    expect(editColumn.x).toBe(column.x);
    expect(editColumn.width).toBe(main.width - 22 - 28 - rail);
    expect(editor.x).toBe(column.x);
    expect(editor.width).toBe(editColumn.width);
    expect((await box(page.locator('.library-page-edit > :last-child > :first-child'))).y).toBe(column.y + 14);
    expect(await box(outline)).toEqual(readOutline);
    expect(await entries()).toEqual(readEntries);
    await expect(outline.locator('[aria-current="location"]')).toHaveText(readEntries[0]);
  });
}

test("the read-only page draws a checklist's boxes with no bullets, and keeps a checklist inside another indented", async ({ page }) => {
  await edit(page, '/?editor=note');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('- [ ] Run it 50 times\n  - [x] On the slow runner\n\nThen:\n\n- Read the log');
  await readSavedVersion(page);
  const reader = page.locator('.library-reader');
  const items = reader.locator('.task-list-item');
  await expect(items).toHaveCount(2);
  for (const item of await items.all()) await expect(item).toHaveCSS('list-style-type', 'none');
  await expect(reader.locator('li', { hasText: 'Read the log' })).toHaveCSS('list-style-type', 'disc');
  const [outer, inner] = [await box(items.nth(0)), await box(items.nth(1))];
  expect(inner.x - outer.x).toBe(20);
});

test('the first paragraph and Needs your word footer fit the A1 finding beside its outline', async ({ page }) => {
  await page.goto('/?editor=caret-board&frame=1093x1100');
  const editor = editorBox(page);
  const footer = editor.locator('[data-needs-word-note]');
  await expect(footer).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const column = await box(page.locator('.library-reader-layout'));
  const first = await box(firstLine(page));
  expect(first.y - column.y).toBe(14);
  expect(first.width).toBe(523);
  await expect(editor.locator('.cm-lp-inline-code').first()).toHaveCSS('font-size', '12.5px');
  expect((await box(footer)).height).toBeCloseTo(19.5, 1);
});

/* In the 3,133 px main column a 3,840-point window gives beside the right
   panel, a table and a code block's frame run the text column's width, and
   an image keeps its own size at the column's left edge, as
   R8-Reader-UltraWide draws them. library-mermaid.spec.ts holds the same
   check for a diagram, which only its build draws. */
test('a table and a code block run the text column\'s width, and an image keeps its own size at its left edge, in a 3,133 px main column', async ({ page }) => {
  await page.goto('/?editor=blocks&frame=3493x900&readonly');
  const column = page.locator('.library-reader-column');
  await expect(column.locator('table')).toBeVisible();
  const text = await box(column);
  expect((await box(page.locator('.library-page__col'))).width).toBe(3133);
  expect(text.width).toBe(2841);
  const code = column.locator('[data-line]').filter({ has: page.locator('pre', { hasText: 'await retry' }) });
  for (const block of [column.locator('table'), code]) {
    const at = await box(block);
    expect(at.x).toBe(text.x);
    expect(at.width).toBe(text.width);
  }
  const picture = column.getByRole('img', { name: 'CI trace' });
  await expect(picture).toBeVisible();
  const natural = await picture.evaluate(async element => {
    await (element as HTMLImageElement).decode();
    return (element as HTMLImageElement).naturalWidth;
  });
  const drawn = await box(picture);
  expect(drawn.x).toBe(text.x);
  expect(drawn.width).toBe(natural);
});

/* Both views give the outline's space to the text on a page with no headings. */
test('a page with no heading gives the outline’s space to the text in both views', async ({ page }) => {
  await page.goto('/?editor=note&frame=1573x782&readonly');
  await expect(page.locator('.library-reader')).toBeVisible();
  const outline = page.getByRole('navigation', { name: 'On this page' });
  await expect(outline).toHaveCount(0);
  const main = await box(page.locator('.library-page__col'));
  const column = await box(page.locator('.library-reader-column'));
  expect(column.x - main.x).toBe(22);
  expect(column.width).toBe(main.width - 22 - 40);

  await page.goto('/?editor=note&frame=1573x782');
  await expect(editorBox(page)).toBeVisible();
  await expect(editorBox(page)).not.toBeFocused();
  await expect(outline).toHaveCount(0);
  const editColumn = await box(page.locator('.library-page-edit'));
  expect(editColumn.x).toBe(column.x);
  expect(editColumn.width).toBe(main.width - 22 - 28);
  const first = await box(firstLine(page));
  expect(first.y - editColumn.y).toBe(14);
});

/* The title and kind wrap together. The save indicator and More keep
   their right inset even when they move onto a second line. */
for (const { locale, library, shell, frame, panelOpen, beside } of [
  { locale: 'en', library: enLibrary, shell: enShell, frame: 1280, panelOpen: true, beside: true },
  { locale: 'en', library: enLibrary, shell: enShell, frame: 885, panelOpen: true, beside: true },
  { locale: 'fr', library: frLibrary, shell: frShell, frame: 885, panelOpen: true, beside: false },
  { locale: 'de', library: deLibrary, shell: deShell, frame: 440, panelOpen: false, beside: false },
  { locale: 'ja', library: jaLibrary, shell: jaShell, frame: 300, panelOpen: false, beside: false },
] as const) {
  const pane = `a ${frame} px pane${panelOpen ? ' beside the right panel' : ''}`;
  test(`the editor lines up the ${locale} title row inside the main column, in ${pane}`, async ({ page }) => {
    await page.goto(`/?editor=login&frame=${frame}x782&locale=${locale}`);
    await expect(page.getByRole('textbox', { name: library.edit.editorLabel, exact: true })).toBeVisible();
    if (!panelOpen) await closePanel(page, frame);
    await page.evaluate(() => document.fonts.ready);
    const row = page.locator('.library-page-title');
    const title = row.getByRole('heading', { level: 1 });
    await expect(title).toHaveText('Login flake: the cookie parser throws on an empty Set-Cookie header');
    const [main, titleBox, chip] = [await box(page.locator('.library-page__col')), await box(title), await box(row.locator('.factory-kind-chip'))];
    const status = row.getByText(library.edit.quietSaved, { exact: true });
    await expect(status.locator('svg[aria-hidden="true"]')).toBeVisible();
    await expect(row.getByRole('button')).toHaveCount(1);
    const markBox = await box(status.locator('..'));
    const moreBox = await box(row.getByRole('button', { name: shell.ui.actionBar.moreActions, exact: true }));

    /* The title starts on the 22 px edge and shows whole, and the kind follows it. */
    expect(titleBox.x - main.x).toBeCloseTo(22, 0);
    expect(await title.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await title.evaluate(element => getComputedStyle(element).textOverflow)).toBe('clip');
    expect(chip.x - right(titleBox)).toBeCloseTo(10, 0);
    expect(Math.abs(center(chip) - center(titleBox))).toBeLessThanOrEqual(1);
    expect(Math.abs(center(markBox) - center(moreBox))).toBeLessThanOrEqual(0.5);
    expect(moreBox.x - right(markBox)).toBeCloseTo(10, 0);
    expect(Math.abs(right(moreBox) - (right(main) - 22))).toBeLessThanOrEqual(0.5);
    const rowEnd = await row.evaluate(element =>
      Math.max(...[...element.querySelectorAll('*')].map(child => child.getBoundingClientRect().right)));
    expect(rowEnd).toBeLessThanOrEqual(right(main) + 0.5);
    expect(await page.locator('.library-page').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);

    if (beside) {
      expect(Math.abs(center(markBox) - center(titleBox))).toBeLessThanOrEqual(1);
      expect(markBox.x - right(chip)).toBeGreaterThanOrEqual(19.5);
    } else {
      for (const found of [markBox, moreBox]) expect(found.y).toBeGreaterThanOrEqual(bottom(titleBox));
    }
  });
}

const selectionToolbar = (page: Page) => page.getByRole('toolbar', { name: 'Selection' });
const formatButton = (page: Page, name: string) => selectionToolbar(page).getByRole('button', { name, exact: true });

/* Gives the selected lines a style from the toolbar's Text menu. */
async function pickStyle(page: Page, name: string) {
  await selectionToolbar(page).getByRole('button', { name: /^Text style: / }).click();
  await page.getByRole('menuitemradio', { name, exact: true }).click();
  await expect(editorBox(page)).toBeFocused();
}

/* Puts the caret at the start of line `number`, counted from 1. */
async function goToLine(page: Page, number: number) {
  await page.keyboard.press('ControlOrMeta+Home');
  for (let line = 1; line < number; line += 1) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Home');
}

test('no bar sits over the text, and Bold names its keys in the toolbar at a selection', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await expect(page.getByRole('toolbar')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('Shift+End');
  await expect(page.getByRole('toolbar')).toHaveCount(1);
  await formatButton(page, 'Bold').hover();
  /* The hint's popup has no role of its own: find it by its key chip. */
  const keys = page.locator('kbd', { hasText: /^(⌘|Ctrl\+)B$/ });
  await expect(keys).toBeVisible();
  await expect(keys.locator('..')).toHaveText(/^Bold\s*(⌘|Ctrl\+)B$/);
});

test('Esc then Tab moves focus from the text to the toolbar, the arrow keys move along it, and Esc goes back with the words selected', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('Shift+End');
  await expect(selectionToolbar(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  await expect(selectionToolbar(page).getByRole('button', { name: 'Text style: Heading' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(formatButton(page, 'Bold')).toBeFocused();
  /* The first Esc closes the button's own hint. */
  await expect(page.locator('kbd', { hasText: /^(⌘|Ctrl\+)B$/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(editorBox(page)).toBeFocused();
  await expect(selectionToolbar(page)).toBeVisible();
});

test('a toolbar click and Cmd-B bold the selected words and keep the focus in the text', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('Shift+End');
  await formatButton(page, 'Bold').click();
  await afterShellBlur(page);
  await expect(firstLine(page)).toHaveText('**# Clock test**');
  await expect(editorBox(page)).toBeFocused();
  await page.keyboard.press('ControlOrMeta+b');
  await expect(firstLine(page)).toHaveText('# Clock test');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(firstLine(page)).toHaveText('**# Clock test**');
});

test('formatting a CRLF page changes only the lines it touches, and Cmd-S keeps every CRLF and the byte order mark', async ({ page }) => {
  await edit(page, '/?editor=crlf');
  await goToLine(page, 40);
  await page.keyboard.press('Shift+End');
  await formatButton(page, 'Bulleted list').click();
  await goToLine(page, 41);
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await formatButton(page, 'Bold').click();
  await goToLine(page, 42);
  await page.keyboard.press('Shift+End');
  await pickStyle(page, 'Heading');
  await goToLine(page, 60);
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+End');
  await pickStyle(page, 'Numbered list');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(savedMark(page)).toBeVisible();

  const saved = await page.evaluate(async () => {
    const response = await fetch('/api/v1/factory/library/pages/page-line-endings/versions/1');
    const stored: PageVersionDetail = await response.json();
    /* Moving between distant lines can outlast the idle delay. The last
       save contains every format change, including the new list item. */
    return { before: stored.body_markdown, after: window.posts.at(-1)!.body_markdown, posts: window.posts };
  });
  expect(saved.posts.map(post => post.base_version)).toEqual(saved.posts.map((_, index) => index + 1));
  for (const post of saved.posts) {
    expect(post.body_markdown.startsWith('﻿')).toBe(true);
    expect(/\r(?!\n)|(?<!\r)\n/.test(post.body_markdown)).toBe(false);
  }
  expect(saved.after).toBe('﻿' + await editorText(page));
  const before = saved.before.split('\r\n');
  const after = saved.after.split('\r\n');
  expect(after).toHaveLength(before.length + 1);
  const changed = after.flatMap((text, index) => (text !== before[index < 62 ? index : index - 1] ? [index + 1] : []));
  expect(changed).toEqual([40, 41, 42, 60, 61, 62, 63]);
  expect(after[39]).toBe('Line 40: the clock read 40 ms, and the light turned amber.');
  expect(after[40]).toBe('- Line 41: the clock read 41 **ms**.');
  expect(after[41]).toBe('## Line 42: the clock read 42 ms.');
  expect(after.slice(59, 63)).toEqual(['1. Line 60: the clock read 60 ms.', '2. Line 61: the clock read 61 ms.',
    '3. Line 62: the clock read 62 ms.', '4. ']);
});

test('a pasted web page arrives as Markdown, and nothing in it loads or runs', async ({ page }) => {
  const images: string[] = [];
  page.on('request', request => { if (request.resourceType() === 'image') images.push(request.url()); });
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+Home');
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData('text/plain', 'Hi there');
    data.setData('text/html', '<p>Hi <b>there</b> <img src=x onerror="document.title=\'ran\'"></p><script>document.title=\'ran\'</script>');
    document.querySelector('.cm-content')?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(firstLine(page)).toHaveText('Hi **there**# Clock test');
  await afterShellBlur(page);
  expect(await page.title()).not.toBe('ran');
  expect(images.filter(url => url.endsWith('/x'))).toEqual([]);
});

test('Tab nests a bullet under a numbered item at its text, and the reader draws it inside that item', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('1. Run the login test');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('- ');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Repeat it 100 times');
  await expect(editorBox(page).locator('.cm-line').last()).toHaveText('   - Repeat it 100 times');
  await readSavedVersion(page);
  await expect(page.locator('.library-reader ol li ul li')).toContainText('Repeat it 100 times');
});

/* Pastes files into the editor as Chromium's clipboard hands them over: in
   the event's DataTransfer, beside nothing else. Each `{ name, png }` is a
   real 64×48 PNG the page draws, and each `{ name, bytes }` is that many
   zero bytes typed as a PNG. */
type PastedFile = { name: string; png: string } | { name: string; bytes: number };

async function pasteFiles(page: Page, files: PastedFile[]) {
  await page.evaluate(async list => {
    const data = new DataTransfer();
    for (const file of list) {
      if ('png' in file) {
        const canvas = document.createElement('canvas');
        canvas.width = 64;
        canvas.height = 48;
        const context = canvas.getContext('2d')!;
        context.fillStyle = file.png;
        context.fillRect(0, 0, 64, 48);
        const blob = await new Promise<Blob>(resolve => canvas.toBlob(made => resolve(made!), 'image/png'));
        data.items.add(new File([blob], file.name, { type: 'image/png' }));
      } else {
        data.items.add(new File([new Uint8Array(file.bytes)], file.name, { type: 'image/png' }));
      }
    }
    document.querySelector('.cm-content')?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, files);
}

const PASTED_LINK = /^!\[ci-failure\]\(\.\.\/images\/[0-9a-f]{32}\.png\)$/;

test('a pasted image shows Saving image… until it is stored, then its link at the paste and its block, and the reader shows it', async ({ page }) => {
  await edit(page, '/?editor=login');
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  const before = await editorText(page);
  await page.evaluate(() => window.holdNextImage());
  await pasteFiles(page, [{ name: 'ci-failure.png', png: '#f87171' }]);
  await expect(editorBox(page).getByRole('status')).toHaveText('Saving image…');
  await page.keyboard.type('After.');
  await page.evaluate(() => window.releaseImage());
  /* The saving mark sits inline in the line until the link replaces it. */
  await expect(editorBox(page).getByRole('status')).toHaveCount(0);
  /* The line draws the image inline before the typed text, and its source
     is the link at the paste, then the text. */
  const lines = editorBox(page).locator('.cm-line');
  await expect(lines.last()).toHaveText(/After\.$/);
  await expect(lines.last().getByRole('img', { name: 'ci-failure', exact: true })).toBeVisible();
  const after = await editorText(page);
  expect(after.startsWith(before)).toBe(true);
  const added = after.slice(before.length);
  expect(added).toMatch(/After\.$/);
  expect(added.replace(/After\.$/, '')).toMatch(PASTED_LINK);
  await expect(editorBox(page).getByText(/^ci-failure\.png · pasted · \d+ KB$/)).toBeVisible();
  expect(await page.evaluate(() => window.imagePosts.length)).toBe(1);
  await readSavedVersion(page);
  const image = page.locator('.library-reader img[alt="ci-failure"]');
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(64);
});

/* The block under a pasted link is drawn before the next line. If it were
   drawn after the link's own line, an edit at that line's end would lose the
   blank line after it, and the two paragraphs would join. */
test('text typed at the end of a pasted image\'s link keeps every line break after it, and so does a composition', async ({ page }) => {
  await edit(page, '/?editor=image');
  const paragraph = editorBox(page).locator('.cm-line', { hasText: /^Before the trace\.$/ });
  await paragraph.click();
  await page.keyboard.press('End');
  await pasteFiles(page, [{ name: 'ci-failure.png', png: '#f87171' }]);
  await expect(editorBox(page).getByText(/^ci-failure\.png · pasted/)).toBeVisible();
  await page.keyboard.type(' It failed');
  const input = await page.context().newCDPSession(page);
  await input.send('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 });
  await input.send('Input.insertText', { text: '日本' });
  await page.keyboard.type('.');
  const text = await editorText(page);
  const [, link] = /(!\[ci-failure\]\([^)]*\))/.exec(text) ?? [];
  expect(link).toMatch(PASTED_LINK);
  expect(text).toBe('# Screens from the CI run\n\nBefore the trace.' + link
    + ' It failed日本.\n\n![CI trace](../images/small.png)\n\nThe upload step failed.\n');
});

test('an image over 10 MB is refused in place, sends nothing and writes nothing', async ({ page }) => {
  await edit(page, '/?editor=login');
  await page.keyboard.press('ControlOrMeta+End');
  const before = await editorBox(page).locator('.cm-line').allTextContents();
  await pasteFiles(page, [{ name: 'trace.png', bytes: Math.round(14.2 * 1024 * 1024) }]);
  await expect(editorBox(page).getByRole('alert')).toHaveText('That image is 14.2 MB. Images up to 10 MB paste into a page.');
  expect(await editorBox(page).locator('.cm-line').allTextContents()).toEqual(before);
  expect(await page.evaluate(() => window.imagePosts)).toEqual([]);
  await page.keyboard.type('x');
  await expect(editorBox(page).getByRole('alert')).toHaveCount(0);
});

test('two images with one clipboard name store two files, and the reader shows each its own', async ({ page }) => {
  await edit(page, '/?editor=login');
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await pasteFiles(page, [{ name: 'ci-failure.png', png: '#f87171' }]);
  await expect(editorBox(page).getByText(/^ci-failure\.png · pasted/)).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await pasteFiles(page, [{ name: 'ci-failure.png', png: '#60a5fa' }]);
  await expect(editorBox(page).getByText(/^ci-failure\.png · pasted/)).toHaveCount(2);
  const links = (await editorText(page)).split('\n').filter(line => PASTED_LINK.test(line));
  expect(links).toHaveLength(2);
  expect(new Set(links).size).toBe(2);
  await readSavedVersion(page);
  const images = page.locator('.library-reader img[alt="ci-failure"]');
  await expect(images).toHaveCount(2);
  const colors = await images.evaluateAll(async elements => Promise.all(
    elements.map(async element => {
      const image = element as HTMLImageElement;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3)).join();
    })));
  expect(colors).toEqual(['248,113,113', '96,165,250']);
});

test('a paste without the window proof stores nothing and inserts nothing', async ({ page }) => {
  await edit(page, '/?editor=login&proof=missing');
  await page.keyboard.press('ControlOrMeta+End');
  const before = await editorBox(page).locator('.cm-line').allTextContents();
  await pasteFiles(page, [{ name: 'ci-failure.png', png: '#f87171' }]);
  await expect(editorBox(page).getByRole('alert')).toContainText('Couldn’t save the image');
  expect((await editorBox(page).locator('.cm-line').allTextContents())).toEqual(before);
});
