import { syntaxTree } from '@codemirror/language';
import type { Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';

import { PassageControl } from '../ReaderPassages';
import { liveBlocks } from './blocks';
import { caretDecorations } from './caretSpan';
import { NO_PASSAGE } from './sourceRanges';
import { passageAt } from './widgets';
import { previewLinks, widgetHost, type WidgetHostStore } from './widgetHost';

/* A zero-width control at the end of the line, outside the text column.
   Nothing goes in the document, clipboard selection or undo history. */
class CopyWidget extends WidgetType {
  constructor(
    private readonly host: WidgetHostStore, private readonly pageId: string,
    private readonly line: number, private readonly heading?: string,
  ) {
    super();
  }

  eq(other: CopyWidget): boolean {
    return other.line === this.line && other.heading === this.heading && other.pageId === this.pageId;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-lp-passage library-passage';
    this.host.mount(el, <PassageControl compact pageId={this.pageId} line={this.line}
      heading={this.heading !== undefined} label={this.heading} resolve={line => passageAt(view, line)} />);
    return el;
  }

  destroy(el: HTMLElement) {
    this.host.unmount(el);
  }
}

/* Use the editor's incremental parse to choose the visible controls. Only
   copying needs the reader's exact label and document-wide duplicate ids. */
const buttons = /*@__PURE__*/ caretDecorations((state, ranges) => {
  const { readerPageId } = state.facet(previewLinks);
  const host = state.facet(widgetHost);
  if (!readerPageId || !host) return Decoration.none;
  const controls: Range<Decoration>[] = [];
  const tree = syntaxTree(state);
  const { doc } = state;
  const blocks = state.field(liveBlocks);
  const headings = new Map<number, string>();
  let last = 0;
  for (const { from, to } of ranges) {
    tree.iterate({
      from, to,
      enter(node) {
        if (/^(ATX|Setext)Heading/.test(node.name)) {
          const line = doc.lineAt(node.from);
          const label = line.text.slice(node.from - line.from, node.from - line.from + 300);
          headings.set(line.number, label.replace(/^#{1,6}(?:\s+|$)/, '').replace(/\s+#+\s*$/, '').trim());
        }
        return node.name === 'Document' || node.name === 'Blockquote' || node.name.endsWith('List') || node.name === 'ListItem';
      },
    });
    const end = doc.lineAt(to).number;
    for (let number = Math.max(last + 1, doc.lineAt(from).number); number <= end; number++) {
      const line = doc.line(number);
      if (!line.text.trim()) continue;
      /* A closed block draws its own controls, including its nested lines. */
      let closed = false;
      blocks.between(line.from, line.to, () => { closed = true; });
      if (closed) continue;
      const widget = new CopyWidget(host, readerPageId, number, headings.get(number));
      controls.push(Decoration.widget({ widget, side: 1 }).range(line.to));
    }
    last = end;
  }
  return Decoration.set(controls);
});

/* The visible passages share one Tab stop. React mounts their buttons
   after CodeMirror places a widget. If the viewport drops the current
   button, or its line stops showing one, make the first remaining one
   reachable. */
const copyButton = '[data-passage-controls] > button';
const passageKeys = /*@__PURE__*/ ViewPlugin.define(view => {
  const root = view.contentDOM;
  let stop: HTMLButtonElement | null = null;
  const isHidden = (button: HTMLButtonElement) => button.closest(`.${NO_PASSAGE}`) !== null;
  const shownButtons = () => Array.from(root.querySelectorAll<HTMLButtonElement>(copyButton)).filter(button => !isHidden(button));
  function choose(next: HTMLButtonElement | null) {
    if (stop) stop.tabIndex = -1;
    stop = next;
    if (stop) stop.tabIndex = 0;
  }
  function ensureStop() {
    if (!stop || !root.contains(stop) || isHidden(stop)) choose(shownButtons()[0] ?? null);
  }
  const observer = new MutationObserver(ensureStop);
  observer.observe(root, { childList: true, subtree: true });
  ensureStop();
  function focused(event: FocusEvent) {
    const button = event.target;
    if (button instanceof HTMLButtonElement && button.matches(copyButton)) choose(button);
  }
  function keydown(event: KeyboardEvent) {
    if (!stop || event.target !== stop || event.defaultPrevented || event.isComposing
      || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      view.focus();
      return;
    }
    const list = shownButtons();
    const index = list.indexOf(stop);
    const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: list.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    list[next]?.focus();
  }
  root.addEventListener('focusin', focused);
  root.addEventListener('keydown', keydown);
  return {
    destroy() {
      observer.disconnect();
      root.removeEventListener('focusin', focused);
      root.removeEventListener('keydown', keydown);
    },
  };
});

const theme = /*@__PURE__*/ EditorView.theme({
  /* The Library column already leaves 28px beside the editor. Let the
     scroller include that space while keeping every text line its full width. */
  '.library-page-edit &.cm-live-preview .cm-scroller': { marginInlineEnd: '-28px' },
  '&.cm-editor.cm-live-preview .cm-content': { paddingInlineEnd: '28px' },
  '&.cm-live-preview :is(.cm-line, .cm-lp-block)': { position: 'relative' },
  /* CodeMirror reads the outer span's rect for the caret at end of line.
     Only its child belongs in the gutter. */
  '.cm-lp-block > .cm-lp-passage': { display: 'contents' },
  [`.${NO_PASSAGE} .cm-lp-passage`]: { display: 'none' },
  '.cm-lp-passage > [data-passage-controls]': {
    position: 'absolute', insetInlineStart: '100%', top: '0', width: '28px', justifyContent: 'center',
    lineHeight: '22px', textIndent: '0', whiteSpace: 'nowrap',
  },
  '.library-passage [data-copy-line]': { paddingInline: '1px', minWidth: '20px' },
  '.library-passage [data-copy-line]:empty::before': { content: '"L" attr(data-copy-line)' },
  '.library-passage-line > [data-passage-controls]': { marginInlineStart: '2px' },
  '.cm-lp-passage [data-copy-heading]': { padding: '0 4px' },
  ':is(.cm-line, .cm-lp-block):hover .cm-lp-passage > [data-passage-controls]': { opacity: '1' },
});

export const passageControls = [buttons, passageKeys, theme];
