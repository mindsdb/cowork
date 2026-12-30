import { test, expect } from '@playwright/test';
import { startFixtureRenderer, warm, withCodeFixture, WARM_UP_TIMEOUT_MS, type FixtureRenderer } from './helpers/fixture-renderer';

// Leaving Connectors from the sidebar while a new project's editor is
// suspended must not leave a closed dialog mounted over the app. happy-dom has
// no animations, so Base UI's unmount path only runs for real in Chromium.

const LAUNCH = { query: 'codeFixture=new', width: 1280 };
let renderer: FixtureRenderer | undefined;


test.beforeAll(async () => {
  test.setTimeout(WARM_UP_TIMEOUT_MS + 30_000);
  renderer = await startFixtureRenderer();
  await warm(renderer, LAUNCH, (page) => expect(page.getByRole('combobox', { name: 'Code Project' })).toBeVisible({ timeout: WARM_UP_TIMEOUT_MS }));
});


test.afterAll(() => {
  renderer?.stop();
});


test('leaving Connectors from the sidebar leaves no dialog over the app', async () => {
  await withCodeFixture(renderer!, LAUNCH, async (page) => {
    const newProject = async () => {
      await page.getByRole('combobox', { name: 'Code Project' }).click();
      await page.getByRole('option', { name: 'New project' }).click();
      await expect(page.getByRole('dialog', { name: 'New code project' })).toBeVisible();
    };
    await newProject();
    await page.getByRole('button', { name: /Clone a repository/ }).click();
    await page.getByRole('button', { name: 'Connect GitHub' }).click();
    await page.getByRole('button', { name: /New code task/ }).first().click();
    await expect(page.locator('[role=dialog]')).toHaveCount(0);
    await newProject();
    await page.keyboard.press('Escape');
    await expect(page.locator('[role=dialog]')).toHaveCount(0);
  });
});
