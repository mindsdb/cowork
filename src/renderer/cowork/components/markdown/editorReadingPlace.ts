import type { EditorView } from '@codemirror/view';
import type { EditorText } from './markdownEditorText';

export interface ReadingPlace {
  top: number;
  passage?: { line: number; offset: number };
}

/* A clean update can insert whole sections above the reader. Match the
   first unambiguous visible line, keeping its offset even across a change
   of line endings. Fall back to the scroll position when the text is gone. */
export function readingPlace(view: EditorView, next: EditorText): ReadingPlace {
  const scroller = view.scrollDOM;
  const top = scroller.scrollTop;
  if (!top || !scroller.clientHeight) return { top };
  const start = scroller.getBoundingClientRect().top + scroller.clientTop - view.documentTop;
  const { doc } = view.state;
  const first = doc.lineAt(view.lineBlockAtHeight(start).from).number;
  const last = doc.lineAt(view.lineBlockAtHeight(start + scroller.clientHeight).to).number;
  const previous = doc.toJSON();
  const lines = next.text.split(next.separator);
  // Bound the search for pages full of identical lines.
  for (let i = first; i <= Math.min(last, first + 12); i++) {
    const line = doc.line(i);
    if (!line.text.trim() || previous.indexOf(line.text) !== i - 1 || previous.includes(line.text, i)) continue;
    const at = lines.indexOf(line.text);
    if (at === -1 || lines.indexOf(line.text, at + 1) !== -1) continue;
    const offset = view.lineBlockAt(line.from).top - start;
    return { top, passage: { line: at + 1, offset } };
  }
  return { top };
}

/* CodeMirror measures the new viewport in stages, and a diagram can grow
   after that. Stop following as soon as the reader navigates or edits. */
export function restoreReadingPlace(view: EditorView, place: ReadingPlace): () => void {
  const { scrollDOM, contentDOM } = view;
  const { passage, top } = place;
  const doc = view.state.doc;
  let stopped = false;
  const align = () => {
    if (stopped || view.state.doc !== doc) return;
    view.requestMeasure({
      key: scrollDOM,
      read: () => {
        if (!passage || doc !== view.state.doc) return top;
        const block = view.lineBlockAt(doc.line(passage.line).from);
        const origin = scrollDOM.getBoundingClientRect().top + scrollDOM.clientTop;
        return scrollDOM.scrollTop + view.documentTop + block.top - origin - passage.offset;
      },
      write: value => {
        if (!stopped && view.state.doc === doc) scrollDOM.scrollTop = value;
      },
    });
  };
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(align);
  const events = ['wheel', 'pointerdown', 'keydown', 'beforeinput'];
  const stop = () => {
    stopped = true;
    observer?.disconnect();
    for (const name of events) scrollDOM.removeEventListener(name, stop);
  };
  for (const name of events) scrollDOM.addEventListener(name, stop, { passive: true });
  observer?.observe(contentDOM);
  align();
  return stop;
}
