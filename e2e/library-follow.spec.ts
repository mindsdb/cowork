import { expect, test, type Page } from '@playwright/test';
import { buttonRow } from './helpers/button-row';
import { box, button, editorBox, nextFrames } from './helpers/library-page';
import { step, STEPS_BODY } from './library-reader/steps-page';

/* What stays in place on screen as someone else's version comes into the open
   text, and how a clash is laid out there. happy-dom lays nothing out, so both
   need a real browser. The page is the one library-editor.spec.ts opens. */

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

const clash = (page: Page) => editorBox(page).locator('.library-clash');
const columns = {
  yours: (page: Page) => clash(page).locator('.library-clash__yours'),
  theirs: (page: Page) => clash(page).getByRole('group', { name: 'Version 2 · Build', exact: true }),
};
const caretTop = (page: Page) => page.evaluate(() => window.caretTop());

/* Opens the long page of steps-page.ts and types `text` at the end of step 8,
   with that row in the middle of the view. */
async function typeInStep(page: Page, text: string, query = 'steps') {
  await page.goto('/?editor=' + query);
  const line = editorBox(page).locator('.cm-line', { hasText: step(8) });
  await expect(line).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await line.evaluate(element => element.scrollIntoView({ block: 'center' }));
  await line.click();
  /* The first End stops where the row wraps, as in a narrow pane. */
  await page.keyboard.press('End');
  await page.keyboard.press('End');
  await page.keyboard.type(text);
  expect(await page.evaluate(() => window.editorText())).toContain(step(8) + text + '\n');
}

/* The same, and Build then changes that paragraph and adds one far above it.
   Answers where the user's row was before Build's version came. */
async function openClash(page: Page, query?: string) {
  await typeInStep(page, ' I measured it.', query);
  const top = await caretTop(page);
  await page.evaluate(body => window.agentSaves(body), STEPS_BODY
    .replace(step(2), step(2) + '\n\nStep 2 ran twice.')
    .replace('Step 8 took longer than', 'Step 8 took **twice** as long as'));
  await expect(clash(page)).toHaveCount(1);
  await nextFrames(page);
  return top;
}

const TABLE = '| Step | Time |\n| --- | --- |\n' + [1, 2, 3, 4, 5].map(number => `| ${number} | ${number * 12} s |`).join('\n');
for (const [name, before, added] of [
  ['28 paragraphs above the view', '## Step 2\n', 'A new paragraph.\n\n'.repeat(28)],
  ['a table above the view', '## Step 2\n', TABLE + '\n\n'],
  ['a table in view above the caret', '## Step 8\n', TABLE + '\n\n'],
]) {
  test(`the row the user types on stays in place as a version with ${name} joins`, async ({ page }) => {
    await typeInStep(page, ' I measured it.');
    const top = await caretTop(page);
    await page.evaluate(body => window.agentSaves(body), STEPS_BODY.replace(before, added + before));
    await expect.poll(() => page.evaluate(() => window.editorText())).toContain(added + before);
    await nextFrames(page);
    expect(Math.abs(await caretTop(page) - top)).toBeLessThanOrEqual(1);
    /* The next key scrolls nothing either. */
    await page.keyboard.type(' Twice.');
    await nextFrames(page);
    expect(Math.abs(await caretTop(page) - top)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => window.editorText())).toContain(step(8) + ' I measured it. Twice.\n');
  });
}

test('the row the user types on stays in place as a version joins a page with nothing left to save', async ({ page }) => {
  await typeInStep(page, ' I measured it.');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.locator('.library-page-title').getByText('Saved', { exact: true })).toBeVisible();
  const top = await caretTop(page);
  await page.evaluate(before => window.agentSaves(window.editorText().replace(before, 'A new paragraph.\n\n' + before)), '## Step 2\n');
  /* A screen reader hears of the version, and no line of the page shows it. */
  await expect(page.getByRole('status').filter({ hasText: 'Build saved version 3' })).toHaveCount(1);
  await nextFrames(page);
  expect(await page.evaluate(() => window.editorText())).toContain('A new paragraph.');
  expect(Math.abs(await caretTop(page) - top)).toBeLessThanOrEqual(1);
});

