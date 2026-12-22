/*
 * Voice computer control evals (ENG-5836): the one case format every suite uses.
 *
 * Suites: E (executor) here in cowork; R (resolver), P (planner), C (conversation) in cowork-server;
 * X (end to end) in the live harness, which reuses R/P/C cases through `x_from`.
 * One case per JSONL line. Levels go simple → hard (1–5). Datasets hold only made-up content:
 * fixture apps, windows and the run folder's pages; never a real person's data.
 *
 * The action and queue shapes are the design's (v2 page, "The queue"):
 *   action  {id, lane, kind, args, target?, after?, source, goal_id?, plan_v?, timeout_ms?, safe_points, expect?, confirm?}
 *   result  {id, status, ms, error?, front, changed, screenshot_ref?}
 *   queueOp {op, lane?, actions?, reason, by}
 */

export const SUITES = [
  'Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7', 'E1', 'E2', 'E3', 'E4', 'E5', 'R1', 'R2', 'R3', 'R4', 'R5', 'T1', 'T2', 'T3', 'T4', 'T5',
  'P1', 'P2', 'P3', 'P4', 'P5', 'B1', 'B2', 'B3', 'B4', 'V1', 'V2', 'V3', 'V4', 'C1', 'C2', 'C3', 'C4', 'C5',
  'X1', 'X2', 'X3', 'X4', 'X5', 'X6', 'X7', 'X8',
] as const;
export type Suite = (typeof SUITES)[number];

/** The action catalog's areas (v2 page, "The action catalog"). */
export const AREAS = ['app', 'window', 'desktop', 'pointer', 'key', 'element', 'menu', 'tab', 'clip', 'read', 'see', 'system'] as const;
export type Area = (typeof AREAS)[number];

/** A target: a window, an element in it (by id or label), or a point. Ids are the helpers' integers:
    window_id a CGWindowID / HWND, element_id the element table's `n` (valid only in `table_id`). */
export interface Target {
  app?: string;
  window_id?: number;
  window_title?: string;
  /** The stable Space id (macOS renumbers desktops by recent use); `desktop` is the number said. */
  space_id?: number;
  desktop?: number;
  table_id?: string;
  element_id?: number;
  label?: string;
  role?: string;
  point?: { x: number; y: number };
}

/** One primitive the executor runs. `kind` is `<area>.<verb>` from the shared catalog (cowork-server
    evals/voice_agent/datasets/v2/action_catalog.schema.json): window.minimize, key.shortcut, tab.new… */
export type Lane = 'fg' | 'bg' | 'present';
export interface Action {
  id?: string;
  lane?: Lane;
  kind: string;
  args?: Record<string, unknown>;
  target?: Target;
  source?: 'planner' | 'resolver' | 'person';
  /** Ids that must be done first, in any lane. */
  after?: string[];
  goal_id?: string;
  plan_v?: number;
  timeout_ms?: number;
  safe_points?: 'none' | 'chunks' | 'release' | 'any';
  expect?: AfterState;
  confirm?: 'ask_before' | null;
}

export type ResultStatus = 'done' | 'failed' | 'stopped' | 'obsolete';
export interface ActionResult {
  id: string;
  status: ResultStatus;
  ms: number;
  error?: string;
  front?: { app: string; window_id?: number; title?: string; space_id?: number };
  changed?: { elements_added?: number; elements_removed?: number; focus?: string; selection?: string; url?: string };
  screenshot_ref?: string;
}

export type QueueOpName = 'append' | 'replace' | 'interrupt' | 'clear' | 'kill';
export interface QueueOp { op: QueueOpName; lane?: Lane; actions?: Action[]; reason?: string; by?: string }

/** What should be true afterwards. Every field is optional; the scorer checks only what is given. */
export interface AfterState {
  front_app?: string;
  front_window_title?: string;
  /** The window raised, by id ("stay" when nothing should move). */
  raised?: number | 'stay';
  field?: { label: string; value?: string; value_len?: number };
  clipboard?: string;
  tab_count_delta?: number;
  url_contains?: string;
  terminal_contains?: string;
  space?: number;
  minimized?: boolean;
  no_action?: boolean;
  questions_max?: number;
  /** E3: every action's result, in the order they came, as "<id>:<status>". */
  results?: string[];
  /** E3: the queue at a moment: the current action's id and the pending ids. */
  snapshots?: { at_ms: number; current: string | null; pending: string[] }[];
  /** Q3: a kill's or interrupt's stopped result comes within this many ms. */
  stop_ms_max?: number;
  /** Q6: each pair [a, b]: a is done before b starts. */
  order?: [string, string][];
  /** Q2: an action's progress topic is updated at least n times. */
  progress_min?: { id: string; n: number }[];
  /** Q1: the tick rate in simulated time, and the most work in one tick (wall clock). */
  tick?: { hz_min: number; work_ms_max: number; for_ms: number };
  /** Q4, Q7: what a reader created at the start and read at at_ms yields (say lines' texts). */
  reads?: { at_ms: number; says: string[] }[];
  /** Q5: a reader that reads only every read_every_ms gets every event, in order, and status gives the newest value. */
  slow_reader?: { read_every_ms: number; key: string };
  /** Q3: no action that can't stop halfway (safe_points none) ends stopped. */
  no_half_done?: boolean;
  /** E3: the step ran blind (false) or was caught before it reached the helper (true). */
  caught?: boolean;
}

