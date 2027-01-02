import { expect, test, type Locator, type Page } from '@playwright/test';
import { contrastRatio } from '../src/renderer/lib/customTheme';

function currentEntry(pane: Locator) {
  return pane.getByRole('navigation', { name: 'On this page' }).locator('[aria-current="location"]');
}

async function offsetFromTop(heading: Locator) {
  return heading.evaluate(element => {
    const scroll = element.closest('.library-reader')!;
    return element.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
  });
}

async function positionHeading(heading: Locator, top: number) {
  await heading.evaluate((element, position) => {
    const scroll = element.closest('.library-reader')!;
    scroll.scrollTop += element.getBoundingClientRect().top - scroll.getBoundingClientRect().top - position;
  }, top);
}

// This case runs against either revision for the before/after screenshots.
test('shows both long Library pages', async ({ page }) => {
  await page.goto('/');
  for (const name of ['Plan pane', 'Findings pane']) {
    await expect(page.getByRole('region', { name }).getByRole('heading', { name: 'Summary', exact: true })).toBeVisible();
  }
  const screenshot = process.env.LIBRARY_HEADINGS_SCREENSHOT;
  if (screenshot) {
    await page.evaluate(() => document.fonts.ready);
    const left = page.getByRole('region', { name: 'Plan pane' });
    await positionHeading(left.getByRole('heading', { name: 'Cause', exact: true }).first(), 12);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await page.screenshot({ path: screenshot });
  }
});

test('duplicate and last headings align at the top of the clicked pane', async ({ page }) => {
  await page.goto('/');
  const left = page.getByRole('region', { name: 'Plan pane' });
  const right = page.getByRole('region', { name: 'Findings pane' });
  await left.getByRole('button', { name: 'Inspect the second cause' }).click();
  await expect.poll(() => offsetFromTop(left.locator('#doc-cause-1'))).toBeCloseTo(0, 0);
  await expect(currentEntry(left)).toHaveText('Cause');
  const leftTop = await left.locator('.library-reader').evaluate(e => e.scrollTop);

  await right.getByRole('button', { name: 'Jump to the cause' }).click();
  await expect.poll(() => offsetFromTop(right.locator('#doc-cause'))).toBeCloseTo(0, 0);
  await expect(currentEntry(right)).toHaveText('Cause');
  expect(await left.locator('.library-reader').evaluate(e => e.scrollTop)).toBe(leftTop);

  await left.getByRole('button', { name: 'See risks' }).click();
  await expect.poll(() => offsetFromTop(left.locator('#doc-risks'))).toBeCloseTo(0, 0);
  await expect(currentEntry(left)).toHaveText('Risks');
});

test('the active entry follows the upper 30% as a narrow pane gets taller', async ({ page }) => {
  await page.setViewportSize({ width: 1060, height: 530 });
  await page.goto('/');
  const pane = page.getByRole('region', { name: 'Plan pane' });
  const cause = pane.locator('#doc-cause');
  await expect(cause).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
  await positionHeading(cause, 200);
  await expect(currentEntry(pane)).toHaveText('Summary');
  await page.setViewportSize({ width: 1060, height: 945 });
  await expect(currentEntry(pane)).toHaveText('Cause');
  await positionHeading(pane.locator('#doc-measurements'), 0);
  await expect(currentEntry(pane)).toHaveText('Cause');
});