/* The row is further down the long page than the short one has text. */
test('the row the user types on stays in place as a version makes a short page long, in the Markdown of a pane of 300 px', async ({ page }) => {
  const short = ['# Short page', 'First paragraph here.', 'Second paragraph here.', 'The row the user is on.', 'Last paragraph.'].join('\n\n') + '\n';
  await page.goto('/?editor=steps&frame=300x782');
  await expect(editorBox(page)).toBeVisible();
  await page.evaluate(body => window.agentSaves(body), short);
  await expect.poll(() => page.evaluate(() => window.editorText())).toBe(short);
  await page.evaluate(() => document.fonts.ready);
  await button(page, 'View Markdown').click();
  await editorBox(page).locator('.cm-line', { hasText: 'The row the user is on.' }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' I am.');
  const top = await caretTop(page);
  const added = 'A new paragraph.\n\n'.repeat(40);
  await page.evaluate(body => window.agentSaves(body), short.replace('Second', added + 'Second'));
  await expect.poll(() => page.evaluate(() => window.editorText())).toContain(added);
  await nextFrames(page);
  expect(Math.abs(await caretTop(page) - top)).toBeLessThanOrEqual(1);
});

for (const name of ['Keep yours', 'Use Build’s']) {
  test(`the row the user types on stays in place as a clash opens there, and as ${name} closes it`, async ({ page }) => {
    const top = await openClash(page);
    const open = await caretTop(page);
    expect(Math.abs(open - top)).toBeLessThanOrEqual(1);
    await expect(button(page, name)).toBeInViewport();
    await button(page, name).click();
    await expect(clash(page)).toHaveCount(0);
    await nextFrames(page);
    expect(Math.abs(await caretTop(page) - open)).toBeLessThanOrEqual(1);
  });
}

/* The words typed since the last merge are merged as the button is pressed,
   and the clash closes in the same task. The app's bar stands over the work
   item, and the window has room to scroll, so CodeMirror can scroll it. */
test('the row the user types on stays in place in a User story as Keep yours closes a clash right after a key', async ({ page }) => {
  await openClash(page, 'story');
  await page.addStyleTag({ content: '#root { box-sizing: border-box; padding-top: 60px; } #root > main { height: calc(100vh - 60px) !important; }'
    + ' body::after { content: ""; position: absolute; top: 100vh; height: 400px; width: 1px; }' });
  const line = editorBox(page).locator('.cm-line', { hasText: step(10) });
  await line.evaluate(element => element.scrollIntoView({ block: 'center' }));
  await line.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' So did I.');
  await nextFrames(page);
  const top = await caretTop(page);
  await button(page, 'Keep yours').evaluate((element: HTMLElement) => element.click());
  await expect(clash(page)).toHaveCount(0);
  await nextFrames(page);
  expect(Math.abs(await caretTop(page) - top)).toBeLessThanOrEqual(1);
});

/* Where the user's row is in a User story, and how far its side is scrolled. */
const storyPlace = async (page: Page) => ({
  row: await caretTop(page), scroll: await page.locator('.factory-wi__side').evaluate(element => element.scrollTop),
});

test('the row the user types on stays in place in a User story as a clash opens there, and comes back to it with Back to the draft', async ({ page }) => {
  const top = await openClash(page, 'story');
  const place = () => storyPlace(page);
  const before = await place();
  expect(before.scroll).toBeGreaterThan(0);
  expect(Math.abs(before.row - top)).toBeLessThanOrEqual(1);
  await button(page, 'Show diff').click();
  await expect(editorBox(page)).toBeHidden();
  await button(page, 'Back to the draft').click();
  await expect(clash(page)).toHaveCount(1);
  await nextFrames(page);
  const after = await place();
  expect(Math.abs(after.row - before.row)).toBeLessThanOrEqual(1);
  expect(Math.abs(after.scroll - before.scroll)).toBeLessThanOrEqual(1);
});

