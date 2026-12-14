import { test, expect, type Locator, type Page } from '@playwright/test';
import type { PageVersionDetail } from '../src/renderer/cowork/factory/library/pages';
import enLibrary from '../src/shared/i18n/locales/en/factoryLibrary.json';
import frLibrary from '../src/shared/i18n/locales/fr/factoryLibrary.json';
import deLibrary from '../src/shared/i18n/locales/de/factoryLibrary.json';
import jaLibrary from '../src/shared/i18n/locales/ja/factoryLibrary.json';
import enShell from '../src/shared/i18n/locales/en/shell.json';
import frShell from '../src/shared/i18n/locales/fr/shell.json';
import deShell from '../src/shared/i18n/locales/de/shell.json';
import jaShell from '../src/shared/i18n/locales/ja/shell.json';
import enFactory from '../src/shared/i18n/locales/en/factory.json';
import frFactory from '../src/shared/i18n/locales/fr/factory.json';
import deFactory from '../src/shared/i18n/locales/de/factory.json';
import jaFactory from '../src/shared/i18n/locales/ja/factory.json';

/* happy-dom runs no CodeMirror input and lays nothing out, so whether the
   Library page's editor takes typed keys, saves the file's exact bytes on
   Cmd-S, and offers a version someone else saved while the user edits, needs
   a real browser and the real LibraryPage. editor-pages.ts answers the
   page's routes as the sidecar does and puts the hooks these tests call on
   `window`. Its page drops focus from a button a mouse clicks a frame later,
   as the app's shell does, so a click here leaves focus where it leaves it
   in the app. */

/* Where the window keeps Clock test's draft while it builds on version 5. */
const DRAFT_KEY = 'cowork:library-page-draft:page-clock:5';

const editorBox = (page: Page) => page.getByRole('textbox', { name: 'Markdown', exact: true });
const option = (page: Page, name: 'Read' | 'Edit') =>
  page.getByRole('group', { name: 'View' }).getByRole('button', { name, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const firstLine = (page: Page) => editorBox(page).locator('.cm-line').first();
const storedDraft = (page: Page) => page.evaluate(key => localStorage.getItem(key), DRAFT_KEY);
const postedBases = (page: Page) => page.evaluate(() => window.posts.map(post => post.base_version));

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (!found) throw new Error('The element has no layout box');
  return found;
}

/* Waits two frames, past the shell's blur of the button a click pressed. */
const afterShellBlur = (page: Page) =>
  page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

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
    probe.statusLog = [];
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

/* Opens the page and switches it to Edit, where the editor takes focus. */
async function edit(page: Page, path: string) {
  await page.goto(path);
  await expect(page.locator('.library-reader')).toBeVisible();
  await option(page, 'Edit').click();
  await expect(editorBox(page)).toBeFocused();
}

for (const [name, text] of [
  ['findings', 'Set the poll interval to 64 s and watch the drift for a day.'],
  ['note', 'Start with the runner that failed last.'],
] as const) {
  test(`Read and Edit swap the ${name} page's reader for its editor, and Read shows the saved text`, async ({ page }) => {
    await page.goto(`/?editor=${name}`);
    const reader = page.locator('.library-reader');
    await expect(reader).toContainText(text);
    await expect(option(page, 'Read')).toHaveAttribute('aria-pressed', 'true');
    await expect(option(page, 'Edit')).not.toHaveAttribute('aria-pressed', 'true');

    await option(page, 'Edit').click();
    const editor = editorBox(page);
    await expect(editor).toBeFocused();
    await expect(editor).toContainText(text);
    await expect(reader).toBeHidden();
    await expect(option(page, 'Edit')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('Saved from the editor.');

    await option(page, 'Read').click();
    await expect(reader).toContainText('Saved from the editor.');
    await expect(editor).toBeHidden();
    await expect(option(page, 'Read')).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => window.posts.length)).toBe(1);
  });
}

/* happy-dom decodes no image, so whether the reader that mounts again after
   a save draws the image from a URL that still holds its bytes needs
   Chromium. */
