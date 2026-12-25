/*
 * The canvas and the voice feed (ENG-5836 P4/V2/V3): Cowork's floating widget windows and the one
 * feed of the call's cards, as a model the window backend follows. Widgets are frameless, never take
 * focus while the person types, and are shown inactive; each is a card in the feed, which groups cards
 * by project (the card's, else its goal's, else "Unsorted"), folds old ones, and clears on request.
 * Window actions on a widget (window.move/resize/tile/maximize/close/focus by its window id) go here,
 * not to the helper: main moves its own windows.
 * The spec (tests/voice-computer/lib/canvas-spec.ts) scores this model with the V2 and V3 cases.
 */

/** A catalog action as the canvas takes it. */
export interface CanvasAction { kind: string; args?: Record<string, unknown>; target?: { window_id?: number } }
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
  | { op: 'act'; action: CanvasAction };

export interface WidgetCanvas {
  apply(op: CanvasOp, ctx: CanvasContext): { ok: boolean; error?: string };
  act(action: CanvasAction, ctx: CanvasContext): { ok: boolean; error?: string };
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

export const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** The reference canvas: the smallest one that meets the rules above. */
/** The canvas model over a display's work area. */
export const createCanvasModel: CanvasFactory = (display) => {
  const wins = new Map<number, WidgetWindowStub>();
  const cards: FeedCard[] = [];
  const goalProject = new Map<string, string>();
  const focuses: { id: number; typing: boolean }[] = [];
  const target = (a: CanvasAction) => (a.target?.window_id !== undefined ? wins.get(a.target.window_id) : undefined);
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


/** One goal's card in the voice feed, from the context store: what was asked and how it went. */
/** `tier` (draft.12): who served the goal: act (the screen), think (an answer from the screen), agent (Anton). */
export interface GoalCard extends FeedCard { text: string; status: 'working' | 'done' | 'failed' | 'asked'; steps: number; final?: boolean; tier?: 'act' | 'think' | 'agent'; after?: string }
/** The call's goals as feed cards (one per goal, in order), from the store's goal, action and result events. */
export function cardsFromStore(events: { id?: string; kind: string; at_ms: number; goal_id?: string; text?: string; result?: unknown; status?: unknown; feed?: unknown; tier?: unknown; after?: unknown }[]): GoalCard[] {
  const cards = new Map<string, GoalCard>();
  for (const e of events) {
    // What Anton told or showed the person with no call to say it on (voice-anton.ts): a card of its own.
    if (e.kind === 'anton' && e.feed === true) {
      const key = `anton-${e.id ?? e.at_ms}`;
      cards.set(key, { id: key, goal_id: '', t: e.at_ms, kind: 'tell', text: String(e.text ?? ''), status: 'done', steps: 0 });
      continue;
    }
    if (!e.goal_id) continue;
    // The tier the server routed the goal to (draft.12): a label on its card.
    if (e.kind === 'goal' && cards.has(e.goal_id) && TIERS.has(String(e.tier))) {
      cards.get(e.goal_id)!.tier = e.tier as GoalCard['tier'];
      continue;
    }
    // How a goal ended (the planner's last word on it, `status`): never guessed from a step, so a goal whose
    // first step worked and whose second failed is never "Done". Older stores have only steps: those as before.
    if (e.kind === 'goal' && cards.has(e.goal_id) && FINAL.has(String(e.status))) {
      const card = cards.get(e.goal_id)!;
      card.status = e.status as GoalCard['status'];
      card.final = true;
      continue;
    }
    // A compound request's later part (draft.13) names the goal it follows: one group on the feed.
    if (e.kind === 'goal' && !cards.has(e.goal_id)) cards.set(e.goal_id, { id: `card-${e.goal_id}`, goal_id: e.goal_id, t: e.at_ms, kind: 'goal', text: String(e.text ?? ''), status: 'working', steps: 0, ...(typeof e.after === 'string' && e.after ? { after: e.after } : {}) });
    const card = cards.get(e.goal_id);
    if (!card || e.kind !== 'result') continue;
    const status = String((e.result as { status?: unknown } | undefined)?.status ?? '');
    card.steps += 1;
    if (card.final) continue;
    if (status === 'asked') card.status = 'asked';
    else if (status === 'failed' || status === 'done') card.status = 'working';
  }
  return [...cards.values()].map(({ final: _final, ...card }) => card);
}
const FINAL = new Set(['done', 'failed', 'asked']);
const TIERS = new Set(['act', 'think', 'agent']);