test('a User story read from its top stays there as a version puts its first paragraph lower down', async ({ page }) => {
  await page.goto('/?editor=story');
  await expect(editorBox(page)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const side = page.locator('.factory-wi__side');
  const request = step(1) + '\n';
  const story = '## Story\n\n' + 'Plan wrote this paragraph.\n\n'.repeat(4) + '> ' + request + '\n' + STEPS_BODY;
  for (const body of [request, story, story + '\n## State\n\nBuild is done.\n']) {
    await page.evaluate(next => window.agentSaves(next), body);
    await expect.poll(() => page.evaluate(() => window.editorText())).toBe(body);
    await nextFrames(page);
    expect(await side.evaluate(element => element.scrollTop)).toBe(0);
  }
  await expect(editorBox(page)).not.toBeFocused();
});

/* Drafts find no room in the window's storage from here on. */
const fillStorage = (page: Page) => page.evaluate(() => {
  Storage.prototype.setItem = () => { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); };
});
const unkept = (page: Page) => page.getByText(/^Your draft isn’t kept on this computer/);

/* Opens Versions with version 1 chosen, and shows step 8 in the middle again. */
async function chooseVersion(page: Page) {
  await button(page, 'Versions').click();
  await page.getByRole('button', { name: /^Version 1\b/ }).click();
  await editorBox(page).locator('.cm-line', { hasText: step(8) }).evaluate(element => element.scrollIntoView({ block: 'center' }));
  await nextFrames(page);
}

/* A key presses Compare without a scroll to it. */
async function compare(page: Page) {
  await page.getByRole('button', { name: /^Compare/ }).evaluate((element: HTMLElement) => element.click());
  await expect(editorBox(page)).toBeHidden();
}

test('the row the user types on comes back in a User story as a diff of two versions closes', async ({ page }) => {
  await typeInStep(page, ' I measured it.', 'story');
  await page.evaluate(body => window.agentSaves(body), STEPS_BODY.replace(step(2), step(2) + ' Step 2 ran twice.'));
  await expect(editorBox(page)).toContainText('Step 2 ran twice.');
  await chooseVersion(page);
  const before = await storyPlace(page);
  expect(before.scroll).toBeGreaterThan(0);
  await compare(page);
  await button(page, 'Close the diff').click();
  await expect(editorBox(page)).toBeVisible();
  await nextFrames(page);
  const after = await storyPlace(page);
  expect(Math.abs(after.row - before.row)).toBeLessThanOrEqual(1);
  expect(Math.abs(after.scroll - before.scroll)).toBeLessThanOrEqual(1);
});

/* The editor draws its tables anew as it shows again, and their content comes
   a moment after. Whether that moves a row depends on how far the side is
   scrolled, so this reads several rows. */
