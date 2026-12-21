/*
 * The E suite's offline runners against v1 (main's computer-nav over a recorded world, v1-world.ts).
 * Each returns one outcome per case; scoreSuite() turns them into the numbers in RESULTS.md.
 */
import { MINIMIZED_LABEL, desktopsSummary } from '../../../src/main/computer-screen';
import type { HelperWindows } from '../../../src/main/computer-screen';
import { percentile, type Case } from './format';
import { helperCommandProblem } from './helper-commands';
import { v1World, windowsAnswer, type WorldState } from './v1-world';

export interface Outcome { id: string; level: number; pass: boolean; why: string; ms?: number; extra?: Record<string, unknown> }

const LABEL_N: Record<string, number> = { 'Full name': 1, Email: 2, Company: 3, Send: 4, Newsletter: 5 };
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
    const answer = await nav.actBody({ table_id: 't1', commands });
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
