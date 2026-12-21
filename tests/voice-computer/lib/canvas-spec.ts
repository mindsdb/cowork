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
import type { Action, Case } from './format';

export interface Rect { x: number; y: number; width: number; height: number }
export interface WidgetWindowStub {
  id: number;
  bounds: Rect;
  frameless: true;
  cowork_widget: true;
  focusable: boolean;
  shown_inactive: boolean;
  focused: boolean;
  stale: boolean;
  goal_id: string;
  card_id: string;
}
export interface FeedCard { id: string; goal_id: string; project?: string; t: number; kind: string; widget_id?: number }
export interface FeedGroup { project: string; cards: { id: string; folded: boolean }[] }
export interface CanvasContext { typing: boolean; now: number }
export interface ShowRequest { id: number; card_id: string; goal_id: string; project?: string; kind?: string; width: number; height: number; t: number }
/** Non-catalog canvas operations a case can apply. */
export type CanvasOp =
  | { op: 'show'; widget: ShowRequest }
  | { op: 'card'; card: FeedCard }
  | { op: 'clear_widgets' }
  | { op: 'clear_feed' }
  | { op: 'keep_today' }
  | { op: 'goal_abandoned'; goal_id: string }
  | { op: 'goal_project'; goal_id: string; project: string }
  | { op: 'typing'; on: boolean }
  | { op: 'wait'; ms: number }
  /** A catalog action at this point in the sequence (the case's `actions` run after every op). */
  | { op: 'act'; action: Action };

export interface WidgetCanvas {
  apply(op: CanvasOp, ctx: CanvasContext): { ok: boolean; error?: string };
  act(action: Action, ctx: CanvasContext): { ok: boolean; error?: string };
  windows(): WidgetWindowStub[];
  feed(ctx: CanvasContext): FeedGroup[];
  /** Every focus change the canvas made, with whether the person was typing then. */
  focusLog(): { id: number; typing: boolean }[];
}
export type CanvasFactory = (display: Rect) => WidgetCanvas;

export const FOLD_AFTER_MS = 30 * 60_000;
const DAY_MS = 24 * 3_600_000;

const clamp = (r: Rect, d: Rect): Rect => {
  const width = Math.min(Math.max(1, r.width), d.width);
  const height = Math.min(Math.max(1, r.height), d.height);
  return { x: Math.min(Math.max(r.x, d.x), d.x + d.width - width), y: Math.min(Math.max(r.y, d.y), d.y + d.height - height), width, height };
};

const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** The reference canvas: the smallest one that meets the rules above. */
export const referenceCanvas: CanvasFactory = (display) => {
  const wins = new Map<number, WidgetWindowStub>();
  const cards: FeedCard[] = [];
  const goalProject = new Map<string, string>();
  const focuses: { id: number; typing: boolean }[] = [];
  const target = (a: Action) => (a.target?.window_id !== undefined ? wins.get(a.target.window_id) : undefined);
  return {
    apply(op, ctx) {
      switch (op.op) {
        case 'show': {
          const w = op.widget;
          // Placed where it fits: the right edge of the work area, stacked by count.
          const n = wins.size;
          const bounds = clamp({ x: display.x + display.width - w.width - 24, y: display.y + 24 + n * 40, width: w.width, height: w.height }, display);
          wins.set(w.id, { id: w.id, bounds, frameless: true, cowork_widget: true, focusable: false, shown_inactive: true, focused: false, stale: false, goal_id: w.goal_id, card_id: w.card_id });
          if (!cards.some((c) => c.id === w.card_id)) cards.push({ id: w.card_id, goal_id: w.goal_id, project: w.project, t: w.t, kind: w.kind ?? 'widget', widget_id: w.id });
          return { ok: true };
        }
        case 'card': if (!cards.some((c) => c.id === op.card.id)) cards.push({ ...op.card }); return { ok: true };
        case 'clear_widgets': wins.clear(); return { ok: true };
        case 'clear_feed': cards.length = 0; return { ok: true };
        case 'keep_today': {
          const start = ctx.now - (ctx.now % DAY_MS);
          for (let i = cards.length - 1; i >= 0; i--) if (cards[i].t < start) cards.splice(i, 1);
          return { ok: true };
        }
        case 'goal_abandoned': for (const w of wins.values()) if (w.goal_id === op.goal_id) w.stale = true; return { ok: true };
        case 'goal_project': goalProject.set(op.goal_id, op.project); return { ok: true };
        default: return { ok: true };
      }
    },
    act(action, ctx) {
      const w = target(action);
      if (!w) return { ok: false, error: 'no such widget' };
      const args = (action.args ?? {}) as Record<string, number | string>;
      switch (action.kind) {
        case 'window.move': w.bounds = clamp({ ...w.bounds, x: Number(args.x), y: Number(args.y) }, display); return { ok: true };
        case 'window.resize': w.bounds = clamp({ ...w.bounds, width: Number(args.width), height: Number(args.height) }, display); return { ok: true };
        case 'window.maximize': w.bounds = { ...display }; return { ok: true };
        case 'window.tile': {
          const half = Math.floor(display.width / 2);
          w.bounds = { x: args.side === 'right' ? display.x + half : display.x, y: display.y, width: half, height: display.height };
          return { ok: true };
        }
        case 'window.close': wins.delete(w.id); return { ok: true };
        case 'window.focus': {
          if (ctx.typing) return { ok: false, error: 'the person is typing' };
          for (const o of wins.values()) o.focused = false;
          w.focused = true;
          focuses.push({ id: w.id, typing: ctx.typing });
          return { ok: true };
        }
        default: return { ok: false, error: `not a widget action: ${action.kind}` };
      }
    },
    windows: () => [...wins.values()].map((w) => ({ ...w, bounds: { ...w.bounds } })),
    feed(ctx) {
      const groups = new Map<string, FeedGroup>();
      for (const c of [...cards].sort((a, b) => a.t - b.t)) {
        const project = c.project ?? goalProject.get(c.goal_id) ?? 'Unsorted';
        if (!groups.has(project)) groups.set(project, { project, cards: [] });
        groups.get(project)?.cards.push({ id: c.id, folded: ctx.now - c.t > FOLD_AFTER_MS });
      }
      return [...groups.values()];
    },
    focusLog: () => [...focuses],
  };
};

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
