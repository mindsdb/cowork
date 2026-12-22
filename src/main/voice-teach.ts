/*
 * Teach (ENG-5836 Phase 5): what the person shows while they speak, for the planner.
 *
 * - Anchors: "see this chart", "this is the revenue chart". The element they pointed at or selected
 *   when the words began, with the app, window, page, desktop, where it is on screen (the crop) and,
 *   for a selection, its kind and size only. Never the selected text. "This is the X" names it.
 * - Demonstration: "watch, I open the news". What they did, in order, each step aligned to the words
 *   it went with: focus, window, click, navigation, selection, scroll, shortcut keys, clipboard
 *   changes. Never typed text, a secure field's value, or what the clipboard holds (its count only).
 * - The hand-off: both go into the planner's `given` (anchors, demonstration) from the context store.
 *
 * Built from computer-attention's timeline (what the helper's `attention` reads while they speak) and
 * from input events where a source gives them. Pure: nav records into the store.
 */
import { DEICTIC, type AttentionEntry } from './computer-attention';

export interface Box { x: number; y: number; width: number; height: number }
export interface Anchor {
  id: string;
  name?: string;
  words: string;
  at_ms: number;
  app: string;
  window: string;
  window_id: number | null;
  url?: string;
  desktop: number | null;
  element: { role: string; label: string; bounds?: Box };
  selection?: { kind: 'text' | 'cells' | 'items'; chars: number };
  /** The part of the screen to keep as the anchor's picture: the element, with a margin. */
  crop?: Box;
}
export interface Utterance { t: number; text: string; end?: number }

const CROP_MARGIN = 16;
// Teaching words: pointing words, or "see", "look at", "this is".
const TEACHES = /\b(?:see|look|watch|remember)\b/i;
const NAMED = /\b(?:this is|that's|call (?:this|it)|name (?:this|it))\s+(?:the|my|our)?\s*([\p{L}\p{N}][\p{L}\p{N} '-]{0,60}?)\s*[.!]?$/iu;
// How long before the words a pointing still counts (the hand gets there first).
export const ANCHOR_LEAD_MS = 1500;
// How far into the words a pointing still counts.
export const ANCHOR_LAG_MS = 400;

const selectionKind = (role: string): 'text' | 'cells' | 'items' => (/table|cell|row|grid|column/i.test(role) ? 'cells' : /list|outline|tree/i.test(role) ? 'items' : 'text');

/** The anchors an utterance's teaching words set, one per utterance that points or teaches, in order. */
export function anchorsFrom(timeline: AttentionEntry[], said: Utterance[]): Anchor[] {
  const out: Anchor[] = [];
  const entries = [...timeline].sort((a, b) => a.t - b.t);
  for (const u of [...said].sort((a, b) => a.t - b.t)) {
    if (!DEICTIC.test(u.text) && !TEACHES.test(u.text)) continue;
    // The newest thing shown from a little before the words to a little into them: a later pointing
    // (the hand moving on while they finish) is not what they meant.
    const window = entries.filter((e) => e.t >= u.t - ANCHOR_LEAD_MS && e.t <= u.t + ANCHOR_LAG_MS);
    const pick = [...window].reverse().find((e) => e.focused?.selection || e.under?.name) ?? null;
    if (!pick) continue;
    // A selection made since the pointer last moved wins (they selected, then spoke); else what was under the pointer.
    const upTo = entries.filter((e) => e.t <= pick.t);
    const since = (same: (e: AttentionEntry) => boolean) => { let t = pick.t; for (let i = upTo.length - 1; i >= 0 && same(upTo[i]); i--) t = upTo[i].t; return t; };
    const sel = pick.focused?.selection ?? '';
    const underKey = (e: AttentionEntry) => `${e.under?.role}|${e.under?.name}`;
    const selected = Boolean(sel) && (!pick.under?.name || since((e) => (e.focused?.selection ?? '') === sel) >= since((e) => underKey(e) === underKey(pick)));
    const element = selected && pick.focused
      ? { role: pick.focused.role, label: pick.focused.name }
      : { role: pick.under?.role ?? '', label: pick.under?.name ?? '', ...(pick.under?.bounds ? { bounds: pick.under.bounds } : {}) };
    if (!element.label) continue;
    const last = out.at(-1);
    if (last && last.element.label === element.label && last.element.role === element.role && last.window_id === pick.window_id) continue;
    const name = NAMED.exec(u.text.trim())?.[1]?.trim().toLowerCase();
    const b = 'bounds' in element ? element.bounds : undefined;
    out.push({
      id: `anchor-${pick.t}-${out.length + 1}`,
      ...(name ? { name } : {}),
      words: u.text.slice(0, 200),
      at_ms: pick.t,
      app: pick.app,
      window: pick.window,
      window_id: pick.window_id,
      ...(pick.url ? { url: pick.url } : {}),
      desktop: pick.space,
      element,
      ...(selected ? { selection: { kind: selectionKind(element.role), chars: String(pick.focused?.selection ?? '').length } } : {}),
      ...(b ? { crop: { x: Math.max(0, b.x - CROP_MARGIN), y: Math.max(0, b.y - CROP_MARGIN), width: b.width + 2 * CROP_MARGIN, height: b.height + 2 * CROP_MARGIN } } : {}),
    });
  }
  return out;
}

