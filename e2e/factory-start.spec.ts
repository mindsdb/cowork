import { expect, test, type Locator, type Page } from '@playwright/test';

/* The Start box and the coordinator's chat at the widths their boards draw.
   happy-dom has no layout, so whether a label is cut, a pick leaves its box
   or two edges line up needs a real browser. Set FACTORY_START_SHOTS=<dir>
   to also save a screenshot of each case. */

const box = async (locator: Locator) => (await locator.boundingBox())!;

async function shot(name: string, locator: Locator) {
  const dir = process.env.FACTORY_START_SHOTS;
  if (dir) await locator.screenshot({ path: `${dir}/${name}.png` });
}

async function openStartBox(page: Page, width: number, project = 'cowork-server', sample = '') {
  await page.goto(`/factory-workspace-fixture.html?theme=dark&startbox=${width}&project=${encodeURIComponent(project)}&sample=${sample}`);
  const frame = page.locator('.factory-start__frame');
  await expect(frame.getByRole('button', { name: /Claude · your sign-in/ })).toBeVisible();
  expect(Math.round((await box(frame)).width)).toBe(width);
  return frame;
}

/* The Start box's picks, by the whole label each must show. */
const picks = (frame: Locator, project: string) => {
  const foot = frame.locator('.factory-start__foot');
  return [
    { label: project, pick: frame.locator('.factory-start__project .meta-pill') },
    { label: 'Mode:', pick: frame.locator('.factory-start__mode') },
    { label: 'Claude · your sign-in', pick: foot.getByRole('button', { name: /Claude · your sign-in/ }) },
    { label: 'Opus 5.5', pick: foot.getByRole('combobox', { name: 'Model' }) },
    { label: 'Medium', pick: foot.getByRole('button', { name: 'Effort' }) },
  ];
};

/* The parts of the element whose text is cut: a box narrower than its
   content, which is what an ellipsis or a clip leaves. A label for screen
   readers alone is a 1px box by design. */
const cuts = (locator: Locator) => locator.evaluate(element => [element, ...element.querySelectorAll('*')]
  .filter(node => node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== 'visible')
  .map(node => `${node.tagName.toLowerCase()}.${node.className}: ${node.textContent}`));

async function expectWholePicks(frame: Locator, project: string) {
  const outer = await box(frame);
  const foot = frame.locator('.factory-start__foot');
  const footer = await box(foot);
  for (const { label, pick } of picks(frame, project)) {
    await expect(pick, label).toContainText(label);
    /* A label that just changed animates to its new width. */
    await expect.poll(() => cuts(pick), `${label} is cut`).toEqual([]);
    const own = await box(pick);
    expect(own.y).toBeGreaterThanOrEqual(outer.y);
    expect(own.y + own.height).toBeLessThanOrEqual(outer.y + outer.height);
    expect(own.x, `${label} starts inside the box`).toBeGreaterThanOrEqual(outer.x);
    expect(own.x + own.width, `${label} ends inside the box`).toBeLessThanOrEqual(outer.x + outer.width);
  }
  const start = await box(foot.getByRole('button', { name: /^Create/ }));
  expect(start.y).toBeGreaterThanOrEqual(footer.y);
  expect(start.y + start.height).toBeLessThanOrEqual(footer.y + footer.height);
  expect(footer.y + footer.height).toBeLessThanOrEqual(outer.y + outer.height);
  expect(Math.round(footer.x + footer.width - (start.x + start.width))).toBe(14);
}

test('a change of harness in the Start box keeps the model and the effort, there and back', async ({ page }) => {
  const frame = await openStartBox(page, 680);
  const model = frame.getByRole('combobox', { name: 'Model' });
  const effort = frame.getByRole('button', { name: 'Effort' });
  await effort.click();
  await page.getByRole('menuitemradio', { name: 'High', exact: true }).click();
  for (const [from, to] of [['Claude · your sign-in', 'Codex · MindsHub'], ['Codex · MindsHub', 'Claude · your sign-in']]) {
    await frame.getByRole('button', { name: new RegExp(from) }).click();
    await page.getByRole('menuitemradio', { name: to }).click();
    await expect(frame.getByRole('button', { name: new RegExp(to) })).toBeVisible();
    await expect(model).toContainText('Opus 5.5');
    await expect(effort).toContainText('High');
    if (to === 'Codex · MindsHub') await shot('start-box-codex', page.locator('.factory-start-column'));
  }
});

test('a 680px Start box shows every pick whole: the project and Mode under the text, the rest in the foot after Runs on', async ({ page }) => {
  const frame = await openStartBox(page, 680);
  await shot('start-box-680', page.locator('.factory-start-column'));
  await expectWholePicks(frame, 'cowork-server');

  const text = await box(frame.getByRole('textbox'));
  const [project, mode, harness, model, effort] = await Promise.all(picks(frame, 'cowork-server').map(({ pick }) => box(pick)));
  const foot = await box(frame.locator('.factory-start__foot'));
  const runsOn = await box(frame.getByText('Runs on', { exact: true }));
  const start = await box(frame.getByRole('button', { name: /^Create/ }));
  /* The body: the project and Mode on one line under the text, over the foot. */
  expect(project.y).toBeGreaterThanOrEqual(text.y + text.height);
  expect(mode.y).toBe(project.y);
  expect(project.y + project.height).toBeLessThanOrEqual(foot.y);
  /* The foot: one line from edge to edge of the box, Runs on, the three picks, then Create at its right end. */
  const outer = await box(frame);
  expect(Math.round(foot.width)).toBe(678);
  expect(Math.round(foot.y + foot.height)).toBe(Math.round(outer.y + outer.height) - 1);
  for (const part of [harness, model, effort]) {
    expect(part.y).toBeGreaterThanOrEqual(foot.y);
    expect(part.y).toBe(harness.y);
    expect(part.height).toBe(28);
  }
  expect(runsOn.x + runsOn.width).toBeLessThanOrEqual(harness.x);
  expect(harness.x + harness.width).toBeLessThanOrEqual(model.x);
  expect(model.x + model.width).toBeLessThanOrEqual(effort.x);
  expect(effort.x + effort.width).toBeLessThanOrEqual(start.x);
  expect(Math.round(outer.x + outer.width - (start.x + start.width))).toBe(15);
  expect(Math.round(outer.height)).toBe(153);
});

const kinds = (page: Page) => page.getByRole('group', { name: 'What kind of work?' });