test('Read draws the page\'s image, Edit shows its Markdown, and Read after the save draws it again from a new read', async ({ page }) => {
  const markdown = '![CI trace](../images/small.png)';
  const fileReads = () => page.evaluate(() => (window as unknown as { imageRequests: string[] }).imageRequests);
  const image = page.locator('.library-reader img').and(page.getByRole('img', { name: 'CI trace', exact: true }));
  /* The image's URL and width once its bytes decode, which fails on a revoked URL. */
  const decoded = () => image.evaluate(async element => {
    const img = element as HTMLImageElement;
    await img.decode();
    return { src: img.src, width: img.naturalWidth };
  });
  await page.goto('/?editor=image');
  await expect(image).toBeVisible();
  const first = await decoded();
  expect(first).toEqual({ src: expect.stringMatching(/^blob:/), width: 120 });
  expect(await fileReads()).toEqual(['images/small.png']);

  await option(page, 'Edit').click();
  const editor = editorBox(page);
  await expect(editor).toBeFocused();
  await expect(editor).toContainText(markdown);
  await expect(page.getByRole('img', { name: 'CI trace', exact: true })).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('Checked on the CI runner.');

  await option(page, 'Read').click();
  await expect(page.locator('.library-reader')).toContainText('Checked on the CI runner.');
  await expect.poll(() => page.evaluate(() => window.posts.map(post => post.body_markdown))).toEqual([
    '# Screens from the CI run\n\nBefore the trace.\n\n' + markdown + '\n\nThe upload step failed.\nChecked on the CI runner.',
  ]);
  /* The page reads the saved version and asks for the image again, since a
     save can rewrite its file in place. */
  await expect.poll(async () => (await fileReads()).length).toBeGreaterThan(1);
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
  await expect(page.getByText('Saving…', { exact: true })).toBeVisible();
  await expect(page.getByText('Saved, version 2', { exact: true })).toHaveCount(0);
  await page.evaluate(() => window.releaseSave());
  await expect(page.getByText('Saved, version 2', { exact: true })).toBeVisible();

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

test('a version Build saves while you edit offers its diff, merges into the draft, and the draft saves on it', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.type('A note from you.');
  await page.keyboard.press('Enter');
  await page.evaluate(() => window.agentSaves());
  const line = page.getByText('Build saved version 6 while you were editing.', { exact: true });
  await expect(line).toBeVisible();
  await expect(button(page, 'Merge')).toBeVisible();

  await button(page, 'Show diff').click();
  const ours = page.getByRole('heading', { name: 'Version 5 · you', exact: true });
  const theirs = page.getByRole('heading', { name: 'Version 6 · Build', exact: true });
  await expect(ours).toBeVisible();
  await expect(theirs).toBeVisible();
  const [left, right] = [await box(ours), await box(theirs)];
  expect(right.x).toBeGreaterThanOrEqual(left.x + left.width - 1);
  expect(Math.abs(right.y - left.y)).toBeLessThanOrEqual(1);
  await expect(editorBox(page)).toBeHidden();

  await button(page, 'Merge').click();
  const editor = editorBox(page);
  await expect(editor).toBeFocused();
  await expect(firstLine(page)).toHaveText('A note from you.');
  await expect(editor).toContainText('Set the poll interval to 64 s and watch the drift for a day. Checked again on the build host.');
  await expect(line).toBeHidden();
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText('Saved, version 7', { exact: true })).toBeVisible();
  expect(await postedBases(page)).toEqual([6]);
});

/* Chromium updates its accessibility tree once a frame, as the frame renders,
   so a line a screen reader reads as news arrives in a region that a frame
   already rendered empty. The region asks for two frames after it mounts and
   then shows the line: the first renders it empty. */
test('Read after a save that raced Build renders its status region empty in a frame before the race line arrives', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.type('A note from you.');
  await page.evaluate(() => window.agentSaves());
  await expect(page.getByText('Build saved version 6 while you were editing.', { exact: true })).toBeVisible();
  await watchStatusRegions(page);
  await option(page, 'Read').click();
  const region = await page.getByRole('status').filter({ hasText: '2 versions were saved at once, 6 and 7. Both are kept.' })
    .elementHandle();
  const logged = await region!.evaluate(element => {
    const entry = (window as unknown as StatusProbe).statusLog.find(found => found.region === element);
    return entry && { mounted: entry.mounted, empty: entry.empty, filled: entry.filled };
  });
  expect(logged).toBeDefined();
  expect(logged!.empty).toBe(true);
  expect(logged!.filled).toBeGreaterThanOrEqual(logged!.mounted + 2);
});