export type DemoKind = 'say' | 'click' | 'focus' | 'window' | 'navigate' | 'select' | 'scroll' | 'key' | 'clipboard';
export interface DemoStep {
  t: number;
  kind: DemoKind;
  app?: string;
  window?: string;
  url?: string;
  element?: { role: string; label: string; secure?: boolean };
  /** A shortcut's keys (one with a modifier); a plain key is typing and is never kept. */
  keys?: string[];
  /** A selection's size; a clipboard change's count. Never their text. */
  chars?: number;
  count?: number;
  direction?: string;
  text?: string;
  /** The words this step went with (index into the steps' `say`s) and how long after them it came. */
  said?: number;
  aligned_ms?: number;
}
/** An input event a source gives (a click, a key, a scroll, typing): typing is counted, never kept. */
export interface InputEvent { t: number; kind: 'click' | 'key' | 'scroll' | 'type'; app?: string; element?: { role: string; label: string; secure?: boolean }; keys?: string[]; direction?: string; text?: string }

const TEXT_ROLES = /text ?field|textarea|search|combo|secure/i;
const MODIFIERS = new Set(['cmd', 'command', 'ctrl', 'control', 'alt', 'option', 'win', 'meta']);

/** The steps the attention timeline shows: focus, window, navigation, selection and clipboard changes. */
export function stepsFromTimeline(timeline: AttentionEntry[]): DemoStep[] {
  const out: DemoStep[] = [];
  const entries = [...timeline].sort((a, b) => a.t - b.t);
  for (let i = 1; i < entries.length; i++) {
    const a = entries[i - 1];
    const e = entries[i];
    if (e.window_id !== a.window_id || e.app !== a.app) out.push({ t: e.t, kind: 'window', app: e.app, window: e.window });
    else if (e.url && e.url !== a.url) out.push({ t: e.t, kind: 'navigate', app: e.app, url: e.url });
    const fKey = (x: AttentionEntry) => (x.focused ? `${x.focused.role}|${x.focused.name}` : '');
    if (fKey(e) && fKey(e) !== fKey(a)) {
      // Focus moving to what was under the pointer: they clicked it.
      if (a.under?.name && a.under.name === e.focused?.name) out.push({ t: e.t, kind: 'click', app: e.app, element: { role: a.under.role, label: a.under.name } });
      out.push({ t: e.t, kind: 'focus', app: e.app, element: { role: e.focused!.role, label: e.focused!.name } });
    }
    const sel = e.focused?.selection ?? '';
    if (sel && sel !== (a.focused?.selection ?? '')) out.push({ t: e.t, kind: 'select', app: e.app, ...(e.focused ? { element: { role: e.focused.role, label: e.focused.name } } : {}), chars: sel.length });
    if (e.clipboard_count !== null && a.clipboard_count !== null && e.clipboard_count !== a.clipboard_count) out.push({ t: e.t, kind: 'clipboard', count: e.clipboard_count });
  }
  return out;
}

/** An input event as a step, or null when it is typing (never kept) or a key without a modifier. */
export function stepFromInput(e: InputEvent): DemoStep | null {
  const element = e.element ? { role: e.element.role, label: e.element.label, ...(e.element.secure ? { secure: true } : {}) } : undefined;
  if (e.kind === 'type') return null;
  if (e.kind === 'key') {
    const keys = (e.keys ?? []).map((k) => String(k).toLowerCase());
    return keys.some((k) => MODIFIERS.has(k)) ? { t: e.t, kind: 'key', keys, ...(e.app ? { app: e.app } : {}) } : null;
  }
  if (e.kind === 'scroll') return { t: e.t, kind: 'scroll', ...(e.app ? { app: e.app } : {}), ...(e.direction ? { direction: e.direction } : {}) };
  return { t: e.t, kind: 'click', ...(e.app ? { app: e.app } : {}), ...(element ? { element } : {}) };
}

/**
 * The demonstration: the words and the steps, in time order, each step aligned to the words before it.
 * A click the timeline inferred and one an input source saw at nearly the same time are one click.
 */