async function expectKindLayout(page: Page, frame: Locator, width: number, selected: string) {
  const group = kinds(page);
  const chips = group.locator('button');
  const more = selected === 'Dependency update' ? selected : 'More';
  await expect(chips).toHaveText(['Plan decides', 'Feature', 'Small fix', 'Debug', 'PR review', 'Security', 'General', more]);
  await expect(group.locator('[aria-pressed="true"], [aria-current="true"]')).toHaveText(selected);
  await page.evaluate(() => document.fonts.ready);
  const trigger = group.getByRole('combobox');
  await expect(trigger).toHaveAccessibleName(more);
  if (more === 'More') {
    const ink = await group.getByRole('button', { name: 'Feature' }).evaluate(button => getComputedStyle(button).color);
    await expect(trigger.getByText('More')).toHaveCSS('color', ink);
  }
  await expect.poll(() => cuts(group)).toEqual([]);
  const outer = await box(frame);
  expect(Math.round(outer.width)).toBe(width);
  const bounds = await chips.evaluateAll(buttons => buttons.map(button => {
    const { top, bottom, left, right } = button.getBoundingClientRect();
    return { top, bottom, left, right };
  }));
  for (const chip of bounds) {
    expect(chip.left).toBeGreaterThanOrEqual(outer.x);
    expect(chip.right).toBeLessThanOrEqual(outer.x + outer.width);
    expect(chip.bottom).toBeLessThanOrEqual(outer.y);
  }
  if (width < 680) expect(bounds.at(-1)!.top).toBeGreaterThanOrEqual(bounds[0].bottom);
  else if (more === 'More') expect(bounds.at(-1)!.top).toBe(bounds[0].top);
  await expectWholePicks(frame, 'cowork-server');
  await shot(`start-kinds-${selected}-${width}`, page.locator('.factory-start-column'));
}

/* Remove the decorative surround so a resize matches the desktop shell. */
async function fitWindow(page: Page) {
  await page.locator('[data-shot="window"]').evaluate(node => {
    Object.assign(node.style, {
      position: 'fixed', inset: '0', width: '100vw', height: '100vh', margin: '0', padding: '0', gap: '0',
    });
  });
}

for (const selected of ['Plan decides', 'Security', 'Dependency update']) {
  test(`the chips above the Start box show ${selected} in full, even after narrowing the window`, async ({ page }) => {
    for (const width of [480, 680]) {
      const frame = await openStartBox(page, width);
      if (selected === 'Security') {
        const security = kinds(page).getByRole('button', { name: 'Security' });
        await expect(security).toBeInViewport({ ratio: 1 });
        await security.click();
        /* Hover must not mute the selected chip's outline after a click. */
        const hovered = await security.evaluate(button => getComputedStyle(button).borderColor);
        await page.mouse.move(0, 0);
        await expect(security).toHaveCSS('border-color', hovered);
      } else if (selected === 'Dependency update') {
        await kinds(page).getByRole('combobox', { name: 'More' }).click();
        await page.getByRole('option', { name: /^Dependency update/ }).click();
      }
      await expectKindLayout(page, frame, width, selected);
      if (width === 680) {
        await fitWindow(page);
        await page.setViewportSize({ width: 720, height: 440 });
        await expect(page.locator('.app-sidebar')).toBeVisible();
        await expectKindLayout(page, frame, 404, selected);
        await expect(kinds(page).getByRole('button', { name: 'Security' })).toBeInViewport({ ratio: 1 });
      }
    }
  });
}

test('the keyboard enters the chips at the pick and leaves them in one Tab', async ({ page }) => {
  const frame = await openStartBox(page, 680);
  const description = frame.getByRole('textbox');
  await description.focus();
  await page.keyboard.press('Shift+Tab');
  const plan = kinds(page).getByRole('button', { name: 'Plan decides' });
  await expect(plan).toBeFocused();
  await expect(plan).toHaveAttribute('title', /^With no kind picked/);
  await page.keyboard.press('ArrowRight');
  await expect(kinds(page).getByRole('button', { name: 'Feature', pressed: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(description).toBeFocused();
});

/* The compact list hangs 6px below More. Edit in Skills stays pinned
   below the scrolling options. */
async function openKindMenu(page: Page) {
  const trigger = kinds(page).getByRole('combobox');
  await trigger.focus();
  await page.keyboard.press('ArrowDown');
  const list = page.getByRole('listbox');
  await expect(list).toBeVisible();
  const popup = page.locator('.shadow-sh-popup');
  /* The width rounds to 340 before the opening animation stops moving the heading. */
  await popup.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)));
  expect((await box(popup)).width).toBe(340);
  const rows = list.locator('> div').first();
  return { trigger, list, popup, rows };
}

const active = (page: Page) => page.locator('[role="option"][data-highlighted]');

async function pressUntilActive(page: Page, key: string, name: RegExp) {
  for (let presses = 0; presses < 20 && !(await active(page).textContent() ?? '').match(name); presses += 1) await page.keyboard.press(key);
  await expect(active(page)).toHaveText(name);
}

