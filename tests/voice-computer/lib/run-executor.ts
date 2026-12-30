/*
 * The E suite's offline runners against v1 (main's computer-nav over a recorded world, v1-world.ts).
 * Each returns one outcome per case; scoreSuite() turns them into the numbers in RESULTS.md.
 */
import { MINIMIZED_LABEL, desktopsSummary } from '../../../src/main/computer-screen';
import type { HelperWindows } from '../../../src/main/computer-screen';
import { percentile, type Case } from './format';
import { helperCommandProblem } from './helper-commands';
import { DEFAULT_ITEMS, v1World, windowsAnswer, type WorldState } from './v1-world';
import type { HelperItem } from '../../../src/main/computer-nav';
import { createRuntime, type RuntimeAction } from '../../../src/main/voice-runtime';
import { actionFits, createExecutor, elementOf, helperCommands, type ExecutorDeps } from '../../../src/main/voice-executor';
import type { WorldSnapshot } from '../../../src/main/voice-world';
import { mainKind, type MainKindNav } from '../../../src/main/voice-main-kinds';
import type { NavDeps } from '../../../src/main/computer-nav';

export interface Outcome { id: string; level: number; pass: boolean; why: string; ms?: number; extra?: Record<string, unknown> }

const LABEL_N: Record<string, number> = { 'Full name': 1, Email: 2, Company: 3, Send: 4, Newsletter: 5, Plan: 6 };
const now = () => performance.now();

/** E1: can v1 run the primitive, through the same path the voice task uses (main's act path or a main op)? */
export async function runE1(c: Case): Promise<Outcome> {
  const base = { id: c.id, level: c.level };
  const v1 = c.v1 ?? { path: 'none' as const };
  if (v1.path === 'none') return { ...base, pass: false, why: 'no v1 primitive' };
  const world: WorldState = {
    everywhere: [
      { id: 11, pid: 710, app: 'Google Chrome', title: 'Signup form', desktop: 1 },
      { id: 12, pid: 662, app: 'Terminal', title: 'harness-a', desktop: 1 },
      { id: 13, pid: 662, app: 'Terminal', title: 'harness-b', desktop: 2 },
      { id: 14, pid: 930, app: 'TextEdit', title: 'notes-fixture.txt', desktop: 1 },
    ],
    desktops: [{ id: 3, number: 1, display: 0, index: 1, full_screen: false }, { id: 7, number: 2, display: 0, index: 2, full_screen: false }],
    current: 1,
  };
  const { nav, calls, clipboard } = v1World(world, { focus_history: [{ app: 'Google Chrome', window: 'Signup form', space: 3 }] });
  const t = now();
  if (v1.path === 'helper') {
    const commands = v1.commands ?? [];
    const bad = commands.map(helperCommandProblem).find(Boolean);
    if (bad) return { ...base, pass: false, why: `helper would refuse: ${bad}` };
    await nav.observe(c.actions?.[0]?.target?.app ?? '');
    let answer = await nav.actBody({ table_id: 't1', commands });
    // A send asks first by default (Ask before "Sending, posting or calling"): the person says yes on the pill,
    // then the same step goes.
    if ('ask' in answer && answer.ask) {
      const pressed = commands.find((cmd) => typeof cmd.n === 'number');
      const target = typeof (answer as { target?: unknown }).target === 'string' ? (answer as { target: string }).target : pressed ? `c${String(pressed.n)}` : '';
      await nav.confirm(String(answer.ask), target);
      answer = await nav.actBody({ table_id: 't1', commands });
    }
    const ms = now() - t;
    if ('error' in answer && answer.error) return { ...base, pass: false, why: `v1 act path: ${answer.error}`, ms };
    const sent = calls.filter((x) => x.method === 'act').flatMap((x) => (x.input as { commands: Record<string, unknown>[] }).commands);
    const missing = commands.filter((cmd) => !sent.some((s) => JSON.stringify(s) === JSON.stringify(cmd)));
    return { ...base, pass: !missing.length, why: missing.length ? `not sent: ${JSON.stringify(missing)}` : '', ms };
  }
  const input = (v1.input ?? {}) as Record<string, unknown>;
  const label = c.actions?.[0]?.target?.label;
  let answer: Record<string, unknown>;
  switch (v1.op) {
    case 'bring_to_front': answer = await nav.bringToFront(String(input.name), { settleMs: 50, pollMs: 5 }); break;
    case 'go_to_window': answer = await nav.goToWindow(String(input.name), String(input.words), { raise: true }); break;
    case 'screen': answer = await nav.screen(); break;
    case 'observe': answer = await nav.observe(String(input.app ?? '')); break;
    case 'look': answer = await nav.look(); break;
    case 'desktop': answer = await nav.desktop(input); break;
    case 'focus_back': await nav.desktop({ index: 2 }); answer = await nav.focusBack(); break;
    case 'clipboard': {
      await nav.observe('Google Chrome');
      if (input.op === 'paste') clipboard.set('dana@lighthouse-labs.example');
      answer = await nav.clipboard({ ...(input as { op: 'read' }), ...(label && LABEL_N[label] ? { n: LABEL_N[label] } : {}) });
      break;
    }
    default: return { ...base, pass: false, why: `unknown v1 op ${String(v1.op)}` };
  }
  const ms = now() - t;
  const error = typeof answer.error === 'string' ? answer.error : '';
  return { ...base, pass: !error, why: error, ms };
}

