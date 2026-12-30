import i18n, { sharedTranslator } from '../../../lib/i18n';
import type { BLOCK_ICONS } from './blockIcons';

export type SlashItem = {
  key: keyof typeof BLOCK_ICONS;
  label: string;
  group: string;
  type: string;
  level?: number;
  hint?: string;
};

export type SlashState = { blockId: string; query: string; index: number; rect?: DOMRect; fromButton?: boolean };

export type AnchorRect = Pick<DOMRect, 'top' | 'bottom' | 'left' | 'width'>;
type Size = { width: number; height: number };
export type Placement = { side?: 'above' | 'below'; align?: 'start' | 'center'; gap?: number };

const tr = sharedTranslator('docs');
const englishLabel = i18n.getFixedT('en', 'docs', 'insert.item');

// Each menu item's `key` names its label (docs `insert.item.<key>`), and its
// `group` its heading (`insert.group.<group>`): translated when a menu is built.
export const TURN_INTO = [
  { key: 'paragraph', type: 'paragraph' },
  { key: 'heading1', type: 'heading', level: 1, hint: '#' },
  { key: 'heading2', type: 'heading', level: 2, hint: '##' },
  { key: 'heading3', type: 'heading', level: 3, hint: '###' },
  { key: 'bullet', type: 'bullet', hint: '-' },
  { key: 'numbered', type: 'numbered', hint: '1.' },
  { key: 'task', type: 'task', hint: '[]' },
  { key: 'quote', type: 'quote', hint: '>' },
  { key: 'callout', type: 'callout' },
] as const;

export const INSERTABLE = [
  { key: 'table', type: 'table', group: 'data' },
  { key: 'chart', type: 'chart', group: 'data' },
  { key: 'mermaid', type: 'mermaid', group: 'data' },
  { key: 'metrics', type: 'metrics', group: 'data' },
  { key: 'code', type: 'code', group: 'other', hint: '```' },
  { key: 'divider', type: 'divider', group: 'other', hint: '---' },
] as const;

export const CALLOUT_TONES = ['info', 'success', 'warning', 'danger', 'note'];

const ASK = { key: 'ask', type: 'ask', group: 'agent' } as const;
const IMAGE = { key: 'image', type: 'image', group: 'data' } as const;

/**
 * The slash menu's items for `query`, each with its label and group heading,
 * matched on label or block type: a label starting with it first, then one
 * holding it, then the type ("/ask" is the agent's item before To-do, whose
 * type is "task"), then the English label.
 */
export function slashItems(query: string, canAsk: boolean, canImage = false): SlashItem[] {
  const q = query.trim().toLowerCase();
  const items: SlashItem[] = [
    ...TURN_INTO.map((t) => ({ ...t, group: 'basic' })),
    ...INSERTABLE,
    ...(canImage ? [IMAGE] : []),
    ...(canAsk ? [ASK] : []),
  ].map((i) => ({ ...i, label: tr(`insert.item.${i.key}`), group: tr(`insert.group.${i.group}`) }));
  if (!q) return items;
  const match = (text: string) => {
    const label = text.toLowerCase();
    if (label.startsWith(q) || label.split(/\s+/).some((w) => w.startsWith(q))) return 0;
    return label.includes(q) ? 1 : -1;
  };
  const rank = (i: SlashItem) => {
    const own = match(i.label);
    if (own >= 0) return own;
    if (i.type.includes(q)) return 2;
    // In another language the English label still finds its block ("/list", "/text").
    return match(englishLabel(i.key)) >= 0 ? 3 : -1;
  };
  return items.map((i) => [i, rank(i)] as const).filter(([, r]) => r >= 0).sort((a, b) => a[1] - b[1]).map(([i]) => i);
}

/** The query when a block's text is a slash command being typed ("/tab"), else null. */
export function slashQuery(plain: string) {
  return plain.startsWith('/') && !plain.includes(' ', 1) && plain.length <= 24 ? plain.slice(1) : null;
}

/**
 * The slash menu after typing in block `blockId`: opened (or refiltered) by a
 * "/" command, closed by anything else — except that a menu opened from the
 * "+" button takes the first word typed as its query.
 */
export function slashAfterInput(slash: SlashState | null, blockId: string, plain: string): SlashState | null {
  const query = slashQuery(plain);
  if (query != null) return { blockId, query, index: 0 };
  if (!slash || slash.blockId !== blockId) return slash;
  if (!slash.fromButton) return null;
  if (!plain) return slash;
  // The first word typed is the query, letter by letter; a space ends it.
  if (/\s/.test(plain)) return null;
  return { ...slash, index: 0, query: plain.replace(/^\//, '') };
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * Where a popover of `width` × `height` goes beside `rect` (viewport pixels):
 * `gap` below it or above it, at its left edge or centred on it, and never
 * closer than `margin` to the viewport's edges.
 */
export function placeFloat(rect: AnchorRect, { width = 0, height = 0, gap = 6, side = 'below', align = 'start', margin = 8 }: Placement & Partial<Size> & { margin?: number }, viewport: Size) {
  const top = side === 'above' ? rect.top - gap - height : rect.bottom + gap;
  const left = align === 'center' ? rect.left + (rect.width || 0) / 2 - width / 2 : rect.left;
  return {
    top: clamp(top, margin, viewport.height - height - margin),
    left: clamp(left, margin, viewport.width - width - margin),
  };
}
