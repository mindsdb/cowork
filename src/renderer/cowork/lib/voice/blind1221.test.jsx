// Blind rows B1-B6 (ENG-5836, the owner's smoke-test fixes): written by an agent that saw only the
// ticket and the action catalog, never the code, then frozen (tests/voice-computer/blind/b1221,
// SHA256SUMS). As a suite every row must pass. With BLIND_OUT set it scores a build instead (another
// build's checkout, BLIND_ROWS pointing at the frozen rows): each row's pass or fail goes to that
// file and nothing fails.
import { writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

vi.mock('../../api', () => ({ startVoiceSession: vi.fn(), voiceSessionHeaders: vi.fn(async () => ({ 'X-Hub': 'Bearer t' })) }));
vi.mock('../../../platform/host', () => ({ host: { keepScreenAwake: vi.fn(() => () => {}) } }));

import { startVoiceSession } from '../../api';
import { useVoiceCall } from './useVoiceCall';
import * as planLoop from './planLoop';
import { runOperator } from './operator';
import * as widgets from './widgetCards';
import { mainKind } from '../../../../main/voice-main-kinds';

const ROWS_DIR = process.env.BLIND_ROWS || join(__dirname, '../../../../../tests/voice-computer/blind/b1221');
const OUT = process.env.BLIND_OUT;
const BUILD = process.env.BLIND_BUILD || 'unknown';
const rows = ROWS_DIR ? readdirSync(ROWS_DIR).filter((f) => f.endsWith('.jsonl')).sort()
  .flatMap((f) => readFileSync(join(ROWS_DIR, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))) : [];
const results = [];
afterAll(() => { if (OUT) writeFileSync(OUT, JSON.stringify({ build: BUILD, results }, null, 1)); });

const re = (s) => { const m = /^\(\?i\)(.*)$/s.exec(s); return m ? new RegExp(m[1], 'i') : new RegExp(s); };
const fails = [];
const check = (cond, why) => { if (!cond) fails.push(why); };

// ── B1, B3: the plan loop ───────────────────────────────────────────────
async function runPlanRow(row) {
  let calls = 0;
  let ran = 0;
  const pick = (list, i) => {
    if (!Array.isArray(list)) return list === 'repeat-last' ? null : list;
    let v = list[i];
    if (v === undefined || v === 'repeat-last') { let j = Math.min(i, list.length - 1); while (j >= 0 && list[j] === 'repeat-last') j -= 1; v = list[j]; }
    return v;
  };
  const plan = async () => { const r = pick(row.planner, calls); calls += 1; return r ?? { actions: [] }; };
  const nav = async (op) => {
    if (op === 'store_recent') return { events: [] };
    if (op === 'plan_given') return { given: { stage: { app: 'App', elements: [] }, windows: [] } };
    if (op === 'run_actions') { const r = pick(row.results, ran); ran += 1; return { results: r ?? [] }; }
    return { ok: true };
  };
  const out = await planLoop.runPlan({ goal: row.goal, app: 'App', nav, plan });
  const outcome = out?.done === true ? 'done' : out?.fallback && out?.escalated ? 'ladder' : out?.fallback ? 'v1' : out?.ask ? 'ask' : out?.cannot ? 'cannot' : out?.stopped ? 'stopped' : 'failed';
  const line = out?.fallback ? '' : planLoop.planLine(out, row.goal);
  const e = row.expect;
  check(outcome === e.outcome, `outcome ${outcome} != ${e.outcome}`);
  if (e.max_rounds !== undefined) check(calls <= e.max_rounds, `rounds ${calls} > ${e.max_rounds}`);
  if (e.ran !== undefined) check(out?.ran === e.ran || (out?.ran === undefined && line.includes(`${e.ran} step`)), `ran ${out?.ran} != ${e.ran}`);
  for (const s of e.line_includes || []) check(line.includes(s), `line lacks "${s}"`);
  for (const s of e.line_excludes_regex || []) check(!re(s).test(line), `line matches /${s}/`);
}

// ── B2: reads ───────────────────────────────────────────────────────────
async function runReadRow(row) {
  const observe = async () => ({ observation: { elements: { app: row.action?.target?.app || 'App', items: row.screen?.items || [], text: { lines: row.screen?.lines || [] } } } });
  const nav = { observe };
  const run = mainKind(nav, row.action);
  // The executor's own answer for a kind main doesn't run.
  const a = run ? await run : { ok: false, error: `I can't do ${row.action.kind} yet.` };
  const e = row.expect;
  check(Boolean(a.ok) === e.ok, `ok ${a.ok} != ${e.ok}`);
  const read = typeof a.read === 'string' ? a.read : '';
  for (const s of e.read_includes || []) check(read.includes(s), `read lacks "${s}"`);
  for (const s of e.read_excludes || []) check(!read.includes(s), `read has "${s}"`);
  if (e.error_regex) check(re(e.error_regex).test(String(a.error || '')), `error "${a.error}" !~ /${e.error_regex}/`);
}

// ── B4: stops, and an empty operator turn ───────────────────────────────
const WHY = { spoken: 'heard', control: 'control', takeover: 'control', other: 'other' };
async function runStopRow(row) {
  const line = planLoop.planLine({ stopped: true, why: WHY[row.source] }, 'the goal');
  for (const s of row.expect.line_excludes_regex || []) check(!re(s).test(line), `line matches /${s}/: ${line}`);
  for (const s of row.expect.line_includes_regex || []) check(re(s).test(line), `line !~ /${s}/: ${line}`);
}
async function runOperatorRow(row) {
  const operate = vi.fn()
    .mockResolvedValueOnce({ content: '', route: 'llm', tool_calls: [{ id: 'c1', name: 'operate_computer', arguments: { goal: 'x' } }] })
    .mockResolvedValueOnce({ content: '', route: 'llm', tool_calls: [] });
  const spoken = await runOperator({ request: 'x', history: [], snapshot: () => '', actions: { operate_computer: async () => row.tool_result }, operate });
  if (row.expect.spoken_equals_tool_result) check(String(spoken).trim() === String(row.tool_result).trim(), `spoken "${spoken}"`);
}

// ── B5: stale answers, through the real call hook ───────────────────────
class FakeChannel {
  constructor() { this.readyState = 'open'; this.sent = []; this.listeners = {}; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 'closed'; }
  emit(event) { (this.listeners.message || []).forEach((fn) => fn({ data: JSON.stringify(event) })); }
}
let peer;
class FakePeer {
  constructor() { peer = this; this.iceGatheringState = 'complete'; }
  addEventListener() {} removeEventListener() {} addTrack() {}
  addTransceiver() { return { sender: { replaceTrack: async () => {} } }; }
  createDataChannel() { this.channel = new FakeChannel(); return this.channel; }
  async createOffer() { return { type: 'offer', sdp: 'o' }; }
  async setLocalDescription(d) { this.localDescription = d; } async setRemoteDescription(d) { this.remote = d; } close() {}
}
async function runStaleRow(row) {
  const resolvers = new Map();
  const order = row.events.filter((e) => e.e === 'ask').map((e) => e.id);
  let asked = 0;
  const onAsk = vi.fn(() => new Promise((r) => { const id = order[asked]; asked += 1; resolvers.set(id, r); }));
  const hook = renderHook(() => useVoiceCall({ onAsk, context: () => '' }));
  await act(() => hook.result.current.start());
  act(() => peer.channel.emit({ type: 'session.started' }));
  const ready = new Map();
  const timeline = [];
  for (const ev of row.events) {
    if (ev.e === 'person_speaking') for (let t = ev.t; t < ev.until; t += 300) timeline.push({ t, e: 'speak' });
    else timeline.push(ev);
  }
  timeline.sort((a, b) => a.t - b.t);
  let now = 0;
  for (const ev of timeline) {
    if (ev.t > now) { await act(async () => { await vi.advanceTimersByTimeAsync(ev.t - now); }); now = ev.t; }
    if (ev.e === 'ask') act(() => { peer.channel.emit({ type: 'session.input_transcript.delta', delta: `${ev.text} ` }); peer.channel.emit({ type: 'session.delegation.created', delegation: { id: ev.id, target: 'client' } }); });
    else if (ev.e === 'speak') act(() => peer.channel.emit({ type: 'session.input_transcript.delta', delta: 'and ' }));
    else if (ev.e === 'answer_ready') ready.set(ev.id, ev.text);
    // An answer is ready once its request reached the hook (after the transcript settles).
    for (const [id, text] of [...ready]) { const r = resolvers.get(id); if (r) { r(text); ready.delete(id); } }
  }
  await act(async () => { await vi.advanceTimersByTimeAsync(800); });
  for (const [id, text] of [...ready]) { const r = resolvers.get(id); if (r) r(text); }
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  for (const [id, want] of Object.entries(row.expect.spoken)) {
    const sent = peer.channel.sent.filter((e) => e.delegation_id === id && e.type === 'session.commentary.append').at(-1);
    const spoke = Boolean(sent && sent.content !== 'Say nothing.');
    check(spoke === want, `${id} spoken ${spoke} != ${want}`);
  }
  hook.unmount();
}

// ── B6: widgets ─────────────────────────────────────────────────────────
async function runWidgetRow(row) {
  const shown = [];
  const work = { taskId: row.task_listed?.id || row.task_fresh?.id || 't1', request: 'build it' };
  if (widgets.floatWorkWidget) {
    await widgets.floatWorkWidget(work, { listed: row.task_listed, read: async () => row.task_fresh, show: (c) => shown.push(c) });
  } else {
    // This build: the listed task only, as its App did.
    const card = widgets.widgetCardFor(row.task_listed, work);
    if (card) shown.push(card);
  }
  check(shown.length > 0 === row.expect.floats, `floats ${shown.length > 0} != ${row.expect.floats}`);
  if (row.expect.path && shown[0]) check(shown[0].artifact?.path === row.expect.path, `path ${shown[0].artifact?.path}`);
}

const RUN = { plan: runPlanRow, read: runReadRow, stop: runStopRow, 'operator-empty': runOperatorRow, stale: runStaleRow, widget: runWidgetRow };
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  globalThis.RTCPeerConnection = FakePeer;
  globalThis.MediaStream = class {};
  Object.defineProperty(globalThis.navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn(async () => ({ getAudioTracks: () => [{ enabled: true, stop() {} }], getTracks: () => [{ enabled: true, stop() {} }] })) } });
  vi.spyOn(globalThis.HTMLMediaElement.prototype, 'play').mockResolvedValue();
  startVoiceSession.mockReset();
  startVoiceSession.mockResolvedValue({ session: { id: 'live_1' }, transport: { type: 'webrtc', sdp: 'a' } });
});
describe(`blind rows on ${BUILD}`, () => {
  for (const row of rows) {
    it(row.id, async () => {
      fails.length = 0;
      try { await RUN[row.kind](row); } catch (err) { fails.push(`threw: ${err?.message || err}`); }
      results.push({ id: row.id, behaviour: row.behaviour, pass: fails.length === 0, why: [...fails] });
      if (!OUT && fails.length) throw new Error(fails.join('; '));
    }, 30_000);
  }
});