test('Merge stops on a clash with Build and marks it, and the draft then saves on its own base beside Build\'s version', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('End');
  await page.keyboard.type(' Then log it every hour.');
  await page.evaluate(() => window.agentSaves());
  await button(page, 'Merge').click();

  await expect(page.getByRole('alert')).toContainText('Merge stopped: you and Build changed the same lines. Each clash is marked.');
  await expect(page.getByRole('heading', { name: 'Your draft', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Version 6 · Build', exact: true })).toBeVisible();
  const draftClash = page.locator('.cm-merge-a .cm-clashLine');
  const theirClash = page.locator('.cm-merge-b .cm-clashLine');
  await expect(draftClash).toBeVisible();
  await expect(draftClash).toContainText('watch the drift for a day. Then log it every hour.');
  await expect(theirClash).toBeVisible();
  await expect(theirClash).toContainText('watch the drift for a day. Checked again on the build host.');

  await button(page, 'Back to the draft').click();
  const editor = editorBox(page);
  await expect(editor).toBeFocused();
  await expect(editor).toContainText('Set the poll interval to 64 s and watch the drift for a day. Then log it every hour.');
  await expect(editor).not.toContainText('Checked again on the build host.');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText('Saved, version 7', { exact: true })).toBeVisible();
  await expect(page.getByText('2 versions were saved at once, 6 and 7. Both are kept.', { exact: true })).toBeVisible();
  expect(await postedBases(page)).toEqual([5]);
});

test('Merge that stops on a clash hands focus to Back to the draft, so Cmd-S with no other click saves the draft beside Build\'s version', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('End');
  await page.keyboard.type(' Then log it every hour.');
  await page.evaluate(() => window.agentSaves());
  await button(page, 'Merge').click();

  const stopped = 'Merge stopped: you and Build changed the same lines. Each clash is marked.';
  await expect(page.getByRole('alert')).toContainText(stopped);
  await afterShellBlur(page);
  /* Focus enters the region the stopped line names. */
  await expect(page.getByRole('region', { name: stopped, exact: true })
    .getByRole('button', { name: 'Back to the draft', exact: true })).toBeFocused();
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText('Saved, version 7', { exact: true })).toBeVisible();
  await expect(page.getByText('2 versions were saved at once, 6 and 7. Both are kept.', { exact: true })).toBeVisible();
  expect(await postedBases(page)).toEqual([5]);
});

test('Merge that stops on a clash leaves focus in another pane the user clicked while its versions loaded, so the next keys land there', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('End');
  await page.keyboard.type(' Then log it every hour.');
  await page.evaluate(() => window.agentSaves());
  await expect(button(page, 'Merge')).toBeVisible();
  /* A text box outside the page stands in for the workspace's other pane. */
  await page.evaluate(() => {
    const other = document.createElement('textarea');
    other.setAttribute('aria-label', 'Other pane');
    other.style.cssText = 'position:fixed;right:0;bottom:0;width:200px;height:60px';
    document.body.append(other);
  });
  const other = page.getByRole('textbox', { name: 'Other pane', exact: true });
  await page.evaluate(() => window.holdVersionReads());
  await button(page, 'Merge').click();
  await other.click();
  await page.keyboard.type('abc');
  await page.evaluate(() => window.releaseVersionReads());

  const stopped = 'Merge stopped: you and Build changed the same lines. Each clash is marked.';
  await expect(page.getByRole('alert')).toContainText(stopped);
  await afterShellBlur(page);
  await expect(other).toBeFocused();
  /* A Space presses no Back to the draft, so the clash view stays open. */
  await page.keyboard.type(' d');
  await expect(other).toHaveValue('abc d');
  await expect(page.getByRole('alert')).toContainText(stopped);
  await expect(button(page, 'Back to the draft')).toBeVisible();
});