test('each row a user types on, among tables, comes back in a User story as a diff of two versions closes', async ({ page }) => {
  await page.goto('/?editor=story');
  await expect(editorBox(page)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const table = '| Step | Time |\n| --- | --- |\n| 1 | 12 s |\n| 2 | 24 s |\n\n';
  const body = Array.from({ length: 30 }, (_, index) => `## Step ${index + 1}\n\n${step(index + 1)}\n\n` + (index % 6 ? '' : table)).join('');
  await page.evaluate(next => window.agentSaves(next), body);
  await expect.poll(() => page.evaluate(() => window.editorText())).toBe(body);
  /* Opened again, no block is marked as changed. */
  await page.evaluate(() => window.closePage());
  await expect(editorBox(page)).toHaveCount(0);
  await page.evaluate(() => window.openPage());
  await expect(editorBox(page)).toBeVisible();
  await button(page, 'Versions').evaluate((element: HTMLElement) => element.click());
  await page.getByRole('button', { name: /^Version 1\b/ }).evaluate((element: HTMLElement) => element.click());
  const moved: Record<number, number> = {};
  for (const number of [15, 16, 17, 18, 19, 20]) {
    const line = editorBox(page).locator('.cm-line', { hasText: step(number) });
    const center = () => line.evaluate(element => element.scrollIntoView({ block: 'center' }));
    /* Only the text near the view is drawn. */
    while (await line.count() === 0) {
      await page.locator('.factory-wi__side').evaluate(element => { element.scrollTop += 200; });
      await nextFrames(page);
    }
    await center();
    await nextFrames(page);
    await line.click();
    await center();
    await nextFrames(page);
    const { row } = await storyPlace(page);
    await compare(page);
    await button(page, 'Close the diff').click();
    await expect(editorBox(page)).toBeVisible();
    await nextFrames(page);
    const by = Math.round((await storyPlace(page)).row - row);
    if (Math.abs(by) > 1) moved[number] = by;
  }
  expect(moved).toEqual({});
});

/* The browser itself keeps a row in place below what grows in the same
   scroller, but not at the scroller's top, and not in a scroller of its own
   under what grows, as a Library page's editor is. */
test('the row the user types on stays in place on a page as the restored draft\'s line goes with the first key', async ({ page }) => {
  await typeInStep(page, ' I measured it.');
  await expect.poll(() => page.evaluate(() => JSON.stringify(localStorage))).toContain(' I measured it.');
  await page.reload();
  const restored = page.getByText(/^Unsaved draft restored from /);
  await expect(restored).toBeVisible();
  await nextFrames(page);
  /* The line takes nothing of the text away as the page opens. */
  expect(await page.locator('.cm-scroller').evaluate(element => element.scrollTop)).toBe(0);
  const line = editorBox(page).locator('.cm-line', { hasText: step(8) });
  await line.evaluate(element => element.scrollIntoView({ block: 'center' }));
  await line.click();
  await page.keyboard.press('End');
  const top = await caretTop(page);
  await page.keyboard.type(' Twice.');
  await expect(restored).toBeHidden();
  await nextFrames(page);
  expect(Math.abs(await caretTop(page) - top)).toBeLessThanOrEqual(1);
});

/* Types at the end of step 8's text, whose save fails, and opens the page
   again on the draft that stays. */
async function reopenWithDraft(page: Page) {
  await editorBox(page).locator('.cm-line', { hasText: step(8) }).first().click();
  await page.evaluate(() => window.failNextSave('network'));
  await page.keyboard.type('x');
  await page.evaluate(() => window.closePage());
  await expect(editorBox(page)).toHaveCount(0);
  await page.evaluate(() => window.openPage());
  await expect(page.getByText(/^Unsaved draft restored from /)).toBeVisible();
  await nextFrames(page);
}

test('the first key in a restored draft brings back the row it goes to, from far above it', async ({ page }) => {
  await page.goto('/?editor=steps');
  await expect(editorBox(page)).toBeVisible();
  const body = Array.from({ length: 80 }, (_, index) => `## Step ${index + 1}\n\n${step(index + 1)}\n\n` + (index % 2 ? '' : TABLE + '\n\n')).join('');
  await page.evaluate(next => window.agentSaves(next), body);
  await expect.poll(() => page.evaluate(() => window.editorText())).toBe(body);
  await reopenWithDraft(page);
  const { x, y, width, height } = await box(page.locator('.cm-scroller'));
  await page.mouse.move(x + width / 2, y + height / 2);
  const wheel = async (by: number, times: number) => {
    for (let turn = 0; turn < times; turn += 1) {
      await page.mouse.wheel(0, by);
      await nextFrames(page);
    }
  };
  await wheel(250, 16);
  await page.mouse.click(x + 60, y + height / 2);
  await nextFrames(page);
  await wheel(-250, 16);
  await page.keyboard.type('x');
  await expect(page.getByText(/^Unsaved draft restored from /)).toBeHidden();
  await nextFrames(page);
  const pane = await box(page.locator('.cm-scroller'));
  const top = await caretTop(page);
  expect(top).toBeGreaterThanOrEqual(pane.y);
  expect(top).toBeLessThan(pane.y + pane.height);
});

test('a link to a line shows it as high in the text under the line of a restored draft as without one', async ({ page }) => {
  const heading = editorBox(page).locator('.cm-line', { hasText: /Step 8$/ });
  const below = async () => (await box(heading)).y - (await box(page.locator('.cm-scroller'))).y;
  await page.goto('/?editor=steps&line=' + (STEPS_BODY.split('\n').indexOf('## Step 8') + 1));
  await expect(heading).toBeInViewport();
  await page.evaluate(() => document.fonts.ready);
  await nextFrames(page);
  const before = await below();
  await reopenWithDraft(page);
  expect(Math.abs(await below() - before)).toBeLessThanOrEqual(1);
});

test('the row the user types on stays in place on a page as a version that can\'t be read shows its line, and as Retry takes it away', async ({ page }) => {
  await typeInStep(page, ' I measured it.');
  const top = await caretTop(page);
  await page.evaluate(body => {
    window.failVersionReads(true);
    window.agentSaves(body);
  }, STEPS_BODY.replace(step(10), step(10) + ' Build timed it.'));
  const failed = page.getByText(/Couldn't load the versions to merge\. Try again\.$/);
  await expect(failed).toBeVisible();
  await nextFrames(page);
  expect(Math.abs(await caretTop(page) - top)).toBeLessThanOrEqual(1);
  await page.evaluate(() => window.failVersionReads(false));
  await button(page, 'Retry').click();
  await expect(failed).toBeHidden();
  await expect(editorBox(page)).toContainText('Build timed it.');
  await nextFrames(page);
  expect(Math.abs(await caretTop(page) - top)).toBeLessThanOrEqual(1);
});

/* The storage line comes over the text, and goes once the draft is saved. */
test('the row the user types on comes back in a User story as a diff closes that showed while a line over the text went', async ({ page }) => {
  await page.goto('/?editor=story');
  await expect(editorBox(page)).toBeVisible();
  await page.evaluate(body => window.agentSaves(body), STEPS_BODY.replace(step(2), step(2) + ' Step 2 ran twice.'));
  await expect(editorBox(page)).toContainText('Step 2 ran twice.');
  await fillStorage(page);
  await chooseVersion(page);
  await editorBox(page).locator('.cm-line', { hasText: step(8) }).click();
  await page.keyboard.type('x');
  await expect(unkept(page)).toHaveCount(1);
  await nextFrames(page);
  const { row } = await storyPlace(page);
  await compare(page);
  await expect(unkept(page)).toHaveCount(0);
  await button(page, 'Close the diff').click();
  await expect(editorBox(page)).toBeVisible();
  await nextFrames(page);
  expect(Math.abs((await storyPlace(page)).row - row)).toBeLessThanOrEqual(1);
});

test('the row the user types on stays in place at the top of a User story as the line on its storage comes', async ({ page }) => {
  await page.goto('/?editor=story');
  await editorBox(page).locator('.cm-line', { hasText: step(1) }).click();
  await page.evaluate(() => document.fonts.ready);
  const before = await storyPlace(page);
  expect(before.scroll).toBe(0);
  await fillStorage(page);
  await page.keyboard.type('x');
  await expect(unkept(page)).toHaveCount(1);
  await nextFrames(page);
  const after = await storyPlace(page);
  expect(Math.abs(after.row - before.row)).toBeLessThanOrEqual(1);
  expect(after.scroll).toBeGreaterThan(0);
});

test('a line that comes over the first rows of a page leaves the row the user types on in view', async ({ page }) => {
  await page.goto('/?editor=steps');
  await editorBox(page).locator('.cm-line').first().click();
  await page.evaluate(() => document.fonts.ready);
  await fillStorage(page);
  await page.keyboard.type('x');
  await expect(unkept(page)).toBeVisible();
  await nextFrames(page);
  const scroller = await box(page.locator('.cm-scroller'));
  expect(await caretTop(page)).toBeGreaterThanOrEqual(scroller.y);
});

test('an amber rule stands beside a paragraph that a version changed, inside the page, with a label that no copy holds', async ({ page }) => {
  await typeInStep(page, ' I measured it.');
  await page.evaluate(body => window.agentSaves(body), STEPS_BODY.replace(step(7), step(7) + ' It waits on step 6.'));
  const changed = editorBox(page).locator('.library-changed');
  await expect(changed).toHaveText(`${step(7)} Build, just now: It waits on step 6.`);
  const rule = await changed.evaluate(element => {
    const { width, left, backgroundColor } = getComputedStyle(element, '::before');
    const scroller = element.closest('.cm-scroller')!;
    return {
      width, color: backgroundColor, room: element.getBoundingClientRect().left + parseFloat(left) - scroller.getBoundingClientRect().left,
    };
  });
  expect(rule.width).toBe('2px');
  /* The scroller cuts off what is over its edge. */
  expect(rule.room).toBeGreaterThanOrEqual(0);
  const amber = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement('i'));
    probe.style.color = 'color-mix(in srgb, var(--warning) 55%, transparent)';
    const { color } = getComputedStyle(probe);
    probe.remove();
    return color;
  });
  expect(rule.color).toBe(amber);

  await changed.click({ clickCount: 3 });
  expect(await page.evaluate(() => getSelection()?.toString().trim())).toBe(step(7) + ' It waits on step 6.');
});

