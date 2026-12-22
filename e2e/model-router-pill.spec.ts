import { test, expect } from '@playwright/test';

// Model Router's pill names the model it will run; in the quick-edit bar it is
// capped, and must truncate inside its slot rather than run under the send
// button or past the bar.
for (const variant of [
  { name: 'fallback, narrow', query: 'state=fallback&theme=dark', width: 360 },
  { name: 'fallback, medium', query: 'state=fallback&theme=light', width: 560 },
  { name: 'normal, narrow', query: 'theme=light', width: 360 },
]) {
  test(`the quick-edit bar's Model Router pill stays in its slot — ${variant.name}`, async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: variant.width, height: 400 });
    await page.goto(`/?${variant.query}`);
    const pill = page.getByRole('combobox', { name: 'Choose model' });
    await expect(pill).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`${variant.name}.png`) });
    const box = await page.evaluate(() => {
      const r = (el: Element | null) => el!.getBoundingClientRect();
      const pillEl = document.querySelector('[role="combobox"][aria-label="Choose model"]')!;
      const slot = r(pillEl.closest('.artifact-quick-edit-picker'));
      const send = r(document.querySelector('button[aria-label="Send"]'));
      const bar = r(document.querySelector('.artifact-quick-edit-input'));
      return { pillRight: r(pillEl).right, slotRight: slot.right, sendLeft: send.left, barRight: bar.right, overflowX: document.documentElement.scrollWidth > innerWidth };
    });
    expect(box.pillRight).toBeLessThanOrEqual(box.slotRight + 0.5);
    expect(box.pillRight).toBeLessThanOrEqual(box.sendLeft);
    expect(box.pillRight).toBeLessThanOrEqual(box.barRight);
    expect(box.overflowX).toBe(false);
    expect(errors).toEqual([]);
  });
}
