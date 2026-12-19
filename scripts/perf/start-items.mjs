// start-items.mjs <debug port> <titles.json>: starts one work item per title
// from the Start box, as a user would, so each launches its agent.
/* global document -- page.evaluate runs these in the window. */
import { readFileSync } from 'node:fs';
import { connect } from './drive.mjs';
const [port, file] = process.argv.slice(2);
const titles = JSON.parse(readFileSync(file, 'utf8')).map(row => row.title);
const { browser, page } = await connect(port);
for (const [index, title] of titles.entries()) {
  await page.locator(':is(button, a):visible').filter({ hasText: /^Start work/ }).first().click();
  // An agent's page has a text box too, so type only once Start work shows.
  const box = page.locator('.factory-start-column__title:visible').locator('xpath=ancestor::*[.//textarea][1]').locator('textarea:visible').first();
  await box.waitFor();
  await box.fill(titles.length > 1 ? `Run ${index + Number(process.env.RUN_FROM ?? 1)}: ${title}` : title);
  await page.waitForTimeout(800);
  await page.locator('button:visible').filter({ hasText: /^Start\s*⌘/ }).first().click();
  // Start opens the new work item or its agent; the next round waits for that.
  await page.waitForFunction(() => ![...document.querySelectorAll('.factory-start-column__title')].some(el => el.checkVisibility()), null, { timeout: 15000 });
  await page.waitForTimeout(1500);
  console.log('started', index + 1, page.url().slice(-40));
}
await browser.close();
