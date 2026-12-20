// idle-renderer.mjs <debug port> [seconds]: what the renderer does while
// nobody touches the window. Prints its long tasks, the share of time its
// main thread is busy, and the functions with the most self time.
/* global window -- page.evaluate runs these in the window. */
import { connect } from './drive.mjs';
import { topFunctions } from './profile.mjs';
const [port, secondsText = '30'] = process.argv.slice(2);
const seconds = Number(secondsText);
const { browser, page } = await connect(port);
const cdp = await page.context().newCDPSession(page);
await cdp.send('Profiler.enable');
await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
await page.evaluate(() => {
  window.__idleObserver?.disconnect();
  const idle = { longTasks: [] };
  window.__idle = idle;
  window.__idleObserver = new PerformanceObserver(list => { for (const entry of list.getEntries()) idle.longTasks.push(Math.round(entry.duration)); });
  window.__idleObserver.observe({ type: 'longtask' });
});
await cdp.send('Profiler.start');
await page.waitForTimeout(seconds * 1000);
const { profile } = await cdp.send('Profiler.stop');
const idle = await page.evaluate(() => { window.__idleObserver.disconnect(); return window.__idle; });
const total = profile.timeDeltas.reduce((sum, delta) => sum + delta, 0) / 1000;
const { lines, busy } = topFunctions(profile, 15);
console.log(`${seconds} s idle: main thread busy ${(100 * busy / total).toFixed(1)}% (${busy.toFixed(0)} ms), long tasks ${idle.longTasks.length} totaling ${idle.longTasks.reduce((a, b) => a + b, 0)} ms: ${JSON.stringify(idle.longTasks)}`);
for (const line of lines) console.log('  ' + line);
await browser.close();
