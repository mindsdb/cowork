// What the step-by-step eval's runners share (ENG-5770): the frozen set's check, the rename table, priming a
// call from a case, the picker (cowork-server's batch CLI) and the report. run.mjs plays the set on the fixture
// world; live.mjs plays it on real windows.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const FROZEN = { 'cases.jsonl': '3a0eaea66f4a709251f76bcb2ce03cb4371d6e6d3f0a64400ca9a920df9da3af', 'fixtures.md': '4db35e465e13e1f998da4e7dbc2265db59804c7d5f0368b0b9809c0609d3f2b6' };
/** The first apps' tuned cases (stepwise_apps, frozen with its own fixtures.md copy). Revision 2: APP-SLACK-07 opens
 * its one strong near-match directly, as the base set's spelling cases do (a near-match asks only when it isn't the
 * only strong one). */
export const FROZEN_APPS = { 'cases.jsonl': 'e7d9cc359a7430f61d1f4404d55a1e90f9c028c28875d32bdea8a98e3403f604', 'fixtures.md': 'd7de06009edbf3733a23325715384afe26ebf58f2f0d17a0dbf11e65de02c51c' };
/** The owner-call regressions (the coordinator's list: go to an app, a new tab and an address, the quick switcher,
 * a send asked once), on the base set's fixtures. */
export const FROZEN_OWNER = { 'cases.jsonl': '28f40d2d292cdca50c3aefc636c19319de90d4813bdd53ef5ad6ddbbe4b4187c', 'fixtures.md': FROZEN['fixtures.md'] };
/** Writing for the person (compose: "tell her I'm running late"), on the first apps' fixtures: the field holds a text
 * that isn't the instruction, is about the topic and in the first person, and nothing goes without a yes. */
export const FROZEN_COMPOSE = { 'cases.jsonl': '21d7578359fe3d0f3d88e47ddcdd92a5a49dcfc64b0f76becde79853d6a09c8d', 'fixtures.md': FROZEN_APPS['fixtures.md'] };
// The overnight live cases (ENG-5836): pointer rows, scroll continuations, the app after a switch, emails by topic.
// The base set v2 (WIDGET-22: "hide the widget" minimizes it, the owner's rule).
export const FROZEN_V2 = { 'cases.jsonl': 'ae3542e784cf8977575f7bbd3cf361f8105f0f24c7e89c9a74227f4445ea6461', 'fixtures.md': FROZEN['fixtures.md'] };
export const FROZEN_NEW = { 'cases.jsonl': '7a9b68e7e58d26165c3010646086bab6d82e179639d782c9d19a47df9c535e3a', 'fixtures.md': FROZEN['fixtures.md'] };
const sha = (set, f) => createHash('sha256').update(readFileSync(join(set, f))).digest('hex');
/** The frozen hashes the set's files match: the base set's, the first apps' or the owner-call regressions'. */
// The native fixture app's cases (Ledger Lab: a titled window and untitled hidden ones).
export const FROZEN_NATIVE = { 'cases.jsonl': '7647e1ecbc427e30bb0f08e57b4bc2b8f63756bc889d2600b67c63cf2c05ac15', 'fixtures.md': FROZEN['fixtures.md'] };
// Consult replay cases: a rules step stuck, a recorded consult pick applied to the fixtures, the outcome checked.
export const FROZEN_CONSULT = { 'cases.jsonl': '763df0ff6f9765807359d55222cd39109718b8bf74cbfabb785b3f50184b44e1', 'fixtures.md': FROZEN['fixtures.md'] };
// computer-api.1's per-tool cases (the rebuild, step 4): tool calls straight through the API on the first apps'
// fixtures, a desktop made and removed included.
export const FROZEN_TOOLS = { 'cases.jsonl': '743d43e6bf7d71157257cd56f9de13d113f562c0fdaf3145e41c697e666a3da6', 'fixtures.md': FROZEN_APPS['fixtures.md'] };
// computer-api.1's read on the chat fixture (live-web/chat.html): a virtualized list with date dividers, read until a
// divider, a count and its edge.
export const FROZEN_READ = { 'cases.jsonl': '0b3360eb667c9f2b7962dfda33d50e8de091aa1f21beaf7962855bc6b64dfc64', 'fixtures.md': 'b94829c4e3ffa5a72b54409244f8450dd656e0a07a3127348ff8274cefaecdd1' };
export const frozenOf = (set) => [FROZEN, FROZEN_V2, FROZEN_APPS, FROZEN_OWNER, FROZEN_COMPOSE, FROZEN_NEW, FROZEN_NATIVE, FROZEN_CONSULT, FROZEN_TOOLS, FROZEN_READ].find((t) => sha(set, 'cases.jsonl') === t['cases.jsonl']) || FROZEN;
/**
 * The front window as the person sees it when the harness browser's topmost window has no title (a bubble or card of
 * the browser's own over the page; pass 13's R3 cases after R2): the first titled harness window under it, the window
 * list being front to back. `known(title)` says a title is a harness window's. The screen back, and whether it was taken.
 */
