// Minimal Chrome DevTools Protocol client for the Cowork dev renderer (main window page).
import { createRequire } from 'node:module';

// Node 22 has a WebSocket of its own; on Node 20, the `ws` package the repo's tooling already installs.
const WebSocket = globalThis.WebSocket ?? createRequire(import.meta.url)('ws');

export async function listTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  return res.json();
}

/** Connects to the main window's page (the renderer on localhost:5193, not the widget). */
export async function connect(port, { match = (t) => t.type === 'page' && /localhost:5193\/(?!.*widget)/.test(t.url) && !/widget/i.test(t.url) } = {}) {
  const targets = await listTargets(port);
  const target = targets.find(match) || targets.find((t) => t.type === 'page');
  if (!target) throw new Error(`no page target on ${port}`);
  const ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  let id = 0;
  const waiting = new Map();
  const listeners = new Set();
  ws.on('message', (data) => {
    const msg = JSON.parse(String(data));
    if (msg.id && waiting.has(msg.id)) {
      const { resolve, reject } = waiting.get(msg.id);
      waiting.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
    } else if (msg.method) listeners.forEach((fn) => fn(msg));
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const my = ++id;
    waiting.set(my, { resolve, reject });
    ws.send(JSON.stringify({ id: my, method, params }));
  });
  /** Evaluates `expression` in the page; returns its value (awaits promises). */
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`eval: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result?.value;
  };
  /** A trusted click at the centre of the first element matching `selector`; false when none is visible. */
  const click = async (selector) => {
    const box = await evaluate(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !e.disabled; }); if (!el) return null; el.scrollIntoView({block:'center'}); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (!box) return false;
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
    }
    return true;
  };
  return { send, evaluate, click, on: (fn) => listeners.add(fn), close: () => ws.close(), target };
}
