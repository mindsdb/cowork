import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorView } from '@codemirror/view';

vi.mock('../../../lib/skillsStore', () => ({ useSkillNames: () => new Set() }));

import { host } from '../../../../platform/host';
import { ProjectFileLinkContext, type ProjectFileLinkRenderer } from '../markdownReader';
import MarkdownEditor from '../MarkdownEditor';
import { livePreview } from '.';

/* happy-dom fires selectionchange inside CodeMirror's own update while the
   editor holds the focus, which CodeMirror refuses, so the editor's focus()
   is a spy here. */
beforeEach(() => {
  vi.spyOn(EditorView.prototype, 'focus').mockImplementation(() => {});
  vi.spyOn(host, 'openExternal').mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/* Mounts the editor on `text` with live preview, its caret on `line`, and
   lets the state take the finished parse, so every closed block draws. */
function mountText(
  text: string, line: number, onLibraryLink?: (href: string) => void, renderFile: ProjectFileLinkRenderer | null = null,
): EditorView {
  render(
    <ProjectFileLinkContext.Provider value={renderFile}>
      <MarkdownEditor
        initialText={text} separator={'\n'} docKey="pg_1" initialLine={line} onChange={vi.fn()} onSave={vi.fn()}
        ariaLabel="Markdown" frontmatter livePreview={livePreview} readerPageId="pg_1" onLibraryLink={onLibraryLink}
      />
    </ProjectFileLinkContext.Provider>,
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

describe('a link that names a definition', () => {
  const LINK = '[docs]: https://example.test/docs';

  it.each([
    ['a table', `| Source |\n| --- |\n| [the docs][Docs] |\n\nAfter.\n\n${LINK}\n`, 5],
    ['Needs your word', `## Needs your word\n\n- [q1] Are [the docs][docs] right?\n\n## After\n\n${LINK}\n`, 5],
  ])('draws as a link in %s, from a definition below it', (_name, text, line) => {
    const view = mountText(text, line);
    const drawn = view.contentDOM.querySelector('.cm-lp-block');
    expect(drawn?.querySelector('a[href="https://example.test/docs"]')?.textContent).toContain('the docs');
    expect(drawn?.textContent).not.toContain('[docs]');
    expect(view.state.sliceDoc()).toBe(text);
  });

  it('keeps the Needs your word box around the section', () => {
    const view = mountText(`## Needs your word\n\n- [q1] Are [the docs][docs] right?\n\n## After\n\n${LINK}\n`, 5);
    expect(view.contentDOM.querySelector('.cm-lp-block [data-needs-word-section] [data-needs-word]')).not.toBeNull();
  });
});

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

  it('opens the link through the host without moving the caret or opening the source', () => {
    const view = mountText(text, 5);
    const selection = view.state.selection;
    expect(press(drawnLink(view), 'click', 0).cancelled).toBe(true);
    expect(host.openExternal).toHaveBeenCalledExactlyOnceWith('https://example.test/docs');
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(view.contentDOM.querySelector('.cm-lp-block table')).not.toBeNull();
    expect(view.state.sliceDoc()).toBe(text);
  });

  it('opens a Library link inside a table through the page', () => {
    const open = vi.fn();
    const view = mountText(text.replace('https://example.test/docs', 'library:pg_a#L3'), 5, open);
    const button = view.contentDOM.querySelector('.cm-lp-block table button[data-library-href]');
    if (!button) throw new Error('The table draws no page link.');
    fireEvent.mouseDown(button);
    fireEvent.click(button);
    expect(open).toHaveBeenCalledExactlyOnceWith('library:pg_a#L3');
    expect(view.state.selection.main.head).toBe(view.state.doc.line(5).from);
    expect(host.openExternal).not.toHaveBeenCalled();
  });

  it('leaves a middle click outside a link to the block\'s content', () => {
    const view = mountText(text, 5);
    const cell = view.contentDOM.querySelector('.cm-lp-block table th');
    if (!cell) throw new Error('The table draws no header cell.');
    expect(press(cell, 'auxclick', 1)).toEqual({ cancelled: false, reached: true });
  });
});

describe('inline links', () => {
  it('routes the label, reference and autolink without moving the caret, ignoring unsupported destinations', () => {
    const text = 'See [page](library:pg_a#L2) [near](#doc-here) [note][Doc] <https://example.test> '
      + '[bad](javascript:bad) [local](file:///bad) [other](memo.pdf).\n\n[doc]: notes.md\n\nAfter.';
    const open = vi.fn();
    const view = mountText(text, 5, open);
    const selection = view.state.selection;
    const links = Array.from(view.contentDOM.querySelectorAll<HTMLElement>('[data-lp-href]'));
    expect(links.map(link => link.textContent)).toEqual(['page', 'near', 'note', 'https://example.test']);
    for (const link of links.slice(0, 3)) {
      expect(fireEvent.mouseDown(link, { button: 0 })).toBe(false);
      fireEvent.mouseUp(link);
      fireEvent.click(link);
    }
    fireEvent.keyDown(links[3], { key: 'Enter' });
    expect(open.mock.calls).toEqual([['library:pg_a#L2'], ['#doc-here'], ['notes.md']]);
    expect(host.openExternal).toHaveBeenCalledExactlyOnceWith('https://example.test');
    expect(view.focus).not.toHaveBeenCalled();
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(view.state.sliceDoc()).toBe(text);
  });

  it('selects text on a drag starting on the label without opening the link', () => {
    const view = mountText('See [docs](https://example.test) now.\nAfter.', 2);
    const link = view.contentDOM.querySelector('[data-lp-href]');
    if (!link) throw new Error('The editor draws no link.');
    vi.spyOn(view, 'posAtCoords').mockReturnValueOnce(5).mockReturnValueOnce(8);
    fireEvent.mouseDown(link, { button: 0, buttons: 1 });
    fireEvent.mouseMove(document, { buttons: 1, clientX: 10 });
    fireEvent.mouseUp(document);
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('doc');
    expect(host.openExternal).not.toHaveBeenCalled();
  });

  it('follows a linked image through the page without placing a caret', () => {
    const open = vi.fn();
    const view = mountText('[![report](cover.png)](summary.md)\nAfter.', 2, open);
    const image = view.contentDOM.querySelector('.cm-lp-inline-image');
    if (!image) throw new Error('The editor draws no inline image.');
    fireEvent.mouseDown(image);
    fireEvent.mouseUp(image);
    fireEvent.click(image);
    expect(open).toHaveBeenCalledExactlyOnceWith('summary.md');
    expect(view.state.selection.main.head).toBe(view.state.doc.line(2).from);
  });

  it('shows a card only for a file recognized by the project', () => {
    const open = vi.fn();
    const view = mountText('[report](project-file:report.pdf) [other](project-file:other.pdf)\nAfter.', 2, undefined,
      ({ name }) => name === 'report.pdf' ? <button onClick={open}>{name}</button> : null);
    const card = view.contentDOM.querySelector('button');
    if (!card) throw new Error('The editor draws no file card.');
    expect(card.textContent).toBe('report.pdf');
    expect(view.contentDOM.textContent).toContain('other');
    expect(view.contentDOM.querySelector('a, [data-lp-href]')).toBeNull();
    fireEvent.mouseDown(card);
    fireEvent.click(card);
    expect(open).toHaveBeenCalledOnce();
    expect(view.state.selection.main.head).toBe(view.state.doc.line(2).from);
    expect(host.openExternal).not.toHaveBeenCalled();
  });
});
