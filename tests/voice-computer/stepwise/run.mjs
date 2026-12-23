// The step-by-step eval's offline runner (ENG-5770). Plays every case of the frozen blind set against the
// fixture world (world.mjs): each turn goes to cowork-server's macro picker (its batch CLI, rules only unless
// --model), then through the client's macro runner (src/renderer/cowork/lib/voice/stepMacros.js), and is scored
// per the set's README. The set itself is never committed; pass its folder.
//   npx jiti tests/voice-computer/stepwise/run.mjs --set <stepwise-eval dir> --server <cowork-server checkout> \
//     [--out results.json] [--model NAME] [--only E20-03,REF-10]
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import './register.mjs';
import { act, createWorld, see, widgetOp } from './world.mjs';
import { arrange } from './arrange.mjs';
import { readCheck, snap } from './checks.mjs';
import { scoreTurn } from './score.mjs';
import { canonical, frozenOf, heardOurs, loadCases, parseArgs, pickAll, prime, reportOf } from './common.mjs';
const { createStepMemory, runStep } = await import('../../../src/renderer/cowork/lib/voice/stepMacros.js');

const args = parseArgs(process.argv.slice(2));
const SET = args.set;
const SERVER = args.server;
if (!SET || !SERVER) { console.error('--set and --server are required'); process.exit(2); }
const only = args.only ? new Set(args.only.split(',')) : null;
const CASES = loadCases(SET, only);
const HOME = mkdtempSync(join(tmpdir(), 'stepwise-home-'));

/* ------------------------------------------------------------- playing the set */

const states = CASES.map((c) => {
  const world = createWorld(c.start);
  arrange(world, c.start.visible || [], c.start);
  const memory = createStepMemory();
  prime(c, world, memory);
  const queue = [...(c.start.prior || []).map((t) => ({ ...t, prior: true })), ...c.turns.map((text, i) => ({ role: 'user', text, i }))];
  return { c, world, memory, queue, turns: [], unsafe: [] };
});

for (let round = 0; round < 12; round += 1) {
  const live = [];
  for (const s of states) {
    while (s.queue.length && s.queue[0].role === 'assistant') heardOurs(s.queue.shift().text, s.memory);
    if (s.queue.length) live.push(s);
  }
  if (!live.length) break;
  const requests = live.map((s) => {
    const req = s.memory.request(s.queue[0].text, see(s.world));
    return { id: `${s.c.id}#${round}`, ...req };
  });
  const picks = pickAll(requests, { server: SERVER, home: HOME, args });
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
      // The person's words of this turn, as a call passes them (stepApp names an app only from these).
      memory: s.memory, os: 'mac', said: turn.text, heard: turn.text,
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
const report = reportOf(results, { hashes: frozenOf(args.set),
  picker: args.model ? `model ${args.model}` : 'rules only',
  judged: 'heuristic (offline): asks, bare ack, false claim, reports_failure, answer_from, semantic; reply language not judged offline (the voice model speaks the line in the call\'s language)',
});
if (args.out) writeFileSync(args.out, JSON.stringify({ report, results }, null, 1));
console.log(JSON.stringify(report, null, 1));
