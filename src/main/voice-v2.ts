/*
 * Voice computer control v2 in the call, on by default (ENG-5836; `COWORK_VOICE_V2=0` turns it off).
 *
 * With it on, the steps the call already decides (`act_body`) run through the v2 runtime and executor
 * instead of going to the helper in one go:
 *  - each command is checked first against the world the step was decided on: the same desktop, the
 *    same window in front showing the same page, the same element table. A changed world means the step
 *    never reaches the helper, and the call hears "the window changed" as it does today;
 *  - typing goes in chunks and the person's stop kills it within a tick (`kill`), never half a key press;
 *  - the world model reads attention every tick and the window list on a change; it never reads elements
 *    itself, so the helper's element tables stay the call's own (`noteElements` takes each observe's).
 * Nothing runs until the first step, and the tick stops after a minute with nothing to do.
 */
import { createExecutor, safePointsFor } from './voice-executor';
import { createRuntime, type RuntimeAction, type VoiceRuntime } from './voice-runtime';
import { createWorld, type VoiceWorld, type WorldSnapshot } from './voice-world';

export const V2_IDLE_MS = 60_000;
/** The longest one step may take before it's given up (a helper command's own limit is shorter). */
export const V2_STEP_MS = 30_000;

export interface VoiceV2Ops {
  attention: () => Promise<Record<string, unknown>>;
  windows: () => Promise<Record<string, unknown>>;
  act: (input: unknown) => Promise<Record<string, unknown>>;
}

export interface VoiceV2Deps {
  /** The helper, while Computer control is on; null otherwise. */
  ops: () => VoiceV2Ops | null;
  now: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  trace?: (event: string, fields: Record<string, unknown>) => void;
  /** Cowork's floating widgets' window numbers (voice-widgets.ts): `cowork_widget` in the world. */
  widgets?: () => ReadonlySet<number>;
  /** Desktops Cowork made (voice-desktops.ts): `cowork_desktop` in the world. */
  coworkDesktops?: () => ReadonlySet<number>;
}

type Cmd = Record<string, unknown>;