test('More opens a compact list of the remaining kinds and keeps its pick on the chip', async ({ page }) => {
  /* Leave room for the full popup without a shift to avoid the window edge. */
  await page.setViewportSize({ width: 1920, height: 900 });
  await openStartBox(page, 680);
  const { trigger, list, popup, rows } = await openKindMenu(page);
  const [anchor, menu] = [await box(trigger), await box(popup)];
  expect(Math.round(menu.x)).toBe(Math.round(anchor.x));
  expect(Math.round(menu.y - (anchor.y + anchor.height))).toBe(6);
  expect(menu.height).toBeLessThanOrEqual(380);
  await shot('kind-menu-open', page.locator('.factory-start-column').locator('..'));

  /* Each kind keeps its name and the agents it runs on a single line. */
  await expect(rows.getByRole('option')).toHaveCount(7);
  const dependency = page.getByRole('option', { name: /^Dependency update/ });
  await expect(dependency).toContainText('Plan \u2192 Build \u2192 Review');
  /* Read it once the popup has finished scaling in: a read during the tail of
     the scale can come out a pixel short. */
  await expect.poll(async () => Math.round((await box(dependency)).height)).toBe(32);
  expect(await cuts(list)).toEqual([]);

  await page.keyboard.press('Home');
  await expect(active(page)).toHaveText(/^Fix my PR/);
  await page.keyboard.press('d');
  await expect(active(page)).toHaveText(/^Docs/);
  await page.keyboard.press('d');
  await expect(active(page)).toHaveText(/^Dependency update/);
  await page.keyboard.press('Enter');
  await expect(list).toBeHidden();
  await expect(trigger).toHaveText('Dependency update');
  await expect(trigger).toHaveAttribute('aria-current', 'true');

  /* Reopening the menu shows the checked kind. Escape returns focus to it. */
  await openKindMenu(page);
  await expect(dependency).toHaveAttribute('aria-selected', 'true');
  await expect(dependency).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('More opens above the chip when there is no room below it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 480 });
  await openStartBox(page, 680);
  const { trigger, popup } = await openKindMenu(page);
  const menu = await box(popup);
  expect(menu.y + menu.height).toBeLessThanOrEqual((await box(trigger)).y);
  await expect(page.getByRole('option', { name: /^Fix my PR/ })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('option', { name: /^Architecture/ })).toBeInViewport({ ratio: 1 });
});

test('in a short window More scrolls the kinds between its heading and Edit in Skills', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 440 });
  await openStartBox(page, 680);
  await fitWindow(page);
  const { trigger, popup, rows } = await openKindMenu(page);
  const [anchor, menu] = [await box(trigger), await box(popup)];
  expect(menu.y >= anchor.y + anchor.height || menu.y + menu.height <= anchor.y).toBe(true);
  expect(menu.y + menu.height).toBeLessThanOrEqual(440);
  expect(menu.height).toBeLessThan(380);
  const heading = page.getByText('Kind of work', { exact: true });
  const edit = page.getByRole('option', { name: /Edit in Skills/ });
  const headingTop = (await box(heading)).y;
  await page.keyboard.press('Home');
  await pressUntilActive(page, 'ArrowDown', /^Architecture/);
  const [last, editBox, rowsBox] = [await box(active(page)), await box(edit), await box(rows)];
  expect(rowsBox.y + rowsBox.height).toBeLessThanOrEqual(editBox.y);
  expect(last.y).toBeGreaterThanOrEqual(rowsBox.y - 1);
  expect(last.y + last.height).toBeLessThanOrEqual(rowsBox.y + rowsBox.height + 1);
  expect(editBox.y + editBox.height).toBeLessThanOrEqual(menu.y + menu.height);
  expect((await box(heading)).y).toBe(headingTop);
  expect(await rows.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  await expect(edit).toBeInViewport({ ratio: 1 });
  await shot('kind-menu-architecture', page.locator('.factory-start-column').locator('..'));
  await page.keyboard.press('ArrowDown');
  await expect(active(page)).toHaveText(/Edit in Skills/);
  await pressUntilActive(page, 'ArrowUp', /^Fix my PR/);
  expect((await box(active(page))).y).toBeGreaterThanOrEqual((await box(rows)).y - 1);
});

