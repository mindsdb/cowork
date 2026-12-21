/*
 * C6–C9, the heads-up line for slow requests (ENG-5836, the owner's ask), offline on the recorded timings:
 * every utterance of the X1 and X2/X4 server recordings, its route answer's time (and slow cue, when the
 * answer says `slow`), then its resolve or plan answer's time, plus a fixed time for the step itself.
 * The goals are also replayed as the turn job would time them (the slow cue, then the planning model's p50).
 *   C6: no heads-up on a fast turn (< 1.2 s).
 *   C7: exactly one on a slow turn, before its result (when the result comes after the line's 700 ms wait).
 *   C8: never after the result, a stop or a change.
 *   C9: no near-repeats over a 30-minute session.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- the renderer's heads-up is plain JS
import { HEADS_UP_WAIT_MS, LOCAL_SLOW_MS, NO_REPEAT_MS, createHeadsUp, workKind } from '../../../src/renderer/cowork/lib/voice/headsUp.js';

const STEP_MS = 250;
type Row = { case_id: string; event_index: number; job: string; response: { ms?: number; route?: string } };
const rows: Row[] = ['x1-replay.jsonl', 'x2x4-replay.jsonl'].flatMap((f) => readFileSync(join(__dirname, '../recorded', f), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)));
type Turn = { key: string; routeMs: number; slowCue: boolean; resultMs: number };
const turns: Turn[] = [...new Set(rows.map((r) => `${r.case_id}#${r.event_index}`))].map((key) => {
  const mine = rows.filter((r) => `${r.case_id}#${r.event_index}` === key);
  const route = mine.find((r) => r.job === 'route')?.response ?? {};
  const work = mine.filter((r) => r.job !== 'route').reduce((sum, r) => sum + (r.response.ms ?? 0), 0);
  const routeMs = route.ms ?? 0;
  return { key, routeMs, slowCue: (route as { slow?: boolean }).slow === true, resultMs: routeMs + work + STEP_MS };
});

// The recordings come from the serial route path, which never says `slow`. The turn job does: each recorded
// goal again, with the turn's slow cue at its route time and the planning model's measured p50 (2656 ms) after.
const PLANNING_P50_MS = 2656;
turns.push(...turns.filter((t) => rows.some((r) => `${r.case_id}#${r.event_index}` === t.key && r.job === 'route' && r.response.route === 'goal'))
  .map((t) => ({ key: `${t.key} (turn, planning model)`, routeMs: t.routeMs, slowCue: true, resultMs: t.routeMs + PLANNING_P50_MS + STEP_MS })));

/** A clock and timers that move only when told. */
function fakeTime(start = 0) {
  let t = start;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t,
    setTimer: (fn: () => void, ms: number) => { seq += 1; timers.set(seq, { at: t + ms, fn }); return seq; },
    clearTimer: (h: number) => { timers.delete(h); },
    to(at: number) {
      for (;;) {
        const next = [...timers.entries()].filter(([, v]) => v.at <= at).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]);
        t = next[1].at;
        next[1].fn();
      }
      t = at;
    },
  };
}

type Item = { said: string; stale: () => boolean };
/** One turn on the heads-up: what was said, and when (an item the arbiter finds stale is never said). */
function playTurn(clock: ReturnType<typeof fakeTime>, heads: ReturnType<typeof createHeadsUp>, out: { line: string; at: number; id: string }[], id: string, turn: Turn, { stopAt = null as number | null } = {}) {
  const start = clock.now();
  heads.begin(id, { epoch: 1, goal: turn.key });
  if (turn.slowCue) { clock.to(start + turn.routeMs); heads.slow(id, { kind: 'plan' }); }
  if (stopAt !== null && stopAt < turn.resultMs) { clock.to(start + stopAt); heads.epoch(id, 2); }
  clock.to(start + turn.resultMs);
  heads.fed(id);
  heads.end(id);
  return out.filter((o) => o.id === id);
}

function rig(start = 0) {
  const clock = fakeTime(start);
  const out: { line: string; at: number; id: string }[] = [];
  let current = '';
  const heads = createHeadsUp({ now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, say: (item: Item) => { if (!item.stale()) out.push({ line: item.said, at: clock.now(), id: current }); } });
  return { clock, out, heads, play: (id: string, turn: Turn, opts?: { stopAt?: number | null }) => { current = id; return playTurn(clock, heads, out, id, turn, opts); } };
}

