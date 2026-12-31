import { expect, test, type Locator, type Page } from '@playwright/test';

/* Settings › Factory › Kinds of work at the full window and the narrowest one:
   the list, and Debug's page with its step "Design spec". happy-dom has no
   layout, so whether a label is cut or a card leaves the pane needs a real
   browser. Set KINDS_OF_WORK_SHOTS=<dir> to also save a screenshot of each. */

const WIDTHS = [1440, 720];

async function shot(page: Page, name: string) {
  const dir = process.env.KINDS_OF_WORK_SHOTS;
  if (dir) await page.screenshot({ path: `${dir}/${name}.png` });
}

async function openKinds(page: Page, width: number) {
  await page.setViewportSize({ width, height: 920 });
  await page.goto('/platform-settings-fixture.html?kinds');
  await expect(page.locator('.kind-row')).toHaveCount(13);
  await page.evaluate(() => document.fonts.ready);
  return page.locator('.work-picks-pane');
}

/* Text whose box is narrower than it, and parts that end past the pane's right
   edge. A label for screen readers alone is a 1px box by design. */
const overflows = (pane: Locator) => pane.evaluate(root => {
  const right = root.getBoundingClientRect().right;
  return [...root.querySelectorAll('*')].filter(node => node.clientWidth > 1 && (
    node.getBoundingClientRect().right > right + 1
    || (node.children.length === 0 && node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== 'inline')
  )).map(node => `${node.tagName.toLowerCase()}.${node.getAttribute('class')}: ${node.textContent}`);
});

for (const width of WIDTHS) {
  test(`lists the 13 kinds with their stages at ${width} px`, async ({ page }) => {
    const pane = await openKinds(page, width);
    await expect(pane.locator('.kind-row').first()).toContainText(/Feature.*Plan.*Build.*Review/);
    expect(await overflows(pane)).toEqual([]);
    await shot(page, `kinds-of-work-${width}`);
  });

  test(`shows Debug's stages and steps by their names at ${width} px`, async ({ page }) => {
    const pane = await openKinds(page, width);
    await pane.locator('.kind-row').filter({ hasText: 'Debug' }).first().click();
    const plan = pane.locator('.kind-card').filter({ has: page.locator('.kind-steps') }).first();
    await expect(plan.locator('.kind-step')).toContainText(
      ['Design spec', 'Research', 'Write the plan', 'Sign-off', 'Create the ticket']);
    // No control shows a step's id or the form a skill file declares a step in.
    await expect(pane).not.toContainText(/design_spec|ticket_draft|\(stop\)|Ask for reviews/);
    expect(await overflows(pane)).toEqual([]);
    await shot(page, `kinds-of-work-debug-${width}`);
    await plan.getByRole('button', { name: /^Edit .*Design spec/ }).first().click();
    await expect(pane.getByRole('textbox')).toHaveValue('Design spec');
    expect(await overflows(pane)).toEqual([]);
    await shot(page, `kinds-of-work-step-${width}`);
    // Escape leaves the step's editor, and Settings stays open.
    await page.keyboard.press('Escape');
    await expect(pane.getByRole('textbox')).toHaveCount(0);
    await expect(plan).toBeVisible();
  });
}
