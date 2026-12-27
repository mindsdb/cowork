import { test, expect } from '@playwright/test';
import { axeViolations } from './helpers/axe';

// The footer is one row whatever it has to say, and it is always on screen: an
// update, low usage and the onboarding steps together used to push the account
// row past the bottom of a short window.

const STATES = [
  { state: 'calm', slot: '64% left' },
  { state: 'update', slot: 'Update' },
  { state: 'low', slot: '8% left' },
  { state: 'balance', slot: '$18.60' },
];

test('the footer keeps its height whatever the slot shows', async ({ page }) => {
  const heights = [];
  for (const { state, slot } of STATES) {
    await page.goto(`/?state=${state}`);
    await expect(page.getByRole('button', { name: `Alex Morgan ${slot}` })).toBeVisible();
    heights.push(await page.locator('.anton-sidebar__footer').evaluate((el) => el.getBoundingClientRect().height));
  }
  expect(new Set(heights).size).toBe(1);
});

// 440px is the desktop window's minimum height.
for (const height of [440, 600, 720]) {
  test(`the account row stays on screen above the onboarding steps at ${height}px`, async ({ page }) => {
    await page.setViewportSize({ width: 280, height });
    await page.goto('/?state=low&steps=1');
    await expect(page.getByText('Get to know Cowork')).toBeInViewport();
    await expect(page.getByRole('button', { name: /Alex Morgan/ })).toBeInViewport({ ratio: 1 });
  });
}

test('the open account menu has no accessibility violations', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 720 });
  await page.goto('/?state=low');
  await page.getByRole('button', { name: /Alex Morgan/ }).click();
  await expect(page.getByRole('menuitem', { name: /Update ready/ })).toBeVisible();
  expect(await axeViolations(page, '[role="menu"]')).toEqual([]);
  expect(await axeViolations(page, '.anton-sidebar__footer')).toEqual([]);
});