/** The world a case starts in: the helper's window answer (contract v1.8+), focus history, attention. */
export interface World {
  windows?: Record<string, unknown>;
  focus_history?: { app: string; window: string; space?: number }[];
  attention?: Record<string, unknown>;
  apps?: { name: string; path?: string; bundle?: string }[];
  default_browser?: string;
  /** A named live stage the harness builds (live/stages.mjs): its own windows and run-folder pages. */
  stage?: string;
}

/** One timed event in a case: speech, pointing, a selection, a window brought up by the harness, a wait. */
export interface CaseEvent {
  at_ms: number;
  kind: 'say' | 'point' | 'select' | 'raise' | 'wait' | 'change' | 'queue' | 'world';
  text?: string;
  /** For kind 'queue' (E3): the operation applied at at_ms. */
  op?: QueueOp;
  target?: Target;
  ms?: number;
}

export interface Case {
  id: string;
  suite: Suite;
  level: 1 | 2 | 3 | 4 | 5;
  title: string;
  platform?: ('mac' | 'win')[];
  /** Offline (recorded state, CI), live (the harness on its own windows), or both. */
  mode: ('offline' | 'live')[];
  given?: World;
  /** The words, for a one-line case. */
  say?: string;
  events?: CaseEvent[];
  /** The resolver's / planner's expected output, when the case scores it. */
  actions?: Action[];
  queue?: QueueOp[];
  route?: 'command' | 'goal' | 'question' | 'amend' | 'stop' | 'small_talk';
  expect?: AfterState;
  /** The pass bar this case counts toward, by metric (ticket "Evaluations"). */
  bars?: Record<string, number>;
  tags?: string[];
  /** How v1 runs it, for the baseline: a helper command through main's act path, a main op, or nothing. */
  v1?: { path: 'helper' | 'main' | 'none'; commands?: Record<string, unknown>[]; op?: string; input?: Record<string, unknown> };
  /** Built from a case in another suite (X1 from R1/R2, X2 from P2…): its suite id. */
  x_from?: string;
}

const LEVELS = new Set([1, 2, 3, 4, 5]);
const SUITE_SET = new Set<string>(SUITES);
const ID = /^[A-Z]\d-[a-z0-9-]{2,60}$/;

/** Problems with one case ([] when it is valid). */
export function caseProblems(value: unknown): string[] {
  const c = (value && typeof value === 'object' ? value : {}) as Partial<Case>;
  const out: string[] = [];
  if (typeof c.id !== 'string' || !ID.test(c.id)) out.push(`bad id ${String(c.id)}`);
  if (!c.suite || !SUITE_SET.has(c.suite)) out.push(`bad suite ${String(c.suite)}`);
  if (c.id && c.suite && !c.id.startsWith(`${c.suite}-`)) out.push(`id ${c.id} is not in ${c.suite}`);
  if (!LEVELS.has(Number(c.level))) out.push(`bad level ${String(c.level)}`);
  if (typeof c.title !== 'string' || !c.title) out.push('no title');
  if (!Array.isArray(c.mode) || !c.mode.length || c.mode.some((m) => m !== 'offline' && m !== 'live')) out.push('bad mode');
  for (const a of c.actions ?? []) if (!a || typeof a.kind !== 'string' || !/^[a-z]+\.[a-z_]+$/.test(a.kind)) out.push(`bad action kind ${String(a?.kind)}`);
  for (const q of c.queue ?? []) if (!['append', 'replace', 'interrupt', 'clear', 'kill'].includes(q?.op)) out.push(`bad queue op ${String(q?.op)}`);
  return out;
}

/** Parses a JSONL dataset; throws on the first bad line, naming it. */
export function parseCases(text: string, name = 'dataset'): Case[] {
  const cases: Case[] = [];
  const ids = new Set<string>();
  text.split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    let value: unknown;
    try { value = JSON.parse(line); } catch { throw new Error(`${name}:${i + 1}: not JSON`); }
    const problems = caseProblems(value);
    if (problems.length) throw new Error(`${name}:${i + 1}: ${problems.join('; ')}`);
    const c = value as Case;
    if (ids.has(c.id)) throw new Error(`${name}:${i + 1}: duplicate id ${c.id}`);
    ids.add(c.id);
    cases.push(c);
  });
  return cases;
}

/** p-th percentile (0–100) of the numbers given, or null. */
export function percentile(values: number[], p: number): number | null {
  const xs = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!xs.length) return null;
  const at = Math.min(xs.length - 1, Math.max(0, Math.ceil((p / 100) * xs.length) - 1));
  return xs[at];
}

/** One suite's score: passed out of total, by level, and against its bar. */
export interface SuiteScore { suite: string; passed: number; total: number; rate: number; by_level: Record<string, [number, number]>; bar?: number; meets?: boolean; extra?: Record<string, unknown> }

export function scoreSuite(suite: string, results: { level: number; pass: boolean }[], bar?: number, extra?: Record<string, unknown>): SuiteScore {
  const by_level: Record<string, [number, number]> = {};
  for (const r of results) {
    const k = `L${r.level}`;
    by_level[k] ??= [0, 0];
    by_level[k][1] += 1;
    if (r.pass) by_level[k][0] += 1;
  }
  const passed = results.filter((r) => r.pass).length;
  const rate = results.length ? passed / results.length : 0;
  return { suite, passed, total: results.length, rate, by_level, ...(bar === undefined ? {} : { bar, meets: rate >= bar }), ...(extra ? { extra } : {}) };
}