export function createVoiceV2(deps: VoiceV2Deps) {
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const planned = new Map<string, WorldSnapshot>();
  const extra = new Map<string, Record<string, unknown>>();
  // How each of a step's commands landed, as the helper answered (its route, `via`, and whether it scrolled the
  // element into view first): passed back with the step's results, nothing else of the answer.
  const landed = new Map<string, Array<{ via?: string; scrolled?: boolean }>>();
  let world: VoiceWorld | null = null;
  let runtime: VoiceRuntime | null = null;
  let idle: unknown = null;
  let seq = 0;

  function stopAll() {
    runtime?.stop();
    world?.stop();
    runtime = null;
    world = null;
    planned.clear();
    extra.clear();
    decidedOn = null;
  }
  function touch() {
    if (idle !== null) clearTimer(idle);
    idle = setTimer(() => { idle = null; stopAll(); }, V2_IDLE_MS);
  }

  function ensure(ops: VoiceV2Ops): { world: VoiceWorld; runtime: VoiceRuntime } {
    if (world && runtime) return { world, runtime };
    const w = createWorld({ attention: () => ops.attention(), windows: () => ops.windows(), now: deps.now, setTimer, clearTimer, ...(deps.widgets ? { widgets: deps.widgets } : {}), ...(deps.coworkDesktops ? { coworkDesktops: deps.coworkDesktops } : {}) });
    const r = createRuntime({
      now: deps.now,
      setTimer,
      clearTimer,
      worldVersion: () => w.version(),
      executor: createExecutor({
        act: async (input, action) => {
          const answer = await ops.act({ ...(extra.get(action.id) ?? {}), ...input });
          const r = (answer.results as Array<{ via?: unknown; scrolled?: unknown }> | undefined)?.[0];
          if (landed.has(action.id)) landed.get(action.id)!.push({ ...(typeof r?.via === 'string' ? { via: r.via.slice(0, 40) } : {}), ...(typeof r?.scrolled === 'boolean' ? { scrolled: r.scrolled } : {}) });
          return answer;
        },
        world: () => w.snapshot(),
        plannedWorld: (a) => planned.get(a.id) ?? null,
        changed: () => w.invalidate({ elements: false }),
      }),
    });
    w.start();
    r.start();
    world = w;
    runtime = r;
    return { world: w, runtime: r };
  }

  /** The table the call just read: what its next step is decided on. */
  let decidedOn: WorldSnapshot | null = null;
  function noteElements(table: { table_id: string; items: Record<string, unknown>[] } | null) {
    if (!world) return;
    world.noteElements(table);
    decidedOn = world.snapshot();
  }

  /** Runs an /act body's commands (already checked by the call) as one v2 step; answers as the helper's act does. */
  async function act(body: { table_id?: unknown; frame_seq?: unknown; commands: Cmd[]; front?: boolean }): Promise<Record<string, unknown>> {
    const ops = deps.ops();
    if (!ops) return { results: [{ ok: false, error: 'not_ready' }] };
    touch();
    const { world: w, runtime: r } = ensure(ops);
    // The world the step was decided on: the one at the call's last read, or now on the first step.
    if (!w.snapshot().read_at.attention) await w.refresh();
    const id = `v2-${++seq}`;
    const tableId = typeof body.table_id === 'string' ? body.table_id : undefined;
    // Decided on the call's last read of that table: the world then, not now.
    const snap = decidedOn && tableId && decidedOn.elements?.table_id === tableId ? decidedOn : w.snapshot();
    /* Keys for whatever is in front (a spoken "press escape", Ctrl+C, an arrow, Tab: how a CLI in a terminal is
       steered): no window to match, so a title the program rewrites, or a window id the read missed, never stales
       them (smoke test 7: Escape failed as stale_target in a terminal whose title spun). Another desktop still stops them. */
    const toFront = body.front === true && !tableId && body.commands.every((c) => c.op === 'press');
    const action: RuntimeAction = {
      id, lane: 'fg', kind: 'helper.commands', args: { commands: body.commands }, source: 'call',
      target: { ...(tableId ? { table_id: tableId } : {}), ...(snap.front?.window_id != null && !toFront ? { window_id: snap.front.window_id } : {}) },
      timeout_ms: V2_STEP_MS,
    };
    action.safe_points = safePointsFor(action);
    planned.set(id, snap);
    landed.set(id, []);
    if (body.frame_seq !== undefined) extra.set(id, { frame_seq: body.frame_seq });
    const reader = r.reader({ dropOldEpoch: false, dropExpired: false });
    r.apply({ op: 'append', lane: 'fg', actions: [action], reason: 'act_body', by: 'call' });
    const outcome = await new Promise<{ type: string; error?: string }>((resolve) => {
      const check = () => {
        const end = reader.next().find((e) => e.id === id && (e.type === 'done' || e.type === 'failed' || e.type === 'stopped' || e.type === 'obsolete'));
        if (end) resolve({ type: end.type, ...(end.error ? { error: end.error } : {}) });
        else setTimer(check, 20);
      };
      check();
    });
    planned.delete(id);
    extra.delete(id);
    const how = landed.get(id) ?? [];
    landed.delete(id);
    touch();
    deps.trace?.('voice_v2_step', { outcome: outcome.type, commands: body.commands.length, ...(outcome.error ? { why: outcome.error } : {}) });
    if (outcome.type === 'done') return { results: body.commands.map((_, i) => ({ ok: true, ...(how[i] ?? {}) })) };
    // A changed world reads as the helper's own stale target: "The window changed before I could act."
    const error = outcome.type === 'stopped' ? 'stopped' : outcome.error && /^(?:not_front|stale_target|element_missing|not_ready)$/.test(outcome.error) ? outcome.error : 'stale_target';
    // The real reason goes with it (ENG-5836, the owner's 18:33 call: "couldn't bring the app to the front" while Slack was in front).
    const front = w.snapshot().front;
    return { results: [{ ok: false, error, ...(outcome.error && outcome.error !== error ? { message: outcome.error.slice(0, 200) } : {}) }], v2: { outcome: outcome.type, why: outcome.error ?? null, front_app: front?.app ?? null, front_window: front?.window_id ?? null } };
  }

  return {
    act,
    noteElements,
    /** The person's stop: every lane, within a tick. */
    kill(reason = 'stop') { runtime?.apply({ op: 'kill', reason, by: 'person' }); return { ok: true }; },
    stop: stopAll,
    running: () => runtime !== null,
  };
}

export type VoiceV2 = ReturnType<typeof createVoiceV2>;

/** Whether v2 is on for this run: on by default (ENG-5836, the hybrid path); `COWORK_VOICE_V2=0` (or false/off) turns it off. */
export const voiceV2Enabled = (env: Record<string, string | undefined>): boolean =>
  !['0', 'false', 'off', 'no'].includes(String(env.COWORK_VOICE_V2 ?? '').trim().toLowerCase());