test('a 480px Start box keeps its body and its foot, and the foot wraps with nothing cut', async ({ page }) => {
  const frame = await openStartBox(page, 480);
  await shot('start-box-480', page.locator('.factory-start-column'));
  await expectWholePicks(frame, 'cowork-server');
  const foot = await box(frame.locator('.factory-start__foot'));
  const [project, , harness] = await Promise.all(picks(frame, 'cowork-server').map(({ pick }) => box(pick)));
  const runsOn = await box(frame.getByText('Runs on', { exact: true }));
  const start = await box(frame.getByRole('button', { name: /^Create/ }));
  expect(project.y + project.height).toBeLessThanOrEqual(foot.y);
  /* As a hand-off's card wraps: the label, the picks under it, and Create at the right of the last line. */
  expect(runsOn.y + runsOn.height).toBeLessThanOrEqual(harness.y);
  expect(start.y).toBeGreaterThanOrEqual(harness.y + harness.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

for (const width of [680, 480]) {
  test(`the sample's offers under a ${width}px Start box stay inside its edges with nothing cut`, async ({ page }) => {
    const sides = async (locator: Locator) => { const { x, width: across } = await box(locator); return [Math.round(x), Math.round(x + across)]; };
    let frame = await openStartBox(page, width, 'cowork-server', 'other');
    const examples = page.getByRole('region', { name: 'Starter examples' });
    await expect(examples.getByRole('button')).toHaveCount(5);
    /* On another project, the line under the title names the project they run in. */
    const line = examples.getByText('These run in the factory-sample project.');
    await expect(line).toBeVisible();
    expect(await sides(examples)).toEqual(await sides(frame));
    const [left, right] = await sides(line);
    const [frameLeft, frameRight] = await sides(frame);
    expect(left).toBeGreaterThanOrEqual(frameLeft);
    expect(right).toBeLessThanOrEqual(frameRight);
    expect(await cuts(line)).toEqual([]);
    expect((await box(examples)).y).toBeGreaterThan((await box(frame)).y + (await box(frame)).height);
    await shot(`sample-other-project-${width}`, page.locator('main'));
    await examples.getByRole('button', { name: 'Fix a small bug' }).click();
    await expect(frame.locator('.factory-start__project')).toContainText('factory-sample');
    await expect(kinds(page).getByRole('button', { pressed: true })).toHaveText('Small fix');
    await expect(line).toHaveCount(0);

    frame = await openStartBox(page, width, 'factory-sample', 'picked');
    await expect(examples.getByRole('button')).toHaveCount(5);
    expect(await sides(examples)).toEqual(await sides(frame));
    for (const row of await examples.getByRole('button').all()) {
      expect(await sides(row)).toEqual(await sides(frame));
      expect(await cuts(row)).toEqual([]);
    }
    await shot(`sample-examples-${width}`, page.locator('main'));
    /* A pick keeps the list in place, so its entrance doesn't play again. */
    const last = await examples.getByRole('button', { name: 'Debug a failing test' }).elementHandle();
    await last!.click();
    await expect(page.getByRole('textbox', { name: /describe the work/i })).toHaveValue(/^python3 -m unittest discover reading_time fails/);
    await expect(kinds(page).getByRole('button', { pressed: true })).toHaveText('Debug');
    expect(await last!.evaluate(row => row.isConnected)).toBe(true);
    await expect.poll(() => last!.evaluate(row => getComputedStyle(row).opacity)).toBe('1');
    await shot(`sample-filled-${width}`, page.locator('main'));
  });
}

test('a starter example shows its pick working at once, and fills the box when the setup answers', async ({ page }) => {
  await openStartBox(page, 680, 'factory-sample', 'picked');
  const examples = page.getByRole('region', { name: 'Starter examples' });
  await expect(examples.getByRole('button')).toHaveCount(5);
  /* The setup's read of the projects waits until the test releases it, as a
     GitHub update of the sample takes a second or more in the app. */
  await page.evaluate(() => {
    const own = window.fetch;
    const held = window as unknown as { releaseSetUp?: () => void };
    window.fetch = (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.endsWith('/coding/projects') || held.releaseSetUp) return own(input, init);
      return new Promise(resolve => { held.releaseSetUp = () => resolve(own(input, init)); });
    };
  });
  const row = examples.getByRole('button', { name: 'Add a feature' });
  await row.click();
  await expect(row).toHaveAttribute('aria-busy', 'true');
  for (const button of await examples.getByRole('button').all()) await expect(button).toHaveAttribute('aria-disabled', 'true');
  /* The busy row keeps its full color and a fully drawn spinner, while the
     rows that wait are muted. The pointer leaves the rows first, since a
     hovered row brightens whatever its state. */
  await page.mouse.move(0, 0);
  const color = (locator: Locator) => locator.evaluate(element => getComputedStyle(element).color);
  const waiting = examples.getByRole('button', { name: 'Fix a small bug' });
  await expect.poll(async () => (await color(row)) !== (await color(waiting))).toBe(true);
  await expect.poll(() => row.locator(':scope > span').last().evaluate(icon => getComputedStyle(icon).opacity)).toBe('1');
  const wait = examples.getByRole('status').locator('span');
  await expect(wait).toHaveText('Getting the sample ready…');
  expect(await wait.evaluate(line => getComputedStyle(line).animationDelay)).toBe('0s');
  await expect.poll(() => wait.evaluate(line => Number(getComputedStyle(line).opacity)), { timeout: 1000 }).toBeGreaterThan(0.9);
  await shot('sample-pick-working-680', page.locator('main'));
  await page.evaluate(() => (window as unknown as { releaseSetUp: () => void }).releaseSetUp());
  await expect(page.getByRole('textbox', { name: /describe the work/i })).toHaveValue(/^Add a search command to notes\.py/);
  await expect(kinds(page).getByRole('button', { pressed: true })).toHaveText('Feature');
  await expect(row).not.toHaveAttribute('aria-busy');
  await expect(row).not.toHaveAttribute('aria-disabled');
});

test('a project name wider than the Start box wraps inside its pick', async ({ page }) => {
  const name = 'a-very-long-project-name-that-keeps-going-past-the-width-of-the-box-and-then-some-more-words';
  const frame = await openStartBox(page, 480, name);
  await shot('start-box-long-project', page.locator('.factory-start-column'));
  await expectWholePicks(frame, name);
  expect((await box(frame.locator('.factory-start__project .meta-pill'))).height).toBeGreaterThan(28);
});

for (const width of [1440, 3840]) {
  test(`the coordinator's composer lines up with its messages at ${width} points`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    for (const state of ['running', 'none']) {
      await page.goto(`/coordinator-panel-fixture.html?style=normal&width=${width}&case=${state}`);
      const panel = page.getByRole('region', { name: 'Coordinator', exact: true });
      const composer = await box(panel.locator('.composer-frame'));
      await shot(`coordinator-${state}-${width}`, panel);
      /* One column, 720px at most, centered in the chat. */
      expect(Math.round(composer.width), state).toBe(720);
      expect(Math.round(composer.x + composer.width / 2), state).toBe(width / 2);
      const edge = state === 'none' ? panel.getByRole('heading', { name: 'Start a coordinator for general?' }).locator('xpath=..')
        : panel.getByRole('list', { name: 'Messages' });
      const column = await box(edge);
      expect(Math.round(column.x), state).toBe(Math.round(composer.x));
      expect(Math.round(column.x + column.width), state).toBe(Math.round(composer.x + composer.width));
    }
  });
}

test("a wide coordinator chat keeps the coordinator's words to 620px and your messages to 520px, and its steps to the column", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1010 });
  await page.goto('/coordinator-panel-fixture.html?style=normal&width=1440&case=change');
  const list = page.getByRole('list', { name: 'Messages' });
  await expect(list.locator('.factory-chat__step').first()).toBeVisible();
  const widths = (selector: string) => list.locator(selector).evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().width)));
  const column = Math.round((await box(list)).width);
  expect(column).toBe(720);
  /* A panel reply and the session's answers, each long enough to fill its cap. */
  expect(await widths('.factory-coordinator-reply, .factory-chat__reply')).toEqual([620, 620, 620]);
  expect(Math.max(...await widths('.user-turn-inner'))).toBe(520);
  expect(await widths('.factory-chat__step')).toEqual([column]);
  /* The change card draws after the list, in the same column. */
  const card = page.getByRole('region', { name: 'Coordinator', exact: true }).locator('.factory-change-card');
  expect(Math.round((await box(card)).width)).toBe(620);
});

test('with no coordinator the start card sits 8px over the composer, which holds the picks whole and Start the coordinator', async ({ page }) => {
  await page.goto('/coordinator-panel-fixture.html?style=normal&width=720&case=none');
  const panel = page.getByRole('region', { name: 'Coordinator', exact: true });
  const card = panel.getByRole('heading', { name: 'Start a coordinator for general?' }).locator('xpath=..');
  const frame = panel.locator('.composer-frame');
  /* Every Cowork project has a coordinator, so the card holds its words alone, with no Not now. */
  await expect(card).toBeVisible();
  await expect(card.getByRole('button')).toHaveCount(0);
  expect(Math.round((await box(frame)).y - ((await box(card)).y + (await box(card)).height))).toBe(8);
  const start = frame.getByRole('button', { name: 'Start the coordinator' });
  await expect(start).toBeEnabled();
  await expect(frame.getByRole('button', { name: 'Send' })).toHaveCount(0);
  const harness = frame.getByRole('button', { name: /Claude · your sign-in/ });
  await expect.poll(() => cuts(harness)).toEqual([]);
  /* One row: the picks, then Start the coordinator at the row's right end. */
  const row = [await box(harness), await box(frame.getByRole('combobox', { name: 'Model' })), await box(frame.getByRole('button', { name: 'Effort' })), await box(start)];
  for (let index = 1; index < row.length; index += 1) {
    expect(row[index].x).toBeGreaterThanOrEqual(row[index - 1].x + row[index - 1].width);
    expect(Math.abs(row[index].y + row[index].height / 2 - (row[0].y + row[0].height / 2))).toBeLessThanOrEqual(1);
  }
});