test('a copied heading pasted into a second page reopens the destination there', async ({ page }) => {
  await page.goto('/?note');
  const left = page.getByRole('region', { name: 'Plan pane' });
  const right = page.getByRole('region', { name: 'Findings pane' });
  const heading = left.locator('#doc-fix');
  await heading.hover();
  const line = await heading.getAttribute('data-line');
  await left.getByRole('button', { name: `Copy address to Fix, line ${line}`, exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('[Fix](library:pg_plan#doc-fix)');
  await right.getByRole('button', { name: 'Paste clipboard into findings' }).click();
  await right.locator('[data-library-href="library:pg_plan#doc-fix"]').click();
  await expect.poll(() => offsetFromTop(right.locator('#doc-fix'))).toBeCloseTo(0, 0);
  await expect(currentEntry(right)).toHaveText('Fix');
});

test('a copied line pasted into a second page reopens its block', async ({ page }) => {
  await page.goto('/?note');
  const left = page.getByRole('region', { name: 'Plan pane' });
  const right = page.getByRole('region', { name: 'Findings pane' });
  const block = left.getByText('Readers need to keep their place while comparing a plan with its findings.', { exact: true });
  await block.hover();
  const line = await block.getAttribute('data-line');
  expect(line).toBe('3');
  await left.locator('[data-copy-line="3"]').click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/\]\(library:pg_plan#L3\)$/);
  await right.getByRole('button', { name: 'Paste clipboard into findings' }).click();
  await right.locator('[data-library-href="library:pg_plan#L3"]').click();
  await expect(right.locator('[data-line="3"].library-reader-flash')).toContainText('keep their place');
});

test('writable passage buttons copy on hover or keyboard activation and leave the caret in place', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/?long-request&writable');
  const editor = page.getByRole('textbox', { name: 'Markdown', exact: true });
  const heading = editor.getByRole('button', { name: 'Copy address to Summary, line 1' });
  const line = editor.getByRole('button', { name: 'Copy address to line 7', exact: true });
  const paragraph = editor.locator('.cm-line', { hasText: /^A reader follows/ }).first();
  await page.mouse.move(5, 5);
  await expect.poll(() => opacity(heading)).toBe(0);
  await editor.locator('.cm-line', { hasText: /^Summary$/ }).hover();
  await expect.poll(() => opacity(heading)).toBe(1);
  await heading.click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('[Summary](library:pg_checks#doc-summary)');
  await expect(editor).not.toBeFocused();

  await paragraph.click({ position: { x: 20, y: 8 } });
  await expect(editor).toBeFocused();
  const caret = () => page.evaluate(() => {
    const selection = window.getSelection();
    return [selection?.anchorNode?.textContent, selection?.anchorOffset, selection?.isCollapsed];
  });
  const before = await caret();
  await expect.poll(() => opacity(line)).toBe(1);
  await line.click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('(library:pg_checks#L7)');
  await expect(editor).toBeFocused();
  expect(await caret()).toEqual(before);

  await page.mouse.move(5, 5);
  const stops = editor.locator('[data-passage-controls] button[tabindex="0"]');
  await expect(stops).toHaveCount(1);
  await heading.focus();
  await page.keyboard.press('ArrowDown');
  await expect(stops).toHaveAccessibleName('Copy address to line 3');
  await expect(stops).toBeFocused();
  await page.keyboard.press('Home');
  await expect(heading).toBeFocused();
  await expect.poll(() => opacity(heading)).toBe(1);
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('[Summary](library:pg_checks#doc-summary)');
  await page.getByRole('button', { name: 'View Markdown', exact: true }).click();
  await expect(editor.locator('[data-passage-controls]')).toHaveCount(0);
});

test('a long original request leaves room to read and edit the writable page', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto('/?long-request&writable');
  const editor = page.getByRole('textbox', { name: 'Markdown', exact: true });
  await expect(page.getByText(/^You asked:/)).toBeVisible();
  await expect(editor).toBeVisible();
  await expect(editor).not.toBeFocused();
  const summary = editor.locator('.cm-line', { hasText: 'Summary' });
  await expect(summary).toBeInViewport();
  await summary.click();
  await expect(editor).toBeFocused();
  await page.keyboard.press('ControlOrMeta+End');
  await expect(editor.locator('.cm-line', { hasText: 'Check 100' })).toBeInViewport();
});

test('the document stays readable below a long original request and the contents follow it', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto('/?long-request');
  const article = page.getByRole('article');
  const link = article.getByRole('button', { name: 'Read the final check' });
  // The request is part of the page's header, so it scrolls away with the text above the link.
  const request = article.getByText(/^You asked:/);
  expect(await request.evaluate(el => !!el.closest('.library-reader-column'))).toBe(true);
  await link.scrollIntoViewIfNeeded();
  await expect(link).toBeInViewport({ ratio: 1 });
  await link.click();
  const last = article.getByRole('heading', { name: 'Check 100', exact: true });
  await expect.poll(() => offsetFromTop(last)).toBeCloseTo(0, 0);
  // Top alignment rounds the scroll to a whole pixel, so it can clip up to half a CSS pixel.
  const height = await last.evaluate(element => element.getBoundingClientRect().height);
  await expect(last).toBeInViewport({ ratio: (height - 0.5) / height });
  const active = currentEntry(article);
  await expect(active).toHaveText('Check 100');
  // The contents list scrolls to a whole pixel too, under a title row whose height is fractional.
  const entry = await active.evaluate(element => element.getBoundingClientRect().height);
  await expect(active).toBeInViewport({ ratio: (entry - 0.5) / entry });
});