test('Show diff keeps focus after a click, so Cmd-S with no other click saves the draft beside Build\'s version', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.type('A note from you.');
  await page.keyboard.press('Enter');
  await page.evaluate(() => window.agentSaves());
  await button(page, 'Show diff').click();
  await expect(page.getByRole('heading', { name: 'Version 6 · Build', exact: true })).toBeVisible();
  await afterShellBlur(page);
  await expect(button(page, 'Show diff')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText('2 versions were saved at once, 6 and 7. Both are kept.', { exact: true })).toBeVisible();
  expect(await postedBases(page)).toEqual([5]);
});

test('Merge whose versions fail to load keeps focus after a click, so Cmd-S with no other click saves the draft beside Build\'s version', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.type('A note from you.');
  await page.keyboard.press('Enter');
  await page.evaluate(() => window.agentSaves());
  await expect(button(page, 'Merge')).toBeVisible();
  await page.evaluate(() => window.failNextVersionRead());
  await button(page, 'Merge').click();
  await expect(page.getByText(/Couldn't load the versions to merge\. Try again\.$/)).toBeVisible();
  await afterShellBlur(page);
  await expect(button(page, 'Merge')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText('2 versions were saved at once, 6 and 7. Both are kept.', { exact: true })).toBeVisible();
  expect(await postedBases(page)).toEqual([5]);
});

for (const [name, control] of [
  ['Versions', (page: Page) => button(page, 'Versions')],
  ['the pressed Edit', (page: Page) => option(page, 'Edit')],
] as const) {
  test(`${name} keeps focus after a click, so Cmd-S with no other click saves the draft`, async ({ page }) => {
    await edit(page, '/?editor=findings');
    await page.keyboard.press('ControlOrMeta+Home');
    await page.keyboard.type('A note from you. ');
    await control(page).click();
    await afterShellBlur(page);
    await expect(control(page)).toBeFocused();
    await page.keyboard.press('ControlOrMeta+s');
    await expect(page.getByText('Saved, version 6', { exact: true })).toBeVisible();
    expect(await postedBases(page)).toEqual([5]);
  });
}

test('Read keeps focus after a click whose save fails, so Cmd-S with no other click saves the draft from Edit', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.type('A note from you. ');
  await page.evaluate(() => window.failNextSave('network'));
  await option(page, 'Read').click();
  await expect(page.getByText('Not saved: Cowork can’t reach the Library', { exact: true })).toBeVisible();
  await afterShellBlur(page);
  await expect(option(page, 'Read')).toBeFocused();
  await expect(option(page, 'Edit')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText('Saved, version 6', { exact: true })).toBeVisible();
  expect(await postedBases(page)).toEqual([5, 5]);
});

test('Show the diff keeps focus after a click, and the page takes Cmd-S there with nothing left to save', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.type('A note from you.');
  await page.keyboard.press('Enter');
  await page.evaluate(() => window.agentSaves());
  await expect(button(page, 'Merge')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText('2 versions were saved at once, 6 and 7. Both are kept.', { exact: true })).toBeVisible();
  await button(page, 'Show the diff').click();
  await expect(page.getByRole('region', { name: 'Version 6 and version 7' })).toBeVisible();
  await afterShellBlur(page);
  await expect(button(page, 'Show the diff')).toBeFocused();
  await watchSaveKeys(page);
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => saveKeysTaken(page)).toEqual([true]);
  expect(await postedBases(page)).toEqual([5]);
});

test('a selection from Build\'s heading into its clash copies the lines without the clash label', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('End');
  await page.keyboard.type(' Then log it every hour.');
  await page.evaluate(() => window.agentSaves());
  await button(page, 'Merge').click();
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
  await expect(option(page, 'Edit')).toHaveAttribute('aria-pressed', 'true');
  const restored = page.getByText(/^Unsaved draft restored from /);
  await expect(restored).toBeVisible();
  await expect(firstLine(page)).toHaveText('Kept across a reload. # Clock test');

  await button(page, 'Discard').click();
  await expect(restored).toBeHidden();
  await expect(editorBox(page)).toBeFocused();
  await expect(firstLine(page)).toHaveText('# Clock test');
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

test('an edit outside Cowork while you edit names itself over the editor', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.type('Typed before the outside edit. ');
  await page.evaluate(() => window.outsideEdit());
  await expect(page.getByText('An edit outside Cowork saved version 6 while you were editing.', { exact: true })).toBeVisible();
  await expect(button(page, 'Show diff')).toBeVisible();
  await expect(button(page, 'Merge')).toBeVisible();
  await expect(editorBox(page)).toBeFocused();
});

