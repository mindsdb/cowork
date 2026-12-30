/*
 * computer-api.1's `read` (simple mode): what a list says, as items, from the helper's raw window read (map_window,
 * with its text kept whole). No model. A chat's messages, a mailbox's rows, a document's paragraphs: each item is
 * one child of the list's item level, its text in reading order, with an author and a time when it shows them, and a
 * date divider ("Today", "Yesterday") as an item of its own. A virtualized list (Slack's renders only the rows on
 * screen) reads a screenful at a time: each screen is merged into what was read by the run of items they share.
 *
 * Item text is the person's content: it goes to the person's planning model, never to a log.
 */
import { dividerDate, type Frame, type RawNode, type RawWindowRead } from './computer-map';

export interface ReadItem { author?: string; time?: string; text: string; divider?: string }
export type ReadUntil = { divider: string } | { count: number } | { edge: true };
export type ReadReached = 'divider' | 'count' | 'edge' | 'max_items' | 'max_ms' | 'here';

/** How much a read keeps: each item's text, and all items' text together (older ones in the reading direction go first). */
export const READ_ITEM_CHARS = 500;
export const READ_TOTAL_CHARS = 24_000;
export const READ_DEFAULT_ITEMS = 60;
export const READ_MOST_ITEMS = 200;
export const READ_DEFAULT_MS = 8000;
export const READ_MOST_MS = 20_000;

