// click-probe.mjs <debug port> <label> [clicks]: clicks between the visible
// work item's Overview and Activity tabs at random moments, as a user does
// while agents run, and prints each click's Event Timing duration (input to
// next paint) with its p50, p95 and max. Writes perf-results/<label>.json.
/* global window -- page.evaluate runs these in the window. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { connect } from './drive.mjs';
const [port, label, clicksText = '20'] = process.argv.slice(2);
const { browser, page } = await connect(port);
page.setDefaultTimeout(5000);
await page.evaluate(() => {
  window.__probeObserver?.disconnect();
  const probe = { events: [] };
  window.__probe = probe;
  window.__probeObserver = new PerformanceObserver(list => { for (const entry of list.getEntries()) if (entry.interactionId) probe.events.push({ id: entry.interactionId, duration: entry.duration }); });
  window.__probeObserver.observe({ type: 'event', durationThreshold: 16 });
});
/* Raw mouse clicks at the tabs' centers: a locator's click first waits in
   the page until the element is stable, which lines each click up after a
   long task ends, so it would never land in one as a person's click does. */
const centers = [];
for (const name of ['Activity', 'Overview']) {
  const box = await page.locator('button:visible, [role=tab]:visible').filter({ hasText: new RegExp(`^${name}`) }).first().boundingBox();
  centers.push({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
}
for (let click = 0; click < Number(clicksText); click += 1) {
  await new Promise(done => setTimeout(done, 500 + Math.random() * 1500));
  const { x, y } = centers[click % 2];
  await page.mouse.click(x, y);
}
await new Promise(done => setTimeout(done, 1500));
const durations = await page.evaluate(() => {
  window.__probeObserver.disconnect();
  const byInteraction = new Map();
  for (const event of window.__probe.events) byInteraction.set(event.id, Math.max(byInteraction.get(event.id) ?? 0, event.duration));
  return [...byInteraction.values()];
});
const sorted = [...durations].sort((a, b) => a - b);
const at = share => sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]) : null;
console.log(`${label}: ${sorted.length} clicks  p50 ${at(0.5)} ms  p95 ${at(0.95)} ms  max ${at(1)} ms  over 100 ms: ${sorted.filter(value => value > 100).length}`);
mkdirSync('perf-results', { recursive: true });
writeFileSync(`perf-results/${label}.json`, JSON.stringify({ durations }, null, 1));
await browser.close();
