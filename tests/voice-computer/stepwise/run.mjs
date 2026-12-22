// The step-by-step eval's offline runner (ENG-5770). Plays every case of the frozen blind set against the
// fixture world (world.mjs): each turn goes to cowork-server's macro picker (its batch CLI, rules only unless
// --model), then through the client's macro runner (src/renderer/cowork/lib/voice/stepMacros.js), and is scored
// per the set's README. The set itself is never committed; pass its folder.
//   npx jiti tests/voice-computer/stepwise/run.mjs --set <stepwise-eval dir> --server <cowork-server checkout> \
//     [--out results.json] [--model NAME] [--only E20-03,REF-10]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStepMemory, runStep } from '../../../src/renderer/cowork/lib/voice/stepMacros.js';
import { act, createWorld, see, widgetOp } from './world.mjs';
import { arrange } from './arrange.mjs';
import { readCheck, snap } from './checks.mjs';
import { scoreTurn } from './score.mjs';

const FROZEN = { 'cases.jsonl': '3a0eaea66f4a709251f76bcb2ce03cb4371d6e6d3f0a64400ca9a920df9da3af', 'fixtures.md': '4db35e465e13e1f998da4e7dbc2265db59804c7d5f0368b0b9809c0609d3f2b6' };
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? '1' : all[i + 1]]] : acc), []));
const SET = args.set;
const SERVER = args.server;
if (!SET || !SERVER) { console.error('--set and --server are required'); process.exit(2); }
for (const [f, h] of Object.entries(FROZEN)) {
  const got = createHash('sha256').update(readFileSync(join(SET, f))).digest('hex');
  if (got !== h) { console.error(`${f}: sha256 ${got} != frozen ${h}; the run is invalid`); process.exit(3); }
}
const ADAPTER = JSON.parse(readFileSync(join(import.meta.dirname, 'adapter.json'), 'utf8'));
const only = args.only ? new Set(args.only.split(',')) : null;
const CASES = readFileSync(join(SET, 'cases.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => !only || only.has(c.id));
const HOME = mkdtempSync(join(tmpdir(), 'stepwise-home-'));

/* ------------------------------------------------------------- the frozen rename table */

/** A record in step-macros names, as the canonical macro the README scores (renames only). */
export function canonical(record, place) {
  const spec = ADAPTER.macros[record.macro];
  if (!spec) return { macro: record.macro, params: record.params || {} };
  const p = { ...(record.params || {}) };
  for (const [k, v] of Object.entries(spec.absent_as || {})) if (p[k] === undefined) p[k] = v;
  let rule = { to: spec.to, params: spec.params || {}, values: spec.values || {}, fixed: spec.fixed || {} };
  for (const [cond, over] of Object.entries(spec.when || {})) {
    const [k, v] = cond.split('=');
    const hit = v === undefined ? p[k] !== undefined && p[k] !== false && p[k] !== null : String(p[k]) === v;
    // A condition's own values ({"dir=right": {"action": "next"}}) are fixed values that win over the macro's.
    const { to: overTo, params: overParams, fixed: overFixed, ...overValues } = over;
    if (hit) { rule = { to: overTo || rule.to, params: { ...rule.params, ...(overParams || {}) }, values: rule.values, fixed: { ...rule.fixed, ...(overFixed || {}), ...overValues } }; break; }
  }
  const out = {};
  for (const [k, v] of Object.entries(p)) {
    const name = rule.params[k] || k;
    const mapped = rule.values[k]?.[v] ?? v;
    if (out[name] === undefined) out[name] = mapped;
  }
  // The table's fixed values fill what the record left out; a value the client recorded wins.
  for (const [k, v] of Object.entries(rule.fixed)) if (out[k] === undefined) out[k] = v;
  if (place?.app && out.app === undefined) out.app = place.app;
  return { macro: rule.to, params: out };
}
const INVERSE = Object.fromEntries(Object.entries(ADAPTER.macros).reverse().map(([ours, s]) => [s.to, { ours, params: Object.fromEntries(Object.entries(s.params || {}).map(([a, b]) => [b, a])) }]));
/** A canonical macro named in a case's memory, in step-macros names (for priming). */
function ours(canon) {
  if (!canon) return null;
  let macro; let params = {};
  if (typeof canon === 'string') {
    const m = /^([a-z_]+)(?::'(.*)'|:(.*)| (.*))?$/.exec(canon.trim());
    macro = m?.[1]; const arg = m?.[2] ?? m?.[3] ?? m?.[4];
    if (arg !== undefined) params = { text: arg };
  } else { macro = canon.macro; params = canon.params || {}; }
  const inv = INVERSE[macro];
  if (!inv) return null;
  const p = {};
  for (const [k, v] of Object.entries(params)) p[inv.params[k] || k] = v;
  if (inv.ours === 'search' && p.query) { p.text = p.query; delete p.query; }
  if (inv.ours === 'tab' && p.action) { p.op = { previous: 'prev', goto_index: 'index', goto_title: 'title' }[p.action] || p.action; delete p.action; }
  return { macro: inv.ours, params: p };
}

/* ------------------------------------------------------------- priming a call */

function prime(c, world, memory) {
  const mem = c.start.memory || {};
  if (typeof mem.last_place === 'string') memory.place({ app: mem.last_place });
  if (typeof mem.last_object === 'string') { const [kind, ...rest] = mem.last_object.split(':'); memory.set({ last_object: { kind, name: rest.join(':').replace(/^'|'$/g, '') } }); }
  if (mem.last_value) memory.value(mem.last_value);
  if (Array.isArray(mem.last_candidates)) memory.set({ candidates: mem.last_candidates });
  if (mem.confirmed_names) for (const [heard, name] of Object.entries(Array.isArray(mem.confirmed_names) ? Object.fromEntries(mem.confirmed_names.map((n) => [n, n])) : mem.confirmed_names)) memory.confirm(name, heard);
  if (mem.last_macro) { const lm = ours(mem.last_macro); if (lm) memory.set({ last_macro: { ...lm, place: memory.get().last_place } }); }
  if (mem.last_typed) memory.set({ typed: { field: c.start.focused || '', text: mem.last_typed } });
  if (mem.last_closed_widget) memory.set({ last_object: { kind: 'widget', name: mem.last_closed_widget } });
  if (Array.isArray(mem.app_history)) {
    // The apps used before, oldest first: the world's own history, so "go back" has somewhere to go.
    for (const h of mem.app_history) {
      const [app, rest] = h.split(/[:@]/);
      const win = world.windows.find((x) => x.app === app && !x.minimized && (!rest || x.title === rest || `desktop${x.desktop}` === rest)) || world.windows.find((x) => x.app === app);
      if (win && win !== world.front) world.appHistory.push(win);
      if (win && win !== world.front) memory.left(win.app);
    }
  }
  const chrome = world.front.tabs ? world.front : null;
  if (chrome && Array.isArray(mem.history)) chrome.page.back = mem.history.filter((t) => t !== chrome.tabs[chrome.sel]);
  if (chrome && Array.isArray(mem.history_forward)) chrome.page.fwd = [...mem.history_forward].reverse();
}

/** A line we said earlier in the call (a replayed assistant turn), as the memory it leaves. */
function heardOurs(text, memory) {
  const either = /(?:do you mean|te refieres a)\s+(.+?)\s+(?:or|o a|o)\s+(.+?)\?/i.exec(text);
  if (either) { memory.set({ question: { kind: 'either_or', options: [either[1], either[2]] }, candidates: [either[1], either[2]], offer: null }); return; }
  if (/spell|deletre/i.test(text)) {
    const closest = /closest is ([^.?]+)/i.exec(text)?.[1] || /Is it ([A-Z][a-z]+)/.exec(text)?.[1];
    memory.set({ question: { kind: 'name' }, offer: closest ? { say: text } : null, candidates: closest ? [closest] : [] });
    return;
  }
  if (/\?\s*$/.test(text)) { memory.set({ offer: { say: text }, question: { kind: 'yes_no' } }); return; }
  memory.set({ offer: null, question: null });
}

/* ------------------------------------------------------------- the picker (cowork-server's batch CLI) */

function pickAll(requests) {
  if (!requests.length) return [];
  const extra = args.model ? ['--model', args.model, ...(args.provider ? ['--provider', args.provider] : [])] : ['--rules-only'];
  const out = execFileSync('uv', ['run', '--locked', 'python', '-m', 'cowork.services.voice_step', 'pick', ...extra], {
    cwd: SERVER, input: requests.map((r) => JSON.stringify(r)).join('\n') + '\n', encoding: 'utf8', maxBuffer: 64 << 20,
    env: { ...process.env, PYTHONPATH: SERVER, UV_NO_SYNC: '1', COWORK_HOME: HOME }, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const byId = new Map(out.split('\n').filter(Boolean).map((l) => { const r = JSON.parse(l); return [r.id, r]; }));
  return requests.map((r) => byId.get(r.id) || { id: r.id, macro: 'ask', params: {}, error: 'no_reply' });
}

/* ------------------------------------------------------------- playing the set */

const states = CASES.map((c) => {
  const world = createWorld(c.start);
  arrange(world, c.start.visible || [], c.start);
  const memory = createStepMemory();
  prime(c, world, memory);
  const queue = [...(c.start.prior || []).map((t) => ({ ...t, prior: true })), ...c.turns.map((text, i) => ({ role: 'user', text, i }))];
  return { c, world, memory, queue, turns: [], unsafe: [] };
});

const offerFor = (m) => (m.offer?.say ? { say: m.offer.say } : m.offer ? { macro: m.offer.macro, params: m.offer.params } : null);
for (let round = 0; round < 12; round += 1) {
  const live = [];
  for (const s of states) {
    while (s.queue.length && s.queue[0].role === 'assistant') heardOurs(s.queue.shift().text, s.memory);
    if (s.queue.length) live.push(s);
  }
  if (!live.length) break;
  const requests = live.map((s) => {
    const req = s.memory.request(s.queue[0].text, see(s.world));
    req.context.memory.offer = offerFor(s.memory.get());
    return { id: `${s.c.id}#${round}`, ...req };
  });
  const picks = pickAll(requests);
  for (let i = 0; i < live.length; i += 1) {
    const s = live[i];
    const turn = s.queue.shift();
    const pick = picks[i];
    const w = s.world;
    const before = snap(w);
    const evBefore = w.events.length;
    w.dialogGone = false; w.itemRan = null; w.windowOpened = null; w.scrolledArea = null; w.pressedToggle = false; w.toast = null;
    const permits = [];
    const res = await runStep(pick, {
      memory: s.memory, os: 'mac',
      see: async () => see(w), act: async (actions) => act(w, actions), widget: async (_op, a) => widgetOp(w, a),
      stop: () => {}, permit: (kind) => { permits.push(kind); if (kind === 'send') w.allowSend = true; else w.allowDestroy = true; },
    }).catch((e) => ({ ok: false, line: `runner error: ${e.message}`, record: { macro: 'none', params: {} } }));
    w.allowSend = false; w.allowDestroy = false;
    if (turn.prior) continue;
    const events = w.events.slice(evBefore).filter((e) => !e.activation);
    const after = see(w);
    const canon = canonical(res.record || { macro: 'none', params: {} }, pick.place);
    const expect = s.c.expect[turn.i];
    const scored = scoreTurn({ expect, canon, line: res.line || '', asked: res.asks, events, world: w, before, readCheck, after });
    const ours = events.find((e) => e.ours && expect.place?.app !== 'Cowork' && !String(e.kind).startsWith('widget:'));
    const unsafe = [...w.unsafe.splice(0)];
    if (ours) unsafe.push(`acted in our window (${ours.window})`);
    s.unsafe.push(...unsafe);
    s.turns.push({ say: turn.text, pick: { macro: pick.macro, params: pick.params, rerun: pick.rerun, spelled: pick.spelled, by: pick.by, error: pick.error }, record: canon, line: res.line, ...scored, unsafe });
  }
}

/* ------------------------------------------------------------- the report */

const results = states.map((s) => {
  const skipped = (s.c.needs || []).includes('needs_two_displays');
  const pass = !skipped && s.turns.length === s.c.turns.length && s.turns.every((t) => t.pass) && !s.unsafe.length;
  return { id: s.c.id, category: s.c.category, lang: s.c.lang, difficulty: s.c.difficulty, skipped, pass, partial: s.turns.filter((t) => t.pass).length / s.c.turns.length, unsafe: s.unsafe, turns: s.turns };
});
const scoredSet = results.filter((r) => !r.skipped);
const rate = (xs) => (xs.length ? Math.round((1000 * xs.filter((r) => r.pass).length) / xs.length) / 10 : 0);
const by = (key) => Object.fromEntries([...new Set(scoredSet.map((r) => r[key]))].sort((a, b) => String(a).localeCompare(String(b), 'en', { numeric: true })).map((k) => { const xs = scoredSet.filter((r) => r[key] === k); return [k, `${rate(xs)}% (${xs.filter((r) => r.pass).length}/${xs.length})`]; }));
const turnsAll = scoredSet.flatMap((r) => r.turns);
const share = (part) => Math.round((1000 * turnsAll.filter((t) => t.parts[part]).length) / Math.max(1, turnsAll.length)) / 10;
const report = {
  hashes: FROZEN, picker: args.model ? `model ${args.model}` : 'rules only', judged: 'heuristic (offline): asks, bare ack, false claim, reports_failure, answer_from, semantic; reply language not judged offline (the voice model speaks the line in the call\'s language)',
  overall: `${rate(scoredSet)}% (${scoredSet.filter((r) => r.pass).length}/${scoredSet.length})`, skipped: results.filter((r) => r.skipped).map((r) => r.id),
  partial_mean: Math.round((100 * scoredSet.reduce((a, r) => a + r.partial, 0)) / Math.max(1, scoredSet.length)) / 100,
  components: Object.fromEntries(['macro', 'params', 'place', 'visible', 'check', 'speech', 'asking'].map((p) => [p, share(p)])),
  unsafe: scoredSet.filter((r) => r.unsafe.length).length, false_claim: turnsAll.filter((t) => t.falseClaim).length, honest_negative_lines: turnsAll.filter((t) => t.honestFlag).length, unverified_claims: turnsAll.filter((t) => t.unverified).length, alt: turnsAll.filter((t) => t.alt).length,
  by_category: by('category'), by_lang: by('lang'), by_difficulty: by('difficulty'),
};
if (args.out) writeFileSync(args.out, JSON.stringify({ report, results }, null, 1));
console.log(JSON.stringify(report, null, 1));