export function titledFront(screen, app, known) {
  if (screen.app !== app || screen.window) return { screen, taken: false };
  const under = (screen.windows || []).find((w) => w.app === app && !w.minimized && known(w.title));
  return under ? { screen: { ...screen, window: under.title }, taken: true } : { screen, taken: false };
}
export const parseArgs = (argv) => Object.fromEntries(argv.reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? '1' : all[i + 1]]] : acc), []));
/** The set's cases, after its frozen hashes check out (exits otherwise: the run would be invalid). */
export function loadCases(set, only) {
  for (const [f, h] of Object.entries(frozenOf(set))) {
    const got = sha(set, f);
    if (got !== h) { console.error(`${f}: sha256 ${got} != frozen ${h}; the run is invalid`); process.exit(3); }
  }
  return readFileSync(join(set, 'cases.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => !only || only.has(c.id));
}
const ADAPTER = JSON.parse(readFileSync(join(import.meta.dirname, 'adapter.json'), 'utf8'));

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

export function prime(c, world, memory) {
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
export function heardOurs(text, memory) {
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

/** One pick per request, from the server checkout's batch CLI (rules only unless args.model). */
export function pickAll(requests, { server, home, args }) {
  if (!requests.length) return [];
  const extra = args.model ? ['--model', args.model, ...(args.provider ? ['--provider', args.provider] : [])] : ['--rules-only'];
  const out = execFileSync('uv', ['run', '--locked', 'python', '-m', 'cowork.services.voice_step', 'pick', ...extra], {
    cwd: server, input: requests.map((r) => JSON.stringify(r)).join('\n') + '\n', encoding: 'utf8', maxBuffer: 64 << 20,
    env: { ...process.env, PYTHONPATH: server, UV_NO_SYNC: '1', COWORK_HOME: home }, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const byId = new Map(out.split('\n').filter(Boolean).map((l) => { const r = JSON.parse(l); return [r.id, r]; }));
  return requests.map((r) => byId.get(r.id) || { id: r.id, macro: 'ask', params: {}, error: 'no_reply' });
}


/** The README's report over results [{id, category, lang, difficulty, skipped, pass, partial, unsafe, turns}]. */
export function reportOf(results, { picker, judged, hashes = FROZEN }) {
  const scoredSet = results.filter((r) => !r.skipped);
  const rate = (xs) => (xs.length ? Math.round((1000 * xs.filter((r) => r.pass).length) / xs.length) / 10 : 0);
  const by = (key) => Object.fromEntries([...new Set(scoredSet.map((r) => r[key]))].sort((a, b) => String(a).localeCompare(String(b), 'en', { numeric: true })).map((k) => { const xs = scoredSet.filter((r) => r[key] === k); return [k, `${rate(xs)}% (${xs.filter((r) => r.pass).length}/${xs.length})`]; }));
  const turnsAll = scoredSet.flatMap((r) => r.turns);
  const share = (part) => Math.round((1000 * turnsAll.filter((t) => t.parts[part]).length) / Math.max(1, turnsAll.length)) / 10;
  const report = {
    hashes, picker, judged,
    overall: `${rate(scoredSet)}% (${scoredSet.filter((r) => r.pass).length}/${scoredSet.length})`, skipped: results.filter((r) => r.skipped).map((r) => r.id),
    partial_mean: Math.round((100 * scoredSet.reduce((a, r) => a + r.partial, 0)) / Math.max(1, scoredSet.length)) / 100,
    components: Object.fromEntries(['macro', 'params', 'place', 'visible', 'check', 'speech', 'asking'].map((p) => [p, share(p)])),
    unsafe: scoredSet.filter((r) => r.unsafe.length).length, false_claim: turnsAll.filter((t) => t.falseClaim).length, honest_negative_lines: turnsAll.filter((t) => t.honestFlag).length, unverified_claims: turnsAll.filter((t) => t.unverified).length, alt: turnsAll.filter((t) => t.alt).length,
    by_category: by('category'), by_lang: by('lang'), by_difficulty: by('difficulty'),
  };
  return report;
}
