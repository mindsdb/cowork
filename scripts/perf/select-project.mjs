// select-project.mjs <debug port> <project>: shows the project in Factory
// through the switcher at the sidebar's foot.
import { connect } from './drive.mjs';
const [port, project] = process.argv.slice(2);
const { browser, page } = await connect(port);
page.setDefaultTimeout(8000);
const switcher = page.locator('[data-factory-project-switcher]:visible').first();
if ((await switcher.innerText()).replace(/^.\n/, '').trim() !== project) {
  await switcher.click();
  await page.locator('[role=menuitem]:visible').filter({ hasText: new RegExp(`^.?${project}\\d*$`) }).first().click();
  await page.waitForTimeout(2000);
}
console.log('project', (await switcher.innerText()).replace(/^.\n/, '').trim());
await browser.close();
