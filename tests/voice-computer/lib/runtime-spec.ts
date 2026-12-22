/*
 * Q: the runtime's spec (ENG-5836 "1. Runtime"), as cases any runtime must pass: tick rate and budget,
 * progress without blocking, the five operations per lane under races, epochs, slow readers,
 * dependencies across lanes and TTLs. The cases drive a runtime with a simulated executor and a
 * simulated clock (vitest fake timers), so they are exact and fast.
 *
 * The simulated action: args.ms executing time; args.prepare_ms an async preparing phase;
 * args.fail fails at the end; args.say emits a say line (args.say_ttl) when it starts;
 * args.needs_world: the world version it was planned against (a precondition).
 */
import { createRuntime, type ActionRun, type Lane, type QueueOperation, type RuntimeAction, type VoiceRuntime } from '../../../src/main/voice-runtime';
import type { Case } from './format';

export interface SimClock { now: () => number; advance: (ms: number) => Promise<void>; sleep: (ms: number) => Promise<void> }
export interface QOutcome { id: string; level: number; pass: boolean; why: string; stop_ms: number | null; extra?: Record<string, unknown> }

export function simulatedExecutor(clock: SimClock, rt: () => VoiceRuntime) {
  return (action: RuntimeAction): ActionRun => {
    const ms = Number(action.args?.ms ?? 100);
    const prepareMs = Number(action.args?.prepare_ms ?? 0);
    let start = -1;
    return {
      ...(prepareMs ? { prepare: async () => { await clock.sleep(prepareMs); rt().settleWake(); } } : {}),
      step: ({ now }) => {
        if (start < 0) {
          start = now;
          if (typeof action.args?.say === 'string') rt().say(action.args.say, { ttl_ms: action.args.say_ttl === undefined ? undefined : Number(action.args.say_ttl), goal_id: action.goal_id });
        }
        const done = now - start >= ms;
        if (done && action.args?.fail) return { failed: 'simulated failure' };
        return { progress: Math.min(1, (now - start) / Math.max(1, ms)), done };
      },
    };
  };
}

