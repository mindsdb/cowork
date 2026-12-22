/*
 * Voice computer control v2 runtime (ENG-5836 "1. Runtime: pulse, lanes, channels, epochs").
 *
 * One scheduler tick at 5 Hz that never waits, plus a wake on important events. Each tick:
 *  1. sense: the latest world version;
 *  2. advance: every running action one phase (pending → preparing → executing → verifying → done |
 *     failed | stopped | obsolete). Slow work runs as an async phase the tick only checks on;
 *  3. check: a pending action's dependencies (`after`) and preconditions against the current world;
 *  4. publish: that tick's changes, to status topics (latest value per key) and the event log (ordered).
 *
 * Three lanes (fg, bg, present), each with one current action and a pending list, and the five queue
 * operations. Replace, interrupt, clear and kill bump the epoch; readers drop what's older and unused.
 * Stop requests are honoured at the action's safe points: "none" runs to the end (a key press), "chunks"
 * stops at the next tick (typing between chunks), "release" takes one more tick (a drag lets go), "any"
 * stops at once.
 *
 * Nothing here knows the helper: an `executor` turns an action into a run the tick steps.
 */
import { takesScreen } from './voice-background';


export type Lane = 'fg' | 'bg' | 'present';
export const LANES: readonly Lane[] = ['fg', 'bg', 'present'];
export type Phase = 'pending' | 'preparing' | 'executing' | 'verifying' | 'done' | 'failed' | 'stopped' | 'obsolete';
export type SafePoints = 'none' | 'chunks' | 'release' | 'any';
export const TICK_MS = 200;

export interface RuntimeAction {
  id: string;
  lane: Lane;
  kind: string;
  args?: Record<string, unknown>;
  target?: Record<string, unknown>;
  after?: string[];
  source?: string;
  goal_id?: string;
  plan_v?: number;
  timeout_ms?: number;
  safe_points?: SafePoints;
  expect?: Record<string, unknown>;
  confirm?: 'ask_before' | null;
}

export interface QueueOperation { op: 'append' | 'replace' | 'interrupt' | 'clear' | 'kill'; lane?: Lane; actions?: RuntimeAction[]; reason?: string; by?: string }

/** Every runtime message carries this. */
export interface Envelope { seq: number; t: number; epoch: number; goal_id?: string; plan_v?: number; world_v: number; ttl_ms?: number }
export type EventType = 'started' | 'done' | 'failed' | 'stopped' | 'obsolete' | 'needs_confirm' | 'say' | 'goal_changed' | 'utterance' | 'anchor_made' | 'widget_show' | 'widget_update' | 'widget_close';
export interface RuntimeEvent extends Envelope { type: EventType; id?: string; lane?: Lane; text?: string; error?: string; ms?: number; data?: Record<string, unknown> }
export interface StatusValue extends Envelope { key: string; value: unknown }

/** What the tick sees each step of a run. */
export interface StepContext { now: number; world_v: number; stopping: boolean }
export interface StepResult { progress?: number; done?: boolean; failed?: string }
/** One action being carried out: the tick calls step() while executing; nothing in it may block. */
export interface ActionRun {
  /** Slow setup (a read, a resolve): the tick checks on it each tick, never waits. */
  prepare?: () => Promise<void>;
  step: (ctx: StepContext) => StepResult;
  /** After done: an async check of the expected after-state. */
  verify?: () => Promise<boolean>;
  /** Let go of anything held (a drag's button) when stopped. */
  release?: () => void;
}

export interface RuntimeOptions {
  /** v1 modelled, for the baseline: one serial lane, append replaces, no epochs, TTLs or dependencies, a slow stop. */
  v1?: boolean;
}
export interface RuntimeDeps {
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  /** The world model's version now (bumped on every change it sees). */
  worldVersion: () => number;
  executor: (action: RuntimeAction) => ActionRun;
  /** Whether a pending action still fits the world (its target there, its window in front…). */
  precondition?: (action: RuntimeAction, world_v: number) => boolean;
  confirm?: (action: RuntimeAction) => Promise<boolean>;
  /** Wall-clock work time of a tick (process.hrtime in main), for the Q1 budget. */
  workClock?: () => number;
  tickMs?: number;
  options?: RuntimeOptions;
}

interface Run {
  action: RuntimeAction;
  phase: Phase;
  epoch: number;
  run: ActionRun | null;
  started: number;
  execStart: number;
  stopAsked: number | null;
  releasing: boolean;
  releaseAt: number;
  waiting: Promise<unknown> | null;
  settled: { ok: boolean; error?: string } | null;
}
interface LaneState { current: Run | null; pending: Run[] }