export function demonstration(said: Utterance[], timeline: AttentionEntry[], inputs: InputEvent[] = []): DemoStep[] {
  const fromInputs = inputs.map(stepFromInput).filter((s): s is DemoStep => s !== null);
  const near = (a: DemoStep, b: DemoStep) => Math.abs(a.t - b.t) < 600 && a.element?.label === b.element?.label;
  const timelineSteps = stepsFromTimeline(timeline);
  const clicks = [...fromInputs, ...timelineSteps].filter((s) => s.kind === 'click');
  const selects = timelineSteps.filter((s) => s.kind === 'select');
  // A focus is kept as "they edited here": the focus a click or a selection gives is part of that step,
  // unless they then typed into it (counted, never kept).
  const typedAt = inputs.filter((e) => e.kind === 'type').map((e) => e.t);
  const typedInto = (s: DemoStep) => typedAt.some((t) => t >= s.t - 100 && t - s.t < 3000);
  const seen = timelineSteps.filter((s) => {
    if (s.kind === 'click') return !fromInputs.some((c) => c.kind === 'click' && Math.abs(c.t - s.t) < 600);
    if (s.kind === 'focus') return typedInto(s) || !(clicks.some((c) => near(c, s)) || selects.some((x) => near(x, s)));
    return true;
  });
  // Typing into a clicked field: its focus, even where the helper couldn't read it (a secure field).
  for (const c of fromInputs) {
    if (c.kind !== 'click' || !c.element || !TEXT_ROLES.test(c.element.role) || !typedInto(c)) continue;
    if (!seen.some((s) => s.kind === 'focus' && near(s, c))) seen.push({ t: c.t, kind: 'focus', ...(c.app ? { app: c.app } : {}), element: c.element });
  }
  const says: DemoStep[] = said.map((u) => ({ t: u.t, kind: 'say', text: u.text.slice(0, 300) }));
  // At the same moment: the words first, then a click before the focus it gives, the key before the clipboard it changes.
  const order: Record<DemoKind, number> = { say: 0, click: 1, select: 2, key: 3, focus: 4, clipboard: 5, window: 6, navigate: 7, scroll: 8 };
  const steps = [...says, ...seen, ...fromInputs].sort((a, b) => a.t - b.t || order[a.kind] - order[b.kind]);
  let lastSay = -1;
  let lastAt = 0;
  return steps.map((s) => {
    if (s.kind === 'say') { lastSay += 1; lastAt = s.t; return { ...s, said: lastSay }; }
    return lastSay >= 0 ? { ...s, said: lastSay, aligned_ms: s.t - lastAt } : s;
  });
}

/**
 * The fields the person filled themselves while they showed it: focused or clicked in the
 * demonstration, and holding a value now. The client's guard keeps the plan's steps off them ("I put
 * the name in, you do the rest"); a field they only pointed out (still empty) is the plan's to fill.
 */
export function personFilled(steps: DemoStep[] | null | undefined, fields: { label: string; value?: string | null }[]): Set<string> {
  const touched = new Set((steps ?? []).filter((s) => (s.kind === 'focus' || s.kind === 'click') && s.element?.label).map((s) => s.element!.label));
  return new Set(fields.filter((f) => touched.has(f.label) && String(f.value ?? '').trim()).map((f) => f.label));
}

/** A catalog action as the repeat makes it. */
export interface RepeatAction { id: string; kind: string; target?: { label: string } }

/**
 * "Do the same for the next two": the demonstration's own steps again, each element's number moved on
 * by one per repeat (row 1 → row 2, record 1 → record 2). The source picked (selected or clicked
 * first) is copied, and the place pasted into (clicked or focused last) gets it. Null steps: nothing to repeat.
 */
export function repeatDemonstration(steps: DemoStep[] | null | undefined, times: number): RepeatAction[] {
  const acts = (steps ?? []).filter((s) => s.kind !== 'say' && s.element?.label);
  const source = acts.find((s) => s.kind === 'select' || s.kind === 'click');
  const dest = [...acts].reverse().find((s) => (s.kind === 'click' || s.kind === 'focus') && s.element?.label !== source?.element?.label);
  const bump = (label: string, k: number) => label.replace(/(\d+)(?!.*\d)/, (n) => String(Number(n) + k));
  if (!source?.element || !dest?.element || !/\d/.test(source.element.label) || !/\d/.test(dest.element.label)) return [];
  const out: RepeatAction[] = [];
  for (let k = 1; k <= Math.min(times, 20); k++) {
    const from = bump(source.element.label, k);
    const to = bump(dest.element.label, k);
    out.push(
      // Clicking a row (or a cell) selects it.
      { id: `r${k}a`, kind: 'element.press', target: { label: from } },
      { id: `r${k}b`, kind: 'clip.copy' },
      { id: `r${k}c`, kind: 'element.focus', target: { label: to } },
      { id: `r${k}d`, kind: 'clip.paste' },
    );
  }
  return out;
}