/** Runs one Q case against a runtime (`v1` models v1 for the baseline). */
export async function runRuntimeCase(c: Case, clock: SimClock, { v1 = false } = {}): Promise<QOutcome> {
  let worldV = 1;
  let runtime: VoiceRuntime | null = null;
  const rt = () => runtime as VoiceRuntime;
  const work = () => Number(process.hrtime.bigint() / 1000n) / 1000;
  runtime = createRuntime({
    now: clock.now,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    worldVersion: () => worldV,
    executor: simulatedExecutor(clock, rt),
    precondition: (a, v) => a.args?.needs_world === undefined || Number(a.args.needs_world) === v,
    confirm: async (a) => !(c.tags ?? []).includes(`decline:${a.id}`),
    workClock: work,
    options: { v1 },
  });
  const t0 = clock.now();
  const problems: string[] = [];
  const results: string[] = [];
  const doneAt = new Map<string, number>();
  const startAt = new Map<string, number>();
  const stopAsked: number[] = [];
  const progress = new Map<string, number>();
  runtime.onStatus((s) => { if (s.key.startsWith('progress:')) progress.set(s.key.slice(9), (progress.get(s.key.slice(9)) ?? 0) + 1); });
  const readers = (c.expect?.reads ?? []).map((r) => ({ ...r, reader: rt().reader({ types: ['say'] }) }));
  const slow = c.expect?.slow_reader ? { ...c.expect.slow_reader, reader: rt().reader({ dropOldEpoch: false, dropExpired: false }), got: [] as number[], statusReads: 0 } : null;
  runtime.start();
  const seen = { at: 0 };
  const collect = () => {
    for (const e of rt().events(seen.at)) {
      seen.at = e.seq;
      if (!e.id) continue;
      if (e.type === 'started') startAt.set(e.id, clock.now());
      if (['done', 'failed', 'stopped', 'obsolete'].includes(e.type)) { results.push(`${e.id}:${e.type}`); doneAt.set(e.id, clock.now()); }
    }
  };
  const events = [...(c.events ?? [])].sort((a, b) => a.at_ms - b.at_ms);
  const snaps = [...(c.expect?.snapshots ?? [])];
  const marks = new Set<number>([...events.map((e) => e.at_ms), ...snaps.map((s) => s.at_ms), ...readers.map((r) => r.at_ms)]);
  if (slow) for (let t = slow.read_every_ms; t <= 6_000; t += slow.read_every_ms) marks.add(t);
  const endMs = Math.max(c.expect?.tick?.for_ms ?? 0, 6_000);
  const sayings: Record<number, string[]> = {};
  // Advance in small steps so the outcome times are measured to the step.
  const STEP = 10;
  const sorted = [...marks].sort((a, b) => a - b);
  let next = 0;
  for (let t = 0; t <= endMs; t += STEP) {
    await clock.advance(Math.max(0, t0 + t - clock.now()));
    collect();
    while (next < sorted.length && sorted[next] <= t) {
      const at = sorted[next++];
      for (const e of events.filter((x) => x.at_ms === at)) {
        if (e.kind === 'queue' && e.op) {
          if (e.op.op === 'kill' || e.op.op === 'interrupt') stopAsked.push(clock.now());
          rt().apply(e.op as unknown as QueueOperation);
        }
        if (e.kind === 'world') worldV += 1;
        if (e.kind === 'say' && e.text) rt().say(e.text, { ttl_ms: e.ms });
      }
      await clock.advance(0);
      collect();
      for (const s of snaps.filter((x) => x.at_ms === at)) {
        const lane = ((s as { lane?: Lane }).lane ?? 'fg') as Lane;
        const got = rt().queue(lane);
        if (got.current !== s.current || got.pending.join(',') !== s.pending.join(',')) problems.push(`at ${at} ms (${lane}): ${JSON.stringify(got)}, wanted ${JSON.stringify({ current: s.current, pending: s.pending })}`);
      }
      for (const r of readers.filter((x) => x.at_ms === at)) sayings[at] = r.reader.next().map((e) => String(e.text));
      if (slow && at % slow.read_every_ms === 0) {
        const got = slow.reader.next();
        slow.got.push(...got.map((e) => e.seq));
        // A status topic is one value per key: the slow reader gets the newest, never a backlog.
        if (rt().status(slow.key)) slow.statusReads += 1;
      }
    }
  }
  rt().stop();
  collect();
  const want = c.expect?.results;
  if (want && results.join(' ') !== want.join(' ')) problems.push(`results ${results.join(' ')}, wanted ${want.join(' ')}`);
  if (new Set(results.map((r) => r.split(':')[0])).size !== results.length) problems.push('an action has two outcomes');
  let stopMs: number | null = null;
  const firstStopped = results.find((r) => r.endsWith(':stopped'));
  if (stopAsked.length && firstStopped) stopMs = (doneAt.get(firstStopped.split(':')[0]) ?? 0) - stopAsked[0];
  if (c.expect?.stop_ms_max !== undefined && (stopMs === null || stopMs > c.expect.stop_ms_max)) problems.push(`stopped in ${stopMs} ms, bar ${c.expect.stop_ms_max}`);
  for (const [a, b] of c.expect?.order ?? []) {
    const da = doneAt.get(a); const sb = startAt.get(b);
    if (da === undefined || sb === undefined || sb < da) problems.push(`${b} started (${sb ?? 'never'}) before ${a} was done (${da ?? 'never'})`);
  }
  for (const p of c.expect?.progress_min ?? []) if ((progress.get(p.id) ?? 0) < p.n) problems.push(`progress for ${p.id}: ${progress.get(p.id) ?? 0} updates, wanted ${p.n}`);
  if (c.expect?.tick && v1) problems.push('v1 has no scheduler tick: each step waits for the one before');
  else if (c.expect?.tick) {
    const st = rt().stats();
    const span = c.expect.tick.for_ms / 1000;
    const scheduled = st.ticks - st.wakes;
    const hz = scheduled / span;
    if (hz < c.expect.tick.hz_min) problems.push(`tick ${hz.toFixed(2)} Hz, wanted ${c.expect.tick.hz_min}`);
    if (st.maxWorkMs > c.expect.tick.work_ms_max) problems.push(`a tick took ${st.maxWorkMs.toFixed(1)} ms of work, budget ${c.expect.tick.work_ms_max}`);
  }
  for (const r of c.expect?.reads ?? []) {
    const got = sayings[r.at_ms] ?? [];
    if (got.join('|') !== r.says.join('|')) problems.push(`read at ${r.at_ms}: ${JSON.stringify(got)}, wanted ${JSON.stringify(r.says)}`);
  }
  if (slow) {
    const all = rt().events().map((e) => e.seq);
    const missing = all.filter((s) => !slow.got.includes(s));
    if (missing.length) problems.push(`the slow reader lost ${missing.length} events`);
    const sorted2 = [...slow.got].sort((a, b) => a - b);
    if (sorted2.join(',') !== slow.got.join(',')) problems.push('the slow reader got events out of order');
    if (!slow.statusReads) problems.push(`no status for ${slow.key}`);
  }
  if (c.expect?.no_half_done) {
    for (const r of results) {
      const [id, status] = r.split(':');
      const a = events.flatMap((e) => e.op?.actions ?? []).find((x) => x.id === id);
      if (status === 'stopped' && a?.safe_points === 'none') problems.push(`${id} can't stop halfway but was stopped`);
    }
  }
  return { id: c.id, level: c.level, pass: !problems.length, why: problems.join('; '), stop_ms: stopMs };
}