const TERMINAL: ReadonlySet<Phase> = new Set(['done', 'failed', 'stopped', 'obsolete']);
// What a reader drops when it's from an older epoch and wasn't read yet: what would be stale to act on or say.
const EPOCH_DROPPED: ReadonlySet<EventType> = new Set(['say', 'started', 'needs_confirm', 'widget_update']);
/** Why the bg lane refused an action. */
export const BG_REFUSED = 'background work never takes the screen';
/** A v1 "stop" lands about a second later (the overnight live measure). */
const V1_STOP_MS = 1_000;

export interface ReaderOptions { dropOldEpoch?: boolean; dropExpired?: boolean; types?: EventType[] }
export interface Reader { next: () => RuntimeEvent[]; position: () => number }

export function createRuntime(deps: RuntimeDeps) {
  const v1 = Boolean(deps.options?.v1);
  const tickMs = deps.tickMs ?? TICK_MS;
  const lanes = new Map<Lane, LaneState>(LANES.map((l) => [l, { current: null, pending: [] }]));
  const laneOf = (l: Lane | undefined): LaneState => lanes.get(v1 ? 'fg' : (l ?? 'fg')) as LaneState;
  const log: RuntimeEvent[] = [];
  const status = new Map<string, StatusValue>();
  const statusListeners = new Set<(s: StatusValue) => void>();
  const outcomes = new Map<string, Phase>();
  let seq = 0;
  let epoch = 0;
  let timer: unknown = null;
  let wakeQueued = false;
  let running = false;
  const stats = { ticks: 0, wakes: 0, maxWorkMs: 0, tickTimes: [] as number[] };

  const envelope = (a?: RuntimeAction, ttl?: number): Envelope => ({
    seq: ++seq, t: deps.now(), epoch: v1 ? 0 : epoch, world_v: deps.worldVersion(),
    ...(a?.goal_id ? { goal_id: a.goal_id } : {}), ...(a?.plan_v !== undefined ? { plan_v: a.plan_v } : {}),
    ...(ttl !== undefined ? { ttl_ms: ttl } : {}),
  });
  function emit(type: EventType, a: RuntimeAction | undefined, extra: Partial<RuntimeEvent> = {}, ttl?: number) {
    log.push({ ...envelope(a, ttl), type, ...(a ? { id: a.id, lane: a.lane } : {}), ...extra });
  }
  function publish(key: string, value: unknown, a?: RuntimeAction, ttl?: number) {
    const s: StatusValue = { ...envelope(a, ttl), key, value };
    status.set(key, s);
    for (const fn of statusListeners) fn(s);
  }
  function finish(r: Run, phase: Phase, extra: Partial<RuntimeEvent> = {}) {
    if (TERMINAL.has(r.phase)) return;
    r.phase = phase;
    outcomes.set(r.action.id, phase);
    if (r.releasing || phase === 'stopped') r.run?.release?.();
    emit(phase as EventType, r.action, { ms: deps.now() - r.started, ...extra });
    publish(`progress:${r.action.id}`, { phase }, r.action, phase === 'done' ? undefined : 3_000);
  }
  const newRun = (action: RuntimeAction): Run => ({ action, phase: 'pending', epoch, run: null, started: deps.now(), execStart: 0, stopAsked: null, releasing: false, releaseAt: 0, waiting: null, settled: null });
  const obsoleteAll = (list: Run[], why: string) => { for (const r of list) finish(r, 'obsolete', { error: why }); };
  const askStop = (r: Run | null) => { if (r && !TERMINAL.has(r.phase) && r.stopAsked === null) r.stopAsked = deps.now(); };

  function apply(op: QueueOperation) {
    const actions = (op.actions ?? []).map(newRun);
    if (v1) {
      // One task at a time: anything new replaces what runs, after a slow stop; nothing queues.
      const l = laneOf('fg');
      if (op.op === 'clear') { wake(); return; }
      if (l.current || l.pending.length) { askStop(l.current); obsoleteAll(l.pending, op.op); l.pending = []; }
      if (op.op !== 'kill' && actions.length) l.pending = [actions[0]];
      wake();
      return;
    }
    if (op.op !== 'append') epoch += 1;
    for (const r of actions) r.epoch = epoch;
    // ENG-5836 Phase 6: the bg lane never takes the focus, the pointer or the keyboard, whatever planned it.
    for (const r of actions) if (r.action.lane === 'bg' && takesScreen(r.action)) finish(r, 'failed', { error: BG_REFUSED });
    actions.splice(0, actions.length, ...actions.filter((r) => !TERMINAL.has(r.phase)));
    const targets: Lane[] = op.op === 'kill' ? [...LANES] : [op.lane ?? actions[0]?.action.lane ?? 'fg'];
    for (const lane of targets) {
      const l = laneOf(lane);
      if (op.op === 'append') l.pending.push(...actions);
      else if (op.op === 'replace') { obsoleteAll(l.pending, 'replaced'); l.pending = actions; }
      else if (op.op === 'clear') { obsoleteAll(l.pending, 'cleared'); l.pending = []; }
      else if (op.op === 'interrupt') { obsoleteAll(l.pending, 'interrupted'); l.pending = actions; askStop(l.current); }
      else { obsoleteAll(l.pending, 'killed'); l.pending = []; askStop(l.current); }
    }
    wake();
  }

  /** Whether a stop asked of a running action can land now. */
  function stopLands(r: Run): boolean {
    if (r.stopAsked === null) return false;
    if (v1) return deps.now() - r.stopAsked >= V1_STOP_MS;
    const sp = r.action.safe_points ?? 'any';
    if (r.phase !== 'executing') return true;
    if (sp === 'none') return false;
    // A drag lets go first: the stop lands on a later tick than the one that started the release.
    if (sp === 'release') { if (!r.releasing) { r.releasing = true; r.releaseAt = deps.now(); return false; } return deps.now() > r.releaseAt; }
    return true;
  }

  function depsState(a: RuntimeAction): 'ready' | 'wait' | 'broken' {
    if (v1 || !a.after?.length) return 'ready';
    let wait = false;
    for (const id of a.after) {
      const o = outcomes.get(id);
      if (o === 'done') continue;
      if (o && TERMINAL.has(o)) return 'broken';
      wait = true;
    }
    return wait ? 'wait' : 'ready';
  }

  function advance(r: Run) {
    const now = deps.now();
    if (r.stopAsked !== null && stopLands(r)) { finish(r, 'stopped'); return; }
    if (r.phase === 'pending') {
      if (r.action.confirm === 'ask_before' && deps.confirm && !r.waiting) {
        emit('needs_confirm', r.action);
        r.phase = 'preparing';
        r.waiting = deps.confirm(r.action).then((yes) => { r.settled = yes ? { ok: true } : { ok: false, error: 'declined' }; }, () => { r.settled = { ok: false, error: 'declined' }; });
        return;
      }
      r.phase = 'preparing';
      r.run = deps.executor(r.action);
      emit('started', r.action);
      if (r.run.prepare) {
        r.waiting = r.run.prepare().then(() => { r.settled = { ok: true }; }, (e: unknown) => { r.settled = { ok: false, error: String((e as Error)?.message ?? e) }; });
        return;
      }
      r.settled = { ok: true };
    }
    if (r.phase === 'preparing') {
      if (!r.settled) return;
      const s = r.settled;
      r.settled = null; r.waiting = null;
      if (!s.ok) { finish(r, s.error === 'declined' ? 'obsolete' : 'failed', { error: s.error }); return; }
      if (!r.run) { r.run = deps.executor(r.action); emit('started', r.action); if (r.run.prepare) { r.waiting = r.run.prepare().then(() => { r.settled = { ok: true }; }, (e: unknown) => { r.settled = { ok: false, error: String((e as Error)?.message ?? e) }; }); return; } }
      r.phase = 'executing';
      r.execStart = now;
    }
    if (r.phase === 'executing' && r.run) {
      const step = r.run.step({ now, world_v: deps.worldVersion(), stopping: r.stopAsked !== null });
      if (!v1 && step.progress !== undefined) publish(`progress:${r.action.id}`, { phase: 'executing', progress: step.progress }, r.action, 3_000);
      if (step.failed) { finish(r, 'failed', { error: step.failed }); return; }
      if (r.action.timeout_ms && now - r.execStart > r.action.timeout_ms) { finish(r, 'failed', { error: 'timeout' }); return; }
      if (step.done) {
        if (r.run.verify) {
          r.phase = 'verifying';
          r.waiting = r.run.verify().then((ok) => { r.settled = { ok, ...(ok ? {} : { error: 'not as expected' }) }; }, () => { r.settled = { ok: false, error: 'not as expected' }; });
          return;
        }
        finish(r, 'done');
        return;
      }
      if (r.stopAsked !== null && stopLands(r)) finish(r, 'stopped');
      return;
    }
    if (r.phase === 'verifying' && r.settled) finish(r, r.settled.ok ? 'done' : 'failed', r.settled.ok ? {} : { error: r.settled.error });
  }

  function tick() {
    if (!running) return;
    const w0 = deps.workClock?.() ?? 0;
    stats.tickTimes.push(deps.now());
    if (stats.tickTimes.length > 600) stats.tickTimes.shift();
    // Several passes in one tick only to move through phases that finish at once (no waiting in any of them).
    for (let pass = 0; pass < 4; pass += 1) {
      let moved = false;
      for (const lane of LANES) {
        const l = lanes.get(lane) as LaneState;
        if (l.current && TERMINAL.has(l.current.phase)) { l.current = null; moved = true; }
        if (!l.current && l.pending.length) {
          const next = l.pending[0];
          const d = depsState(next.action);
          if (d === 'broken') { l.pending.shift(); finish(next, 'obsolete', { error: 'a step it needed did not finish' }); moved = true; continue; }
          if (d === 'wait') continue;
          // Check: the world it was planned against may have changed.
          if (!v1 && deps.precondition && !deps.precondition(next.action, deps.worldVersion())) { l.pending.shift(); finish(next, 'obsolete', { error: 'the world changed' }); moved = true; continue; }
          l.current = l.pending.shift() as Run;
          moved = true;
        }
        if (l.current) {
          const before = l.current.phase;
          advance(l.current);
          if (l.current.phase !== before) moved = true;
        }
      }
      if (!moved) break;
    }
    if (!v1) for (const lane of LANES) { const l = lanes.get(lane) as LaneState; publish(`queue:${lane}`, { current: l.current?.action.id ?? null, pending: l.pending.map((r) => r.action.id) }, undefined, 1_000); }
    stats.ticks += 1;
    if (deps.workClock) stats.maxWorkMs = Math.max(stats.maxWorkMs, deps.workClock() - w0);
  }

  function schedule() {
    if (!running) return;
    timer = deps.setTimer(() => { tick(); schedule(); }, tickMs);
  }
  /** Runs a tick now (once, however many wake calls come in together), for events that shouldn't wait. */
  function wake() {
    if (!running || wakeQueued || v1) return;
    wakeQueued = true;
    void Promise.resolve().then(() => { wakeQueued = false; stats.wakes += 1; tick(); });
  }
  // Async phases settle between ticks; a wake makes their next phase start at once rather than a tick later.
  const settleWake = () => { void Promise.resolve().then(() => wake()); };

  function reader({ dropOldEpoch = true, dropExpired = true, types }: ReaderOptions = {}): Reader {
    let at = seq;
    return {
      next() {
        const out = log.filter((e) => e.seq > at);
        at = seq;
        const now = deps.now();
        return out.filter((e) => (!types || types.includes(e.type))
          && !(dropOldEpoch && !v1 && e.epoch < epoch && EPOCH_DROPPED.has(e.type))
          && !(dropExpired && !v1 && e.ttl_ms !== undefined && e.t + e.ttl_ms < now));
      },
      position: () => at,
    };
  }

  return {
    start() { if (running) return; running = true; schedule(); },
    stop() { running = false; if (timer !== null) deps.clearTimer(timer); timer = null; },
    apply,
    wake,
    settleWake,
    /** A line worth saying, for the speech presenter (`ttl_ms`: how long it's worth saying). */
    say(text: string, { ttl_ms, goal_id }: { ttl_ms?: number; goal_id?: string } = {}) { emit('say', goal_id ? { id: '', lane: 'present', kind: 'say', goal_id } : undefined, { text }, ttl_ms); },
    epoch: () => epoch,
    queue: (lane: Lane) => { const l = laneOf(lane); return { current: l.current && !TERMINAL.has(l.current.phase) ? l.current.action.id : null, pending: l.pending.map((r) => r.action.id) }; },
    phase: (id: string): Phase | undefined => outcomes.get(id) ?? [...lanes.values()].flatMap((l) => [l.current, ...l.pending]).find((r) => r?.action.id === id)?.phase,
    status: (key: string) => status.get(key),
    onStatus(fn: (s: StatusValue) => void) { statusListeners.add(fn); return () => statusListeners.delete(fn); },
    events: (from = 0) => log.filter((e) => e.seq > from),
    reader,
    stats: () => ({ ticks: stats.ticks, wakes: stats.wakes, maxWorkMs: stats.maxWorkMs, tickTimes: [...stats.tickTimes] }),
  };
}

export type VoiceRuntime = ReturnType<typeof createRuntime>;