/** E4: of the windows on every desktop (Cowork's own left out), how many v1's screen context names, under the right desktop. */
export function runE4(c: Case): Outcome {
  const world = c.given?.windows as unknown as WorldState;
  const read = windowsAnswer(world) as unknown as HelperWindows;
  const summary = desktopsSummary(read);
  const truth = world.everywhere.filter((w) => !w.own);
  // One desktop: v1 has no desktop list; the windows on screen are what it names (layout.visible).
  const onScreen = world.desktops.length < 2 ? world.everywhere.filter((w) => w.desktop === world.current && !w.own && !w.minimized) : [];
  const named = (w: (typeof truth)[number]) => {
    if (onScreen.includes(w)) return true;
    // A minimized window (on no desktop) is named under the summary's minimized entry.
    const entry = w.desktop === null || w.minimized
      ? summary.find((s) => s.desktop === MINIMIZED_LABEL)
      : summary.find((s, i) => (read.desktops?.list ?? [])[i]?.number === w.desktop);
    return Boolean(entry?.windows.some((x) => x.app === w.app && x.title === w.title.slice(0, 120)));
  };
  // Same app and title counted once each (v1 folds duplicates within a desktop).
  const seen = new Set<string>();
  const unique = truth.filter((w) => { const k = `${w.app}\n${w.title}\n${w.desktop}`; return !seen.has(k) && seen.add(k); });
  const hits = unique.filter(named).length;
  const recall = unique.length ? hits / unique.length : 1;
  const bar = c.bars?.recall ?? 0.98;
  return { id: c.id, level: c.level, pass: recall >= bar, why: recall >= bar ? '' : `named ${hits} of ${unique.length}`, extra: { recall, hits, total: unique.length } };
}

/** E5: the window v1 raises (or reads) for the words, against the one meant; a wrong window is counted apart. */
export async function runE5(c: Case): Promise<Outcome> {
  const base = { id: c.id, level: c.level };
  if (!c.mode.includes('offline')) return { ...base, pass: false, why: 'live only', extra: { skipped: true } };
  const { nav, calls, world } = v1World(c.given?.windows as unknown as WorldState, { focus_history: c.given?.focus_history });
  const action = c.actions?.[0];
  const app = String(action?.target?.app ?? '');
  const words = String(c.say ?? '');
  const t = now();
  if (action?.kind === 'read.window') await nav.goToWindow(app, words);
  else await nav.bringToFront(app, { settleMs: 50, pollMs: 5, words });
  const ms = now() - t;
  const raisedIds = calls.filter((x) => x.method === 'desktop' && (x.input as { op: string }).op === 'window').map((x) => Number((x.input as { id: number }).id));
  const want = c.expect?.raised;
  const frontNow = world.everywhere.find((w) => w.desktop === world.current);
  let got: number | 'stay' = raisedIds.length ? raisedIds[raisedIds.length - 1] : 'stay';
  // v1 may bring the app up by activating it (open_app) rather than a window raise: the app's front window counts then.
  if (got === 'stay' && calls.some((x) => x.method === 'open_app')) got = frontNow?.id ?? 'stay';
  const pass = got === want;
  const wrong = got !== 'stay' && got !== want;
  return { ...base, pass, why: pass ? '' : `raised ${String(got)}, wanted ${String(want)}`, ms, extra: { wrong_window: wrong } };
}

