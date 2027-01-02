// Where a comment sits in a doc. A doc has no CSS path to pin to: a comment
// names the blocks it was made on (ids survive edits, moves and other tabs),
// the tab they were in, and the words picked, the same target "Edit with
// agent" sends. It is stored as the thread's selector, a JSON string the
// comments services keep as is (at most 2,000 characters). Its `css` field
// is how the shared page's comment layer finds the same blocks.

import { type CommentThread, isOpenThread } from '../../lib/commentsReducer';

type DocumentTabs = { tabs: { id: string; blocks: { id: string }[] }[] };
type Locations = Map<string, ReturnType<typeof locateComment>>;
type Anchor = { type: string; tab: string | null; blocks: string[]; css?: string };

export const DOC_ANCHOR = 'doc-block';

const SELECTOR_MAX = 2000;
const MAX_BLOCKS = 20;
// The shared page gives a block `id="blk-<id>"` only for ids like these, so
// neither side has to escape them.
const ID = '[A-Za-z0-9_-]{1,64}';
const PAGE_ID = new RegExp(`^${ID}$`);
// The layer's CSS path starts at the closest element with an id: the block.
const PAGE_BLOCK = new RegExp(`^#blk-(${ID})(?=$|[\\s>])`);

const fits = (value: object) => JSON.stringify(value).length <= SELECTOR_MAX;

/** The selector for a comment on `blockIds` in `tab`, with the picked `quote`. */
export function docCommentSelector({ tab, blockIds, quote = '' }: {
  tab?: string | null;
  blockIds: string[];
  quote?: string;
}) {
  // The blocks first: the app finds the comment by them. Then the page's CSS
  // for as many as fit, then the words in what is left.
  let blocks = (blockIds || []).slice(0, MAX_BLOCKS);
  while (blocks.length > 1 && !fits({ type: DOC_ANCHOR, tab: tab || null, blocks, quote: '' })) {
    blocks = blocks.slice(0, -1);
  }
  const anchor: Anchor = { type: DOC_ANCHOR, tab: tab || null, blocks };
  let css = '';
  for (const id of blocks.filter((b) => typeof b === 'string' && PAGE_ID.test(b))) {
    const next = css ? `${css}, #blk-${id}` : `#blk-${id}`;
    if (!fits({ ...anchor, css: next, quote: '' })) break;
    css = next;
  }
  if (css) anchor.css = css;
  // The quote is cut shorter while JSON escaping still takes it over the limit.
  const words = String(quote || '').replace(/\s+/g, ' ').trim();
  for (let n = Math.min(words.length, SELECTOR_MAX); ; n = Math.floor(n * 0.8)) {
    const cut = n < words.length ? `${words.slice(0, n)}…` : words;
    const selector = JSON.stringify({ ...anchor, quote: n > 0 ? cut : '' });
    if (selector.length <= SELECTOR_MAX || n === 0) return selector;
  }
}

/** `{ tab, blocks, quote }` for a doc comment's selector; null for anything else. */
export function parseDocAnchor(selector?: string | null) {
  if (!selector) return null;
  try {
    const value: unknown = JSON.parse(selector);
    if (!value || typeof value !== 'object' || !('type' in value) || value.type !== DOC_ANCHOR
      || !('blocks' in value) || !Array.isArray(value.blocks)) return null;
    const blocks: unknown[] = value.blocks;
    return {
      tab: 'tab' in value && typeof value.tab === 'string' ? value.tab : null,
      blocks: blocks.filter((id) => typeof id === 'string'),
      quote: 'quote' in value && typeof value.quote === 'string' ? value.quote : '',
    };
  } catch {
    return null;
  }
}

/** The block a comment made on the shared page is on; null for any other selector. */
export function pageBlockId(selector: unknown) {
  if (typeof selector !== 'string') return null;
  return PAGE_BLOCK.exec(selector)?.[1] ?? null;
}

/**
 * Where the comment's blocks are now: the tab holding the first that is left
 * and those of its blocks still in that tab; null once they are all gone.
 */
export function locateComment(doc: DocumentTabs | null, selector?: string | null) {
  // A comment made on the shared page is on the one block its path starts at.
  const pageId = pageBlockId(selector);
  const anchor = parseDocAnchor(selector) || (pageId && { tab: null, blocks: [pageId], quote: '' });
  if (!anchor || !doc?.tabs) return null;
  const wanted = new Set(anchor.blocks);
  // The tab it was made in first: a block id is unique, but look there first anyway.
  const tabs = [...doc.tabs].sort((a, b) => Number(b.id === anchor.tab) - Number(a.id === anchor.tab));
  for (const tab of tabs) {
    const blockIds = tab.blocks.filter((b) => wanted.has(b.id)).map((b) => b.id);
    if (blockIds.length) return { tabId: tab.id, blockIds, quote: anchor.quote };
  }
  return null;
}

/** Each thread's place in the doc now (locateComment), by thread id; read once per doc or thread change. */
export function threadLocations(doc: DocumentTabs | null, threads: CommentThread[]): Locations {
  return new Map((threads || []).map((thread) => [
    thread.id, thread.selector ? locateComment(doc, thread.selector) : null,
  ]));
}

/**
 * The Comments panel's anchor states (CommentThreadCard `state`): 'orphan' for a comment on
 * blocks that are gone, 'hidden' for one made on the shared page off any
 * block, which the editor cannot point to. General comments have no selector
 * and no state.
 */
export function docAnchorStates(threads: CommentThread[], locations: Locations) {
  const states: Record<string, 'orphan' | 'hidden'> = {};
  for (const thread of threads || []) {
    if (!thread.selector || locations.get(thread.id)) continue;
    const onBlocks = parseDocAnchor(thread.selector) || pageBlockId(thread.selector);
    states[thread.id] = onBlocks ? 'orphan' : 'hidden';
  }
  return states;
}

/** The blocks open comments are on, to mark in the page. */
export function commentedBlocks(threads: CommentThread[], locations: Locations) {
  const ids = new Set<string>();
  for (const thread of threads || []) {
    if (!isOpenThread(thread)) continue;
    for (const id of locations.get(thread.id)?.blockIds || []) ids.add(id);
  }
  return ids;
}