const fires = (turn: Turn) => Math.min(LOCAL_SLOW_MS + HEADS_UP_WAIT_MS, turn.slowCue ? Math.max(turn.routeMs + HEADS_UP_WAIT_MS, LOCAL_SLOW_MS) : Infinity);

describe('C: the heads-up line for slow requests, on the recorded timings', () => {
  it('draft.8: the compose kind (the person\'s model writing the words to type) has its own lines', () => {
    expect(workKind({ kind: 'compose' }, 'type a reply')).toBe('compose');
  });
  it('has fast and slow turns to score', () => {
    expect(turns.filter((t) => t.resultMs < LOCAL_SLOW_MS).length).toBeGreaterThan(20);
    expect(turns.filter((t) => fires(t) < t.resultMs).length).toBeGreaterThanOrEqual(3);
  });
  it('C6: no heads-up on a fast turn (< 1.2 s)', () => {
    const r = rig();
    for (const [i, t] of turns.filter((x) => x.resultMs < LOCAL_SLOW_MS).entries()) {
      r.clock.to(r.clock.now() + 30_000);
      expect({ turn: t.key, said: r.play(`f${i}`, t).length }).toEqual({ turn: t.key, said: 0 });
    }
  });
  it('C7: exactly one on a slow turn, before its result; none when the result beats the wait', () => {
    const r = rig();
    for (const [i, t] of turns.entries()) {
      r.clock.to(r.clock.now() + 30_000);
      const start = r.clock.now();
      const said = r.play(`s${i}`, t);
      if (fires(t) < t.resultMs) {
        expect({ turn: t.key, n: said.length }).toEqual({ turn: t.key, n: 1 });
        expect(said[0].at - start).toBeLessThan(t.resultMs);
        expect(said[0].line.split(/\s+/).length).toBeLessThanOrEqual(5);
      } else {
        expect({ turn: t.key, n: said.length }).toEqual({ turn: t.key, n: 0 });
      }
    }
  });
  it('C8: never after the result, a stop or a change', () => {
    const slow = turns.filter((t) => fires(t) < t.resultMs);
    const r = rig();
    for (const [i, t] of slow.entries()) {
      r.clock.to(r.clock.now() + 30_000);
      // A stop just before the line would go: nothing.
      expect(r.play(`x${i}`, t, { stopAt: fires(t) - 50 })).toEqual([]);
    }
    // A line queued, then the result: the arbiter finds it stale and never says it.
    const clock = fakeTime();
    const items: Item[] = [];
    const heads = createHeadsUp({ now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, say: (item: Item) => items.push(item) });
    heads.begin('g', { epoch: 1 });
    clock.to(LOCAL_SLOW_MS + HEADS_UP_WAIT_MS);
    expect(items).toHaveLength(1);
    heads.fed('g');
    expect(items[0].stale()).toBe(true);
    // Past its TTL, also stale; a second line only from the store's status, past 8 s.
    heads.begin('h', { epoch: 1 });
    clock.to(clock.now() + LOCAL_SLOW_MS + HEADS_UP_WAIT_MS);
    expect(items).toHaveLength(2);
    clock.to(clock.now() + 2_500);
    expect(items[1].stale()).toBe(true);
    expect(heads.still('h', 'Still on the second email.')).toBe(false);
    clock.to(clock.now() + 6_000);
    expect(heads.still('h', 'Still on the second email.')).toBe(true);
    expect(heads.still('h', 'Still on the third email.')).toBe(false);
  });
  it('C9: no near-repeats over a 30-minute session', () => {
    const r = rig();
    let i = 0;
    while (r.clock.now() < 30 * 60_000) {
      const t = turns[i % turns.length];
      r.play(`n${i}`, t);
      r.clock.to(r.clock.now() + 4_000);
      i += 1;
    }
    expect(r.out.length).toBeGreaterThan(10);
    for (const [j, o] of r.out.entries()) {
      const before = r.out.slice(0, j).filter((p) => p.line === o.line).at(-1);
      if (before) expect(o.at - before.at).toBeGreaterThanOrEqual(NO_REPEAT_MS);
    }
  });
});