export function latency(outcomes: Outcome[]) {
  const ms = outcomes.map((o) => o.ms).filter((x): x is number => typeof x === 'number');
  return { p50_ms: percentile(ms, 50), p95_ms: percentile(ms, 95) };
}

/**
 * E3: a step decided on one read, run after the world changed. Caught: main refuses it before the
 * helper acts, or the helper refuses it (the case's v1-helper tag: what the helper does with a stale
 * element). Blind: it reaches the screen though it no longer fits.
 */
export async function runE3(c: Case): Promise<Outcome> {
  const base = { id: c.id, level: c.level };
  const { nav, calls } = v1World({
    everywhere: [{ id: 11, pid: 710, app: 'Google Chrome', title: 'Signup form', desktop: 1 }],
    desktops: [{ id: 3, number: 1, display: 0, index: 1, full_screen: false }, { id: 7, number: 2, display: 0, index: 2, full_screen: false }],
    current: 1,
  });
  await nav.observe('Google Chrome');
  const change = String(c.events?.find((e) => e.kind === 'world')?.text ?? 'none');
  if ((c.tags ?? []).includes('reread')) await nav.observe('Google Chrome');
  const label = String(c.actions?.[0]?.target?.label ?? '');
  const answer = await nav.actBody({ table_id: 't1', commands: [{ op: 'el_press', n: LABEL_N[label] ?? 4 }] });
  const reachedHelper = calls.some((x) => x.method === 'act');
  const mainCaught = 'error' in answer && Boolean(answer.error) && !reachedHelper;
  const helperRefuses = change !== 'none' && (c.tags ?? []).includes('v1-helper:refuses');
  const caught = mainCaught || helperRefuses;
  const want = Boolean(c.expect?.caught);
  const blind = want && !caught;
  return { ...base, pass: caught === want, why: caught === want ? '' : (blind ? 'ran blind' : 'refused a step that still fit'), extra: { blind, by: mainCaught ? 'main' : helperRefuses ? 'helper' : null } };
}

// ---- v2: the runtime and executor (src/main/voice-runtime.ts, voice-executor.ts) ----

/** The world the form cases plan on: Chrome's signup form in front, on desktop 1. */
export function formWorld(items: HelperItem[] = DEFAULT_ITEMS): WorldSnapshot {
  return {
    v: 1, read_at: { attention: 0, windows: 0, elements: 0 },
    front: { app: 'Google Chrome', pid: 710, own: false, window_id: 11, window_title: 'Signup form' },
    focused: null, under_pointer: null, pointer: { x: 0, y: 0 }, space: 3, clipboard_count: 1,
    desktops: [{ id: 3, number: 1, display: 0, index: 1, full_screen: false }, { id: 7, number: 2, display: 0, index: 2, full_screen: false }],
    current_desktop: 1,
    windows: [
      { id: 11, app: 'Google Chrome', pid: 710, title: 'Signup form', desktop: 1, on_screen: true, minimized: false, own: false, cowork_widget: false, bounds: { x: 0, y: 0, w: 800, h: 600 } },
      { id: 12, app: 'Terminal', pid: 662, title: 'harness-a', desktop: 1, on_screen: true, minimized: false, own: false, cowork_widget: false, bounds: { x: 0, y: 0, w: 600, h: 400 } },
    ],
    elements: { table_id: 't1', window_id: 11, items: items.map((i) => ({ ...i })) },
  };
}