const TEXTY = new Set(['AXStaticText', 'AXHeading', 'AXLink', 'AXButton', 'AXTextArea', 'AXCell']);
const TIME = /^(?:\d{1,2}:\d{2}(?:\s?[ap]\.?m\.?)?|(?:today|yesterday) at \d{1,2}:\d{2}(?:\s?[ap]\.?m\.?)?|\d{1,2}\s?[ap]\.?m\.?)$/i;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** The nodes under `i` (a read's tree, by parent index). */
function descendants(nodes: RawNode[], i: number): number[] {
  const out: number[] = [];
  const seen = new Set([i]);
  for (let k = i + 1; k < nodes.length; k += 1) if (seen.has(nodes[k]!.p)) { seen.add(k); out.push(k); }
  return out;
}
const words = (s: string) => s.replace(/\s+/g, ' ').trim();
const centre = (f: Frame) => ({ x: f[0] + f[2] / 2, y: f[1] + f[3] / 2 });
const within = (f: Frame | undefined, box: Frame) => { if (!f) return false; const c = centre(f); return c.x >= box[0] && c.x <= box[0] + box[2] && c.y >= box[1] && c.y <= box[1] + box[3]; };
const textOf = (n: RawNode) => words(n.role === 'AXStaticText' ? n.value || n.title || n.label || '' : n.title || n.label || n.value || '');

/**
 * The node of the read that is the area: the one whose frame is the area's (within a few points), the innermost
 * when several are.
 */
export function areaNode(read: RawWindowRead, frame: Frame): number {
  let best = -1;
  read.nodes.forEach((n, i) => {
    const f = n.frame;
    if (!f || f.some((v, j) => Math.abs(v - frame[j]!) > 4)) return;
    best = i;
  });
  return best;
}

/** The items the area shows now, in screen order. `today`: the person's local date (dividers read as dates). */
export function screenItems(read: RawWindowRead, frame: Frame, today: string): ReadItem[] {
  const nodes = read.nodes ?? [];
  const kids = new Map<number, number[]>();
  nodes.forEach((n, i) => { if (n.p >= 0) kids.set(n.p, [...(kids.get(n.p) ?? []), i]); });
  // The item level: from the area down, through any one-child wrapper, to the first node with two children or more.
  let level = areaNode(read, frame);
  if (level < 0) return [];
  // A terminal: its buffer's last lines, one item each (its text area's value is the scrollback from its start).
  const term = [level, ...descendants(nodes, level)].map((i) => nodes[i]!).find((n) => Array.isArray(n.lines) && n.lines.length);
  if (term) return term.lines!.map((l) => l.replace(/\s+$/u, '')).filter((l) => l.trim()).map((l) => ({ text: clip(l, READ_ITEM_CHARS) }));
  for (let guard = 0; guard < 12; guard += 1) {
    const under = kids.get(level) ?? [];
    if (under.length !== 1) break;
    level = under[0]!;
  }
  const under = (kids.get(level) ?? []).filter((i) => !nodes[i]!.frame || within(nodes[i]!.frame, frame));
  const all = (i: number): number[] => [i, ...(kids.get(i) ?? []).flatMap(all)];
  const items: ReadItem[] = [];
  for (const top of under.sort((a, b) => (nodes[a]!.frame?.[1] ?? 0) - (nodes[b]!.frame?.[1] ?? 0))) {
    const parts: Array<{ text: string; role: string }> = [];
    for (const i of all(top)) {
      const n = nodes[i]!;
      if (!TEXTY.has(n.role)) continue;
      const t = textOf(n);
      // A container's text repeats its children's: kept only when nothing under it says it.
      if (!t || parts.some((p) => p.text === t || p.text.includes(t))) continue;
      parts.push({ text: t, role: n.role });
    }
    if (!parts.length) continue;
    const whole = parts.map((p) => p.text).join(' ');
    if (parts.length === 1 && dividerDate(whole, today)) { items.push({ text: '', divider: whole }); continue; }
    const time = parts.find((p) => TIME.test(p.text));
    // The author: a name pressed to open a profile (a button or link) before the time, when there is a time.
    const author = time ? parts.slice(0, parts.indexOf(time)).find((p) => (p.role === 'AXButton' || p.role === 'AXLink') && p.text.length <= 80) : undefined;
    const text = parts.filter((p) => p !== time && p !== author).map((p) => p.text).join(' ');
    items.push({ ...(author ? { author: author.text } : {}), ...(time ? { time: time.text } : {}), text: clip(text, READ_ITEM_CHARS) });
  }
  return items;
}

const keyOf = (i: ReadItem) => (i.divider ? `#${i.divider.toLowerCase()}` : `${i.author ?? ''}|${i.time ?? ''}|${i.text}`);

/**
 * A screen merged into what was read (both top to bottom): by the longest run the screen's end shares with what was
 * read's start (scrolling up), or its start with the read's end (down). Returns the merged list and how many items
 * were new.
 */
export function mergeItems(read: ReadItem[], screen: ReadItem[], direction: 'up' | 'down'): { items: ReadItem[]; added: number } {
  if (!read.length) return { items: screen.slice(), added: screen.length };
  const a = read.map(keyOf);
  const b = screen.map(keyOf);
  const most = Math.min(a.length, b.length);
  for (let k = most; k > 0; k -= 1) {
    const shared = direction === 'up' ? b.slice(b.length - k).every((x, j) => x === a[j]) : b.slice(0, k).every((x, j) => x === a[a.length - k + j]);
    if (!shared) continue;
    const fresh = direction === 'up' ? screen.slice(0, screen.length - k) : screen.slice(k);
    return { items: direction === 'up' ? [...fresh, ...read] : [...read, ...fresh], added: fresh.length };
  }
  // No overlap: the screen is wholly new, or wholly inside what was read (nothing moved).
  if (b.every((x) => a.includes(x))) return { items: read, added: 0 };
  return { items: direction === 'up' ? [...screen, ...read] : [...read, ...screen], added: screen.length };
}

const fold = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** Whether `until` is met by what was read. */
export function untilMet(items: ReadItem[], until: ReadUntil | null): boolean {
  if (!until) return false;
  if ('divider' in until) return items.some((i) => i.divider && fold(i.divider) === fold(until.divider));
  if ('count' in until) return items.filter((i) => !i.divider).length >= until.count;
  return false;
}

/**
 * What was read, ending at the divider asked for: scrolling up, from that divider down (the rows above it, on its
 * screen, belong to the day before); scrolling down, up to it. The divider is the nearest one by that name.
 */
export function toDivider(items: ReadItem[], divider: string, direction: 'up' | 'down'): ReadItem[] {
  const at = (i: ReadItem) => Boolean(i.divider) && fold(i.divider!) === fold(divider);
  if (direction === 'up') { const k = items.map(at).lastIndexOf(true); return k >= 0 ? items.slice(k) : items; }
  const k = items.findIndex(at);
  return k >= 0 ? items.slice(0, k + 1) : items;
}

/** The items as sent: clipped together to READ_TOTAL_CHARS, kept in the order they were read (scrolling up, from the
 * bottom), so what was read last is what goes; still top to bottom. */
export function fitItems(items: ReadItem[], direction: 'up' | 'down' | 'here'): { items: ReadItem[]; cut: boolean } {
  const order = direction === 'up' ? items.slice().reverse() : items.slice();
  const kept: ReadItem[] = [];
  let total = 0;
  for (const i of order) {
    total += i.text.length + (i.author?.length ?? 0) + (i.time?.length ?? 0) + (i.divider?.length ?? 0) + 8;
    if (total > READ_TOTAL_CHARS) break;
    kept.push(i);
  }
  return { items: direction === 'up' ? kept.reverse() : kept, cut: kept.length < items.length };
}

/** `until` as given, or null when it isn't one of its three shapes. */
export function untilOf(v: unknown): ReadUntil | null {
  if (!v || typeof v !== 'object') return null;
  const u = v as Record<string, unknown>;
  const keys = Object.keys(u).filter((k) => u[k] !== undefined && u[k] !== null);
  if (keys.length !== 1) return null;
  if (typeof u.divider === 'string' && u.divider.trim()) return { divider: u.divider.trim().slice(0, 60) };
  if (typeof u.count === 'number' && Number.isInteger(u.count) && u.count > 0) return { count: Math.min(u.count, READ_MOST_ITEMS) };
  if (u.edge === true) return { edge: true };
  return null;
}