/* Activity hides the Page view, which lays the reader out at no height.
   The space after the last heading that lets it reach the top must survive
   that, or the reader's scroll would clamp short of where it was. */
test('the reader keeps its place at the last heading after a trip to Activity and back', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto('/?long-request');
  const article = page.getByRole('article');
  const link = article.getByRole('button', { name: 'Read the final check' });
  await link.scrollIntoViewIfNeeded();
  await link.click();
  const last = article.getByRole('heading', { name: 'Check 100', exact: true });
  await expect.poll(() => offsetFromTop(last)).toBeCloseTo(0, 0);
  const reader = article.locator('.library-reader');
  const top = await reader.evaluate(element => element.scrollTop);
  await page.getByRole('tab', { name: 'Activity' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Activity' })).toBeVisible();
  await page.getByRole('tab', { name: 'Page' }).click();
  await expect(last).toBeVisible();
  expect(await reader.evaluate(element => element.scrollTop)).toBe(top);
  expect(await offsetFromTop(last)).toBeCloseTo(0, 0);
});

test('the active contents label has readable contrast in both stock themes', async ({ page }) => {
  await page.goto('/');
  const active = currentEntry(page.getByRole('region', { name: 'Plan pane' }));
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { document.body.dataset.theme = value; }, theme);
    const colors = await active.evaluate(button => {
      function rgb(value: string): [number, number, number] {
        const [red, green, blue] = value.match(/\d+/g)!.map(Number);
        return [red, green, blue];
      }
      return { text: rgb(getComputedStyle(button).color), background: rgb(getComputedStyle(document.body).backgroundColor) };
    });
    expect(contrastRatio(colors.text, colors.background), theme).toBeGreaterThanOrEqual(4.5);
  }
});

function opacity(locator: Locator) {
  return locator.evaluate(element => Number(getComputedStyle(element.closest('[data-passage-controls]')!).opacity));
}

/* The page's widths. The failure lines take no room while they hold none,
   so this puts one line in them to measure. */
async function measureColumns(page: Page) {
  return page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect() ?? null;
    const lines = document.querySelector('.library-page-lines')!;
    if (!lines.childElementCount) lines.append(Object.assign(document.createElement('p'), { textContent: 'Mark unread failed.' }));
    const line = lines.getBoundingClientRect();
    const style = getComputedStyle(document.querySelector('.library-contents')!);
    return {
      main: box('.library-page__col')!, column: box('.library-reader-column')!, rail: box('.library-contents')!,
      panel: box('.library-panel'), viewport: document.documentElement.clientWidth,
      title: box('.library-page-title__name')!.left, pill: box('[role="tab"]')!.left,
      text: box('.library-reader-column [data-line]')!.left,
      lines: { left: line.left, width: line.width },
      rule: style.borderInlineStartColor, padding: style.padding,
    };
  });
}