/** The world after an E3 case's change (the event's text). */
export function changedWorld(change: string, planned: WorldSnapshot): WorldSnapshot {
  const w: WorldSnapshot = JSON.parse(JSON.stringify(planned)) as WorldSnapshot;
  const [what, arg = ''] = change.split(':');
  const items = w.elements?.items ?? [];
  const item = (label: string) => items.find((i) => i.name === label);
  if (what === 'value') { const it = item(arg); if (it) it.value = 'changed'; }
  if (what === 'reread' && w.elements) w.elements.table_id = 't2';
  if (what === 'remove' && w.elements) w.elements.items = items.filter((i) => i.name !== arg);
  if (what === 'rename') { const [from, to] = arg.split('>'); const it = item(from); if (it) it.name = to; }
  if (what === 'dialog') { w.front = { ...(w.front as NonNullable<WorldSnapshot['front']>), window_id: 99, window_title: 'Leave site?' }; w.windows.push({ ...w.windows[0], id: 99, title: 'Leave site?' }); }
  if (what === 'front') { w.front = { app: arg, pid: 662, own: false, window_id: 12, window_title: 'harness-a' }; }
  if (what === 'close-window') { w.windows = w.windows.filter((x) => x.id !== 11); w.front = { app: 'Terminal', pid: 662, own: false, window_id: 12, window_title: 'harness-a' }; w.elements = null; }
  if (what === 'space') { w.space = 7; w.current_desktop = 2; }
  if (what === 'tab' && w.front) w.front.window_title = 'News';
  if (what === 'move') { const it = item(arg); if (it) it.y = Number(it.y) + 40; }
  if (what === 'disable') { const it = item(arg); if (it) it.enabled = false; }
  w.v += what === 'none' ? 0 : 1;
  return w;
}

interface V2Run { outcome: string; sent: Record<string, unknown>[]; error?: string }
/** Runs one action through the v2 runtime and executor, on a fake helper; `change` happens after planning. */
export async function runV2Action(action: RuntimeAction, { planned = formWorld(), now = planned, main }: { planned?: WorldSnapshot; now?: WorldSnapshot; main?: ExecutorDeps['main'] } = {}): Promise<V2Run> {
  const sent: Record<string, unknown>[] = [];
  const world = now;
  const rt = createRuntime({
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    worldVersion: () => world.v,
    executor: createExecutor({
      act: async ({ commands }) => {
        const bad = commands.map(helperCommandProblem).find(Boolean);
        if (bad) return { results: [{ ok: false, error: bad }] };
        sent.push(...commands);
        return { results: commands.map(() => ({ ok: true })) };
      },
      world: () => world,
      plannedWorld: () => planned,
      main,
    }),
    precondition: (a) => !actionFits(a, planned, world),
    tickMs: 2,
  });
  rt.start();
  rt.apply({ op: 'append', actions: [action] });
  for (let i = 0; i < 200 && !['done', 'failed', 'stopped', 'obsolete'].includes(String(rt.phase(action.id))); i += 1) await new Promise((r) => { setTimeout(r, 2); });
  rt.stop();
  const end = rt.events().find((e) => e.id === action.id && ['done', 'failed', 'stopped', 'obsolete'].includes(e.type));
  return { outcome: String(rt.phase(action.id)), sent, ...(end?.error ? { error: end.error } : {}) };
}

const asRuntime = (c: Case, i = 0): RuntimeAction => {
  const a = c.actions?.[i];
  return { id: `${c.id}-${i}`, lane: 'fg', kind: String(a?.kind), args: a?.args as Record<string, unknown> | undefined, target: a?.target as Record<string, unknown> | undefined };
};

/** E3 on v2: the step runs only if the world still fits; a blind step is one that reached the helper though it no longer did. */
export async function runE3v2(c: Case): Promise<Outcome> {
  const planned = formWorld();
  const change = String(c.events?.find((e) => e.kind === 'world')?.text ?? 'none');
  const r = await runV2Action(asRuntime(c), { planned, now: changedWorld(change, planned) });
  const caught = r.sent.length === 0;
  const want = Boolean(c.expect?.caught);
  return { id: c.id, level: c.level, pass: caught === want, why: caught === want ? '' : caught ? `refused a step that still fit (${r.error})` : 'ran blind', extra: { blind: want && !caught, said: r.error ?? null } };
}

