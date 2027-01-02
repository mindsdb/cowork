import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorView } from '@codemirror/view';

vi.mock('../../../lib/skillsStore', () => ({ useSkillNames: () => new Set() }));

import { host } from '../../../../platform/host';
import { ProjectFileLinkContext, type ProjectFileLinkRenderer } from '../markdownReader';
import MarkdownEditor from '../MarkdownEditor';
import { livePreview } from '.';
import { passageAt } from './widgets';

/* happy-dom fires selectionchange inside CodeMirror's own update while the
   editor holds the focus, which CodeMirror refuses, so the editor's focus()
   is a spy here. */
beforeEach(() => {
  vi.spyOn(EditorView.prototype, 'focus').mockImplementation(() => {});
  vi.spyOn(host, 'openExternal').mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/* Mounts the editor on `text` with live preview, its caret on `line`, and
   lets the state take the finished parse, so every closed block draws. */
function mountText(
  text: string, line: number, onLibraryLink?: (href: string) => void, renderFile: ProjectFileLinkRenderer | null = null,
  sharedFindings = false,
): EditorView {
  render(
    <ProjectFileLinkContext.Provider value={renderFile}>
      <MarkdownEditor
        initialText={text} separator={'\n'} docKey="pg_1" initialLine={line} onChange={vi.fn()} onSave={vi.fn()}
        ariaLabel="Markdown" frontmatter livePreview={livePreview} readerPageId="pg_1" onLibraryLink={onLibraryLink}
        sharedFindings={sharedFindings}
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

describe('a question after each list mark', () => {
  const TEXT = 'Intro.\n\n## Needs your word\n\n- [q1] One?\n\n* [q2] Two?\n\n+ [q3] Three?\n';

  it.each([
    [true, 3, 'Two?'],
    [false, 1, '[q2] Two?'],
  ])('draws and names its items by the sidecar\'s rule, on shared findings = %s', (sharedFindings, questions, label) => {
    const view = mountText(TEXT, 1, undefined, null, sharedFindings);
    expect(view.contentDOM.querySelectorAll('.cm-lp-block li[data-needs-word="open"]')).toHaveLength(questions);
    expect(passageAt(view, 7)?.label).toBe(label);
    expect(view.state.sliceDoc()).toBe(TEXT);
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

it.each([
  ['table', '| Title |\n| --- |\n| Body |'],
  ['needsWord', '## Needs your word\n\n- [q1] Is this right?'],
])('marks an interior line of a closed %s for two seconds without reopening it or disturbing the selection', (kind, block) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const text = 'Intro.\n\n' + block + '\n\n## After';
  const changed = vi.fn();
  const target = (line: number) => (
    <MarkdownEditor initialText={text} separator={'\n'} docKey="pg_1" onChange={changed} onSave={vi.fn()}
      ariaLabel="Markdown" livePreview={livePreview} readerPageId="pg_1" navigationTarget={{ line, visit: {} }} />
  );
  const { container, rerender } = render(target(5));
  const view = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!;
  // On a busy worker CodeMirror can defer the end of even a small parse.
  expect(ensureSyntaxTree(view.state, view.state.doc.length, 5_000)).not.toBeNull();
  act(() => view.dispatch({}));
  const selection = view.state.selection;
  const widget = container.querySelector('.cm-lp-block[data-lp-kind="' + kind + '"]')!;
  expect(widget).toHaveClass('library-reader-flash');
  expect(widget).toHaveAttribute('data-line', '5');
  act(() => { vi.advanceTimersByTime(1500); });
  rerender(target(3));
  expect(widget).toHaveAttribute('data-line', '3');
  act(() => { vi.advanceTimersByTime(1999); });
  expect(widget).toHaveClass('library-reader-flash');
  act(() => { vi.advanceTimersByTime(1); });
  expect(widget).toBeInTheDocument();
  expect(widget).not.toHaveAttribute('data-line');
  expect(container.querySelector('.library-reader-flash')).toBeNull();
  expect(view.state.selection.eq(selection)).toBe(true);
  expect(view.focus).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
});

describe('passage addresses in live preview', () => {
  it('copies a heading and a line from the current draft, including after an insertion above them', async () => {
    const user = userEvent.setup();
    const text = '#### Fix\n\n## Fix\n\nRelease **the lock**.';
    const view = mountText(text, 5);
    for (const shift of [0, 2]) {
      if (shift) act(() => view.dispatch({ changes: { from: 0, insert: 'First.\n\n' }, userEvent: 'input.type' }));
      const selection = view.state.selection;
      const heading = view.contentDOM.querySelectorAll<HTMLButtonElement>('[data-copy-heading]')[1];
      expect(heading).toHaveAccessibleName('Copy address to Fix, line ' + (3 + shift));
      heading.focus();
      await user.keyboard('{Enter}');
      expect(await navigator.clipboard.readText()).toBe('[Fix](library:pg_1#doc-fix-1)');
      const line = view.contentDOM.querySelector<HTMLButtonElement>('[data-copy-line="' + (5 + shift) + '"]')!;
      await user.click(line);
      expect(await navigator.clipboard.readText()).toBe('[Release the lock.](library:pg_1#L' + (5 + shift) + ')');
      expect(view.state.selection.eq(selection)).toBe(true);
      expect(view.state.sliceDoc()).toBe((shift ? 'First.\n\n' : '') + text);
      expect(view.focus).not.toHaveBeenCalled();
    }
  });

  it.each([false, true])('uses document lines and duplicate ids inside blocks with reference definitions = %s', async references => {
    const user = userEvent.setup();
    const link = references ? '[Docs][docs]' : '[Docs](#fix)';
    const text = [
      '### Fix', '', '| Source |', '| --- |', '| ' + link + ' |', '',
      '## Needs your word', '', '### Fix', '', '- [q1] Read ' + link + '?', '', '## After',
      ...(references ? ['', '[docs]: #fix'] : []),
    ].join('\n');
    const view = mountText(text, 13, vi.fn());
    for (const shift of [0, 2]) {
      if (shift) act(() => view.dispatch({ changes: { from: 0, insert: 'More.\n\n' }, userEvent: 'input.type' }));
      const selection = view.state.selection;
      const table = view.contentDOM.querySelector('.cm-lp-block[data-lp-kind="table"]')!;
      const section = view.contentDOM.querySelector('.cm-lp-block[data-lp-kind="needsWord"]')!;
      expect(table.querySelectorAll('[data-copy-line]')).toHaveLength(1);
      expect(table.querySelector('[data-library-href="#fix"]')).toBeInTheDocument();
      await user.click(table.querySelector('[data-copy-line]')!);
      expect(await navigator.clipboard.readText()).toMatch('#L' + (3 + shift) + ')');
      await user.click(section.querySelectorAll('[data-copy-heading]')[1]);
      expect(await navigator.clipboard.readText()).toBe('[Fix](library:pg_1#doc-fix-1)');
      await user.click(section.querySelector('[data-copy-line="' + (11 + shift) + '"]')!);
      expect(await navigator.clipboard.readText()).toMatch('#L' + (11 + shift) + ')');
      expect(view.state.selection.eq(selection)).toBe(true);
      expect(view.state.sliceDoc()).toBe((shift ? 'More.\n\n' : '') + text);
    }
  });
});