/* A 1200 px window gives the workspace's pane 885 px, as the window run's
   captures show, and the Versions panel takes 330 of them. Split in two, the
   window gives each pane 440 px. The bar keeps the switch, Versions and More
   on its first row, where they stay put as the save text changes. The text
   and its Retry sit between them while 12rem is free there, with the text's
   first line centered on them: in English, whose reason and Retry share that
   line in the whole pane, and in French, whose reason for a Library older
   than the window is the longest of the nine catalogs. With less room the
   text takes a line of its own under them, as wide as the bar: German's
   reason in a 440 px pane, and in a 300 px one Japanese, whose text may
   break after any character, on one line. */
for (const { locale, library, shell, frame, versionsOpen, failure, line, text, lines } of [
  {
    locale: 'en', library: enLibrary, shell: enShell, frame: 885, versionsOpen: false, failure: 'network',
    line: enLibrary.edit.notSaved.replace('{reason}', enLibrary.edit.reasons.unreachable), text: 'beside', lines: 1,
  },
  {
    locale: 'en', library: enLibrary, shell: enShell, frame: 885, versionsOpen: true, failure: 'network',
    line: enLibrary.edit.notSaved.replace('{reason}', enLibrary.edit.reasons.unreachable), text: 'beside', lines: null,
  },
  {
    locale: 'fr', library: frLibrary, shell: frShell, frame: 885, versionsOpen: true, failure: 405,
    line: frLibrary.edit.notSaved.replace('{reason}', frLibrary.edit.reasons.outdated), text: 'beside', lines: null,
  },
  {
    locale: 'de', library: deLibrary, shell: deShell, frame: 440, versionsOpen: false, failure: 405,
    line: deLibrary.edit.notSaved.replace('{reason}', deLibrary.edit.reasons.outdated), text: 'below', lines: null,
  },
  {
    locale: 'ja', library: jaLibrary, shell: jaShell, frame: 300, versionsOpen: false, failure: null,
    line: jaLibrary.edit.saved.replace('{version}', '6'), text: 'below', lines: 1,
  },
] as const) {
  const pane = `a ${frame} px pane${versionsOpen ? ' beside Versions' : ''}`;
  test(`the edit bar keeps its controls in place, with the ${locale} save text ${text} them, in ${pane}`, async ({ page }) => {
    await page.goto(`/?editor=findings&frame=${frame}x782&locale=${locale}`);
    await expect(page.locator('.library-reader')).toBeVisible();
    const view = page.getByRole('group', { name: library.edit.view, exact: true });
    const versions = button(page, library.history.title);
    const more = button(page, shell.ui.actionBar.moreActions);
    const editor = page.getByRole('textbox', { name: library.edit.editorLabel, exact: true });
    await view.getByRole('button', { name: library.edit.edit, exact: true }).click();
    await expect(editor).toBeFocused();
    if (versionsOpen) {
      await versions.click();
      await expect(page.getByRole('complementary', { name: library.history.title, exact: true })).toBeVisible();
      await editor.click();
    }
    await page.keyboard.type('x');
    const controls = async () => [await box(view), await box(versions), await box(more)];
    const before = await controls();
    if (failure !== null) await page.evaluate(mode => window.failNextSave(mode), failure);
    await page.keyboard.press('ControlOrMeta+s');
    const words = page.getByText(line, { exact: true });
    await expect(words).toBeVisible();

    const [switchBox, versionsBox, moreBox] = await controls();
    expect([switchBox, versionsBox, moreBox]).toEqual(before);
    const center = (found: { y: number; height: number }) => found.y + found.height / 2;
    /* The switch starts the bar, with no room above it, and Versions and
       More center on it, as the boards draw the row. */
    const barTop = await view.evaluate(element => element.closest('.flex-wrap')!.getBoundingClientRect().top);
    expect(Math.abs(switchBox.y - barTop)).toBeLessThanOrEqual(0.25);
    expect(Math.abs(center(versionsBox) - center(switchBox))).toBeLessThanOrEqual(0.5);
    expect(Math.abs(center(moreBox) - center(switchBox))).toBeLessThanOrEqual(0.5);
    /* The text's every line shows, uncut. */
    const shown = await words.evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const holder = element.parentElement!;
      const { left, right } = holder.getBoundingClientRect();
      return {
        text: element.textContent,
        lines: [...range.getClientRects()].map(({ x, y, width, height }) => ({ x, y, width, height })),
        holder: { left, right },
        clipped: holder.scrollWidth > holder.clientWidth || holder.scrollHeight > holder.clientHeight,
      };
    });
    expect(shown.text).toBe(line);
    expect(shown.clipped).toBe(false);
    if (lines !== null) expect(shown.lines).toHaveLength(lines);
    const retry = failure === null ? null : await box(button(page, library.retry));
    const spans = retry ? [...shown.lines, retry] : shown.lines;
    const rowEnd = Math.max(...[switchBox, versionsBox, moreBox].map(found => found.y + found.height));
    if (text === 'beside') {
      /* The text's first line centers on the controls, as Retry does when it
         follows that line on its row, and the text and Retry sit between
         the switch and Versions. */
      const [first] = shown.lines;
      expect(Math.abs(center(first) - center(switchBox))).toBeLessThanOrEqual(2);
      if (retry && shown.lines.length === 1 && retry.x >= first.x + first.width) {
        expect(Math.abs(center(retry) - center(switchBox))).toBeLessThanOrEqual(2);
      }
      for (const { x, width } of spans) {
        expect(x).toBeGreaterThanOrEqual(switchBox.x + switchBox.width);
        expect(x + width).toBeLessThanOrEqual(versionsBox.x);
      }
    } else {
      /* The text and Retry start under the controls, on a line that runs
         from the switch's start to More's end. */
      expect(Math.abs(shown.holder.left - switchBox.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(shown.holder.right - (moreBox.x + moreBox.width))).toBeLessThanOrEqual(1);
      for (const { x, y, width } of spans) {
        expect(y).toBeGreaterThanOrEqual(rowEnd);
        expect(x).toBeGreaterThanOrEqual(switchBox.x);
        expect(x + width).toBeLessThanOrEqual(moreBox.x + moreBox.width);
      }
    }
  });
}

