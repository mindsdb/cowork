// E2 and E4 against the real Mac helper, read only (ENG-5836 Phase 0 baseline). It never acts:
// only `windows`, `attention` and `observe` (no frame). It keeps numbers only: latencies, CPU,
// window counts and ids matched; never a title, an app name, a value or a selection.
//
//   node tests/voice-computer/probe/helper-probe.mjs [--helper <binary>] [--reads 40] [--cpu-s 20] [--out <file>]
//
// The helper runs as its own process with a hold-to-talk shortcut nobody uses (so it can't take the
// app's), and exits when this script closes its stdin.
import { execFileSync, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
const HELPER = args.helper || join(here, '../../../native/computer-helper/.build/debug/CoworkComputerHelper');
const READS = Number(args.reads || 40);
const CPU_S = Number(args['cpu-s'] || 20);
const SHORTCUT = 'ctrl+alt+shift+cmd+f12';

const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))] * 10) / 10 : null; };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

const helper = spawn(HELPER, ['--owner-pid', String(process.pid), '--shortcut', SHORTCUT], { stdio: ['pipe', 'pipe', 'ignore'] });
let buf = '';
let seq = 0;
const waiting = new Map();
let ready;
const readyP = new Promise((r) => { ready = r; });
helper.stdout.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.event === 'ready') ready(m);
    if (m.id !== undefined && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
  }
});
const ask = (method, params = {}) => new Promise((resolve) => {
  const id = ++seq;
  const t = performance.now();
  waiting.set(id, (m) => resolve({ ms: performance.now() - t, ok: m.ok, result: m.result, error: m.error }));
  helper.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
});
/** The helper's CPU seconds so far (user + system). */
const cpuSeconds = () => {
  const t = execFileSync('ps', ['-o', 'time=', '-p', String(helper.pid)], { encoding: 'utf8' }).trim();
  const parts = t.split(':').map(Number);
  return parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
};
async function cpuWhile(seconds, poll) {
  const c0 = cpuSeconds(); const t0 = performance.now();
  const end = t0 + seconds * 1000;
  while (performance.now() < end) {
    if (poll) { const tick = performance.now(); await poll(); await sleep(Math.max(0, poll.every - (performance.now() - tick))); } else await sleep(500);
  }
  return Math.round(((cpuSeconds() - c0) / ((performance.now() - t0) / 1000)) * 1000) / 10;
}

const out = { helper_protocol: null, permissions: null, reads: {}, cpu_pct: {}, inventory: null };
try {
  const hello = await Promise.race([readyP, sleep(15_000).then(() => null)]);
  if (!hello) throw new Error('the helper did not start');
  out.helper_protocol = hello.version ?? null;
  out.permissions = { accessibility: hello.permissions?.accessibility ?? null, screen: hello.permissions?.screen ?? null };
  for (const [name, method, params] of [['windows', 'windows', {}], ['attention', 'attention', {}], ['observe', 'observe', { frame: false, elements: true, keep_stop: true }]]) {
    const ms = []; let failed = 0; let items = [];
    for (let i = 0; i < READS; i++) {
      const r = await ask(method, params);
      if (r.ok) ms.push(r.ms); else failed += 1;
      if (name === 'observe' && r.ok) items.push(r.result?.elements?.items?.length ?? 0);
      await sleep(50);
    }
    out.reads[name] = { n: READS, failed, p50_ms: pct(ms, 50), p95_ms: pct(ms, 95), ...(name === 'observe' ? { items_p50: pct(items, 50) } : {}) };
  }
  out.cpu_pct.idle = await cpuWhile(CPU_S, null);
  const cheap = async () => { await ask('windows'); await ask('attention'); }; cheap.every = 250;
  out.cpu_pct.poll_4hz_windows_attention = await cpuWhile(CPU_S, cheap);
  const deep = async () => { await ask('windows'); await ask('attention'); await ask('observe', { frame: false, elements: true, keep_stop: true }); }; deep.every = 200;
  out.cpu_pct.poll_5hz_windows_attention_observe = await cpuWhile(CPU_S, deep);
  // E4: the helper's every-desktop list against CoreGraphics' own (layer 0, at least 50 × 50 points), by window id.
  const w = await ask('windows');
  const theirs = new Set((w.result?.everywhere ?? []).map((x) => x.id));
  const cg = JSON.parse(execFileSync('swift', [join(here, 'cg-windows.swift')], { encoding: 'utf8' }));
  const hit = cg.filter((x) => theirs.has(x.id));
  out.inventory = { cg_windows: cg.length, helper_windows: theirs.size, matched: hit.length, recall: cg.length ? Math.round((hit.length / cg.length) * 1000) / 1000 : null,
    desktops: (w.result?.desktops?.list ?? []).length, on_screen_cg: cg.filter((x) => x.on_screen).length, on_screen_matched: hit.filter((x) => x.on_screen).length };
} catch (err) {
  out.error = String(err?.message || err);
} finally {
  helper.stdin.end();
}
const text = `${JSON.stringify(out, null, 2)}\n`;
if (args.out) writeFileSync(args.out, text); else process.stdout.write(text);
