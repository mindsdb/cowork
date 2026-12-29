// open-agents.mjs <debug port> <count>: opens each "Run N" work item's agent
// on its Terminal tab, so the window keeps their views mounted as a user who
// checks on each agent does.
import { connect } from './drive.mjs';
const [port, countText = '6'] = process.argv.slice(2);
const { browser, page } = await connect(port);
page.setDefaultTimeout(5000);
const crumb = () => page.locator('.factory-workspace__crumb-here:visible').first().innerText().catch(() => '?');
for (let n = 1; n <= Number(countText); n += 1) {
  await page.locator(':visible').filter({ hasText: new RegExp(`^Run ${n}:`) }).last().click();
  await page.waitForTimeout(1200);
  const terminal = page.locator('button:visible, [role=tab]:visible').filter({ hasText: /^Terminal$/ });
  if (!(await terminal.count())) {
    // On the work item page: open its running agent first.
    await page.locator('button:visible, a:visible, [role=button]:visible').filter({ hasText: /^Scope/ }).first().click().catch(() => {});
    await page.waitForTimeout(1200);
  }
  if (await terminal.count()) await terminal.first().click();
  await page.waitForTimeout(800);
  console.log(`Run ${n}: ${await crumb()} terminal=${await terminal.count()}`);
}
await browser.close();