/* In Read, the switch and the page's actions take a row of their own between
   the crumb and the title, as the reader boards draw them, so a long title
   keeps the header column's full width. The page's kind starts the row at
   the column's left edge, and the row ends at its right edge, 14 px under
   the crumb and 14 px over the title. In a pane wide enough, it holds one
   line, with the switch 10 px from the Tray button, which leads the
   actions, and the actions 2 px apart. In German in a 440 px pane, and in
   Japanese in a 300 px one, it wraps inside the column instead of running
   past it: the switch goes on a line under the kind, and the actions on a
   line of their own under the switch. */
for (const { locale, library, factory, shell, frame, oneLine } of [
  { locale: 'en', library: enLibrary, factory: enFactory, shell: enShell, frame: 1280, oneLine: true },
  { locale: 'en', library: enLibrary, factory: enFactory, shell: enShell, frame: 885, oneLine: true },
  { locale: 'fr', library: frLibrary, factory: frFactory, shell: frShell, frame: 885, oneLine: true },
  { locale: 'de', library: deLibrary, factory: deFactory, shell: deShell, frame: 440, oneLine: false },
  { locale: 'ja', library: jaLibrary, factory: jaFactory, shell: jaShell, frame: 300, oneLine: false },
] as const) {
  test(`Read puts the ${locale} switch and actions in a row above the title, which keeps the column's width, in a ${frame} px pane`, async ({ page }) => {
    await page.goto(`/?editor=login&frame=${frame}x782&locale=${locale}`);
    await expect(page.locator('.library-reader')).toBeVisible();
    const head = page.locator('.library-reader-head');
    const title = head.getByRole('heading', { level: 1 });
    await expect(title).toHaveText('Login flake: the cookie parser throws on an empty Set-Cookie header');
    const [crumbs, titleBox, column] = [
      await box(head.getByRole('navigation')), await box(title),
      await box(page.locator('.library-reader .library-reader-column:has(> .library-reader-head)')),
    ];
    const controls = [
      await box(head.getByRole('group', { name: library.edit.view, exact: true })),
      await box(head.locator('button[aria-pressed]').filter({ hasText: factory.tray.button })),
      await box(head.getByRole('button', { name: library.history.title, exact: true })),
      await box(head.getByRole('button', { name: library.markUnread, exact: true })),
      await box(head.getByRole('button', { name: shell.ui.actionBar.moreActions, exact: true })),
    ];
    const [switchBox, trayBox, versionsBox, unreadBox, moreBox] = controls;
    const kicker = await box(head.locator('.library-kind-chip'));
    const right = (found: { x: number; width: number }) => found.x + found.width;
    const bottom = (found: { y: number; height: number }) => found.y + found.height;
    const center = (found: { y: number; height: number }) => found.y + found.height / 2;

    /* The row sits between the crumb and the title, 14 px from each. The
       page's kind starts it. */
    for (const found of [kicker, ...controls]) {
      expect(found.y).toBeGreaterThanOrEqual(bottom(crumbs));
      expect(bottom(found)).toBeLessThanOrEqual(titleBox.y);
    }
    expect(Math.min(kicker.y, switchBox.y) - bottom(crumbs)).toBeCloseTo(14, 0);
    expect(kicker.x).toBeCloseTo(column.x, 0);
    expect(titleBox.y - Math.max(...controls.map(bottom))).toBeCloseTo(14, 0);
    /* The title runs from the column's left edge to its right edge. */
    expect(Math.abs(titleBox.x - column.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(right(titleBox) - right(column))).toBeLessThanOrEqual(0.5);
    /* Every control stays inside the column, and the row ends at its right
       edge. Nothing in the row runs past that edge, so the header never
       scrolls the reader sideways. */
    for (const found of controls) {
      expect(found.x).toBeGreaterThanOrEqual(column.x - 0.5);
      expect(right(found)).toBeLessThanOrEqual(right(column) + 0.5);
    }
    expect(Math.abs(right(moreBox) - right(column))).toBeLessThanOrEqual(0.5);
    const rowEnd = await head.getByRole('group', { name: library.edit.view, exact: true }).evaluate(group =>
      Math.max(...[...group.closest('header > div')!.querySelectorAll('*')].map(element => element.getBoundingClientRect().right)));
    expect(rowEnd).toBeLessThanOrEqual(right(column) + 0.5);

    if (oneLine) {
      for (const found of [kicker, trayBox, versionsBox, unreadBox, moreBox]) {
        expect(Math.abs(center(found) - center(switchBox))).toBeLessThanOrEqual(0.5);
      }
      expect(trayBox.x - right(switchBox)).toBeCloseTo(10, 0);
      expect(versionsBox.x - right(trayBox)).toBeCloseTo(2, 0);
      expect(unreadBox.x - right(versionsBox)).toBeCloseTo(2, 0);
      expect(moreBox.x - right(unreadBox)).toBeCloseTo(2, 0);
    } else {
      expect(switchBox.y).toBeGreaterThanOrEqual(bottom(kicker));
      expect(Math.abs(right(switchBox) - right(column))).toBeLessThanOrEqual(0.5);
      for (const found of [trayBox, versionsBox, unreadBox, moreBox]) expect(found.y).toBeGreaterThanOrEqual(bottom(switchBox));
    }
  });
}

const formatButton = (page: Page, name: string) =>
  page.getByRole('toolbar', { name: 'Format' }).getByRole('button', { name, exact: true });

/* Puts the caret at the start of line `number`, counted from 1. */
async function goToLine(page: Page, number: number) {
  await page.keyboard.press('ControlOrMeta+Home');
  for (let line = 1; line < number; line += 1) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Home');
}

test('the toolbar sits above the source with its nine buttons, and Bold names its keys', async ({ page }) => {
  await edit(page, '/?editor=findings');
  const toolbar = page.getByRole('toolbar', { name: 'Format' });
  await expect(toolbar.getByRole('button')).toHaveText(Array(9).fill(''));
  const names = await toolbar.getByRole('button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')));
  expect(names).toEqual(['Heading', 'Bold', 'Italic', 'Quote', 'Code', 'Link', 'Bulleted list', 'Numbered list', 'Task list']);
  expect((await box(toolbar)).y).toBeLessThan((await box(firstLine(page))).y);
  await formatButton(page, 'Bold').hover();
  /* The hint's popup has no role of its own: find it by its key chip. */
  const keys = page.locator('kbd', { hasText: /^(⌘|Ctrl\+)B$/ });
  await expect(keys).toBeVisible();
  await expect(keys.locator('..')).toHaveText(/^Bold\s*(⌘|Ctrl\+)B$/);
});

