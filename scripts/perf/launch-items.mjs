// launch-items.mjs <debug port> <count>: opens each draft "Run N" work item
// and presses its card's Start work, which launches its first agent.
import { connect } from './drive.mjs';
const [port, countText] = process.argv.slice(2);
const { browser, page } = await connect(port);
for (let n = 1; n <= Number(countText); n += 1) {
  await page.getByText(`Run ${n}:`, { exact: false }).first().click();
  await page.waitForTimeout(1500);
  const buttons = page.locator('button:visible').filter({ hasText: /^Start work$/ });
  await buttons.last().click();
  await page.waitForTimeout(8000);
  console.log('launched', n);
}
await browser.close();
