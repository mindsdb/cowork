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
const picks = (frame: Locator, project: string) => [
  { label: project, pick: frame.locator('.factory-start__project .meta-pill') },
  { label: 'Kind: Plan decides', pick: frame.locator('.factory-start__kind') },
  { label: 'Claude · your sign-in', pick: frame.getByRole('button', { name: /Claude · your sign-in/ }) },
  { label: 'Opus 5.5', pick: frame.getByRole('combobox', { name: 'Model' }) },
  { label: 'Medium', pick: frame.getByRole('button', { name: 'Effort' }) },
];

/* The parts of the element whose text is cut: a box narrower than its
   content, which is what an ellipsis or a clip leaves. A label for screen
   readers alone is a 1px box by design. */
const cuts = (locator: Locator) => locator.evaluate(element => [element, ...element.querySelectorAll('*')]
  .filter(node => node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== 'visible')
  .map(node => `${node.tagName.toLowerCase()}.${node.className}: ${node.textContent}`));

async function expectWholePicks(frame: Locator, project: string) {
  const outer = await box(frame);
  for (const { label, pick } of picks(frame, project)) {
    await expect(pick, label).toContainText(label);
    /* A label that just changed animates to its new width. */
    await expect.poll(() => cuts(pick), `${label} is cut`).toEqual([]);
    const own = await box(pick);
    expect(own.x, `${label} starts inside the box`).toBeGreaterThanOrEqual(outer.x);
    expect(own.x + own.width, `${label} ends inside the box`).toBeLessThanOrEqual(outer.x + outer.width);
  }
  const start = await box(frame.getByRole('button', { name: /^Start/ }));
  expect(start.x + start.width).toBeLessThanOrEqual(outer.x + outer.width);
  expect(start.y + start.height).toBeLessThanOrEqual(outer.y + outer.height);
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

test('a 680px Start box shows every pick whole: the project and the kind under the text, the rest in the foot after Runs on', async ({ page }) => {
  const frame = await openStartBox(page, 680);
  await shot('start-box-680', page.locator('.factory-start-column'));
  await expectWholePicks(frame, 'cowork-server');

  const text = await box(frame.getByRole('textbox'));
  const [project, kind, harness, model, effort] = await Promise.all(picks(frame, 'cowork-server').map(({ pick }) => box(pick)));
  const foot = await box(frame.locator('.factory-start__foot'));
  const runsOn = await box(frame.getByText('Runs on', { exact: true }));
  const start = await box(frame.getByRole('button', { name: /^Start/ }));
  /* The body: the project and the kind on one line under the text, over the foot. */
  expect(project.y).toBeGreaterThanOrEqual(text.y + text.height);
  expect(kind.y).toBe(project.y);
  expect(project.y + project.height).toBeLessThanOrEqual(foot.y);
  /* The foot: one line from edge to edge of the box, Runs on, the three picks, then Start at its right end. */
  const outer = await box(frame);
  expect(Math.round(foot.width)).toBe(678);
  expect(Math.round(foot.y + foot.height)).toBe(Math.round(outer.y + outer.height) - 1);
  for (const part of [harness, model, effort]) {
    expect(part.y).toBeGreaterThanOrEqual(foot.y);
    expect(part.y).toBe(harness.y);
    expect(part.height).toBe(30);
  }
  expect(runsOn.x + runsOn.width).toBeLessThanOrEqual(harness.x);
  expect(harness.x + harness.width).toBeLessThanOrEqual(model.x);
  expect(model.x + model.width).toBeLessThanOrEqual(effort.x);
  expect(effort.x + effort.width).toBeLessThanOrEqual(start.x);
  expect(Math.round(outer.x + outer.width - (start.x + start.width))).toBe(15);
  expect(Math.round(outer.height)).toBe(157);
});

test('a 480px Start box keeps its body and its foot, and the foot wraps with nothing cut', async ({ page }) => {
  const frame = await openStartBox(page, 480);
  await shot('start-box-480', page.locator('.factory-start-column'));
  await expectWholePicks(frame, 'cowork-server');
  const foot = await box(frame.locator('.factory-start__foot'));
  const [project, , harness] = await Promise.all(picks(frame, 'cowork-server').map(({ pick }) => box(pick)));
  const runsOn = await box(frame.getByText('Runs on', { exact: true }));
  const start = await box(frame.getByRole('button', { name: /^Start/ }));
  expect(project.y + project.height).toBeLessThanOrEqual(foot.y);
  /* As a hand-off's card wraps: the label, the picks under it, and Start at the right of the last line. */
  expect(runsOn.y + runsOn.height).toBeLessThanOrEqual(harness.y);
  expect(start.y).toBeGreaterThanOrEqual(harness.y + harness.height);
  expect(Math.round(foot.x + foot.width - (start.x + start.width))).toBe(14);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

for (const width of [680, 480]) {
  test(`the sample's offers under a ${width}px Start box stay inside its edges with nothing cut`, async ({ page }) => {
    const sides = async (locator: Locator) => { const { x, width: across } = await box(locator); return [Math.round(x), Math.round(x + across)]; };
    let frame = await openStartBox(page, width, 'cowork-server', 'other');
    const open = page.getByRole('button', { name: 'Open the sample project' });
    expect((await sides(open))[0]).toBe((await sides(frame))[0]);
    expect((await box(open)).y).toBeGreaterThan((await box(frame)).y + (await box(frame)).height);
    await shot(`sample-open-${width}`, page.locator('main'));
    await open.click();
    const examples = page.getByRole('region', { name: 'Starter examples' });
    await expect(examples.getByRole('button')).toHaveCount(5);
    await expect(frame.locator('.factory-start__project')).toContainText('factory-sample');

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
    await expect(frame.locator('.factory-start__kind')).toContainText('Debug');
    expect(await last!.evaluate(row => row.isConnected)).toBe(true);
    await expect.poll(() => last!.evaluate(row => getComputedStyle(row).opacity)).toBe('1');
    await shot(`sample-filled-${width}`, page.locator('main'));
  });
}

test('a project name wider than the Start box wraps inside its pick', async ({ page }) => {
  const name = 'a-very-long-project-name-that-keeps-going-past-the-width-of-the-box-and-then-some-more-words';
  const frame = await openStartBox(page, 480, name);
  await shot('start-box-long-project', page.locator('.factory-start-column'));
  await expectWholePicks(frame, name);
  expect((await box(frame.locator('.factory-start__project .meta-pill'))).height).toBeGreaterThan(30);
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
