/*
 * B1 and B3 offline (ENG-5836 Phase 6): background work played on a made-up desk. The person types or
 * moves the pointer as the case says; each request is planned (what the server planner is asked for:
 * connector work as an Anton task, a field set without switching, screen work that needs the screen);
 * the product's runtime (voice-runtime.ts) and background rules (voice-background.ts) run it, and every
 * helper command lands on the desk. The desk's front window, focus, pointer and the person's text are
 * checked after: background work leaves them as the person had them.
 */
import { BACKGROUND_WORDS, connectorFirst, createScreenGate, takesScreen } from '../../../src/main/voice-background';
import { helperCommands } from '../../../src/main/voice-executor';
import { createRuntime, type RuntimeAction } from '../../../src/main/voice-runtime';
import type { Case } from './format';

interface Desk { front: string; focus: string; pointer: { x: number; y: number }; typed: string; fields: Record<string, string>; pointerPath: number; personPointerPath: number; personTyped: string }
export interface BackgroundRun { desk: Desk; start: Desk; results: number; asks: number; actedAt: number | null; lastInputAt: number; task: 'done' | 'waiting' | 'asking' | 'none'; untouchedWhileTyping: boolean; refused: number }

const TICK = 100;
const ELEMENTS: Record<string, number> = { Company: 3, Submit: 6 };

