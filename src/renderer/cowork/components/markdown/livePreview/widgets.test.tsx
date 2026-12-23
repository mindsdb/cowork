import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorView } from '@codemirror/view';

vi.mock('../../../lib/skillsStore', () => ({ useSkillNames: () => new Set() }));

import MarkdownEditor from '../MarkdownEditor';
import { livePreview } from '.';

/* happy-dom fires selectionchange inside CodeMirror's own update while the
   editor holds the focus, which CodeMirror refuses, so the editor's focus()
   is a spy here. */
beforeEach(() => {
  vi.spyOn(EditorView.prototype, 'focus').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/* Mounts the editor on `text` with live preview, its caret on `line`, and
   lets the state take the finished parse, so every closed block draws. */
function mountText(text: string, line: number): EditorView {
  render(
    <MarkdownEditor
      initialText={text} separator={'\n'} docKey="pg_1" initialLine={line} onChange={vi.fn()} onSave={vi.fn()}
      ariaLabel="Markdown" frontmatter livePreview={livePreview}
    />,
  );
  const dom = document.querySelector<HTMLElement>('.cm-editor');
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view) throw new Error('No editor view is mounted.');
  if (!ensureSyntaxTree(view.state, view.state.doc.length, 5_000)) throw new Error('The text did not parse.');
  act(() => view.dispatch({}));
  return view;
}

/* Fires a mouse event of `type` with `button` on `target`, and answers
   whether a listener cancelled it and whether it reached the document. */
function press(target: Element, type: 'click' | 'auxclick', button: number) {
  let reached = false;
  const listen = () => { reached = true; };
  document.addEventListener(type, listen);
  const event = new MouseEvent(type, { button, bubbles: true, cancelable: true });
  try {
    act(() => { target.dispatchEvent(event); });
  } finally {
    document.removeEventListener(type, listen);
  }
  return { cancelled: event.defaultPrevented, reached };
}

describe('a link inside a drawn block', () => {
  const text = '| Source | Runs |\n| --- | --- |\n| [docs](https://example.test/docs) | 3 |\n\nAfter.\n';

  function drawnLink(view: EditorView): Element {
    const link = view.contentDOM.querySelector('.cm-lp-block table a[href="https://example.test/docs"]');
    if (!link) throw new Error('The table draws no link.');
    return link;
  }

  it('opens nothing on a middle click, places no caret and changes no text', () => {
    const view = mountText(text, 5);
    const head = view.state.selection.main.head;
    const middle = press(drawnLink(view), 'auxclick', 1);
    expect(middle).toEqual({ cancelled: true, reached: false });
    expect(view.state.selection.main.head).toBe(head);
    expect(view.state.sliceDoc()).toBe(text);
  });

  it('opens nothing on a click, and places the caret at the block\'s start, which opens its source', () => {
    const view = mountText(text, 5);
    const click = press(drawnLink(view), 'click', 0);
    expect(click).toEqual({ cancelled: true, reached: false });
    expect(view.state.selection.main.head).toBe(0);
    expect(view.contentDOM.querySelector('.cm-lp-block table')).toBeNull();
    expect(view.state.sliceDoc()).toBe(text);
  });

  it('leaves a middle click outside a link to the block\'s content', () => {
    const view = mountText(text, 5);
    const cell = view.contentDOM.querySelector('.cm-lp-block table th');
    if (!cell) throw new Error('The table draws no header cell.');
    expect(press(cell, 'auxclick', 1)).toEqual({ cancelled: false, reached: true });
  });
});