test("the coordinator's picks have no border at rest, and the open harness pick looks as the open effort pick does", async ({ page }) => {
  await page.goto('/coordinator-panel-fixture.html?style=normal&width=720&case=none');
  const frame = page.getByRole('region', { name: 'Coordinator', exact: true }).locator('.composer-frame');
  const harness = frame.getByRole('button', { name: /Claude · your sign-in/ });
  const effort = frame.getByRole('button', { name: 'Effort' });
  const look = (pick: Locator) => pick.evaluate(element => {
    const { height, borderTopColor, borderTopLeftRadius, backgroundColor, fontSize } = getComputedStyle(element);
    return { height, borderTopColor, borderTopLeftRadius, backgroundColor, fontSize };
  });
  const clear = 'rgba(0, 0, 0, 0)';
  const rest = { height: '28px', borderTopColor: clear, borderTopLeftRadius: '8px', backgroundColor: clear, fontSize: '13px' };
  await expect(harness).toBeEnabled();
  for (const pick of [harness, frame.getByRole('combobox', { name: 'Model' }), effort]) expect(await look(pick)).toEqual(rest);
  const opened = async (pick: Locator) => {
    await pick.click();
    await expect(pick).toHaveAttribute('data-popup-open', '');
    await page.mouse.move(0, 0);
    await expect.poll(async () => (await look(pick)).backgroundColor).not.toBe(clear);
    await page.waitForTimeout(300);
    const open = await look(pick);
    await page.keyboard.press('Escape');
    await expect(pick).not.toHaveAttribute('data-popup-open', '');
    return open;
  };
  const effortOpen = await opened(effort);
  expect(effortOpen).toMatchObject({ height: '28px', borderTopColor: clear });
  expect(await opened(harness)).toEqual(effortOpen);
});

test("a coordinator's message shows Copy on hover in Cowork's own row, with nothing in the chat moving", async ({ page }) => {
  await page.goto('/coordinator-panel-fixture.html?style=normal&width=720&case=change');
  const replies = page.locator('.factory-coordinator-reply');
  await expect(replies.first()).toBeVisible();
  const list = page.getByRole('list', { name: 'Messages' });
  const actions = list.locator('.turn-actions:not(.is-last)').first();
  await expect(list.locator('.turn-actions.is-last')).toHaveCount(1);
  await expect(list.locator('.turn-actions.is-last')).toHaveCSS('opacity', '1');
  await expect(actions).toHaveCSS('opacity', '0');
  const before = await box(list);
  await actions.locator('xpath=ancestor::*[contains(@class, "answer-turn")][1]').hover();
  await expect(actions).toHaveCSS('opacity', '1');
  const after = await box(list);
  expect(after.height).toBe(before.height);
  /* 4px under the text, as tall as the design system's 24px quiet icon buttons. */
  const row = await box(replies.first().locator('.turn-actions'));
  const text = await box(replies.first().locator('p').last());
  expect(row.y - text.y - text.height).toBeCloseTo(4, 0);
  expect(row.height).toBe(24);
  await shot('coordinator-copy', list);
});

for (const state of ['none', 'running']) {
  test(`a 360px coordinator chat (${state}) gives the picks a line of their own, over + and the button, with nothing cut`, async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 900 });
    await page.goto(`/coordinator-panel-fixture.html?style=normal&width=360&case=${state}`);
    const panel = page.getByRole('region', { name: 'Coordinator', exact: true });
    const frame = panel.locator('.composer-frame');
    const button = frame.getByRole('button', { name: state === 'none' ? 'Start the coordinator' : 'Send' });
    await expect(button).toBeVisible();
    await shot(`coordinator-${state}-360`, panel.locator('footer'));
    const outer = await box(frame);
    const picks = frame.locator('.factory-coordinator-picks');
    await expect(picks).toContainText('Claude · your sign-in');
    await expect.poll(() => cuts(picks)).toEqual([]);
    for (const pick of await picks.locator('> .meta-pill, > [role="combobox"]').all()) {
      const own = await box(pick);
      expect(own.x).toBeGreaterThanOrEqual(outer.x);
      expect(own.x + own.width).toBeLessThanOrEqual(outer.x + outer.width);
    }
    const row = await box(picks);
    const send = await box(button);
    expect(send.y).toBeGreaterThanOrEqual(row.y + row.height);
    expect(send.x + send.width).toBeLessThanOrEqual(outer.x + outer.width);
    expect((await box(frame.locator('.composer-icon').first())).y).toBeGreaterThanOrEqual(row.y + row.height);
  });
}

/* A coordinator restates every open item in its question, so the text can
   run past any window. The answers are what the card is for: they stay in
   view, whole, while the text scrolls in a box of its own. */
for (const { width, height } of [{ width: 440, height: 900 }, { width: 360, height: 600 }]) {
  test(`a long question in a ${width} by ${height}px coordinator chat scrolls in its own box, with its choices in view`, async ({ page }) => {
    await page.setViewportSize({ width: width + 40, height });
    await page.goto(`/coordinator-panel-fixture.html?style=normal&width=${width}&height=${height}&case=asks-long`);
    const card = page.locator('[data-factory-ask="ask-c1"]');
    const text = card.getByRole('region', { name: 'Question', exact: true });
    await expect(card.getByRole('heading', { name: 'Add First-time contributor setup to the Context page?' })).toBeVisible();
    await expect(text.getByRole('heading', { name: 'First-time contributor setup', exact: true })).toBeVisible();
    await shot(`coordinator-question-${width}`, page.getByRole('region', { name: 'Coordinator', exact: true }));
    expect(await text.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
    await expect(card.getByRole('button', { name: /^Details/ })).toBeVisible();

    /* Nothing runs past the card: a code line scrolls in its own block. */
    const outer = await box(card);
    expect(await card.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
    expect((await box(text)).x + (await box(text)).width).toBeLessThanOrEqual(outer.x + outer.width);
    for (const choice of ['Add it now', 'Change it first', 'Not now']) {
      const button = card.getByRole('button', { name: choice });
      await expect(button).toBeInViewport({ ratio: 1 });
      const own = await box(button);
      expect(own.x + own.width, choice).toBeLessThanOrEqual(outer.x + outer.width);
    }
    /* Raw HTML shows as typed. */
    await expect(text).toContainText('<b>raw</b>');
  });
}

/* An expired question closes to one line, and its Details is the only place
   the coordinator's panel shows the rest of it. */
test('an expired long question in a 360px coordinator chat keeps Details and Open the agent inside its card, and Details keeps its text inside the popup', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 900 });
  await page.goto('/coordinator-panel-fixture.html?style=normal&width=360&case=asks-expired');
  const card = page.locator('[data-factory-ask="ask-c1"]');
  const details = card.getByRole('button', { name: /^Details/ });
  await expect(details).toBeVisible();
  await shot('coordinator-question-expired-360', card);
  const outer = await box(card);
  for (const button of await card.getByRole('button').all()) {
    const own = await box(button);
    expect(own.x).toBeGreaterThanOrEqual(outer.x);
    expect(own.x + own.width).toBeLessThanOrEqual(outer.x + outer.width);
  }
  await details.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'What I recommend' })).toBeVisible();
  /* In the app's smallest window a long code line scrolls in its own block, and the text stays inside the popup. */
  await page.setViewportSize({ width: 640, height: 440 });
  const panel = dialog.locator('.factory-ask-details__panel');
  await expect.poll(() => panel.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
  await shot('coordinator-question-expired-details', dialog);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(details).toBeFocused();
});