test('a clash fits a page of 300 px, with Build\'s paragraph over the user\'s', async ({ page }) => {
  await openClash(page, 'steps&frame=300x782');
  const [yours, theirs] = [await box(columns.yours(page)), await box(columns.theirs(page))];
  expect(theirs.y + theirs.height).toBeLessThanOrEqual(yours.y);
  expect((await box(page.locator('.library-page__col'))).width).toBe(300);
  const column = await box(page.locator('.library-page-edit'));
  const reach = await clash(page).evaluate(element => {
    const boxes = [element, ...element.querySelectorAll('*')].map(part => part.getBoundingClientRect()).filter(({ width }) => width > 0);
    return { left: Math.min(...boxes.map(({ left }) => left)), right: Math.max(...boxes.map(({ right }) => right)) };
  });
  expect(reach.left).toBeGreaterThanOrEqual(column.x);
  expect(reach.right).toBeLessThanOrEqual(column.x + column.width);
  for (const part of ['.library-page', '.cm-scroller']) {
    expect(await page.locator(part).evaluate(element => element.scrollWidth - element.clientWidth), part).toBeLessThanOrEqual(0);
  }
  /* Buttons with too little room would shrink, and their words run over the edge. */
  const line = editorBox(page).locator('.library-clash-line');
  expect(await buttonRow(line.getByRole('button'), line)).toMatchObject({ answers: 3, inside: true, wrapped: [] });
});

test('the Markdown shortcut shows a clash\'s Markdown, and leaves the mode unchanged in its diff', async ({ page }) => {
  await openClash(page);
  await expect(columns.theirs(page)).toContainText(step(8).replace('longer than', 'twice as long as'));
  const toggle = button(page, 'View Markdown');
  await button(page, 'Show diff').click();
  await expect(toggle).toBeDisabled();
  await page.keyboard.press('ControlOrMeta+Shift+m');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await button(page, 'Back to the draft').click();
  await expect(toggle).toBeEnabled();
  await page.keyboard.press('ControlOrMeta+Shift+m');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(columns.yours(page)).toHaveText(step(8) + ' I measured it.');
  await expect(columns.theirs(page)).toContainText(step(8).replace('longer than', '**twice** as long as'));
});