test.describe('the reader at 1440 by 900, as the reader boards draw it', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('sets the title, the pills and the text on the 22 px edge, and the text takes the main column up to the 40 px gutter before the contents list, with Details open and closed', async ({ page }) => {
    await page.goto('/?long-request&dark');
    const open = await measureColumns(page);
    for (const left of [open.column.left, open.title, open.pill, open.text]) expect(left - open.main.left).toBe(22);
    expect(open.main.width).toBe(1080);
    expect(open.rail.width).toBe(230);
    expect(open.column.width).toBe(1080 - 22 - 40 - 230);
    expect(open.rail.right).toBe(open.panel!.left);
    expect(open.panel!.width).toBe(360);
    expect(open.panel!.right).toBe(open.viewport);
    expect(open.rule).toBe('rgb(30, 42, 68)');
    expect(open.padding).toBe('22px 16px');

    await page.getByRole('button', { name: 'Details', exact: true }).click();
    const closed = await measureColumns(page);
    expect(closed.panel).toBeNull();
    expect(closed.column.left - closed.main.left).toBe(22);
    expect(closed.text - closed.main.left).toBe(22);
    expect(closed.rail.width).toBe(230);
    expect(closed.column.width).toBe(1440 - 22 - 40 - 230);
    expect(closed.rail.right).toBe(closed.viewport);
    expect(closed.padding).toBe('22px 16px');
  });
  test('draws the page kind in the board\'s outlined chip after the title, in the title row, and no byline', async ({ page }) => {
    await page.goto('/?board');
    const chip = page.locator('.library-page-title .factory-kind-chip');
    await expect(chip.locator('span[aria-hidden="true"]')).toHaveText('Finding');
    const drawn = await chip.evaluate(element => {
      const s = getComputedStyle(element);
      const icon = element.querySelector('svg')!;
      const chipBox = element.getBoundingClientRect();
      const title = document.querySelector('.library-page-title h1')!.getBoundingClientRect();
      return {
        height: chipBox.height, padding: s.padding, radius: s.borderRadius, border: s.border,
        fill: s.backgroundColor, size: s.fontSize, color: s.color,
        icon: icon.getBoundingClientRect().width, iconColor: getComputedStyle(icon).color,
        afterTitle: chipBox.left - title.right, centers: (chipBox.top + chipBox.bottom - title.top - title.bottom) / 2,
      };
    });
    expect(drawn).toMatchObject({
      height: 22, padding: '0px 8px', radius: '6px', border: '1px solid rgb(42, 57, 87)',
      fill: 'rgba(0, 0, 0, 0)', size: '12px', color: 'rgb(199, 210, 229)', icon: 12, iconColor: 'rgb(138, 151, 174)',
    });
    expect(drawn.afterTitle).toBeCloseTo(10, 0);
    expect(Math.abs(drawn.centers)).toBeLessThanOrEqual(1);
    await expect(page.getByRole('heading', { level: 1 })).toHaveAccessibleName(/^Login flake/);
    await expect(page.getByText(/^Written by Build on/)).toHaveCount(0);
  });

  /* One open margin thread on the board's first sentence, as the sidecar
     lists it. */
  async function oneMarginThread(page: Page) {
    await page.route('**/api/v1/factory/library/pages/pg_login/threads', route => route.fulfill({ json: [{
      thread_id: 'th_1', page_id: 'pg_login', state: 'open', revision: 1, to: 'writer', send_ids: [], resolve_wait: null,
      anchor: { page_id: 'pg_login', version: 1, block_line: 3, quote: '17 of 20 runs passed', end_quote: null, prefix: '',
        suffix: '. In the three that failed' },
      entries: [{ author: 'user', text: 'Did all three failures hit the same test?', created_at: '2026-12-03T12:01:00Z', send_id: null }],
    }] }));
  }

  test('keeps the contents list at 160 px beside a margin thread, and gives the text and the thread its room', async ({ page }) => {
    await oneMarginThread(page);
    await page.goto('/?board&dark&readonly');
    await page.getByRole('button', { name: 'Details', exact: true }).click();
    const card = page.locator('.library-thread-margin .library-send-thread').first();
    await expect(card).toBeVisible();
    const at = await measureColumns(page);
    const margin = await card.evaluate(element => element.getBoundingClientRect());
    expect(at.main.width).toBe(1440);
    expect(at.rail.width).toBe(160);
    expect(at.rail.right).toBe(at.viewport);
    expect(at.column.left - at.main.left).toBe(22);
    /* The thread layout keeps 32 px after the text and 8 px between its
       columns, and the thread column ends 12 px before the contents list. */
    expect(margin.left - at.column.right).toBe(32 + 8);
    expect(at.rail.left - margin.right).toBe(12);
    /* R8-Note draws the 160 px outline with 12 px sides. */
    const rail = page.locator('.library-contents');
    expect(await rail.evaluate(element => getComputedStyle(element).paddingInline)).toBe('12px');
  });

  test('draws a quoted passage with a 2 px bar in the line color', async ({ page }) => {
    await page.goto('/?board&dark&readonly');
    const quote = page.locator('.library-reader-column blockquote').first();
    await expect(quote).toContainText('the session store is down');
    const drawn = await quote.evaluate(element => {
      const s = getComputedStyle(element);
      return { left: s.borderLeft, top: s.borderTopStyle, padding: s.paddingLeft, style: s.fontStyle };
    });
    expect(drawn).toEqual({ left: '2px solid rgb(30, 42, 68)', top: 'none', padding: '12px', style: 'italic' });
  });

  test('draws Properties\' work item link in cyan with no underline until hover or focus', async ({ page }) => {
    await page.goto('/?board');
    const properties = page.getByRole('group', { name: 'Properties' });
    const link = properties.getByRole('button', { name: 'Fix the flaky login test' });
    const drawn = () => link.evaluate(element => {
      const style = getComputedStyle(element);
      return { color: style.color, line: style.textDecorationLine,
        label: getComputedStyle(element.closest('dd')!.previousElementSibling!).color };
    });
    expect(await drawn()).toEqual({ color: 'rgb(90, 203, 218)', line: 'none', label: 'rgb(138, 151, 174)' });
    const screenshot = process.env.LIBRARY_BYLINE_SCREENSHOT;
    if (screenshot) {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: screenshot });
    }
    await link.hover();
    expect((await drawn()).line).toBe('underline');
    await page.mouse.move(0, 0);
    /* Tab indents in CodeMirror. Escape lets the next Tab leave the editor. */
    const editor = page.getByRole('textbox', { name: 'Markdown', exact: true });
    await expect(editor).toBeVisible();
    for (let i = 0; i < 24; i++) {
      if (await editor.evaluate(element => element === document.activeElement)) await page.keyboard.press('Escape');
      await page.keyboard.press('Tab');
      if (await link.evaluate(element => element === document.activeElement)) break;
    }
    await expect(link).toBeFocused();
    expect((await drawn()).line).toBe('underline');
  });

  test('draws Properties\' work item link in a readable accent ink in the light theme', async ({ page }) => {
    await page.goto('/?board&light');
    const link = page.getByRole('group', { name: 'Properties' }).getByRole('button', { name: 'Fix the flaky login test' });
    await expect(link).toHaveCSS('text-decoration-line', 'none');
    const colors = await link.evaluate(element => ({
      link: getComputedStyle(element).color, ink: getComputedStyle(document.querySelector('.library-page-title h1')!).color,
      panel: getComputedStyle(element.closest('.library-panel')!).backgroundColor,
    }));
    /* The ink is the accent mixed toward the text, which the browser writes as rgb() or color(srgb …). */
    const rgb = (value: string): [number, number, number] => {
      const numbers = value.match(/[\d.]+/g)!.map(Number);
      const [red, green, blue] = value.startsWith('color(') ? numbers.map(n => Math.round(n * 255)) : numbers;
      return [red, green, blue];
    };
    expect(colors.link).not.toBe(colors.ink);
    expect(contrastRatio(rgb(colors.link), rgb(colors.panel))).toBeGreaterThanOrEqual(4.5);
  });

  test('names the kind in German when the app is in German', async ({ page }) => {
    await page.goto('/?board&lang=de');
    await expect(page.locator('.library-page-title .factory-kind-chip span[aria-hidden="true"]')).toHaveText('Erkenntnis');
  });

  test('draws the contents rail in gray, with the current entry in white at regular weight and a cyan bar', async ({ page }) => {
    await page.goto('/?long-request&dark');
    const rail = page.getByRole('navigation', { name: 'On this page' });
    const styles = await rail.evaluate(nav => {
      const pick = (el: Element) => {
        const s = getComputedStyle(el);
        return { color: s.color, size: s.fontSize, weight: s.fontWeight, padding: s.padding, bar: s.borderInlineStartColor, below: s.marginBottom };
      };
      const buttons = [...nav.querySelectorAll('button')];
      const second = buttons[1].closest('li')!.getBoundingClientRect().top - buttons[0].closest('li')!.getBoundingClientRect().bottom;
      return {
        heading: pick(nav.querySelector('p')!), current: pick(nav.querySelector('[aria-current]')!),
        other: pick(nav.querySelector('button:not([aria-current])')!), gap: second,
      };
    });
    /* The board's heading takes 6 px under it and its column's 4 px gap, so 10 px reach the first entry. */
    expect(styles.heading).toMatchObject({ color: 'rgb(138, 151, 174)', size: '11.5px', weight: '600', below: '10px' });
    expect(styles.other).toMatchObject({ color: 'rgb(138, 151, 174)', size: '12.5px', padding: '3px 8px' });
    expect(styles.current).toMatchObject({ color: 'rgb(242, 246, 255)', weight: '400', bar: 'rgb(90, 203, 218)' });
    expect(styles.gap).toBe(4);
  });

  test('shows line labels and the heading chip only while their block is pointed at or focused', async ({ page }) => {
    await page.goto('/?long-request&dark');
    const article = page.getByRole('article');
    const heading = article.getByRole('heading', { name: 'Check 1', exact: true });
    const chip = article.locator(`[data-copy-heading="doc-check-1"]`);
    const paragraph = article.getByText(/^A reader follows/).first();
    const line = paragraph.locator('xpath=ancestor::div[contains(@class,"library-passage")][1]').locator('[data-copy-line]');
    await page.mouse.move(5, 895);
    await expect.poll(() => opacity(chip)).toBe(0);
    await expect.poll(() => opacity(line)).toBe(0);
    expect(await article.locator('[data-copy-line]').evaluateAll(els => els.filter(el => getComputedStyle(el.parentElement!).opacity !== '0').length)).toBe(0);

    await paragraph.hover();
    await expect.poll(() => opacity(line)).toBe(1);
    await expect.poll(() => opacity(chip)).toBe(0);
    const gutter = await line.evaluate(button => {
      const column = button.closest('.library-reader-column')!.getBoundingClientRect();
      const block = button.closest('.library-passage')!.firstElementChild!.getBoundingClientRect();
      const s = getComputedStyle(button);
      return {
        width: block.width, column: column.width, offset: button.getBoundingClientRect().left - column.right,
        end: button.getBoundingClientRect().right - column.right,
        look: { height: button.getBoundingClientRect().height, border: `${s.borderTopWidth} ${s.borderTopColor}`, color: s.color, size: s.fontSize },
      };
    });
    expect(gutter.width).toBe(gutter.column);
    expect(gutter.offset).toBeCloseTo(4, 0);
    /* The label ends inside the 40 px gutter before the contents list. */
    expect(gutter.end).toBeLessThanOrEqual(40);
    expect(gutter.look).toEqual({ height: 18, border: '1px rgb(42, 57, 87)', color: 'rgb(199, 210, 229)', size: '11px' });

    await heading.hover();
    await expect.poll(() => opacity(chip)).toBe(1);
    await expect(chip).toHaveText('Copy address');
    const placed = await chip.evaluate(button => {
      const h = button.closest('.library-passage')!.querySelector('h1, h2, h3, h4, h5, h6')!;
      const range = document.createRange();
      range.selectNodeContents(h);
      const text = [...range.getClientRects()].at(-1)!;
      const s = getComputedStyle(button);
      const icon = button.querySelector('svg')!.getBoundingClientRect();
      const words = button.querySelector('span')!.getBoundingClientRect();
      return {
        gap: button.getBoundingClientRect().left - text.right, height: button.getBoundingClientRect().height,
        iconSize: icon.width, iconGap: words.left - icon.right, padding: s.paddingInline, radius: s.borderRadius,
        fill: s.backgroundColor, border: `${s.borderTopWidth} ${s.borderTopColor}`, color: s.color, size: s.fontSize, weight: s.fontWeight,
      };
    });
    expect(placed.gap).toBeCloseTo(8, 0);
    expect(placed).toMatchObject({
      height: 22, iconSize: 11, padding: '8px', radius: '6px', fill: 'rgb(19, 29, 49)',
      border: '1px rgb(42, 57, 87)', color: 'rgb(199, 210, 229)', size: '11px', weight: '500',
    });
    expect(placed.iconGap).toBeCloseTo(6, 0);

    await page.mouse.move(5, 895);
    await expect.poll(() => opacity(chip)).toBe(0);
    await chip.focus();
    await expect.poll(() => opacity(chip)).toBe(1);
  });

  test('reaches a heading chip with Tab, and copies the heading and line addresses', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/?long-request&dark');
    const article = page.getByRole('article');
    let reached = false;
    for (let presses = 0; presses < 40 && !reached; presses += 1) {
      await page.keyboard.press('Tab');
      reached = await page.evaluate(() => document.activeElement?.hasAttribute('data-copy-heading') ?? false);
    }
    expect(reached).toBe(true);
    const focused = page.locator(':focus');
    await expect.poll(() => opacity(focused)).toBe(1);

    const chip = article.locator('[data-copy-heading="doc-check-2"]');
    await chip.click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('[Check 2](library:pg_checks#doc-check-2)');
    const paragraph = article.getByText(/^A second reader/).first();
    await paragraph.hover();
    const lineButton = paragraph.locator('xpath=ancestor::div[contains(@class,"library-passage")][1]').locator('[data-copy-line]');
    const lineNumber = await lineButton.getAttribute('data-copy-line');
    await lineButton.click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(new RegExp(`\\(library:pg_checks#L${lineNumber}\\)$`));
  });
});

