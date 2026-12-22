import { expect, test } from '@playwright/test';

/* A findings page's "Needs your word" section and its Inbox card in a real
   browser, in both themes: happy-dom draws no box, dot or color. Set
   NEEDS_WORD_SHOTS to a folder to keep a capture of each. */

const shots = process.env.NEEDS_WORD_SHOTS;

for (const theme of ['light', 'dark']) {
  test(`${theme}: the section draws as one box, its items without keys and with open dots`, async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.goto(`/?scenario=needs-word&theme=${theme}`);
    const box = page.locator('.library-reader [data-needs-word-section]');
    await expect(box).toBeVisible();
    await expect(box.locator('li[data-needs-word="open"]')).toContainText([
      'Should part a wait for the session store fix?', 'Is 100 runs on CI too slow for every PR?',
    ]);
    await expect(box.locator('[data-needs-word-note]')).toBeVisible();
    await expect(page.locator('.library-reader')).not.toContainText('[q1]');
    const border = await box.evaluate(element => getComputedStyle(element).borderTopColor);
    expect(border).not.toBe('rgba(0, 0, 0, 0)');
    if (shots) {
      const section = page.locator('.library-reader h2', { hasText: 'Needs your word' });
      const top = await section.boundingBox();
      const end = await box.boundingBox();
      await page.screenshot({ path: `${shots}/e-reader-${theme}.png`, clip: {
        x: Math.max(0, end!.x - 24), y: top!.y - 16, width: end!.width + 48, height: end!.y + end!.height - top!.y + 32,
      } });
    }
  });

  test(`${theme}: a finding question’s Details shows its source in full`, async ({ page }) => {
    await page.goto(`/?scenario=question-card&layout=rows&theme=${theme}`);
    await page.getByRole('button', { name: /^Details/ }).first().click();
    const dialog = page.getByRole('dialog');
    const source = dialog.getByText('From the finding Sync retries: two things to fix before review · Needs your word · Build asks', { exact: true });
    await expect(source).toBeVisible();
    await expect(source).toHaveCSS('font-size', '12px');
  });

  test(`${theme}: the Inbox card asks the question, and the answered card reads it back on one line`, async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 600 });
    await page.goto(`/?scenario=question-card&theme=${theme}`);
    const cards = page.getByTestId('question-cards');
    await expect(cards.getByRole('heading', { name: 'Should the third try wait longer than the second?' })).toBeVisible();
    const source = 'From the finding Sync retries: two things to fix before review · Needs your word · Build asks';
    const openSource = cards.locator('[data-factory-ask-state="open"]').getByText(source, { exact: true });
    const answeredSource = cards.locator('[data-factory-ask-state="answered"]').getByText(source, { exact: true });
    await expect(openSource).toBeVisible();
    await expect(answeredSource).toBeVisible();
    await expect(cards.getByRole('textbox', { name: 'Your answer' })).toBeVisible();
    await expect(cards.getByText('Should each try log its wait?')).toBeVisible();
    await expect(cards).toContainText('You: yes, one line per try. Written back to the finding.');
    if (shots) await cards.screenshot({ path: `${shots}/h-question-${theme}.png` });

    // Give the fixture the width of a narrow pane and measure the visible text on each card.
    await cards.evaluate(element => { element.style.width = '350px'; });
    for (const line of [openSource, answeredSource]) {
      const fits = await line.evaluate(element => {
        const bounds = element.closest('article')!.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(element);
        const lines = Array.from(range.getClientRects());
        return lines.length > 1 && lines.every(rect => rect.left >= bounds.left && rect.right <= bounds.right);
      });
      expect(fits).toBe(true);
    }
  });
}
