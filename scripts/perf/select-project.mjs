// select-project.mjs <debug port> <project>: shows the project in Factory
// through the switcher at the sidebar's foot.
import { connect } from './drive.mjs';
const [port, project] = process.argv.slice(2);
const { browser, page } = await connect(port);
page.setDefaultTimeout(8000);
const switcher = page.locator('[data-factory-project-switcher]:visible').first();
if ((await switcher.innerText()).replace(/^.\n/, '').trim() !== project) {
  await switcher.click();
  /* An item may read an icon's glyph, the name, then a count of work items, on one line or several. */
  const items = page.locator('[role=menuitem]:visible');
  const names = await items.allInnerTexts();
  const index = names.findIndex(text => text.split('\n').some(line => {
    const name = line.trim().replace(/\d+$/, '').trim();
    return name === project || name.slice(1).trim() === project;
  }));
  if (index < 0) throw new Error(`no project named ${project} in ${JSON.stringify(names)}`);
  await items.nth(index).click();
  await page.waitForTimeout(2000);
}
console.log('project', (await switcher.innerText()).replace(/^.\n/, '').trim());
await browser.close();