/* A stopped coordinator's Restart card is the last thing in its chat, under
   the transcript and the question the user answered, so the chat, which
   opens at its end, shows it however long the transcript runs. */
test("a long coordinator chat opens with its Restart card in view, after an answered question", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 900 });
  await page.goto('/coordinator-panel-fixture.html?style=normal&width=440&height=640&case=restart-long');
  const chat = page.getByRole('region', { name: 'Coordinator', exact: true });
  const card = chat.getByRole('region', { name: 'Restart the coordinator from its note?' });
  const question = chat.locator('[data-factory-ask="ask-c1"]');
  const first = chat.getByText('Where is work item 1 now?');
  await expect(first).toBeAttached();
  await expect(question).toContainText('Answered');
  await expect(card).toBeInViewport({ ratio: 1 });
  await expect(card.getByRole('button', { name: 'Restart' })).toBeInViewport({ ratio: 1 });
  /* The transcript runs past the chat, so its first prompt is out of view. */
  await expect(first).not.toBeInViewport();
  expect(await question.evaluate((node, last) => !!(node.compareDocumentPosition(last!) & Node.DOCUMENT_POSITION_FOLLOWING),
    await card.elementHandle())).toBe(true);
  await shot('coordinator-restart-long', chat);
});

/* A coordinator's Replace card says why it opened, and Keep this one closes
   the offer. Once the user's Replace is sent and the note is written, the
   card shows the note to review before the new coordinator starts. */
test("a coordinator's Replace card names why it opened, and shows the note at review", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 900 });
  await page.goto('/coordinator-panel-fixture.html?style=normal&width=440&height=640&case=replace');
  const chat = page.getByRole('region', { name: 'Coordinator', exact: true });
  const offer = chat.getByRole('region', { name: 'Replace the coordinator?' });
  await expect(offer).toContainText('A second start found this project’s coordinator already running.');
  await expect(offer.getByRole('button', { name: 'Replace' })).toBeInViewport({ ratio: 1 });
  await expect(offer.getByRole('button', { name: 'Keep this one' })).toBeInViewport({ ratio: 1 });
  await shot('coordinator-replace-offer', chat);
  await page.goto('/coordinator-panel-fixture.html?style=normal&width=440&height=640&case=review');
  const review = chat.getByRole('region', { name: 'Replace the coordinator?' });
  await expect(review).toContainText('The sync retry is in review.');
  await expect(review.getByRole('button', { name: 'Keep this one' })).toHaveCount(0);
  await shot('coordinator-replace-review', chat);
});

/* The coordinators' requests in the Inbox's list, each a row of the Needs
   you group drawn as a work item's: a permission, a Replace, a Restart and a
   question. In every pane, from the widest to the narrowest, each row's
   last button stays inside it and nothing it says is cut: what doesn't fit
   wraps, and its row grows by a line. A row whose words and buttons fit
   beside each other takes two lines in 44px. */
for (const [width, themes] of [[1080, ['light', 'dark']], [960, ['light']], [760, ['light']], [700, ['light']], [520, ['light']], [300, ['light', 'dark']]] as const) {
  for (const theme of themes) {
    test(`the Inbox's coordinator requests in a ${width}px pane (${theme}) keep each row's buttons inside it and its words whole`, async ({ page }) => {
      await page.goto(`/factory-workspace-fixture.html?view=inbox&requests&theme=${theme}&width=${width}`);
      const pane = page.locator('[data-shot="pane"]');
      expect(Math.round((await box(pane)).width)).toBe(width);
      const needsYou = pane.getByRole('region', { name: 'Needs you' });
      const rows = needsYou.locator('.factory-request-row');
      await expect(rows).toHaveCount(4);
      const row = (text: RegExp) => rows.filter({ has: page.locator('.factory-ask-row__text', { hasText: text }) });
      const permission = row(/npm run test/);
      const replace = row(/^Replace the coordinator\?/);
      const restart = row(/^Restart the coordinator from its note\?/);
      const question = row(/Which comes first/);
      await expect(permission.getByRole('button', { name: 'Allow once' })).toBeEnabled();
      await expect(replace.getByRole('button', { name: 'Replace', exact: true })).toBeEnabled();
      await expect(replace.getByRole('button', { name: 'Keep this one' })).toBeEnabled();
      await expect(replace).toContainText('Its context filled up and was compacted.');
      await expect(restart.getByRole('button', { name: 'Restart', exact: true })).toBeEnabled();
      await expect(restart.getByRole('button', { name: 'Leave it stopped' })).toBeEnabled();
      await expect(restart.getByText(/^Written by/)).toBeVisible();
      /* Every hover hint is the app's own, beside its words: no native title, which macOS may draw at the window's top left. */
      await expect(rows.locator('[title]')).toHaveCount(0);
      for (const [name, each] of [['permission', permission], ['replace', replace], ['restart', restart], ['question', question]] as const) {
        await expect(each.getByRole('button', { name: /^Coordinator · / })).toBeVisible();
        const outer = await box(each);
        const last = await box(each.getByRole('button').last());
        expect(last.x + last.width, `${name}: the last button ends inside the row`).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
        expect(last.y + last.height, `${name}: the last button ends above the row's foot`).toBeLessThanOrEqual(outer.y + outer.height + 0.5);
        expect(await cuts(each), `${name}: nothing is cut`).toEqual([]);
        if (width === 1080 && name !== 'restart') expect(Math.round(outer.height), `${name}: two lines in 44px`).toBe(44);
      }
      /* The byline keeps its room beside the stop, as a cut or a 0px box would lose it. */
      expect((await box(restart.getByText(/^Written by/))).width).toBeGreaterThan(100);
      await shot(`inbox-coordinator-requests-${width}-${theme}`, pane);
    });
  }
}

