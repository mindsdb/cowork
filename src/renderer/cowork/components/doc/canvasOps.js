// What the canvas's keys and menus do, decided without the DOM: the ops a key
// sends, the text a block's editable is set to at once (`write`), and where
// the caret goes next (`focus`). DocCanvas reads the caret and applies these.
// Data and decisions only: the icons each kind is drawn with are blockIcons'.
import { blockPlainText, inlineToPlain, isDiagram, isListBlock, isTextBlock, makeBlock } from './docModel';
export { TURN_INTO, INSERTABLE, CALLOUT_TONES, slashItems, slashQuery, slashAfterInput, placeFloat } from './menuOps';
import { sharedTranslator } from '../../../lib/i18n';

const tr = sharedTranslator('docs');
// Typed at the start of a paragraph, each turns it into its block. The
// Markdown read back escapes "*", hence the optional backslash.
const SHORTCUTS = [
  [/^#\s/, { type: 'heading', level: 1 }],
  [/^##\s/, { type: 'heading', level: 2 }],
  [/^###\s/, { type: 'heading', level: 3 }],
  [/^\\?[-*+]\s/, { type: 'bullet' }],
  [/^1[.)]\s/, { type: 'numbered' }],
  [/^\[\s?\]\s/, { type: 'task', done: false }],
  [/^\[x\]\s/i, { type: 'task', done: true }],
  [/^>\s/, { type: 'quote' }],
];

/**
 * The Markdown shortcut a paragraph starts with: its block, how long it is in
 * `plain` (the caret must sit just after it), and `md` with it taken off.
 */
export function matchShortcut(plain, md) {
  for (const [re, spec] of SHORTCUTS) {
    const m = re.exec(plain);
    if (m) return { spec, at: m[0].length, text: md.replace(re, '') };
  }
  return null;
}

/** The inline format a key press asks for (bold, italic, code, strike, link), or null. */
export function formatShortcut({ key, metaKey, ctrlKey, shiftKey, altKey }) {
  if (!metaKey && !ctrlKey) return null;
  const k = key.toLowerCase();
  if (shiftKey) return k === 'x' ? 'strike' : null;
  if (altKey) return null;
  return { b: 'bold', i: 'italic', e: 'code', k: 'link' }[k] || null;
}

/** Whether a paste becomes blocks: two or more lines with words. */
export const pastesAsBlocks = (text) => text.includes('\n') && text.split('\n').filter((l) => l.trim()).length >= 2;

/** Pasted text for one line: its line breaks become spaces. */
export const oneLine = (text) => text.replace(/\s*\n+\s*/g, ' ');

/** A paste of two or more lines becomes blocks: in place of an empty block, else after it. */
export function pasteOps(b, text, empty) {
  if (!pastesAsBlocks(text)) return null;
  return [empty ? { op: 'replace', target: b.id, markdown: text } : { op: 'insert', position: { after: b.id }, markdown: text }];
}

/** The `set` of an update that turns block `b` into `spec`, with `text` if given. */
export function turnIntoSet(b, spec, text) {
  const set = { type: spec.type };
  if (spec.level) set.level = spec.level;
  if (spec.type === 'task') set.done = !!spec.done;
  if (spec.type === 'callout') set.tone = b.tone || 'info';
  if (text != null) set.text = text;
  if (isListBlock({ type: spec.type }) && isListBlock(b)) set.indent = b.indent || 0;
  return set;
}

/** A new `type` block above `b`, whose typed command is cleared; the caret stays in `b`. */
export function insertAboveOps(b, type) {
  const ops = [{ op: 'insert', position: { before: b.id }, blocks: [makeBlock(type)] }];
  if (b.text) ops.push({ op: 'update', id: b.id, set: { text: '' } });
  return { ops, write: { id: b.id, text: '' }, focus: { id: b.id, where: 'start' } };
}

/**
 * Enter with the block's inline Markdown split at the caret into `before` and `after`.
 * `together`, here and below: the doc is edited together, so a split or a join is
 * one op of its own that keeps what others typed in the text (coedit/editorOps).
 */
export function enterOps(b, { before, after }, { together = false } = {}) {
  const list = isListBlock(b);
  if (list && !before && !after) {
    // Enter on an empty item steps out a level, then out of the list.
    const set = b.indent > 0 ? { indent: b.indent - 1, text: '' } : { type: 'paragraph', text: '' };
    return { ops: [{ op: 'update', id: b.id, set }], focus: { id: b.id, where: 'start' } };
  }
  const nextType = list ? b.type : 'paragraph';
  const extra = list ? { indent: b.indent || 0 } : {};
  if (!before && after) {
    // At the very start: open a line above and keep the caret on this one.
    const nb = makeBlock(b.type === 'heading' ? 'paragraph' : nextType, extra);
    return { ops: [{ op: 'insert', position: { before: b.id }, blocks: [nb] }], focus: { id: b.id, where: 'start' } };
  }
  const nb = makeBlock(nextType, { ...extra, text: after });
  const { text: _text, ...block } = nb;
  return {
    ops: together ? [{ op: 'split', id: b.id, before, after, block }] : [
      { op: 'update', id: b.id, set: { text: before } },
      { op: 'insert', position: { after: b.id }, blocks: [nb] },
    ],
    write: { id: b.id, text: before },
    focus: { id: nb.id, where: 'start' },
  };
}

/** `from`, whose text is `text`, joined to `to`, whose text then reads `merged`. */
function joinOps(to, from, text, merged, together) {
  // A title has no place in the block it would join: the block goes, and its title with it.
  if (!together || from.title) return [{ op: 'update', id: to.id, set: { text: merged } }, { op: 'delete', target: [from.id] }];
  return [{ op: 'update', id: from.id, set: { text } }, { op: 'merge', from: from.id, to: to.id }];
}

/** Backspace at the start of `blocks[i]`, whose text is `text`; null leaves it to the browser. */
export function backspaceOps(blocks, i, text, { together = false } = {}) {
  const b = blocks[i];
  if (b.type !== 'paragraph') {
    // Unwrap first: out one list level, else back to a paragraph.
    const set = isListBlock(b) && b.indent > 0 ? { indent: b.indent - 1, text } : { type: 'paragraph', text };
    return { ops: [{ op: 'update', id: b.id, set }], focus: { id: b.id, where: 'start' } };
  }
  const prev = blocks[i - 1];
  if (!prev) return null;
  if (isTextBlock(prev)) {
    const merged = (prev.text || '') + text;
    return {
      ops: joinOps(prev, b, text, merged, together),
      write: { id: prev.id, text: merged },
      focus: { id: prev.id, where: inlineToPlain(prev.text).length },
    };
  }
  if (text) return null;
  // An empty line under a table or chart goes; the caret goes up to the last text.
  const above = blocks.slice(0, i).filter(isTextBlock).at(-1);
  return { ops: [{ op: 'delete', target: [b.id] }], focus: above ? { id: above.id, where: 'end' } : null };
}

/** Delete at the end of `blocks[i]`, whose text is `text`: pull the next text block up into it. */
export function deleteOps(blocks, i, text, { together = false } = {}) {
  const b = blocks[i];
  const next = blocks[i + 1];
  if (!next || !isTextBlock(next)) return null;
  const merged = text + (next.text || '');
  return {
    ops: together && !next.title
      ? [{ op: 'update', id: b.id, set: { text } }, ...joinOps(b, next, next.text || '', merged, true)]
      : joinOps(b, next, '', merged, false),
    write: { id: b.id, text: merged },
    focus: { id: b.id, where: inlineToPlain(text).length },
  };
}

/** Tab / Shift+Tab on a list item: its new indent (0–4), or null when it would not move. */
export function indentOps(b, delta, text) {
  const indent = Math.max(0, Math.min(4, (b.indent || 0) + delta));
  return indent === b.indent ? null : [{ op: 'update', id: b.id, set: { indent, text } }];
}

/** List numbers for each numbered block, per indent level, restarting after a break. */
export function listNumbers(blocks) {
  const out = {};
  const counters = [];
  let prevList = false;
  for (const b of blocks) {
    if (!isListBlock(b)) { counters.length = 0; prevList = false; continue; }
    const lvl = b.indent || 0;
    counters.length = lvl + 1;
    if (b.type === 'numbered') {
      counters[lvl] = prevList && counters[lvl] ? counters[lvl] + 1 : 1;
      out[b.id] = counters[lvl];
    } else {
      counters[lvl] = 0;
    }
    prevList = true;
  }
  return out;
}

// The catalog's name for each block type (docs `block.kind.*` and `block.empty.*`).
const KIND_KEYS = {
  paragraph: 'paragraph', heading: 'heading', bullet: 'listItem', numbered: 'listItem', task: 'task',
  quote: 'quote', callout: 'callout', table: 'table', chart: 'chart', metrics: 'metrics', code: 'code',
  image: 'image', divider: 'divider', pending: 'pending',
};

/** A block named for a screen reader: its kind and its first words ("Heading 2 “Risks”"). */
export function blockLabel(b) {
  const key = isDiagram(b) ? 'diagram' : KIND_KEYS[b.type] || 'other';
  const level = b.level || 2;
  const words = (b.type === 'chart' ? b.title || '' : isTextBlock(b) || b.type === 'pending' ? blockPlainText(b) : '')
    .replace(/\s+/g, ' ').trim();
  if (!words && isTextBlock(b)) return tr(`block.empty.${key}`, { level });
  const kind = tr(`block.kind.${key}`, { level });
  if (!words) return kind;
  return tr('block.named', { kind, words: words.length > 40 ? `${words.slice(0, 39)}…` : words });
}