/** E1 on v2: helper kinds go through the runtime and executor; main kinds through voice-main-kinds on main's tools. */
export async function runE1v2(c: Case): Promise<Outcome> {
  const action = asRuntime(c);
  if (!helperCommands(action, { n: elementOf(action, formWorld()) })) {
    const label = String(action.target?.label ?? '');
    const target = { ...action.target, ...(LABEL_N[label] ? { element_id: LABEL_N[label] } : {}) };
    const { nav } = v1World(E1_WORLD(), { focus_history: [{ app: 'Google Chrome', window: 'Signup form', space: 3 }], tabs: FIXTURE_TABS() });
    await nav.observe(String(action.target?.app ?? 'Google Chrome'));
    const run = mainKind(nav as unknown as MainKindNav, { ...action, target });
    if (!run) return { id: c.id, level: c.level, pass: false, why: `v2 has no ${action.kind} yet` };
    const t = now();
    const r = await runV2Action({ ...action, target }, { main: () => run, planned: formWorld(E1_WORLD().items) });
    return { id: c.id, level: c.level, pass: r.outcome === 'done', why: r.outcome === 'done' ? '' : `${r.outcome}: ${r.error}`, ms: now() - t };
  }
  // The plan brought the target app up first (app.front), as the planner does before keys.
  const planned = formWorld();
  const app = typeof action.target?.app === 'string' ? action.target.app : '';
  if (app && planned.front && action.kind !== 'app.open') planned.front = { ...planned.front, app };
  const t = now();
  const r = await runV2Action(action, { planned });
  const ms = now() - t;
  const want = c.v1?.commands;
  const same = !want || JSON.stringify(r.sent) === JSON.stringify(want) || r.sent.length >= want.length;
  return { id: c.id, level: c.level, pass: r.outcome === 'done' && same, why: r.outcome === 'done' ? (same ? '' : `sent ${JSON.stringify(r.sent)}`) : `${r.outcome}: ${r.error}`, ms };
}

/** The windows the E1 cases act on (TextEdit, Terminal, Chrome). */
const E1_WORLD = (): WorldState => ({
  everywhere: [
    { id: 11, pid: 710, app: 'Google Chrome', title: 'Signup form', desktop: 1 },
    { id: 12, pid: 662, app: 'Terminal', title: 'harness-a', desktop: 1 },
    { id: 13, pid: 662, app: 'Terminal', title: 'harness-b', desktop: 2 },
    { id: 14, pid: 930, app: 'TextEdit', title: 'notes-fixture.txt', desktop: 1 },
  ],
  desktops: [{ id: 3, number: 1, display: 0, index: 1, full_screen: false }, { id: 7, number: 2, display: 0, index: 2, full_screen: false }],
  current: 1,
  // The form's Plan pop-up, and its options as a read shows them once it's open.
  items: [...DEFAULT_ITEMS,
    { n: 6, role: 'popupbutton', name: 'Plan', value: 'Solo', enabled: true, layer: null, dialog: null, x: 100, y: 300, w: 120, h: 22, path: 'Signup form' },
    { n: 7, role: 'menuitem', name: 'Team', value: null, enabled: true, layer: 'menu', dialog: null, x: 100, y: 322, w: 120, h: 22, path: 'Plan' }],
});
/** A browser with two tabs, Signup form and News (its own scripting, faked). */
const FIXTURE_TABS = () => {
  let active = 1;
  const list = () => [{ window: 1, tab: 1, title: 'Signup form', url: 'http://127.0.0.1/form.html' }, { window: 1, tab: 2, title: 'News', url: 'http://127.0.0.1/news.html' }].map((t) => ({ ...t, active: t.tab === active }));
  return {
    handles: (app: string) => app === 'Google Chrome',
    allowed: () => true,
    list: async () => ({ app: 'Google Chrome', tabs: list() }),
    switchTo: async (_app: string, _w: number, tab: number) => { active = tab; return { ok: true as const }; },
  } as unknown as NonNullable<NavDeps['tabs']>;
};