/* A request row's name and a permission's command open their hints beside
   them, the app's own, rather than the window's at its top left; a failed
   action says so in the row, beside its buttons; and a keyboard user's
   focus stays in the row when its button turns off, so the list goes on
   holding. */
test("a coordinator request row keeps its hint beside it, its failure in view and the keyboard's focus in the row", async ({ page }) => {
  await page.goto('/factory-workspace-fixture.html?view=inbox&requests&width=760');
  const rows = page.getByRole('region', { name: 'Needs you' }).locator('.factory-request-row');
  const replace = rows.filter({ has: page.locator('.factory-ask-row__text', { hasText: /^Replace the coordinator\?/ }) });
  const name = replace.getByRole('button', { name: 'Coordinator · engineering' });
  await name.hover();
  const hint = page.locator('[data-side]', { hasText: 'Coordinator · engineering' }).last();
  await expect(hint).toBeVisible();
  const [nameBox, hintBox] = [await box(name), await box(hint)];
  expect(Math.abs(hintBox.x - nameBox.x), 'the hint starts at the name').toBeLessThan(4);
  expect(nameBox.y - (hintBox.y + hintBox.height), 'the hint sits just over the name').toBeLessThan(12);
  expect(nameBox.y - (hintBox.y + hintBox.height)).toBeGreaterThanOrEqual(0);
  await page.mouse.move(0, 0);
  /* So does a permission's command, with no native title on its line. */
  const command = rows.locator('.factory-ask-row__text', { hasText: /npm run test/ });
  await expect(command).not.toHaveAttribute('title');
  await command.hover();
  const commandHint = page.locator('[data-side]', { hasText: /npm run test/ }).last();
  await expect(commandHint).toBeVisible();
  /* It keeps a command's line breaks and indents, as a heredoc or a script reads only with them. */
  expect(await commandHint.evaluate(element => getComputedStyle(element).whiteSpace)).toBe('pre-wrap');
  const [commandBox, commandHintBox] = [await box(command), await box(commandHint)];
  expect(Math.abs(commandHintBox.x - commandBox.x), 'the hint starts at the command').toBeLessThan(4);
  expect(commandBox.y - (commandHintBox.y + commandHintBox.height), 'the hint sits just over the command').toBeLessThan(12);
  expect(commandBox.y - (commandHintBox.y + commandHintBox.height)).toBeGreaterThanOrEqual(0);
  await page.mouse.move(0, 0);
  /* The fixture's window acts on nothing, so Replace fails. */
  const button = replace.getByRole('button', { name: 'Replace' });
  await button.focus();
  await page.keyboard.press('Enter');
  const failure = replace.getByRole('alert');
  await expect(failure).toHaveText('Couldn’t complete this action. Try again.');
  expect((await box(failure)).width).toBeGreaterThan(100);
  expect(await cuts(replace)).toEqual([]);
  expect(await replace.evaluate(row => row.contains(document.activeElement)), 'the focus stays in the row').toBe(true);
  await shot('inbox-coordinator-request-failed', replace);
});

test('Factory work-item tabs cycle from the running agent terminal and reopen with their history', async ({ page }) => {
  await page.goto('/visual-fixtures/factory-work-items.html?scene=wi-working&board=R14-Tabs');
  const strip = page.locator('.factory-tabs');
  const login = strip.getByRole('tab', { name: 'Fix the flaky login test' });
  const speed = strip.getByRole('tab', { name: 'Speed up the test suite' });
  await expect(login).toHaveAttribute('aria-selected', 'true');
  const terminal = page.locator('[data-factory-key-view] .xterm-helper-textarea');
  await terminal.focus();
  await expect(terminal).toBeFocused();
  await page.keyboard.press('Control+Tab');
  await expect(speed).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Control+Shift+Tab');
  await expect(login).toHaveAttribute('aria-selected', 'true');
  const bar = page.getByRole('navigation', { name: 'Where you are' });
  await expect(bar).toContainText('Build');
  await strip.getByRole('button', { name: 'Close Fix the flaky login test' }).click();
  await expect(login).toHaveCount(0);
  const notice = page.getByText('Build keeps running.', { exact: true });
  await expect(notice).toBeVisible();
  await expect(notice).toHaveCSS('font-size', '13px');
  await expect(notice).toHaveCSS('font-weight', '400');
  await page.keyboard.press('Meta+Shift+t');
  await expect(login).toHaveAttribute('aria-selected', 'true');
  await expect(bar).toContainText('Build');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(bar).toContainText('Fix the flaky login test');
  await expect(bar).not.toContainText('Build');
  const firstItem = strip.locator('.factory-tabs__item').first();
  await speed.locator('..').dragTo(firstItem, { targetPosition: { x: 1, y: 10 } });
  await expect(strip.getByRole('tab').nth(1)).toHaveAttribute('aria-label', 'Speed up the test suite');
});

for (const theme of ['dark', 'light']) {
  test(`the tab strip fills the title bar row, level with the window controls, in ${theme}`, async ({ page }) => {
    await page.goto(`/visual-fixtures/factory-work-items.html?scene=wi-working&board=R14-Tabs&theme=${theme}`);
    const strip = page.locator('.app-titlebar .factory-tabs');
    const tab = strip.getByRole('tab', { name: 'Fix the flaky login test' });
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    /* Desktop main centers the macOS window controls 32px from the window's top. */
    const frame = page.locator('[data-shot="window"]');
    const levels = async () => {
      const top = (await box(frame)).y;
      const row = await box(strip);
      expect(row.y).toBe(top);
      expect((await box(page.locator('.factory-workspace__bar'))).y).toBe(row.y + row.height);
      for (const text of await strip.locator('.factory-tabs__pick > span:first-of-type').all()) {
        const { y, height } = await box(text);
        expect(Math.abs(y + height / 2 - top - 32)).toBeLessThanOrEqual(2);
      }
    };
    await levels();
    await shot(`tab-strip-${theme}`, frame);
    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    await expect(page.locator('.sidebar-rail')).toBeVisible();
    await levels();
    await shot(`tab-strip-rail-${theme}`, frame);
    /* The empty strip moves the window. A tab, its close button and the list tab act on the pointer. */
    const region = (locator: Locator) => locator.evaluate(element => getComputedStyle(element).getPropertyValue('-webkit-app-region'));
    expect(await region(page.locator('.app-titlebar'))).toBe('drag');
    expect(await region(strip)).not.toBe('no-drag');
    for (const part of ['.factory-tabs__item', '.factory-tabs__pick', '.factory-tabs__close', '.factory-tabs__home']) {
      expect(await region(strip.locator(part).first()), part).toBe('no-drag');
    }
  });
}

