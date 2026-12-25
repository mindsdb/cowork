import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('the hosted terminal attests a corrected line and a trusted IME commit', async ({ page, context }) => {
  await page.addInitScript(() => {
    const writes: string[] = [];
    Object.assign(window, { terminalWrites: writes, antontron: { factoryLaunch: {
      page: async () => null, resize: () => {}, onData: () => () => {},
      write: (_session: string, text: string) => writes.push(text),
    } } });
  });
  const receipts: { sha256: string; spans: { start: number; end: number; origin: string }[] }[] = [];
  await page.route('**/sessions/fixture-session/submitted-input*', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { conversation: 'claude', after_turn: receipts.length } });
    receipts.push(route.request().postDataJSON());
    return route.fulfill({ status: 204 });
  });
  await page.goto('/?terminal');
  const input = page.locator('.xterm-helper-textarea');
  await input.focus();
  await page.keyboard.type('use ppn');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('pm');
  await page.keyboard.press('Enter');
  const hash = (s: string) => createHash('sha256').update(s).digest('hex');
  await expect.poll(() => receipts[0]).toMatchObject({
    sha256: hash('use pnpm'), spans: [{ start: 0, end: 8, origin: 'typed' }],
  });

  const ime = await context.newCDPSession(page);
  await ime.send('Input.imeSetComposition', { text: 'かな', selectionStart: 2, selectionEnd: 2 });
  await ime.send('Input.insertText', { text: '仮名' });
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'terminalWrites'))).toContain('仮名');
  await page.keyboard.press('Enter');
  await expect.poll(() => receipts[1]).toMatchObject({
    sha256: hash('仮名'), spans: [{ start: 0, end: 2, origin: 'typed' }],
  });
});

test('a failed composer send preserves typing, paste, and the prefix of a completed mention', async ({ page }) => {
  await page.route('**/workspace/files*', route => route.fulfill({ json: {
    items: [{ name: 'notes.md', path: '/workspace/notes.md', kind: 'mention' }],
  } }));
  const attempts: { prompt: string; spans: { origin: string; start: number; end: number }[] }[] = [];
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/fixture/turn', async route => {
    attempts.push(route.request().postDataJSON());
    if (attempts.length === 1) {
      await pending;
      return route.fulfill({ status: 503 });
    }
    return route.fulfill({ status: 200 });
  });
  await page.goto('/');
  const field = page.getByRole('textbox', { name: 'Follow-up instruction' });
  await field.focus();
  await page.keyboard.type('use pnpm ');
  await page.evaluate(() => navigator.clipboard.writeText('from page'));
  await page.keyboard.press('ControlOrMeta+v');
  await page.keyboard.type(' @not');
  await page.getByRole('option', { name: /notes\.md/ }).click();
  await field.press('Enter');
  await expect.poll(() => attempts.length).toBe(1);
  await field.pressSequentially('later');
  release();
  await expect(field).toHaveValue('use pnpm from page @notes.md\nlater');
  await field.press('Enter');
  await expect.poll(() => attempts.length).toBe(2);
  expect(attempts[1].spans.map(span => [span.origin, attempts[1].prompt.slice(span.start, span.end)])).toEqual([
    ['typed', 'use pnpm '], ['pasted', 'from page'], ['typed', ' '], ['typed', 'later'],
  ]);
});
