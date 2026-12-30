/*
 * V2 and V3: the canvas (floating widget windows) and the voice feed, as a spec the Phase 4/7 canvas
 * must pass (ENG-5836 "6. Seeing results"). The canvas plugs in through `CanvasFactory`. Until then,
 * `referenceCanvas` proves the spec is coherent, and `v1Canvas` models today's app for the baseline:
 * no widget windows, and every result a new task in the default project.
 *
 * Widget windows are frameless BrowserWindow stubs, registered in the world model with
 * `cowork_widget: true`. The rules:
 *  - A widget shows without taking focus (showInactive): never while the person types, and never
 *    as a side effect of a move, a resize or a tile.
 *  - window.move / window.resize / window.tile / window.maximize act on the widget the target names
 *    (window_id); the bounds stay inside the display's work area (clamped, the size kept when it can be).
 *  - window.tile {side} takes half the work area; two widgets tiled left and right sit side by side.
 *  - window.close closes the window, and its card stays in the feed. "Clear widgets" closes them all.
 *  - window.focus focuses a widget only when the person isn't typing; otherwise it's refused and nothing changes.
 *  - A widget tied to an abandoned goal is dimmed (stale) and stays open, unless the person closes it.
 *  - The feed is one list of cards, grouped by project (the card's, else its goal's, else "Unsorted").
 *    Cards older than FOLD_AFTER_MS fold. "Clear the feed" removes every card. "Keep only today"
 *    removes cards from before the local day's start.
 */
import type { Case } from './format';
import { createCanvasModel, sameRect, type CanvasContext, type CanvasFactory, type CanvasOp, type FeedCard, type Rect } from '../../../src/main/voice-canvas';

export type { CanvasContext, CanvasFactory, CanvasOp, FeedCard, FeedGroup, Rect, ShowRequest, WidgetCanvas, WidgetWindowStub } from '../../../src/main/voice-canvas';
export { FOLD_AFTER_MS } from '../../../src/main/voice-canvas';

/** The reference is the product's model (src/main/voice-canvas.ts): V2 and V3 score it. */
export const referenceCanvas: CanvasFactory = (display) => createCanvasModel(display);

/** v1 modelled: no widget windows; a result is a new task in the default project (sendFromCall); no feed to tidy. */
export const v1Canvas: CanvasFactory = () => {
  const tasks: FeedCard[] = [];
  return {
    apply(op) {
      if (op.op === 'show') { tasks.push({ id: op.widget.card_id, goal_id: op.widget.goal_id, t: op.widget.t, kind: 'task' }); return { ok: true }; }
      if (op.op === 'card') { tasks.push({ ...op.card, project: undefined }); return { ok: true }; }
      if (op.op === 'clear_feed' || op.op === 'keep_today' || op.op === 'clear_widgets') return { ok: false, error: 'v1 has no feed or widgets' };
      return { ok: true };
    },
    act: () => ({ ok: false, error: 'v1 has no widget windows' }),
    windows: () => [],
    // Every result is its own task in the default project, never folded or grouped.
    feed: () => (tasks.length ? [{ project: 'Default project', cards: tasks.map((t) => ({ id: t.id, folded: false })) }] : []),
    focusLog: () => [],
  };
};

/** What a V case expects of the canvas afterwards. */
export interface CanvasExpect {
  windows?: { id: number; bounds?: Rect; open?: boolean; focused?: boolean; stale?: boolean }[];
  window_count?: number;
  side_by_side?: [number, number];
  groups?: { project: string; cards: string[] }[];
  folded?: string[];
  feed_count?: number;
  /** No focus change while the person typed, and every widget shown inactive. */
  no_focus_steal?: boolean;
  /** Ops or actions that must be refused. */
  refused?: number;
}
export interface CanvasGiven { display: Rect; now: number; ops?: CanvasOp[] }

export interface CanvasOutcome { id: string; level: number; pass: boolean; why: string }

/** Runs one V2/V3 case: its `given.canvas.ops`, then its `actions`, then checks `expect.canvas`. */
export function runCanvasCase(c: Case, factory: CanvasFactory): CanvasOutcome {
  const given = (c.given as { canvas?: CanvasGiven } | undefined)?.canvas;
  const expect = (c.expect as { canvas?: CanvasExpect } | undefined)?.canvas ?? {};
  const problems: string[] = [];
  if (!given) return { id: c.id, level: c.level, pass: false, why: 'no given.canvas' };
  const canvas = factory(given.display);
  const ctx: CanvasContext = { typing: false, now: given.now };
  let refused = 0;
  for (const op of given.ops ?? []) {
    if (op.op === 'typing') { ctx.typing = op.on; continue; }
    if (op.op === 'wait') { ctx.now += op.ms; continue; }
    if (op.op === 'act') { if (!canvas.act(op.action, ctx).ok) refused += 1; continue; }
    if (!canvas.apply(op, ctx).ok) refused += 1;
  }
  for (const a of c.actions ?? []) {
    if (!canvas.act(a, ctx).ok) refused += 1;
  }
  const wins = canvas.windows();
  for (const want of expect.windows ?? []) {
    const got = wins.find((w) => w.id === want.id);
    if (want.open === false) { if (got) problems.push(`widget ${want.id} still open`); continue; }
    if (!got) { problems.push(`widget ${want.id} not open`); continue; }
    if (want.bounds && !sameRect(got.bounds, want.bounds)) problems.push(`widget ${want.id} at ${JSON.stringify(got.bounds)}, wanted ${JSON.stringify(want.bounds)}`);
    if (want.focused !== undefined && got.focused !== want.focused) problems.push(`widget ${want.id} focused ${got.focused}`);
    if (want.stale !== undefined && got.stale !== want.stale) problems.push(`widget ${want.id} stale ${got.stale}`);
  }
  if (expect.window_count !== undefined && wins.length !== expect.window_count) problems.push(`${wins.length} widgets open, wanted ${expect.window_count}`);
  if (expect.side_by_side) {
    const [l, r] = expect.side_by_side.map((id) => wins.find((w) => w.id === id));
    const ok = l && r && l.bounds.x + l.bounds.width <= r.bounds.x && l.bounds.y === r.bounds.y && l.bounds.height === r.bounds.height;
    if (!ok) problems.push('not side by side');
  }
  const feed = canvas.feed(ctx);
  if (expect.groups) {
    const got = feed.map((g) => ({ project: g.project, cards: g.cards.map((x) => x.id) }));
    if (JSON.stringify(got) !== JSON.stringify(expect.groups)) problems.push(`feed ${JSON.stringify(got)}, wanted ${JSON.stringify(expect.groups)}`);
  }
  if (expect.folded) {
    const folded = feed.flatMap((g) => g.cards.filter((x) => x.folded).map((x) => x.id)).sort();
    if (folded.join(',') !== [...expect.folded].sort().join(',')) problems.push(`folded ${folded.join(',')}, wanted ${expect.folded.join(',')}`);
  }
  if (expect.feed_count !== undefined) {
    const n = feed.reduce((s, g) => s + g.cards.length, 0);
    if (n !== expect.feed_count) problems.push(`${n} cards, wanted ${expect.feed_count}`);
  }
  if (expect.no_focus_steal) {
    if (canvas.focusLog().some((f) => f.typing)) problems.push('a widget took focus while the person typed');
    if (wins.some((w) => !w.shown_inactive || (w.focused && ctx.typing))) problems.push('a widget was shown active');
  }
  if (expect.refused !== undefined && refused !== expect.refused) problems.push(`${refused} refused, wanted ${expect.refused}`);
  return { id: c.id, level: c.level, pass: !problems.length, why: problems.join('; ') };
}