test('the title bar row keeps its 64px without the tab strip', async ({ page }) => {
  await page.goto('/visual-fixtures/factory-work-items.html?scene=wi-working&board=R14-Tabs');
  const row = page.locator('.app-titlebar');
  await expect(row).toHaveCSS('height', '48px');
  await page.locator('.factory-titlebar').evaluate(element => element.classList.remove('factory-titlebar'));
  await expect(row).toHaveCSS('height', '64px');
});

test('the overflow menu lists the hidden work items and selecting one focuses its existing tab', async ({ page }) => {
  await page.setViewportSize({ width: 1320, height: 950 });
  await page.goto('/visual-fixtures/factory-work-items.html?scene=wi-working&board=R14-Tabs-Overflow');
  const hidden = page.getByRole('menuitem', { name: /Add a --version flag to the CLI/ });
  await expect(hidden).toBeVisible();
  await expect(hidden).toHaveCSS('padding-top', '7px');
  await expect(page.getByRole('button', { name: /^\d+ more$/ })).toHaveCSS('font-size', '12px');
  await hidden.click();
  const strip = page.locator('.factory-tabs');
  await expect(strip.getByRole('tab', { name: 'Add a --version flag to the CLI' })).toHaveAttribute('aria-selected', 'true');
  expect(await strip.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
});

/* Records the tab strip in every frame, from now until readStrip. */
async function recordStrip(page: Page) {
  await page.evaluate(() => {
    const frames: string[] = [];
    (window as unknown as { stripFrames: string[] }).stripFrames = frames;
    const record = () => {
      const tabs = [...document.querySelectorAll<HTMLElement>('.factory-tabs__item')].map(tab => {
        const { x, width } = tab.getBoundingClientRect();
        return [tab.textContent, tab.querySelector('svg')?.getAttribute('class'), Boolean(tab.querySelector('.factory-dot')),
          Math.round(x), Math.round(width)].join(' ');
      });
      const more = document.querySelector('.factory-tabs__more')?.textContent ?? '';
      const frame = [...tabs, more].join('\n');
      if (frames.at(-1) !== frame) frames.push(frame);
      requestAnimationFrame(record);
    };
    record();
  });
}
const readStrip = (page: Page) => page.evaluate(() => (window as unknown as { stripFrames: string[] }).stripFrames);

test('each first open draws its tab once, up to the open that moves tabs into More', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.goto('/visual-fixtures/factory-work-items.html?scene=project');
  const rows = page.locator('.factory-sidebar__item');
  await expect(rows.first()).toBeVisible();
  await recordStrip(page);
  const count = await rows.count();
  for (let row = 0; row < count; row += 1) {
    const title = await rows.nth(row).locator('.factory-sidebar__item-title').textContent();
    await rows.nth(row).click();
    await expect(page.locator('.factory-tabs').getByRole('tab', { name: title!, exact: true })).toHaveAttribute('aria-selected', 'true');
    await page.waitForTimeout(250);
    /* The strip before any open, then one look per open. */
    expect(await readStrip(page)).toHaveLength(row + 2);
  }
  await expect(page.getByRole('button', { name: /^\d+ more$/ })).toBeVisible();
});

test('a to-do Capture just added opens in a tab with its own name in every frame', async ({ page }) => {
  await page.goto('/factory-workspace-fixture.html?board=R11-Capture');
  const add = page.getByRole('button', { name: /^Add and open/ });
  await expect(add).toBeEnabled();
  await recordStrip(page);
  await add.click();
  await expect(page.locator('.factory-tabs').getByRole('tab', { name: 'Run the login test 50 times before review' })).toHaveAttribute('aria-selected', 'true');
  await page.waitForTimeout(500);
  expect((await readStrip(page)).filter(frame => frame.includes('Work item'))).toEqual([]);
});

test('restoring three work items and two terminals shows their counts in the restore notice', async ({ page }) => {
  await page.goto('/visual-fixtures/factory-work-items.html?scene=wi-working&board=R14-Relaunch');
  const notice = page.getByRole('heading', { name: 'Your 3 tabs and 2 terminals are back.' });
  await expect(notice).toBeVisible();
  await expect(notice).toHaveCSS('line-height', '19.5px');
  await expect(page.locator('.factory-tabs').getByRole('tab')).toHaveCount(4);
});

test('Inbox tabs wrap before Sync at narrow widths and keep keyboard focus during the read', async ({ page }) => {
  for (const [width, lang, label] of [[480, 'en', 'Sync'], [460, 'de', 'Synchronisieren']] as const) {
    await page.goto(`/factory-workspace-fixture.html?view=inbox&width=${width}&lng=${lang}`);
    const list = page.getByTestId('factory-work-items');
    const button = list.getByRole('button', { name: label, exact: true });
    await expect(button).toBeVisible();
    const last = list.getByRole('tab').last();
    const edge = await box(last);
    expect(edge.x + edge.width).toBeLessThanOrEqual((await box(button)).x);
    await page.evaluate(() => {
      const previous = window.fetch;
      window.fetch = async (input, init) => {
        if (!String(input).endsWith('/inbox-sync')) return previous(input, init);
        await new Promise(resolve => window.addEventListener('finish-sync', resolve, { once: true }));
        return Response.json({ results: [] });
      };
    });
    await button.focus();
    await page.keyboard.press('Enter');
    const busy = list.locator('button[aria-busy="true"]');
    await expect(busy).toBeFocused();
    await expect(busy).toBeDisabled();
    await page.evaluate(() => window.dispatchEvent(new Event('finish-sync')));
    await expect(list.getByRole('status')).toBeVisible();
    await expect(button).toBeFocused();
    await shot('inbox-sync-' + lang, list);
  }
});
