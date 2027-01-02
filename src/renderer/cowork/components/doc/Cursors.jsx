// Cursors — the others in a doc edited together: each one's caret, the words
// they have selected, and their name for a moment after they move. A caret in a
// block that isn't text (a table, code) is a frame around the block. It also
// tells them where this page's caret is (coedit/presence).
//
// They are drawn over the page, never in it: nothing of them is in the editable
// text, and they take no clicks. Rendered after the blocks, so that it measures
// text already written.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useKnownPeople } from '../../hooks/useOrgSharing';
import { unknownPerson } from '../../lib/orgSharing';
import { linesOf, offsetOf, pointAt } from './caret';
import { selectionSpan } from './crossEdit';

const COLOURS = 8;

/** One of the page's caret colours (doc.css), the same for everybody who sees this person. */
export function colourOf(userId) {
  let sum = 0;
  for (const c of String(userId)) sum = (sum * 31 + c.charCodeAt(0)) >>> 0;
  return sum % COLOURS;
}

/** Where the page's caret is, as coedit/presence takes it; undefined when it is not in the page. */
export function caretPlace(root) {
  const sel = window.getSelection();
  if (!root || !sel?.focusNode || !root.contains(sel.focusNode)) return undefined;
  const at = sel.focusNode instanceof Element ? sel.focusNode : sel.focusNode.parentElement;
  const block = at.closest('[data-block-id]')?.dataset.blockId;
  if (!block) return undefined;
  const span = selectionSpan(root, sel);
  const leaf = span.leaf ?? (span.cross ? at.closest('[data-doc-leaf]') : null);
  if (!leaf) return { block, field: null, anchor: 0, head: 0, text: '' };
  const text = linesOf(leaf);
  const head = offsetOf(leaf, sel.focusNode, sel.focusOffset);
  // Of a selection across blocks, the part in the block the caret is in.
  const anchor = span.leaf ? offsetOf(leaf, sel.anchorNode, sel.anchorOffset)
    : span.range.startContainer === sel.anchorNode && span.range.startOffset === sel.anchorOffset ? 0 : text.length;
  return { block, field: leaf.dataset.docLeaf, anchor, head, text };
}

/** Where `person`'s caret is drawn, in px from `from`; null when it is not on this page. */
function measure(root, person, presence, from) {
  const { cursor } = person;
  const block = cursor && root.querySelector(`[data-block-id="${CSS.escape(cursor.block)}"]`);
  if (!block) return null;
  const boxed = (r) => ({ left: r.left - from.left, top: r.top - from.top, width: r.width, height: r.height });
  const leaf = cursor.field && block.querySelector(`[data-doc-leaf="${cursor.field}"]`);
  const place = `${cursor.block} ${cursor.field} ${cursor.head}`;
  if (!leaf) return { id: person.id, place, frame: boxed(block.getBoundingClientRect()), words: [] };
  const text = linesOf(leaf);
  const [anchor, head] = [cursor.anchor, cursor.head].map((at) => presence.onPage(cursor, text, at));
  const range = document.createRange();
  range.setStart(...pointAt(leaf, head));
  // An empty text has no line to measure: the field stands for it.
  const line = range.getClientRects()[0] ?? leaf.getBoundingClientRect();
  const caret = { ...boxed(line), width: 0 };
  if (anchor === head) return { id: person.id, place, caret, words: [] };
  range.setStart(...pointAt(leaf, Math.min(anchor, head)));
  range.setEnd(...pointAt(leaf, Math.max(anchor, head)));
  return { id: person.id, place, caret, words: [...range.getClientRects()].map(boxed) };
}

export default function Cursors({ rootRef, blocks, presence }) {
  const people = useSyncExternalStore(presence.subscribe, presence.people);
  const layerRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  const [marks, setMarks] = useState(/** @type {any[]} */ ([]));
  const draw = useCallback(() => {
    if (!rootRef.current || !layerRef.current) return;
    const from = layerRef.current.getBoundingClientRect();
    const next = people.map((p) => measure(rootRef.current, p, presence, from)).filter(Boolean);
    setMarks((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
  }, [rootRef, people, presence]);
  useLayoutEffect(draw, [draw, blocks]);
  // What moves text without a new doc: typing not committed yet, a pane resized, an image loaded.
  useEffect(() => {
    const page = rootRef.current;
    if (!page || !people.length) return undefined;
    const ro = new ResizeObserver(draw);
    ro.observe(page);
    page.addEventListener('input', draw);
    return () => {
      ro.disconnect();
      page.removeEventListener('input', draw);
    };
  }, [rootRef, people.length, draw]);

  useEffect(() => {
    const tell = () => {
      const place = caretPlace(rootRef.current);
      // The caret gone to the chat leaves the last place in the page on show.
      if (place) presence.show(place);
    };
    document.addEventListener('selectionchange', tell);
    return () => {
      document.removeEventListener('selectionchange', tell);
      presence.show(null);
    };
  }, [rootRef, presence]);

  const named = useKnownPeople([...new Set(people.filter((p) => !p.name && p.userId).map((p) => p.userId))]).people;
  const nameOf = (p) => {
    if (p.name) return p.name;
    const known = named.find((k) => k.id === p.userId);
    return known?.pending ? '' : known?.name || known?.email || unknownPerson();
  };
  const by = new Map(people.map((p) => [p.id, p]));
  return (
    <div className="doc-cursors" ref={layerRef} aria-hidden="true">
      {marks.filter((m) => by.has(m.id)).map(({ id, place, frame, caret, words }) => {
        const person = by.get(id);
        const at = frame || caret;
        const name = nameOf(person);
        return (
          <div key={id} data-colour={colourOf(person.userId)}>
            {words.map((r, i) => <i key={i} className="doc-cursors__words" style={r} />)}
            <i className={frame ? 'doc-cursors__frame' : 'doc-cursors__caret'} style={at} />
            {/* A new element for each place in the text: its fading starts over. */}
            {name && <span key={place} className="doc-cursors__name" style={{ left: at.left, top: at.top }}>{name}</span>}
          </div>
        );
      })}
    </div>
  );
}
