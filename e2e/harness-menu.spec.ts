import { expect, test } from '@playwright/test';

const fixture = '/composer-harness-picker-fixture.html';

for (const side of ['bottom', 'top'] as const) {
  test(`Factory can pick Codex with the menu on the ${side}`, async ({ page }) => {
    if (side === 'top') await page.setViewportSize({ width: 840, height: 440 });
    await page.route('**/api/v1/coding/models?*', route => route.fulfill({ json: { items: [] } }));
    await page.goto(fixture + '?surface=factory');
    const trigger = page.getByRole('button', { name: /^Agents.*Claude · your sign-in$/ });
    await expect(trigger).toContainText('Agents');
    const frame = page.locator('.composer-frame');
    if (side === 'top') {
      // An Inbox proposal can sit just above the lower edge at minimum window height.
      await frame.evaluate(el => {
        const main = el.closest('main')!;
        const extra = window.innerHeight - 12 - el.getBoundingClientRect().bottom;
        main.style.paddingTop = `${parseFloat(getComputedStyle(main).paddingTop) + extra}px`;
      });
    }
    await trigger.click();
    const menu = page.getByRole('menu', { name: 'Who runs Scope' });
    await expect(menu).toHaveAttribute('data-side', side);
    const frameBox = (await frame.boundingBox())!;
    const menuBox = (await menu.boundingBox())!;
    expect(Math.abs(menuBox.width - frameBox.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(menuBox.x - frameBox.x)).toBeLessThanOrEqual(1);
    const gap = side === 'top'
      ? frameBox.y - (menuBox.y + menuBox.height)
      : menuBox.y - (frameBox.y + frameBox.height);
    expect(Math.abs(gap - 8)).toBeLessThanOrEqual(1);
    // Both Codex paths show, so each row names its path.
    const codex = menu.getByRole('menuitemradio', { name: 'Codex · MindsHub', exact: true });
    await expect(codex).toBeInViewport({ ratio: 1 });
    await codex.click();
    const selection = page.getByRole('button', { name: /^Agents.*Codex · MindsHub$/ });
    await expect(selection).toContainText('Codex');
    await selection.click();
    await expect(codex).toHaveAttribute('aria-checked', 'true');
  });
}

test('Factory can pick Codex on your sign-in, and says when its CLI is missing', async ({ page }) => {
  await page.route('**/api/v1/coding/models?*', route => route.fulfill({ json: { items: [] } }));
  await page.goto(fixture + '?surface=factory');
  await page.getByRole('button', { name: /^Agents.*Claude · your sign-in$/ }).click();
  const menu = page.getByRole('menu', { name: 'Who runs Scope' });
  const rows = menu.getByRole('menuitemradio');
  await expect(rows).toHaveText([/^Claude · your sign-in/, /^Claude · MindsHub/, /^Codex · MindsHub/, /^Codex · your sign-in/, /^Anton/]);
  await expect(menu.getByRole('menuitemradio', { name: 'Anton', exact: true })).toHaveAccessibleDescription(
    /^your MindsHub credits, or your provider key .* Sign-in can’t be checked$/,
  );
  const own = menu.getByRole('menuitemradio', { name: 'Codex · your sign-in', exact: true });
  // The row's tooltip shows its help, then the missing CLI on a line of its own.
  await expect(own).not.toHaveAttribute('title');
  await own.hover();
  const tip = page.locator('.harness-menu__tip');
  await expect(tip).toBeVisible();
  await expect(tip).toHaveText(/^Runs your own Codex CLI in a terminal, on your ChatGPT plan or OpenAI key\.\nThe Codex CLI isn't installed on this computer$/);
  await expect(own).toHaveAccessibleDescription(/The Codex CLI isn't installed on this computer Sign-in can’t be checked$/);
  await own.click();
  await expect(page.getByRole('button', { name: /^Agents.*Codex · your sign-in$/ })).toBeVisible();
  // Create starts no agent, so the box needs no CLI. The first agent's card checks for it before its Start.
  await expect(page.getByRole('alert')).toHaveCount(0);
});

for (const installed of [true, false]) {
  test(`the enabled chat picker selects Claude when its CLI is ${installed ? 'installed' : 'missing'}`, async ({ page }) => {
    await page.goto(fixture + '?installed=' + Number(installed));
    await page.getByRole('button', { name: /^Agents.*Anton$/ }).click();
    const claude = page.getByRole('menuitemradio', { name: 'Claude', exact: true });
    if (installed) {
      await expect(claude).not.toHaveAttribute('title');
    } else {
      await expect(claude).toHaveAttribute('title', "Claude Code isn't installed on this computer");
    }
    await claude.click();
    await expect(page.getByRole('button', { name: /^Agents.*Claude$/ })).toBeVisible();
  });
}
