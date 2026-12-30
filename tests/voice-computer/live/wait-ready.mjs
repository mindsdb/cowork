// node wait-ready.mjs <port> <timeout_ms>: waits until the Cowork renderer offers the call button; reloads a stuck first load.
import { connect } from './lib/cdp.mjs';
const [port = 9341, timeout = 240000] = process.argv.slice(2).map(Number);
const end = Date.now() + timeout;
let reloaded = 0;
let since = null;
while (Date.now() < end) {
  try {
    const c = await connect(port);
    const ok = await c.evaluate("document.querySelectorAll('.voice-send-btn').length > 0");
    if (ok) { c.close(); console.log('ready'); process.exit(0); }
    since ??= Date.now();
    if (Date.now() - since > 25000 && reloaded < 3) { await c.evaluate('location.reload()').catch(() => {}); reloaded += 1; since = Date.now(); }
    c.close();
  } catch { /* not up yet */ }
  await new Promise((r) => { setTimeout(r, 2000); });
}
console.error('not ready'); process.exit(1);