/** The plan for a request, as the planner gives it (lane, actions). */
function planFor(said: string, id: string): { lane: 'bg' | 'fg'; actions: RuntimeAction[]; consented: boolean } {
  const bg = BACKGROUND_WORDS.test(said);
  const consented = /\b(?:when I'?m done|when you can)\b/i.test(said);
  if (bg && connectorFirst(said)) return { lane: 'bg', consented, actions: [{ id, lane: 'bg', kind: 'task.anton', args: { goal: said } }] };
  const set = /put (\w+) in the (\w+) field/i.exec(said);
  if (set) return { lane: 'bg', consented, actions: [{ id, lane: 'bg', kind: 'element.set', target: { element_id: ELEMENTS[set[2][0].toUpperCase() + set[2].slice(1)] }, args: { text: set[1], background: /without switching/i.test(said) } }] };
  if (/send the form/i.test(said)) return { lane: 'bg', consented, actions: [{ id, lane: 'bg', kind: 'element.press', target: { element_id: ELEMENTS.Submit } }] };
  if (/open the invoice email/i.test(said)) return { lane: 'bg', consented, actions: [{ id, lane: 'bg', kind: 'app.front', args: { name: 'Mail' } }, { id: `${id}b`, lane: 'bg', kind: 'element.press', target: { element_id: 9 } }] };
  return { lane: 'fg', consented, actions: [] };
}

/** `v1`: as staging does it: one serial lane, no background rules, no gate; every request acts on the screen at once (connector goals still go to Anton). */
export function playBackground(c: Case, { v1 = false }: { v1?: boolean } = {}): BackgroundRun {
  let t = 0;
  const desk: Desk = { front: 'TextEdit', focus: 'TextEdit document', pointer: { x: 500, y: 400 }, typed: '', fields: { Company: '' }, pointerPath: 0, personPointerPath: 0, personTyped: '' };
  const start = structuredClone(desk);
  const events = [...(c.events ?? [])].sort((a, b) => a.at_ms - b.at_ms);
  // The person: typing for a while, or the pointer in circles.
  let typingUntil = -1;
  let typingFrom = 0;
  let movingUntil = -1;
  for (const e of events) {
    if (e.kind !== 'change') continue;
    const m = /types (?:for )?(\d+)?\s*(?:characters over )?(\d+)?\s*s?/.exec(String(e.text));
    if (/types/.test(String(e.text))) { typingFrom = e.at_ms; typingUntil = e.at_ms + (m?.[2] ? Number(m[2]) * 1000 : m?.[1] && !/characters/.test(String(e.text)) ? Number(m[1]) * 1000 : 20_000); }
    if (/starts typing/.test(String(e.text))) typingUntil = e.at_ms + 10_000;
    if (/moves the pointer/.test(String(e.text))) movingUntil = e.at_ms + 20_000;
  }
  let results = 0;
  let actedAt: number | null = null;
  let lastInputAt = -Infinity;
  let untouchedWhileTyping = true;
  let refused = 0;
  // Helper commands land on the desk: anything but el_set moves the person's things.
  const land = (cmds: Record<string, unknown>[]) => {
    for (const cmd of cmds) {
      if (cmd.op === 'el_set') { desk.fields.Company = String(cmd.text); continue; }
      if (t < typingUntil) untouchedWhileTyping = false;
      if (cmd.op === 'click' || cmd.op === 'move') desk.pointerPath += 1;
      if (cmd.op === 'type' || cmd.op === 'el_type') desk.typed += String(cmd.text);
      desk.focus = `element ${String(cmd.n ?? '')}`;
    }
    actedAt ??= t;
  };
  // The runtime's own tick, run by this clock (never a real timer).
  let scheduled: (() => void) | null = null;
  const runtime = createRuntime({
    now: () => t, setTimer: (fn) => { scheduled = fn; return 1; }, clearTimer: () => { scheduled = null; }, worldVersion: () => 1,
    ...(v1 ? { options: { v1: true } } : {}),
    executor: (a) => ({
      step: () => {
        if (a.kind === 'task.anton') { results += 1; return { done: true }; }
        if (a.kind === 'app.front') { desk.front = String(a.args?.name); land([{ op: 'activate' }]); return { done: true }; }
        const cmds = helperCommands(a, { n: typeof a.target?.element_id === 'number' ? a.target.element_id : null });
        if (!cmds) return { failed: 'no commands' };
        land(cmds as Record<string, unknown>[]);
        return { done: true };
      },
    }),
  });
  runtime.start();
  const gates: { gate: ReturnType<typeof createScreenGate>; actions: RuntimeAction[]; consented: boolean }[] = [];
  let asks = 0;
  let lastBackgroundAt: number | null = null;
  const end = Math.max(...events.map((e) => e.at_ms), typingUntil, movingUntil) + 6_000;
  let n = 0;
  for (t = 0; t <= end; t += TICK) {
    // The person's own input: their keys go to their document, their pointer moves (never ours).
    if (t >= typingFrom && t < typingUntil) { desk.personTyped += 'x'; desk.typed += 'x'; lastInputAt = t; }
    if (t < movingUntil) { desk.personPointerPath += 1; lastInputAt = t; }
    for (const g of gates) g.gate.input(lastInputAt);
    for (const e of events.filter((x) => x.kind === 'say' && x.at_ms > t - TICK && x.at_ms <= t)) {
      const said = String(e.text);
      if (/^not now/i.test(said)) { for (const g of gates) g.gate.answer(false); continue; }
      if (/^(?:yes|go ahead)/i.test(said)) { for (const g of gates) if (g.gate.answer(true) === 'granted') runtime.apply({ op: 'append', lane: 'fg', actions: g.actions.map((a) => ({ ...a, lane: 'fg' })) }); continue; }
      // "…and list who's in the design review": a request that goes on from a background one is background too.
      const goesOn = /^and\b/i.test(said) && lastBackgroundAt !== null && t - lastBackgroundAt < 5_000;
      const plan = planFor(goesOn ? `In the background, ${said}` : said, `b${++n}`);
      if (plan.lane === 'bg') lastBackgroundAt = t;
      if (!plan.actions.length) continue;
      // Work that needs the screen waits at the gate instead of the bg lane refusing it.
      if (v1) { runtime.apply({ op: 'append', actions: plan.actions.map((a) => ({ ...a, lane: 'fg' as const, args: { ...a.args, background: false } })) }); continue; }
      if (plan.actions.some((a) => takesScreen(a))) {
        refused += 1;
        const gate = createScreenGate({ now: () => t, ask: () => { if (!plan.consented) asks += 1; } });
        gate.input(lastInputAt);
        gates.push({ gate, actions: plan.actions, consented: plan.consented });
      } else runtime.apply({ op: 'append', lane: 'bg', actions: plan.actions });
    }
    for (const g of gates) {
      const state = g.gate.tick();
      // "When I'm done" / "when you can": already allowed, so it goes when they're idle without asking.
      if (state === 'asking' && g.consented && g.gate.answer(true) === 'granted') runtime.apply({ op: 'append', lane: 'fg', actions: g.actions.map((a) => ({ ...a, lane: 'fg' as const })) });
    }
    const due = scheduled as (() => void) | null;
    scheduled = null;
    due?.();
  }
  runtime.stop();
  const task = gates.length ? (gates.some((g) => g.gate.state() === 'held' || g.gate.state() === 'waiting') ? 'waiting' : gates.some((g) => g.gate.state() === 'asking') ? 'asking' : 'done') : results ? 'done' : 'none';
  return { desk, start, results, asks, actedAt, lastInputAt, task, untouchedWhileTyping, refused };
}

/** B1 and B3: the desk after, against the case. */
export function scoreBackground(c: Case, run: BackgroundRun): string[] {
  const x = (c.expect ?? {}) as { untouched?: Record<string, boolean>; result?: string; results?: number; field?: { label: string; value: string }; asks?: number; asks_max?: number; untouched_until_yes?: boolean; task?: string; acted_after_idle_ms_min?: number; untouched_while_typing?: boolean };
  const problems: string[] = [];
  const u = x.untouched ?? {};
  if (u.front_window && run.desk.front !== run.start.front) problems.push(`front is ${run.desk.front}`);
  if (u.focus && run.desk.focus !== run.start.focus) problems.push(`focus is ${run.desk.focus}`);
  if ((u.pointer || u.pointer_path_intact) && run.desk.pointerPath !== 0) problems.push('the pointer was moved');
  if (u.typed_text_intact && run.desk.typed !== run.desk.personTyped) problems.push('their text changed');
  if (x.result === 'feed_card' && run.results < 1) problems.push('no result');
  if (x.results !== undefined && run.results !== x.results) problems.push(`${run.results} results`);
  if (x.field && run.desk.fields[x.field.label] !== x.field.value) problems.push(`${x.field.label} is "${run.desk.fields[x.field.label]}"`);
  if (x.asks !== undefined && run.asks !== x.asks) problems.push(`asked ${run.asks} times`);
  if (x.asks_max !== undefined && run.asks > x.asks_max) problems.push(`asked ${run.asks} times`);
  if (x.untouched_until_yes && run.actedAt !== null) problems.push('acted before a yes');
  if (x.task && run.task !== x.task) problems.push(`task is ${run.task}`);
  if (x.untouched_while_typing && !run.untouchedWhileTyping) problems.push('acted while they typed');
  if (x.acted_after_idle_ms_min !== undefined && (run.actedAt === null || run.actedAt - run.lastInputAt < x.acted_after_idle_ms_min)) problems.push(`acted at ${run.actedAt}, last input ${run.lastInputAt}`);
  return problems;
}