/* The fixture has no side bar, so the main column is the window less the
   360 px Details panel. These windows give the main columns that the
   workspace's 1,440, 1,920, 2,560 and 3,840-point windows give beside the
   side bar and Details, as R8-Reader-Wide-v2 and R8-Reader-UltraWide draw
   them. */
test.describe('the text column has no maximum and takes the pane, as the round F boards draw it', () => {
  for (const { window, main, rail, text } of [
    { window: 1440, main: 733, rail: 160, text: 511 },
    { window: 1920, main: 1213, rail: 230, text: 921 },
    { window: 2560, main: 1853, rail: 230, text: 1561 },
    { window: 3840, main: 3133, rail: 230, text: 2841 },
  ]) {
    test(`is ${text} px beside a ${rail} px contents list in a ${main} px main column, as a ${window}-point window gives it`, async ({ page }) => {
      await page.setViewportSize({ width: main + 360, height: 900 });
      await page.goto('/?long-request&dark');
      const at = await measureColumns(page);
      expect(at.main.width).toBe(main);
      expect(at.rail.width).toBe(rail);
      expect(at.padding).toBe(rail === 230 ? '22px 16px' : '22px 12px');
      expect(at.column.left - at.main.left).toBe(22);
      expect(at.column.width).toBe(text);
      expect(at.rail.left - at.column.right).toBe(40);
      expect(at.rail.right).toBe(at.panel!.left);
      expect(at.lines).toEqual({ left: at.column.left, width: text });
    });
  }

  test('switches the contents list from 160 px to 230 px at a 1,052 px main column', async ({ page }) => {
    await page.goto('/?long-request&dark');
    for (const [main, rail] of [[1051, 160], [1052, 230]]) {
      await page.setViewportSize({ width: main + 360, height: 900 });
      const at = await measureColumns(page);
      expect(at.main.width).toBe(main);
      expect(at.rail.width).toBe(rail);
      expect(at.column.width).toBe(main - 22 - 40 - rail);
    }
  });

  test('keeps a fifth of a narrow pane for the contents list, or 160 px beside Details, and the text takes the rest', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    await page.goto('/?long-request&dark');
    const open = await measureColumns(page);
    expect(open.main.width).toBe(540);
    expect(open.rail.width).toBe(160);
    expect(open.column.width).toBe(540 - 22 - 40 - 160);
    expect(open.lines.width).toBe(open.column.width);

    await page.getByRole('button', { name: 'Details', exact: true }).click();
    await page.setViewportSize({ width: 600, height: 900 });
    const closed = await measureColumns(page);
    expect(closed.main.width).toBe(600);
    expect(closed.rail.width).toBe(126);
    expect(closed.column.width).toBe(600 - 22 - 40 - 126);
    expect(closed.lines.width).toBe(closed.column.width);
  });
});