test('Esc then Shift-Tab moves focus from the source to the toolbar, the arrow keys move along it, and Tab goes back', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+Tab');
  await expect(formatButton(page, 'Heading')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(formatButton(page, 'Bold')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(editorBox(page)).toBeFocused();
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
  await formatButton(page, 'Bulleted list').click();
  await goToLine(page, 41);
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await formatButton(page, 'Bold').click();
  await goToLine(page, 42);
  await formatButton(page, 'Heading').click();
  await goToLine(page, 60);
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+End');
  await formatButton(page, 'Numbered list').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText('Saved, version 2', { exact: true })).toBeVisible();

  const saved = await page.evaluate(async () => {
    const response = await fetch('/api/v1/factory/library/pages/page-line-endings/versions/1');
    const stored: PageVersionDetail = await response.json();
    return { before: stored.body_markdown, after: window.posts[0].body_markdown };
  });
  expect(saved.after.startsWith('﻿')).toBe(true);
  expect(/\r(?!\n)|(?<!\r)\n/.test(saved.after)).toBe(false);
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

test('Tab nests a bullet under a numbered item at its text, and Read draws it inside that item', async ({ page }) => {
  await edit(page, '/?editor=findings');
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('1. Run the login test');
  await page.keyboard.press('Enter');
  await formatButton(page, 'Bulleted list').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Repeat it 100 times');
  await expect(editorBox(page).locator('.cm-line').last()).toHaveText('   - Repeat it 100 times');
  await option(page, 'Read').click();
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

test('a pasted image shows Saving image… until it is stored, then its link at the paste and its block, and Read shows it', async ({ page }) => {
  await edit(page, '/?editor=login');
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.evaluate(() => window.holdNextImage());
  await pasteFiles(page, [{ name: 'ci-failure.png', png: '#f87171' }]);
  await expect(editorBox(page).getByRole('status')).toHaveText('Saving image…');
  await page.keyboard.type('After.');
  await page.evaluate(() => window.releaseImage());
  const lines = editorBox(page).locator('.cm-line');
  await expect(lines.last()).toHaveText(/After\.$/);
  const text = (await lines.last().textContent())!.replace(/After\.$/, '');
  expect(text).toMatch(PASTED_LINK);
  await expect(editorBox(page).getByText(/^ci-failure\.png · pasted · [\d.]+ KB$/)).toBeVisible();
  await expect(editorBox(page).getByRole('status')).toHaveCount(0);
  expect(await page.evaluate(() => window.imagePosts.length)).toBe(1);
  await option(page, 'Read').click();
  const image = page.locator('.library-reader img[alt="ci-failure"]');
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(64);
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

test('two images with one clipboard name store two files, and Read shows each its own', async ({ page }) => {
  await edit(page, '/?editor=login');
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await pasteFiles(page, [{ name: 'ci-failure.png', png: '#f87171' }]);
  await expect(editorBox(page).getByText(/^ci-failure\.png · pasted/)).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await pasteFiles(page, [{ name: 'ci-failure.png', png: '#60a5fa' }]);
  await expect(editorBox(page).getByText(/^ci-failure\.png · pasted/)).toHaveCount(2);
  const links = (await editorBox(page).locator('.cm-line').allTextContents()).filter(line => PASTED_LINK.test(line));
  expect(links).toHaveLength(2);
  expect(new Set(links).size).toBe(2);
  await option(page, 'Read').click();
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
