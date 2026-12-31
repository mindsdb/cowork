import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { isolateHistory, redo, undo } from '@codemirror/commands';
import { StateField, Transaction, type ChangeSet, type ChangeSpec, type Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { joinsVersion } from '../../components/markdown/editorJoin';
import MarkdownEditor from '../../components/markdown/MarkdownEditor';
import type { LineSeparator } from '../../components/markdown/markdownEditorText';
import {
  editorImagePhrases, pastedImagePhrases, type ImageAction, type ImagePhrases, type PageImageUploadResult,
} from './imageIntake';
import { pageImagePaste, PendingPastes, REFUSAL_HOLD_MS } from './pageImagePaste';

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.resetAllMocks();
});

const LINK = '../images/0123456789abcdef0123456789abcdef.png';
const OTHER_LINK = '../images/fedcba9876543210fedcba9876543210.png';
const KB = 1024;
const MB = 1024 * 1024;

/* An upload the test answers when it chooses. */
function heldUpload() {
  const answers: ((result: PageImageUploadResult) => void)[] = [];
  const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>(
    () => new Promise(resolve => { answers.push(resolve); }),
  );
  /* Answers the oldest open upload, and lets the editor take the answer and
     the next upload, of this paste or a paste after it, start. Each step
     between them is a promise's turn, and the test's timers may be fake. */
  const answer = async (result: PageImageUploadResult) => {
    const next = answers.shift();
    if (!next) throw new Error('No upload is waiting.');
    await act(async () => {
      next(result);
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    });
  };
  return { upload, answer };
}

/* A Library page's editor's words: the page's for a paste, and the words
   that say an image "can be added" for a drop. */
const libraryPagePhrases = (action: ImageAction) => editorImagePhrases('page', action);

function renderEditor({
  upload, text = '', separator = '\n', readOnly = false, pastes = new PendingPastes(), closedText = () => {},
  phrases = pastedImagePhrases, more = [], frontmatter = false,
}: {
  upload: (file: File) => Promise<PageImageUploadResult>; text?: string; separator?: LineSeparator; readOnly?: boolean;
  pastes?: PendingPastes; closedText?: (text: string) => void; phrases?: (action: ImageAction) => ImagePhrases;
  more?: readonly Extension[]; frontmatter?: boolean;
}) {
  const extensions = [pageImagePaste({ upload, phrases, pastes, closedText }), ...more];
  render(<MarkdownEditor initialText={text} separator={separator} docKey="pg_1" onChange={() => {}} onSave={() => {}}
    ariaLabel="Markdown" readOnly={readOnly} extensions={extensions} frontmatter={frontmatter} />);
  const dom = document.querySelector<HTMLElement>('.cm-editor');
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view) throw new Error('No editor view is mounted.');
  return view;
}

/* A clipboard image of `size` bytes. The bytes stay small; the size is what the paste reads. */
function image(name: string, size: number, type = 'image/png'): File {
  const file = new File([new Uint8Array(8)], name, { type });
  Object.defineProperty(file, 'size', { value: size });
  return file;
}

/* A paste's clipboard as Chromium fills it: each file as a file item and in
   `files`, each string as a string item, and every type in `types`. */
function clipboard(files: readonly File[], strings: Record<string, string> = {}) {
  const items = [
    ...files.map(file => ({ kind: 'file', type: file.type, getAsFile: () => file, getAsString: () => {} })),
    ...Object.keys(strings).map(type => ({ kind: 'string', type, getAsFile: () => null, getAsString: () => {} })),
  ];
  return {
    files, items, types: [...(files.length > 0 ? ['Files'] : []), ...Object.keys(strings)],
    getData: (type: string) => strings[type] ?? '',
  };
}

/* Pastes into the editor at its caret, and answers whether the editor took the paste. */
function paste(view: EditorView, files: readonly File[], strings: Record<string, string> = {}): boolean {
  let taken = false;
  act(() => {
    taken = !fireEvent.paste(view.contentDOM, { clipboardData: clipboard(files, strings) });
  });
  return taken;
}

/* Drops a transfer on the editor at a point the view reads as `at`, and
   answers whether the editor took the drop. happy-dom lays nothing out, so
   the view's reading of the point is the test's. */
function drop(view: EditorView, files: readonly File[], at: number, strings: Record<string, string> = {}): boolean {
  const posAtCoords = vi.spyOn(view, 'posAtCoords').mockReturnValue(at);
  const event = createEvent.drop(view.contentDOM, { dataTransfer: clipboard(files, strings) });
  Object.defineProperties(event, { clientX: { value: 40 }, clientY: { value: 60 } });
  let taken = false;
  act(() => {
    taken = !fireEvent(view.contentDOM, event);
  });
  if (files.length > 0 && !view.state.readOnly) expect(posAtCoords).toHaveBeenCalledWith({ x: 40, y: 60 });
  posAtCoords.mockRestore();
  return taken;
}

function placeCaret(view: EditorView, at: number) {
  act(() => view.dispatch({ selection: { anchor: at } }));
}

function type(view: EditorView, at: number, text: string) {
  act(() => view.dispatch({ changes: { from: at, insert: text }, userEvent: 'input.type' }));
}

/* A text with its caret or its paste's place marked by `^`. */
function marked(text: string): { text: string; at: number } {
  return { text: text.replace('^', ''), at: text.indexOf('^') };
}

/* Merges another writer's version into the text as the editor's join() does:
   small changes outside the undo history, with no user event. */
function join(view: EditorView, changes: ChangeSpec) {
  act(() => view.dispatch({ changes, annotations: [Transaction.addToHistory.of(false), joinsVersion.of(true)] }));
}

/* Which line of the text each block line of a paste is drawn before or
   after, in the text's order. */
function drawnBeside(view: EditorView): string[] {
  const { doc } = view.state;
  const places: string[] = [];
  for (const source of view.state.facet(EditorView.decorations)) {
    const set = typeof source === 'function' ? source(view) : source;
    set.between(0, doc.length, (from, to, { spec }) => {
      if (spec.block === true && from === to) places.push(`${spec.side < 0 ? 'before' : 'after'} line ${doc.lineAt(from).number}`);
    });
  }
  return places;
}

describe('pasting an image into a page', () => {
  it('uploads a pasted PNG once, shows Saving image while it uploads, then writes its link and its block at the paste', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Before after' });
    placeCaret(view, 'Before '.length);
    const file = image('ci-failure.png', 412 * KB);
    expect(paste(view, [file])).toBe(true);

    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledWith(file);
    expect(screen.getByRole('status')).toHaveTextContent('Saving image…');
    expect(view.state.sliceDoc()).toBe('Before after');

    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(`Before ![ci-failure](${LINK})after`);
    expect(screen.queryByText('Saving image…')).toBeNull();
    const block = screen.getByText('ci-failure.png · pasted · 412 KB');
    expect(block).toHaveClass('cm-page-image-pasted');
    /* The block lives in the editor's state, not in the text. */
    expect(view.state.sliceDoc()).not.toContain('pasted');
  });

  it('writes the link where the paste was after typing before it, and before what the user typed at the caret', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'one two' });
    placeCaret(view, 'one'.length);
    paste(view, [image('shot.png', 2 * KB)]);
    type(view, 0, 'zero ');
    /* The caret sat at the paste, so text typed there follows the image. */
    type(view, view.state.selection.main.head, ' typed');
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(`zero one![shot](${LINK}) typed two`);
  });

  it('sends nothing for an image over 10 MB and names its size, writing nothing', () => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload, text: 'Text' });
    expect(paste(view, [image('huge.png', Math.round(14.2 * MB))])).toBe(true);
    expect(upload).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('That image is 14.2 MB. Images up to 10 MB paste into a page.');
    expect(view.state.sliceDoc()).toBe('Text');
    expect(screen.queryByText('Saving image…')).toBeNull();
  });

  it('uploads each of two images with one clipboard name, and writes both links in order on lines of their own', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Top\r\n', separator: '\r\n' });
    placeCaret(view, view.state.doc.length);
    const first = image('image.png', 3 * KB);
    const second = image('image.png', 5 * KB);
    paste(view, [first, second]);
    expect(upload).toHaveBeenCalledTimes(1);
    await answer({ ok: true, link: LINK });
    expect(upload).toHaveBeenCalledTimes(2);
    expect(upload.mock.calls.map(([file]) => file)).toEqual([first, second]);
    await answer({ ok: true, link: OTHER_LINK });
    /* The second link starts on a line of its own, with the page's own line break. */
    expect(view.state.sliceDoc()).toBe(`Top\r\n![image](${LINK})\r\n![image](${OTHER_LINK})`);
    expect(screen.getByText('image.png · pasted · 3 KB')).toBeInTheDocument();
    expect(screen.getByText('image.png · pasted · 5 KB')).toBeInTheDocument();
  });

  it('names an image one byte over the limit by its size rounded up, so it never reads as the limit', () => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload, text: 'Text' });
    paste(view, [image('edge.png', 10 * MB + 1)]);
    expect(upload).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('That image is 10.1 MB. Images up to 10 MB paste into a page.');
  });

  it('writes nothing for an image the Library refuses as unsupported', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Text' });
    paste(view, [image('photo.heic.png', 40 * KB)]);
    await answer({ ok: false, refusal: 'unsupported' });
    expect(view.state.sliceDoc()).toBe('Text');
    const line = screen.getByRole('alert');
    expect(line).toHaveTextContent('Only PNG, JPEG, GIF and WebP images paste into a page.');
    expect(line).toHaveClass('cm-page-image-refused');
  });

  it('keeps a refusal that arrives after the paste through typing until it has shown for a while, then clears it at the next change', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Text' });
    placeCaret(view, 'Text'.length);
    paste(view, [image('photo.png', 40 * KB)]);
    /* The user keeps typing while the image uploads. */
    type(view, view.state.doc.length, ' more');
    await answer({ ok: false, refusal: 'unsupported' });
    expect(screen.getByRole('alert')).toHaveTextContent('Only PNG, JPEG, GIF and WebP images paste into a page.');
    type(view, view.state.doc.length, ' typing');
    expect(screen.getByRole('alert')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(REFUSAL_HOLD_MS - 1); });
    type(view, view.state.doc.length, ' on');
    expect(screen.getByRole('alert')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1); });
    /* Shown long enough, it stays until the next change. */
    expect(screen.getByRole('alert')).toBeInTheDocument();
    type(view, view.state.doc.length, '.');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(view.state.sliceDoc()).toBe('Text more typing on.');
  });

  it('ends a held refusal whose line a change with no user event replaces, as Merge\'s whole-text swap does', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Line one\nLine two' });
    placeCaret(view, view.state.doc.length);
    paste(view, [image('photo.png', 40 * KB)]);
    await answer({ ok: false, refusal: 'unsupported' });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'New one\nLine one\nLine two' } }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('clears a refused image\'s line that arrives after the paste at the next paste', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Text' });
    paste(view, [image('photo.png', 40 * KB)]);
    await answer({ ok: false, refusal: 'unsupported' });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    paste(view, [image('next.png', KB)]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('clears a refused line at the next paste', () => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload, text: 'Text' });
    paste(view, [image('huge.png', 11 * MB)]);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    paste(view, [], { 'text/plain': 'more' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('names the reason of any other failure, and a failure with no reason', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Text' });
    paste(view, [image('a.png', KB)]);
    await answer({ ok: false, refusal: 'failed', reason: 'the disk is full' });
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t save the image: the disk is full.');
    paste(view, [image('b.png', KB)]);
    await answer({ ok: false, refusal: 'failed', reason: null });
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t save the image: something went wrong.');
    expect(view.state.sliceDoc()).toBe('Text');
  });

  it('reads a rejected upload as a failure', async () => {
    const view = renderEditor({ upload: () => Promise.reject(new Error('lost')), text: 'Text' });
    paste(view, [image('a.png', KB)]);
    await act(async () => { await Promise.resolve(); });
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t save the image: something went wrong.');
  });

  it('leaves a paste of a web page\'s formatting to the Markdown paste', () => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload });
    paste(view, [], { 'text/plain': 'A bold', 'text/html': '<p>A <b>bold</b></p>' });
    expect(upload).not.toHaveBeenCalled();
    expect(view.state.sliceDoc()).toBe('A **bold**');
  });

  it('takes the image of a browser image copy, which also carries its HTML', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload });
    paste(view, [image('logo.png', KB)], {
      'text/html': '<meta charset="utf-8"><!--StartFragment--><img src="https://example.com/logo.png" alt="Logo"><!--EndFragment-->',
    });
    expect(upload).toHaveBeenCalledTimes(1);
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(`![logo](${LINK})`);
  });

  it('takes the image of a Firefox image copy, whose text is the image\'s address that its HTML\'s <img> also holds', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload });
    paste(view, [image('logo.png', KB)], {
      'text/plain': 'https://example.com/logo.png',
      'text/html': '<img src="https://example.com/logo.png" alt="Logo">',
    });
    expect(upload).toHaveBeenCalledTimes(1);
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(`![logo](${LINK})`);
  });

  it('takes the image of a Safari image copy, whose only text is the image\'s web address and which has no HTML', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload });
    paste(view, [image('cat.png', KB)], { 'text/plain': 'https://example.com/photos/cat.jpg' });
    expect(upload).toHaveBeenCalledTimes(1);
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(`![cat](${LINK})`);
  });

  it('leaves a paste whose text is more than one web address, beside its image and with no HTML, to the editor', () => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload });
    paste(view, [image('cat.png', KB)], { 'text/plain': 'https://example.com/a\nhttps://example.com/b' });
    expect(upload).not.toHaveBeenCalled();
  });

  it('leaves a paste whose text is an address that no <img> of its HTML holds to the editor', () => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload });
    paste(view, [image('logo.png', KB)], {
      'text/plain': 'https://example.com/about',
      'text/html': '<img src="https://example.com/logo.png" alt="Logo">',
    });
    expect(upload).not.toHaveBeenCalled();
    expect(screen.queryByText('Saving image…')).toBeNull();
  });

  it('leaves a Finder copy of an image beside a file that is no image to the editor, which pastes their names', () => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload });
    const pdf = new File(['%PDF'], 'notes.pdf', { type: 'application/pdf' });
    paste(view, [image('shot.png', KB), pdf], { 'text/plain': 'shot.png\rnotes.pdf' });
    expect(upload).not.toHaveBeenCalled();
    expect(screen.queryByText('Saving image…')).toBeNull();
    expect(view.state.sliceDoc()).toBe('shot.png\nnotes.pdf');
  });

  it('leaves a Finder copy of a file that is no image to the editor, which pastes its name', () => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload });
    const pdf = new File(['%PDF'], 'notes.pdf', { type: 'application/pdf' });
    paste(view, [pdf], { 'text/plain': 'notes.pdf' });
    expect(upload).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(view.state.sliceDoc()).toBe('notes.pdf');
  });

  it('takes the image of a file copied in Finder, whose text is only its name', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload });
    paste(view, [image('shot.png', KB)], { 'text/plain': 'shot.png' });
    expect(upload).toHaveBeenCalledTimes(1);
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(`![shot](${LINK})`);
  });

  it('leaves a spreadsheet\'s cells, which carry a picture of themselves, to the Markdown paste as a table', () => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload });
    paste(view, [image('image.png', 20 * KB)], {
      'text/plain': 'Region\tSales\r\nEast\t10\r\n',
      'text/html': '<html><head><style>td { color: black; }</style></head><body><table>'
        + '<tr><td>Region</td><td>Sales</td></tr><tr><td>East</td><td>10</td></tr></table></body></html>',
    });
    expect(upload).not.toHaveBeenCalled();
    expect(screen.queryByText('Saving image…')).toBeNull();
    expect(view.state.sliceDoc()).toBe(['| Region | Sales |', '| --- | --- |', '| East | 10 |'].join('\n'));
  });

  it('leaves a copy of one column of cells, with its picture, to the editor as its text', () => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload });
    paste(view, [image('image.png', 8 * KB)], {
      'text/plain': 'East\nWest\n',
      'text/html': '<table><tr><td>East</td></tr><tr><td>West</td></tr></table>',
    });
    expect(upload).not.toHaveBeenCalled();
    expect(view.state.sliceDoc()).toBe('East\nWest\n');
  });

  it('leaves a paste whose HTML holds text beside its image to the editor, though its plain text is empty', () => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload });
    paste(view, [image('image.png', 8 * KB)], { 'text/html': '<p>Quarterly <b>totals</b></p><img src="chart.png">' });
    expect(upload).not.toHaveBeenCalled();
    expect(view.state.sliceDoc()).toBe('Quarterly **totals**');
  });

  it('leaves a paste of a file that is no image to the editor', () => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload });
    const pdf = new File(['%PDF'], 'notes.pdf', { type: 'application/pdf' });
    paste(view, [pdf], { 'text/plain': 'notes' });
    expect(upload).not.toHaveBeenCalled();
    expect(view.state.sliceDoc()).toBe('notes');
  });

  it('escapes the backslash and brackets of a clipboard name in the alt text', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload });
    paste(view, [image('a]b[c\\d.png', KB)]);
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(`![a\\]b\\[c\\\\d](${LINK})`);
  });

  it('takes no image paste in a read-only editor', () => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload, text: 'Text', readOnly: true });
    paste(view, [image('a.png', KB)]);
    expect(upload).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('drops a stored image\'s block with its link\'s text', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload });
    paste(view, [image('a.png', KB)]);
    await answer({ ok: true, link: LINK });
    expect(screen.getByText('a.png · pasted · 1 KB')).toBeInTheDocument();
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length } }));
    expect(screen.queryByText('a.png · pasted · 1 KB')).toBeNull();
  });

  it('keeps a stored image\'s block on its link through a change with no user event that swaps the whole text, as Merge\'s does', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Top\n\nMiddle\n' });
    placeCaret(view, 'Top\n\nMiddle'.length);
    paste(view, [image('a.png', KB)]);
    await answer({ ok: true, link: LINK });
    const link = `![a](${LINK})`;
    expect(view.state.sliceDoc()).toBe(`Top\n\nMiddle${link}\n`);

    const merged = `New top\n\nTop\n\nMiddle${link}\n`;
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: merged } }));
    const block = screen.getByText('a.png · pasted · 1 KB');
    /* The block sits under its link's line. */
    expect(block.previousElementSibling).toHaveTextContent(`Middle${link}`);
    /* It still goes with its link's text. */
    const from = view.state.sliceDoc().indexOf(link);
    act(() => view.dispatch({ changes: { from, to: from + link.length }, userEvent: 'delete' }));
    expect(screen.queryByText('a.png · pasted · 1 KB')).toBeNull();
  });

  it('moves a stored image\'s block to its link when a change with no user event swaps a text that held only the link', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload });
    paste(view, [image('a.png', KB)]);
    await answer({ ok: true, link: LINK });
    const link = `![a](${LINK})`;
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: `New top\n\n${link}\n\nEnd` } }));
    expect(screen.getByText('a.png · pasted · 1 KB').previousElementSibling).toHaveTextContent(link);
  });

  it('drops a stored image\'s block on a change with a user event that swaps the whole text, though the new text holds its link', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Text ' });
    placeCaret(view, 'Text '.length);
    paste(view, [image('a.png', KB)]);
    await answer({ ok: true, link: LINK });
    act(() => view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: `Typed ![a](${LINK})` }, userEvent: 'input.paste',
    }));
    expect(screen.queryByText('a.png · pasted · 1 KB')).toBeNull();
  });

  it('drops a stored image\'s block when the user writes over exactly its link\'s address, and undo brings both back', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Text ' });
    placeCaret(view, 'Text '.length);
    paste(view, [image('a.png', KB)]);
    await answer({ ok: true, link: LINK });
    act(() => view.dispatch({
      changes: { from: 'Text ![a]('.length, to: view.state.doc.length - 1, insert: 'x' }, userEvent: 'input.type',
      annotations: isolateHistory.of('full'),
    }));
    expect(view.state.sliceDoc()).toBe('Text ![a](x)');
    expect(screen.queryByText('a.png · pasted · 1 KB')).toBeNull();
    act(() => { undo(view); });
    expect(view.state.sliceDoc()).toBe(`Text ![a](${LINK})`);
    expect(screen.getByText('a.png · pasted · 1 KB')).toBeInTheDocument();
  });

  it('takes a stored image\'s block away on undo and brings it back with its link on redo', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Text ' });
    placeCaret(view, 'Text '.length);
    paste(view, [image('a.png', KB)]);
    await answer({ ok: true, link: LINK });
    act(() => { undo(view); });
    expect(view.state.sliceDoc()).toBe('Text ');
    expect(screen.queryByText('a.png · pasted · 1 KB')).toBeNull();
    act(() => { redo(view); });
    expect(view.state.sliceDoc()).toBe(`Text ![a](${LINK})`);
    expect(screen.getByText('a.png · pasted · 1 KB')).toBeInTheDocument();
  });

  it('brings a stored image\'s block back to its link on undo when the user deleted the link one character at a time', async () => {
    const { upload, answer } = heldUpload();
    /* The text above holds the link's first character too. */
    const view = renderEditor({ upload, text: 'Done!\n\nSee this' });
    placeCaret(view, view.state.doc.length);
    paste(view, [image('a.png', KB)]);
    await answer({ ok: true, link: LINK });
    const end = view.state.doc.length;
    act(() => {
      for (let to = end; to > 'Done!\n\nSee this'.length; to -= 1) {
        /* The first deletion starts an undo step of its own, apart from the paste. */
        const annotations = to === end ? isolateHistory.of('before') : [];
        view.dispatch({ changes: { from: to - 1, to }, userEvent: 'delete.backward', annotations });
      }
    });
    expect(screen.queryByText('a.png · pasted · 1 KB')).toBeNull();
    act(() => { undo(view); });
    expect(screen.getByText('a.png · pasted · 1 KB').previousElementSibling).toHaveTextContent(`See this![a](${LINK})`);
  });

  it('keeps each stored image\'s block on its link when the links land inside a CRLF line of an LF file, which moves them', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'a\r\nb' });
    /* The caret sits between the line's carriage return and its line feed. */
    placeCaret(view, 'a\r'.length);
    paste(view, [image('x.png', KB), image('y.png', KB)]);
    await answer({ ok: true, link: LINK });
    await answer({ ok: true, link: OTHER_LINK });
    expect(view.state.sliceDoc()).toBe(`a![x](${LINK})\n![y](${OTHER_LINK})\r\nb`);
    expect(screen.getByText('x.png · pasted · 1 KB').previousElementSibling).toHaveTextContent(LINK);
    expect(screen.getByText('y.png · pasted · 1 KB').previousElementSibling).toHaveTextContent(OTHER_LINK);
    /* The block goes with exactly its link's address. */
    const from = 'a![x]('.length;
    act(() => view.dispatch({ changes: { from, to: from + LINK.length } }));
    expect(screen.queryByText('x.png · pasted · 1 KB')).toBeNull();
    expect(screen.getByText('y.png · pasted · 1 KB')).toBeInTheDocument();
  });

  it('moves the caret past the link it writes at the caret, so text typed after the answer follows the image', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'See the trace: ' });
    placeCaret(view, view.state.doc.length);
    paste(view, [image('ci-failure.png', KB)]);
    await answer({ ok: true, link: LINK });
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
    type(view, view.state.selection.main.head, ' It fails at step 3.');
    expect(view.state.sliceDoc()).toBe(`See the trace: ![ci-failure](${LINK}) It fails at step 3.`);
  });

  it('writes a second paste at a caret the user left alone after the first, in the order of the pastes', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Trace: ' });
    placeCaret(view, view.state.doc.length);
    paste(view, [image('a.png', KB)]);
    await answer({ ok: true, link: LINK });
    paste(view, [image('b.png', KB)]);
    await answer({ ok: true, link: OTHER_LINK });
    expect(view.state.sliceDoc()).toBe(`Trace: ![a](${LINK})![b](${OTHER_LINK})`);
  });

  it('uploads a paste made at one caret while another uploads once that one ends, and writes its link on the line after', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Trace: ' });
    placeCaret(view, view.state.doc.length);
    const first = image('a.png', KB);
    const second = image('b.png', KB);
    paste(view, [first]);
    paste(view, [second]);
    expect(upload.mock.calls.map(([file]) => file)).toEqual([first]);
    /* The two pastes wait at one place, which says Saving image once. */
    expect(screen.getAllByRole('status')).toHaveLength(1);
    await answer({ ok: true, link: LINK });
    expect(upload.mock.calls.map(([file]) => file)).toEqual([first, second]);
    await answer({ ok: true, link: OTHER_LINK });
    expect(view.state.sliceDoc()).toBe(`Trace: ![a](${LINK})\n![b](${OTHER_LINK})`);
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it.each([
    ['forward', 'keep '.length, 'keep REPLACE'.length],
    ['backward', 'keep REPLACE'.length, 'keep '.length],
  ])('replaces a %s selection with the pasted image once the image is sent', async (_direction, anchor, head) => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'keep REPLACE keep' });
    act(() => view.dispatch({ selection: { anchor, head } }));
    paste(view, [image('x.png', KB)]);
    expect(view.state.sliceDoc()).toBe('keep  keep');
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(`keep ![x](${LINK}) keep`);
  });

  it('keeps the selected text when the paste refuses every image of it', () => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload, text: 'keep REPLACE keep' });
    act(() => view.dispatch({ selection: { anchor: 'keep '.length, head: 'keep REPLACE'.length } }));
    paste(view, [image('huge.png', 11 * MB)]);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(view.state.sliceDoc()).toBe('keep REPLACE keep');
  });

  it.each([
    ['![', 2],
    ['![]', 3],
    ['![](', 4],
  ])('replaces an empty image with the pasted one when the caret is after its %s', async (_before, column) => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Above\n\nA ![]() B' });
    placeCaret(view, 'Above\n\nA '.length + column);
    paste(view, [image('x.png', KB)]);
    expect(view.state.sliceDoc()).toBe('Above\n\nA  B');
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(`Above\n\nA ![x](${LINK}) B`);
  });

  it('keeps an empty image when the paste refuses every image of it, and takes it away for an upload the Library refuses', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: '![]()' });
    placeCaret(view, 4);
    paste(view, [image('huge.png', 11 * MB)]);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(view.state.sliceDoc()).toBe('![]()');
    expect(upload).not.toHaveBeenCalled();
    paste(view, [image('photo.png', KB)]);
    await answer({ ok: false, refusal: 'unsupported' });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(view.state.sliceDoc()).toBe('');
  });

  it.each([
    ['before an empty image', '![]()', 0, (link: string) => `${link}![]()`],
    ['after an empty image', '![]()', 5, (link: string) => `![]()${link}`],
    ['between two empty images', '![]()![]()', 5, (link: string) => `![]()${link}![]()`],
    ['in an image with an address', '![](a.png)', 4, (link: string) => `![](${link}a.png)`],
    ['in an image with a description', '![a]()', 5, (link: string) => `![a](${link})`],
  ])('writes the link at the caret and removes nothing %s', async (_where, text, at, saved) => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text });
    placeCaret(view, at);
    paste(view, [image('x.png', KB)]);
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(saved(`![x](${LINK})`));
  });

  /* The page's reader takes what follows a bare address, up to the next
     space, as part of the address. */
  it.each([
    ['with a space before it after a web address', 'See https://example.test/run/1^', ' '],
    ['with a space before it after a web address in the middle of a line', 'Www.example.test/run/1^ now', ' '],
    ['with a space before it after the period that follows a web address', 'See http://localhost:3000.^', ' '],
    ['with no space added after a web address and a space', 'See https://example.test/run/1 ^', ''],
    ['with no space added after a link to a web address', 'See [the run](https://example.test/run/1)^', ''],
  ])('writes the link %s', async (_what, source, space) => {
    const { upload, answer } = heldUpload();
    const { text, at } = marked(source);
    const view = renderEditor({ upload, text });
    placeCaret(view, at);
    paste(view, [image('a.png', KB)]);
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(source.replace('^', `${space}![a](${LINK})`));
  });

  it('leaves text pasted into an empty image to the editor, which writes it as the address', () => {
    const { upload } = heldUpload();
    const view = renderEditor({ upload, text: '![]()' });
    placeCaret(view, 4);
    paste(view, [], { 'text/plain': 'https://example.test/a.png' });
    expect(view.state.sliceDoc()).toBe('![](https://example.test/a.png)');
    expect(upload).not.toHaveBeenCalled();
  });

  it.each([
    ['a fenced code block', '```\ncode\n```\n', '```\nco'.length],
    ['inline code', 'Use `x` here', 'Use `'.length],
  ])('uploads nothing pasted inside %s, and says why in a red line', (_where, text, at) => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload, text });
    placeCaret(view, at);
    expect(paste(view, [image('a.png', KB)])).toBe(true);
    expect(upload).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Images paste outside code, not inside it.');
    expect(screen.queryByText('Saving image…')).toBeNull();
    expect(view.state.sliceDoc()).toBe(text);
  });

  it('refuses an image over the limit and writes the link of the image beside it in the same paste', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Text ' });
    placeCaret(view, 'Text '.length);
    const small = image('small.png', 3 * KB);
    paste(view, [image('huge.png', Math.round(14.2 * MB)), small]);
    expect(upload.mock.calls.map(([file]) => file)).toEqual([small]);
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(`Text ![small](${LINK})`);
    expect(screen.getByRole('alert')).toHaveTextContent('That image is 14.2 MB. Images up to 10 MB paste into a page.');
    expect(screen.getByText('small.png · pasted · 3 KB')).toBeInTheDocument();
  });

  it('writes the link of a stored image after a refused one of the same paste, with no line break before it', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Text ' });
    placeCaret(view, 'Text '.length);
    paste(view, [image('a.png', KB), image('b.png', 2 * KB)]);
    await answer({ ok: false, refusal: 'failed', reason: 'the disk is full' });
    expect(upload).toHaveBeenCalledTimes(2);
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(`Text ![b](${LINK})`);
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t save the image: the disk is full.');
    expect(screen.getByText('b.png · pasted · 2 KB')).toBeInTheDocument();
  });
});

describe('a paste on its way as its editor closes', () => {
  it('sends no image still waiting, gives the text with the link on its way to closedText, and sends the closed view nothing', async () => {
    const { upload, answer } = heldUpload();
    const closedText = vi.fn<(text: string) => void>();
    const pastes = new PendingPastes();
    const view = renderEditor({ upload, text: 'Text ', pastes, closedText });
    placeCaret(view, 'Text '.length);
    paste(view, [image('first.png', KB), image('second.png', KB)]);
    paste(view, [image('third.png', KB)]);
    expect(upload).toHaveBeenCalledTimes(1);
    let ended = false;
    void pastes.after(() => { ended = true; });

    cleanup();
    const dispatch = vi.spyOn(view, 'dispatch');
    await answer({ ok: true, link: LINK });
    expect(closedText).toHaveBeenCalledTimes(1);
    expect(closedText).toHaveBeenCalledWith(`Text ![first](${LINK})`);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(dispatch).not.toHaveBeenCalled();
    expect(pastes.pending()).toBe(false);
    expect(ended).toBe(true);
  });
});

describe('PendingPastes', () => {
  it('runs each paste once the one before it ends, and after() once the last one, a paste added meanwhile included', async () => {
    const pastes = new PendingPastes();
    const order: string[] = [];
    const ends: (() => void)[] = [];
    const started = (name: string) => () => new Promise<void>(resolve => {
      order.push(name);
      ends.push(resolve);
    });
    const turns = async () => { for (let turn = 0; turn < 10; turn += 1) await Promise.resolve(); };
    pastes.add(started('a'));
    const after = pastes.after(() => order.push('after'));
    pastes.add(started('b'));
    expect(order).toEqual(['a']);
    ends.shift()!();
    await turns();
    expect(order).toEqual(['a', 'b']);
    ends.shift()!();
    await after;
    expect(order).toEqual(['a', 'b', 'after']);
    expect(pastes.pending()).toBe(false);
  });
});

class DrawnBlock extends WidgetType {
  toDOM(): HTMLElement {
    const element = document.createElement('div');
    element.className = 'drawn-block';
    return element;
  }
}

/* Where the element drawn for `selector` sits against the drawn block:
   before it, after it, or inside its lines' place, where nothing shows. */
function besideBlock(view: EditorView, selector: string): 'before' | 'after' | 'missing' {
  const mark = view.contentDOM.querySelector(selector);
  const block = view.contentDOM.querySelector('.drawn-block');
  if (!mark || !block) return 'missing';
  return block.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_PRECEDING ? 'before' : 'after';
}

/* Draws lines `first` to `last` as one block in their place, as live
   preview draws a closed table, diagram or front matter. The block keeps to
   its own lines' text as live preview's parse does, so text written at its
   edges stays outside it, and it goes when its lines do. */
function drawnLines(first: number, last: number): Extension {
  const draw = (from: number, to: number): DecorationSet => Decoration.set(
    Decoration.replace({ widget: new DrawnBlock(), block: true }).range(from, to));
  return StateField.define<DecorationSet>({
    create: state => draw(state.doc.line(first).from, state.doc.line(last).to),
    update: (drawn, tr) => {
      let next = drawn;
      drawn.between(0, tr.startState.doc.length, (from, to) => {
        const start = tr.changes.mapPos(from, 1);
        const end = tr.changes.mapPos(to, -1);
        next = start < end ? draw(start, end) : Decoration.none;
      });
      return next;
    },
    provide: field => EditorView.decorations.from(field),
  });
}

/* A block widget of another extension before line `number`, as CodeMirror's
   `side` orders it. */
function lineAbove(number: number, side: number): Extension {
  return EditorView.decorations.compute(['doc'], state => (
    Decoration.set(Decoration.widget({ widget: new DrawnBlock(), block: true, side }).range(state.doc.line(number).from))));
}

/* An edit at a line's end loses the line break after it when a block widget
   is drawn after that line. happy-dom runs no browser editing, so these pin
   where the lines of a paste are drawn, and library-editor.spec.ts types at
   a pasted link's end in Chromium. */
describe('where the lines of a paste are drawn', () => {
  it.each([
    ['above a blank line', 'One\n\nSee this^\n\nAfter', '\n', ['before line 4']],
    ['above a line of text', 'See this^\nAfter', '\n', ['before line 2']],
    ['above a line of text in a CRLF file', 'See this^\r\nAfter', '\r\n', ['before line 2']],
    ['on the text\'s last line', 'One\nSee this^', '\n', ['after line 2']],
    ['in an empty text', '^', '\n', ['after line 1']],
  ] as const)('draws a stored image\'s block, and a refused image\'s line, before the next line or after the last, %s', async (_where, source, separator, places) => {
    const { upload, answer } = heldUpload();
    const { text, at } = marked(source);
    const view = renderEditor({ upload, text, separator });
    placeCaret(view, view.state.toText(text.slice(0, at)).length);
    paste(view, [image('huge.png', 11 * MB)]);
    expect(drawnBeside(view)).toEqual(places);
    const line = view.state.doc.lineAt(view.state.selection.main.head).number;
    expect(screen.getByRole('alert').previousElementSibling).toBe(view.contentDOM.querySelectorAll('.cm-line')[line - 1]);
    paste(view, [image('a.png', KB)]);
    await answer({ ok: true, link: LINK });
    expect(drawnBeside(view)).toEqual(places);
    expect(screen.getByText('a.png · pasted · 1 KB').previousElementSibling).toHaveTextContent(`![a](${LINK})`);
  });

  it('draws each of two images\' blocks before the line after its own link', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'See this\n\nAfter' });
    placeCaret(view, 'See this'.length);
    paste(view, [image('a.png', KB), image('b.png', KB)]);
    await answer({ ok: true, link: LINK });
    await answer({ ok: true, link: OTHER_LINK });
    expect(drawnBeside(view)).toEqual(['before line 2', 'before line 3']);
    expect(screen.getByText('a.png · pasted · 1 KB').previousElementSibling).toHaveTextContent(`See this![a](${LINK})`);
    expect(screen.getByText('b.png · pasted · 1 KB').previousElementSibling).toHaveTextContent(`![b](${OTHER_LINK})`);
  });

  it('moves the block of an image on the last line before the line that Enter starts, and back when that line goes', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload });
    paste(view, [image('a.png', KB)]);
    await answer({ ok: true, link: LINK });
    expect(drawnBeside(view)).toEqual(['after line 1']);
    const end = view.state.doc.length;
    type(view, end, '\nMore');
    expect(drawnBeside(view)).toEqual(['before line 2']);
    act(() => view.dispatch({ changes: { from: end, to: view.state.doc.length }, userEvent: 'delete' }));
    expect(drawnBeside(view)).toEqual(['after line 1']);
  });

  it.each([
    ['above another block', 'Intro\n\n| a | b |\n|---|---|\n\nEnd', 'before line 5'],
    ['that ends the text', 'Intro\n\n| a | b |\n|---|---|', 'after line 4'],
  ])('draws the saving mark and the refusal of a drop under a drawn block %s beside the block', async (_where, text, place) => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text, phrases: libraryPagePhrases, more: [drawnLines(3, 4)] });
    drop(view, [image('one.png', KB)], view.state.doc.line(4).to);
    expect(drawnBeside(view)).toEqual([place]);
    expect(besideBlock(view, '.cm-page-image-saving')).toBe('after');
    await answer({ ok: false, refusal: 'unsupported' });
    expect(drawnBeside(view)).toEqual([place]);
    expect(besideBlock(view, '.cm-page-image-refused')).toBe('after');
  });

  it('draws the block of an image above everything another extension draws before the next line', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'See this\nAfter', more: [lineAbove(2, -100)] });
    placeCaret(view, 'See this'.length);
    paste(view, [image('a.png', KB)]);
    await answer({ ok: true, link: LINK });
    expect(besideBlock(view, '.cm-page-image-pasted')).toBe('before');
  });

  it('draws the refusal under one drawn block over the saving mark above the block right after it', async () => {
    const { upload, answer } = heldUpload();
    const text = '| a | b |\n|---|---|\n```mermaid\ngraph TD\n```\n\nEnd';
    const view = renderEditor({ upload, text, phrases: libraryPagePhrases, more: [drawnLines(1, 2), drawnLines(3, 5)] });
    drop(view, [image('one.png', KB)], view.state.doc.line(2).to);
    drop(view, [image('two.png', KB)], view.state.doc.line(3).from);
    await answer({ ok: false, refusal: 'unsupported' });
    expect(Array.from(view.contentDOM.children, element => element.className).slice(0, 4)).toEqual([
      'drawn-block', 'cm-page-image-refused', 'cm-page-image-saving', 'drawn-block',
    ]);
  });
});

describe('a version that joins the text around a paste', () => {
  it.each([
    ['at once', false],
    ['after its upload', true],
  ])('keeps the red line of an image refused %s, and the user\'s own change clears it', async (_when, uploads) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'One\n\nSee this\n\nAfter' });
    placeCaret(view, 'One\n\nSee this'.length);
    paste(view, [image('a.png', uploads ? KB : 11 * MB)]);
    if (uploads) {
      await answer({ ok: false, refusal: 'unsupported' });
      act(() => { vi.advanceTimersByTime(REFUSAL_HOLD_MS); });
    }
    /* A paragraph above, words of the paste's own paragraph, a paragraph below. */
    join(view, [
      { from: 0, insert: 'New\n\n' },
      { from: 'One\n\n'.length, to: 'One\n\nSee this'.length, insert: 'Look here' },
      { from: view.state.doc.length, insert: '\n\nLast' },
    ]);
    expect(view.state.sliceDoc()).toBe('New\n\nOne\n\nLook here\n\nAfter\n\nLast');
    expect(screen.getByRole('alert').previousElementSibling).toHaveTextContent('Look here');
    type(view, 0, 'x');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  /* Each `text` marks the place of a paste whose image is still uploading,
     and `joined` marks where its link must land. */
  it.each<[string, string, ChangeSpec, string]>([
    ['adds a paragraph above', 'One\n\nSee this^ now\n\nAfter', { from: 0, insert: 'New\n\n' }, 'New\n\nOne\n\nSee this^ now\n\nAfter'],
    ['adds a paragraph below', 'See this^\n\nAfter', { from: 8, insert: '\n\nNew' }, 'See this^\n\nNew\n\nAfter'],
    ['deletes a longer paragraph above', 'A long first paragraph\n\nHi^ now', { from: 0, to: 24 }, 'Hi^ now'],
    ['deletes a longer paragraph below', 'Hi^ now\n\nA long last paragraph', { from: 6, to: 29 }, 'Hi^ now'],
    ['changes words before it in its paragraph', 'See this^ now', { from: 0, to: 3, insert: 'Look at' }, 'Look at this^ now'],
    ['changes words after it in its paragraph', 'See this^ now', { from: 9, to: 12, insert: 'today' }, 'See this^ today'],
    ['rewrites the words right before it', 'See this^\n\nAfter', { from: 0, to: 8, insert: 'Look here' }, 'Look here^\n\nAfter'],
    ['adds a heading over the line it starts', '^First words\n\nAfter', { from: 0, insert: '# Title\n\n' }, '# Title\n\n^First words\n\nAfter'],
    ['adds a heading over the line it starts and changes that line\'s first word', '^First words', { from: 0, to: 5, insert: '# Title\n\nMore' }, '# Title\n\n^More words'],
    ['adds a word before the line it starts', '^First words', { from: 0, insert: 'The ' }, '^The First words'],
    ['adds a heading far over the line it starts and changes that line', 'One\n\n^First words', [{ from: 0, insert: '# Title\n\n' }, { from: 11, to: 16, insert: 'text' }], '# Title\n\nOne\n\n^First text'],
    ['changes a line away from the empty line it is on', 'One\n^\nTwo\n\nEnd', { from: 10, to: 13, insert: 'Last' }, 'One\n^\nTwo\n\nLast'],
    ['changes a line below the empty list item it is on', '- ^\n- two', { from: 5, insert: 'or ' }, '- ^\n- or two'],
    ['breaks its line in two at its place', 'See this^ now', { from: 8, insert: '\nNew\n' }, 'See this^\nNew\n now'],
    ['breaks its line in two before its place', 'One two^ three', { from: 3, insert: '\nNew' }, 'One\nNew two^ three'],
    ['breaks its line into paragraphs at its place', 'See this^ now', { from: 8, insert: '\n\nNew\n\n' }, 'See this^\n\nNew\n\n now'],
    ['breaks its line into paragraphs before its place', 'One two^ three', { from: 3, insert: '\n\nNew' }, 'One\n\nNew two^ three'],
    ['changes the word right before it and adds a paragraph with it', 'See this^', { from: 4, to: 8, insert: 'that\n\nMore' }, 'See that^\n\nMore'],
    ['writes its list item\'s last words over two lines', '- It ran and failed^\n- Next', { from: 13, to: 19, insert: 'stopped\n  as the disk was full' }, '- It ran and stopped\n  as the disk was full^\n- Next'],
    ['writes the first words of the line it starts over two lines', 'One\n\n^It failed after the build', { from: 5, to: 14, insert: 'The run stopped\nand gave up' }, 'One\n\n^The run stopped\nand gave up after the build'],
    ['adds a line of the same paragraph over the line it starts', '^First words', { from: 0, insert: 'New\n' }, 'New\n^First words'],
    ['makes its line a heading', 'First^ words', { from: 0, insert: '## ' }, '## First^ words'],
    ['makes its line an underlined heading', 'First^ words', { from: 11, insert: '\n---' }, 'First^ words\n---'],
    ['makes its line a task', 'First^ words', { from: 0, insert: '- [ ] ' }, '- [ ] First^ words'],
    ['makes its line a table row', 'First^ words', [{ from: 0, insert: '| ' }, { from: 11, insert: ' | b |\n|---|---|' }], '| First^ words | b |\n|---|---|'],
  ])('writes the link at its place when the version %s', async (_what, source, changes, joined) => {
    const { upload, answer } = heldUpload();
    const { text, at } = marked(source);
    const view = renderEditor({ upload, text });
    placeCaret(view, at);
    paste(view, [image('a.png', KB)]);
    join(view, changes);
    expect(view.state.sliceDoc()).toBe(marked(joined).text);
    expect(screen.getByRole('status')).toHaveTextContent('Saving image…');
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(joined.replace('^', `![a](${LINK})`));
    expect(screen.getByText('a.png · pasted · 1 KB')).toBeInTheDocument();
  });

  /* The deletion can take the line break before the line or the one after it. */
  it.each([
    ['before', '# Title\n\nSee this^\n\n```\ncode\n```', { from: 7, to: 17 }],
    ['after', '# Title\n\nSee this^\n\n```\ncode\n```', { from: 9, to: 19 }],
  ])('writes the links between blank lines when the version deletes their paragraph with the blank line %s it', async (_side, source, changes) => {
    const { upload, answer } = heldUpload();
    const { text, at } = marked(source);
    const view = renderEditor({ upload, text });
    placeCaret(view, at);
    paste(view, [image('a.png', KB), image('b.png', KB)]);
    join(view, changes);
    expect(view.state.sliceDoc()).toBe('# Title\n\n```\ncode\n```');
    await answer({ ok: true, link: LINK });
    await answer({ ok: true, link: OTHER_LINK });
    expect(view.state.sliceDoc()).toBe(`# Title\n\n![a](${LINK})\n![b](${OTHER_LINK})\n\n\`\`\`\ncode\n\`\`\``);
  });

  it('writes a paste\'s second link between blank lines when the version deletes the line of its first', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'One\n\n\n\n# Head' });
    placeCaret(view, 'One\n\n'.length);
    paste(view, [image('a.png', KB), image('b.png', KB)]);
    await answer({ ok: true, link: LINK });
    const { from, to } = view.state.doc.line(3);
    join(view, { from: from - 2, to });
    expect(screen.queryByText('a.png · pasted · 1 KB')).toBeNull();
    await answer({ ok: true, link: OTHER_LINK });
    expect(view.state.sliceDoc()).toBe(`One\n\n![b](${OTHER_LINK})\n\n# Head`);
  });

  it.each<[string, string, string[], string[]]>([
    ['rows', '\n| 3 | 4 |\n| 5 | 6 |', ['| 3 | 4 |', '| 5 | 6 |'], []],
    ['a row and a paragraph', '\n| 3 | 4 |\n\nNew', ['| 3 | 4 |'], ['New', '']],
    ['a paragraph', '\n\nNew', [], ['New', '']],
  ])('writes the link of a drop under a table below the table when the version adds %s there', async (_what, insert, rows, after) => {
    const { upload, answer } = heldUpload();
    const table = ['| a | b |', '|---|---|', '| 1 | 2 |'];
    const view = renderEditor({ upload, text: [...table, '', 'End'].join('\n'), phrases: libraryPagePhrases, more: [drawnLines(1, 3)] });
    drop(view, [image('a.png', KB)], view.state.doc.line(3).to);
    join(view, { from: view.state.doc.line(3).to, insert });
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe([...table, ...rows, '', `![a](${LINK})`, '', ...after, 'End'].join('\n'));
  });

  /* `saved` is the page's text at the end, with the link's place marked. */
  it.each<[string, string, ChangeSpec, string]>([
    ['writes a code block for its line', 'See this^\n\nAfter', { from: 0, to: 8, insert: '```\nsee\n```' }, '```\nsee\n```\n\n^\n\nAfter'],
    ['writes a table for its line', 'Run it^\n\nAfter', { from: 0, to: 6, insert: '| a | b |\n|---|---|' }, '| a | b |\n|---|---|\n\n^\n\nAfter'],
    ['writes a code block for the page\'s last line', 'Top\n\nRun it^', { from: 5, to: 11, insert: '```\nnpm start\n```' }, 'Top\n\n```\nnpm start\n```\n\n^'],
    ['rewrites its paragraph\'s two lines', 'Aaa bbb^\nccc ddd\n\nAfter', { from: 0, to: 15, insert: 'Xxx yyy\nzzz www' }, 'Xxx yyy\nzzz www\n\n^\n\nAfter'],
    ['puts its line in a code block', 'Run it^\n\nAfter', [{ from: 0, insert: '```\n' }, { from: 6, insert: '\n```' }], '```\nRun it\n```\n\n^\n\nAfter'],
    ['puts the line it starts in a code block', '^Run it\n\nAfter', [{ from: 0, insert: '```\n' }, { from: 6, insert: '\n```' }], '```\nRun it\n```\n\n^\n\nAfter'],
    ['puts the empty line it is on, and the lines around, in a code block', 'One\n\n^\n\nAfter', [{ from: 0, insert: '```\n' }, { from: 12, insert: '\n```' }], '```\nOne\n\n\n\nAfter\n```\n\n^'],
    ['puts the empty line it is on, and the lines around, in a comment', 'One\n\n^\n\nAfter', [{ from: 0, insert: '<!--\n' }, { from: 12, insert: '\n-->' }], '<!--\nOne\n\n\n\nAfter\n-->\n\n^'],
    ['puts the words around it in inline code', 'Run npm^ start now', [{ from: 4, insert: '`' }, { from: 13, insert: '`' }], 'Run `npm start` now\n\n^'],
    ['deletes a code block above it and changes a word of its line', 'Top\n\n```\na1\n\na2\n```\n\nSee this log^\n\n```\nb1\n\nb2\n```\n',
      [{ from: 5, to: 11, insert: 'See this new log' }, { from: 12, to: 15 }, { from: 19, to: 38 }], 'Top\n\nSee this new log\n\n```\nb1\n\nb2\n```\n\n^\n'],
    ['writes a paragraph for its list item and the one above', 'Top\n\n- step and\n- ^a build\n', [{ from: 5, to: 11, insert: 'Next\nlog' }, { from: 15, to: 25, insert: ' the page' }],
      'Top\n\nNext\nlog and the page\n\n^\n'],
    ['makes the line it starts a heading', 'One\n\n^First words\n\nAfter', { from: 5, insert: '## ' }, 'One\n\n^\n\n## First words\n\nAfter'],
    ['makes the line it starts a list item', '^First words\n\nAfter', { from: 0, insert: '- ' }, '^\n\n- First words\n\nAfter'],
    ['makes the line it starts the first item of a list', '^First words\n\nAfter', [{ from: 0, insert: '10. ' }, { from: 11, insert: '\n11. More' }], '^\n\n10. First words\n11. More\n\nAfter'],
    ['makes the line it starts a table row', '^See this\n\nAfter', [{ from: 0, insert: '| ' }, { from: 8, insert: ' | b |\n|---|---|' }], '^\n\n| See this | b |\n|---|---|\n\nAfter'],
    ['writes a heading for the table whose first row it starts', '|^ a | b |\n|---|---|\n\nAfter', { from: 0, to: 19, insert: '## More' }, '## More\n\n^\n\nAfter'],
    ['writes the empty page it is on', '^', [{ from: 0, insert: '# T\n' }, { from: 0, insert: '\nBody' }], '# T\n\nBody\n\n^'],
    ['writes on the empty line it is on', 'One\n\n^', { from: 5, insert: 'New' }, 'One\n\nNew\n\n^'],
    ['adds a paragraph over the empty line it is on', '^\nAfter', { from: 0, insert: 'New\n\n' }, 'New\n\n^\n\nAfter'],
    ['adds a paragraph right over the empty line it is on', 'One\n^', { from: 3, insert: '\n\nNew' }, 'One\n\nNew\n\n^'],
    ['adds a paragraph right over the line of spaces it is on', 'One\n  ^', { from: 3, insert: '\n\nNew' }, 'One\n\nNew\n  \n\n^'],
    ['adds a paragraph right under the empty line it is on', 'One\n^', { from: 4, insert: '\nNew' }, 'One\n\n^\n\nNew'],
    ['writes a paragraph for the list right under the empty line it is on', 'One\n^\n- two', { from: 5, to: 10, insert: 'New' }, 'One\n\n^\n\nNew'],
    ['writes a section around the empty line it is on', 'One\n\n^', [{ from: 4, insert: '\n## Next' }, { from: 5, insert: '\nMore' }], 'One\n\n## Next\n\nMore\n\n^'],
    ['writes a code block around the empty line it is on', 'One\n\n^', [{ from: 4, insert: '\n```\na' }, { from: 5, insert: '\nb\n```' }], 'One\n\n```\na\n\nb\n```\n\n^'],
  ])('writes the link between blank lines, outside what the version wrote, when it %s', async (_what, source, changes, saved) => {
    const { upload, answer } = heldUpload();
    const { text, at } = marked(source);
    const view = renderEditor({ upload, text });
    placeCaret(view, at);
    paste(view, [image('a.png', KB)]);
    join(view, changes);
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(saved.replace('^', `![a](${LINK})`));
  });

  it('writes the link under front matter that comes first once the version changes it and deletes the paragraph over it', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Intro\n\n---\ntitle: x\n---\n\nBody', frontmatter: true });
    placeCaret(view, 'Intro'.length);
    paste(view, [image('a.png', KB)]);
    join(view, [{ from: 0, to: 7 }, { from: 18, to: 19, insert: 'y' }]);
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(`---\ntitle: y\n---\n\n![a](${LINK})\n\nBody`);
  });

  it('draws the mark of a paste, and its refusal, under the table the version writes for its line and under the rows of the next version', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Run it\n\nAfter' });
    placeCaret(view, 'Run it'.length);
    paste(view, [image('huge.png', 11 * MB), image('a.png', KB)]);
    const table = '| a | b |\n|---|---|\n| 1 | 2 |';
    join(view, { from: 0, to: 6, insert: table });
    expect(drawnBeside(view)).toEqual(['before line 4', 'before line 4']);
    join(view, { from: table.length, insert: '\n| 3 | 4 |' });
    expect(drawnBeside(view)).toEqual(['before line 5', 'before line 5']);
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(`${table}\n| 3 | 4 |\n\n![a](${LINK})\n\nAfter`);
  });

  it.each<[string, string, ChangeSpec, string[]]>([
    ['on the empty line it is on', 'One\n^', { from: 3, insert: '\n\nNew' }, []],
    ['above the heading that the line it starts becomes', 'One\n\n^First words', { from: 5, insert: '## ' }, ['before line 3']],
  ])('draws the mark of a paste where its link will go: %s', (_where, source, changes, places) => {
    const { upload } = heldUpload();
    const { text, at } = marked(source);
    const view = renderEditor({ upload, text });
    placeCaret(view, at);
    paste(view, [image('a.png', KB)]);
    join(view, changes);
    expect(drawnBeside(view)).toEqual(places);
    expect(screen.getByRole('status')).toHaveTextContent('Saving image…');
  });

  it('writes the link of a drop right under a drawn block that text follows when the version changes a line far from it', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: '$$\nx\n$$\nmore\n\nEnd', phrases: libraryPagePhrases, more: [drawnLines(1, 3)] });
    drop(view, [image('a.png', KB)], view.state.doc.line(3).to);
    join(view, { from: 14, to: 17, insert: 'Last' });
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(`$$\nx\n$$\n\n![a](${LINK})\n\nmore\n\nLast`);
  });

  it('draws the mark of a drop under the text above once the version deletes the drawn block it was over', () => {
    const { upload } = heldUpload();
    const view = renderEditor({ upload, text: 'One\n\n| a | b |\n|---|---|', phrases: libraryPagePhrases, more: [drawnLines(3, 4)] });
    drop(view, [image('a.png', KB)], view.state.doc.line(3).from);
    expect(drawnBeside(view)).toEqual(['before line 3']);
    join(view, { from: 3, to: view.state.doc.length });
    expect(view.state.sliceDoc()).toBe('One');
    expect(drawnBeside(view)).toEqual(['after line 1']);
  });

  it('keeps a stored image\'s block under its link, not under a copy above, and drops it with a link the version deletes', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'See this \n\nAfter' });
    placeCaret(view, 'See this '.length);
    paste(view, [image('a.png', KB)]);
    await answer({ ok: true, link: LINK });
    type(view, 0, `![a](${LINK})\n\n`);
    join(view, { from: view.state.doc.length, insert: ' all' });
    expect(screen.getByText('a.png · pasted · 1 KB').previousElementSibling).toHaveTextContent(`See this ![a](${LINK})`);
    act(() => { undo(view); });
    join(view, [{ from: 0, insert: 'New\n\n' }, { from: 0, to: 3, insert: 'Look at' }]);
    expect(screen.getByText('a.png · pasted · 1 KB').previousElementSibling).toHaveTextContent(`Look at this ![a](${LINK})`);
    const from = view.state.sliceDoc().indexOf('![a]');
    join(view, { from, to: view.state.doc.lineAt(from).to });
    expect(screen.queryByText('a.png · pasted · 1 KB')).toBeNull();
  });

  it('joins after the paste of an image at the page\'s end was undone, and redo brings the link and its block back', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'One\n\nSee this' });
    placeCaret(view, 'One\n\nSee this'.length);
    paste(view, [image('a.png', KB)]);
    await answer({ ok: true, link: LINK });
    act(() => { undo(view); });
    join(view, { from: 0, insert: 'New\n\n' });
    expect(screen.queryByText('a.png · pasted · 1 KB')).toBeNull();
    act(() => { redo(view); });
    expect(view.state.sliceDoc()).toBe(`New\n\nOne\n\nSee this![a](${LINK})`);
    expect(screen.getByText('a.png · pasted · 1 KB').previousElementSibling).toHaveTextContent(`See this![a](${LINK})`);
  });

  it('keeps undo alive when the user deletes a link and types before the version joins', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'One\n\nSee this' });
    placeCaret(view, 'One\n\nSee this'.length);
    paste(view, [image('a.png', KB)]);
    await answer({ ok: true, link: LINK });
    act(() => view.dispatch({
      changes: { from: 'One\n\nSee this'.length, to: view.state.doc.length }, userEvent: 'delete',
      annotations: isolateHistory.of('full'),
    }));
    type(view, 0, 'x');
    join(view, { from: 0, insert: 'New\n\n' });
    act(() => { undo(view); });
    expect(view.state.sliceDoc()).toBe('New\n\nOne\n\nSee this');
    act(() => { undo(view); });
    expect(view.state.sliceDoc()).toBe(`New\n\nOne\n\nSee this![a](${LINK})`);
    expect(screen.getByText('a.png · pasted · 1 KB').previousElementSibling).toHaveTextContent(`See this![a](${LINK})`);
  });
});

describe('dropping an image on a page', () => {
  it('stores an image dropped on the editor where it lands, not at the caret, and names it in the drop\'s words', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Before after', phrases: libraryPagePhrases });
    placeCaret(view, 0);
    const file = image('shot.png', 2 * KB);
    expect(drop(view, [file], 'Before '.length)).toBe(true);
    expect(upload).toHaveBeenCalledExactlyOnceWith(file);
    expect(screen.getByRole('status')).toHaveTextContent('Saving image…');
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(`Before ![shot](${LINK})after`);
    expect(screen.getByText('shot.png · added · 2 KB')).toHaveClass('cm-page-image-pasted');
  });

  it('keeps the words of a Library page for a paste, and says an image "can be added" for a drop', () => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload, text: 'Text', phrases: libraryPagePhrases });
    paste(view, [image('huge.png', Math.round(14.2 * MB))]);
    expect(screen.getByRole('alert')).toHaveTextContent('That image is 14.2 MB. Images up to 10 MB paste into a page.');
    drop(view, [image('huge.png', Math.round(14.2 * MB))], 0);
    expect(screen.getByRole('alert')).toHaveTextContent('That image is 14.2 MB. Images up to 10 MB can be added.');
    expect(upload).not.toHaveBeenCalled();
  });

  it('leaves a drop of a file that is no image to the editor\'s own drop, which inserts its text', async () => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload, text: 'Text', phrases: libraryPagePhrases });
    const notes = new File(['# Notes'], 'notes.md', { type: 'text/markdown' });
    const posAtCoords = vi.spyOn(view, 'posAtCoords').mockReturnValue(4);
    /* The editor's own drop reads the file, then writes through dispatch,
       which happy-dom can't run inside a drop (see the drag of text below). */
    const dispatch = vi.spyOn(view, 'dispatch').mockImplementation(() => {});
    act(() => {
      fireEvent.drop(view.contentDOM, { dataTransfer: clipboard([notes], {}) });
    });
    await waitFor(() => expect(dispatch).toHaveBeenCalled());
    const [[spec]] = dispatch.mock.calls as unknown as [[{ changes: ChangeSet; userEvent: string }]];
    dispatch.mockRestore();
    posAtCoords.mockRestore();
    expect(spec.userEvent).toBe('input.drop');
    expect(spec.changes.apply(view.state.doc).toString()).toBe('Text# Notes');
    expect(upload).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('stores the image of a drop and refuses the file beside it that is no image, in the drop\'s words', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, phrases: libraryPagePhrases });
    const shot = image('shot.png', KB);
    const pdf = new File(['%PDF'], 'notes.pdf', { type: 'application/pdf' });
    expect(drop(view, [shot, pdf], 0)).toBe(true);
    expect(upload.mock.calls.map(([file]) => file)).toEqual([shot]);
    expect(screen.getByRole('alert')).toHaveTextContent('Only PNG, JPEG, GIF and WebP images can be added.');
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(`![shot](${LINK})`);
  });

  it('sends a dropped file with no type, as Finder can give, for the Library to read, and shows its refusal', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Text', phrases: libraryPagePhrases });
    const untyped = image('shot', KB, '');
    drop(view, [untyped], 4);
    expect(upload).toHaveBeenCalledExactlyOnceWith(untyped);
    await answer({ ok: false, refusal: 'unsupported' });
    expect(screen.getByRole('alert')).toHaveTextContent('Only PNG, JPEG, GIF and WebP images can be added.');
    expect(view.state.sliceDoc()).toBe('Text');
  });

  it('leaves a drag of text, as of the editor\'s own selection, to the editor, which drops the text where it lands', () => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload, text: 'one two', phrases: libraryPagePhrases });
    /* The editor's own drop writes through dispatch, which happy-dom can't
       run inside a drop, since its selection event re-enters the update. */
    const dispatch = vi.spyOn(view, 'dispatch').mockImplementation(() => {});
    drop(view, [], 'one'.length, { Text: ' dragged' });
    expect(upload).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
    const [[spec]] = dispatch.mock.calls as unknown as [[{ changes: ChangeSet; userEvent: string }]];
    dispatch.mockRestore();
    expect(spec.userEvent).toBe('input.drop');
    expect(spec.changes.apply(view.state.doc).toString()).toBe('one dragged two');
  });

  it('takes no drop in a read-only editor', () => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload, text: 'Text', readOnly: true, phrases: libraryPagePhrases });
    drop(view, [image('a.png', KB)], 2);
    expect(upload).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
    expect(view.state.sliceDoc()).toBe('Text');
  });

  it.each([
    ['a fenced code block', '```\ncode\n```\n', '```\nco'.length],
    ['inline code', 'Use `x` here', 'Use `'.length],
  ])('uploads nothing dropped inside %s, and says why in a red line', (_where, text, at) => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload, text, phrases: libraryPagePhrases });
    /* The caret sits outside code: the drop's own place decides. */
    placeCaret(view, text.length);
    expect(drop(view, [image('a.png', KB)], at)).toBe(true);
    expect(upload).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Images can be added outside code, not inside it.');
    expect(view.state.sliceDoc()).toBe(text);
  });

  it('writes the images of a drop on a drawn block\'s upper half on lines of their own above it, with a blank line before the block', async () => {
    const { upload, answer } = heldUpload();
    const text = 'Intro\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nAfter';
    const view = renderEditor({ upload, text, phrases: libraryPagePhrases, more: [drawnLines(3, 5)] });
    /* posAtCoords reads the block's upper half as its first line's start. */
    expect(drop(view, [image('one.png', KB), image('two.png', KB)], view.state.doc.line(3).from)).toBe(true);
    await answer({ ok: true, link: LINK });
    await answer({ ok: true, link: OTHER_LINK });
    expect(view.state.sliceDoc()).toBe(`Intro\n\n![one](${LINK})\n![two](${OTHER_LINK})\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nAfter`);
  });

  it('writes the image of a drop on a drawn block\'s lower half on a line of its own under it, after a blank line, in the file\'s line breaks', async () => {
    const { upload, answer } = heldUpload();
    const text = 'Intro\r\n\r\n```mermaid\r\ngraph TD\r\n```\r\nAfter';
    const view = renderEditor({ upload, text, separator: '\r\n', phrases: libraryPagePhrases, more: [drawnLines(3, 5)] });
    /* posAtCoords reads the block's lower half as its last line's end. */
    expect(drop(view, [image('one.png', KB)], view.state.doc.line(5).to)).toBe(true);
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(`Intro\r\n\r\n\`\`\`mermaid\r\ngraph TD\r\n\`\`\`\r\n\r\n![one](${LINK})\r\n\r\nAfter`);
  });

  it('writes the image of a drop on drawn front matter\'s upper half under the front matter, which stays first', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({
      upload, text: '---\ntitle: x\n---\nBody', phrases: libraryPagePhrases, frontmatter: true, more: [drawnLines(1, 3)],
    });
    expect(drop(view, [image('one.png', KB)], 0)).toBe(true);
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(`---\ntitle: x\n---\n\n![one](${LINK})\n\nBody`);
  });

  it.each([
    ['\n'], ['\r\n'],
  ] as const)('writes the image of a drop on the upper half of a diagram right under a table apart from the table\'s rows (%j)', async (separator) => {
    const { upload, answer } = heldUpload();
    const text = ['Intro', '', '| a | b |', '|---|---|', '| 1 | 2 |', '```mermaid', 'graph TD', '```', '', 'End'].join(separator);
    const view = renderEditor({ upload, text, separator, phrases: libraryPagePhrases, more: [drawnLines(6, 8)] });
    expect(drop(view, [image('pic.png', KB)], view.state.doc.line(6).from)).toBe(true);
    await answer({ ok: true, link: LINK });
    /* A blank line ends the table before the link, which stands alone. */
    expect(view.state.sliceDoc()).toBe(
      ['Intro', '', '| a | b |', '|---|---|', '| 1 | 2 |', '', `![pic](${LINK})`, '', '```mermaid', 'graph TD', '```', '', 'End'].join(separator),
    );
  });

  /* Live preview draws a blank line between two blocks as a gap, where no
     drawn block has an edge, and the plain editor shows it as an empty line.
     A link dropped there goes between blank lines in either, so it never
     joins the table or paragraph on either side. */
  it.each([
    ['under a drawn table', '\n', ['| a | b |', '|---|---|', '| 1 | 2 |', '', 'End'], 4, [1, 3]],
    ['under a drawn table', '\r\n', ['| a | b |', '|---|---|', '| 1 | 2 |', '', 'End'], 4, [1, 3]],
    ['above a drawn table', '\n', ['Para', '', '| a | b |', '|---|---|', '| 1 | 2 |'], 2, [3, 5]],
    ['above a drawn table', '\r\n', ['Para', '', '| a | b |', '|---|---|', '| 1 | 2 |'], 2, [3, 5]],
    ['under a table in the plain editor', '\n', ['| a | b |', '|---|---|', '| 1 | 2 |', '', 'End'], 4, null],
    ['between two paragraphs', '\n', ['One', '', 'Two'], 2, null],
    ['between two paragraphs', '\r\n', ['One', '', 'Two'], 2, null],
  ] as const)('writes the images of a drop on the blank line %s between blank lines of their own, in the file\'s line breaks (%j)', async (
    _where, separator, lines, blank, drawn,
  ) => {
    const { upload, answer } = heldUpload();
    const more = drawn ? [drawnLines(drawn[0], drawn[1])] : [];
    const view = renderEditor({ upload, text: lines.join(separator), separator, phrases: libraryPagePhrases, more });
    expect(drop(view, [image('one.png', KB), image('two.png', KB)], view.state.doc.line(blank).from)).toBe(true);
    await answer({ ok: true, link: LINK });
    await answer({ ok: true, link: OTHER_LINK });
    /* The second image follows the first on the next line. */
    expect(view.state.sliceDoc()).toBe([
      ...lines.slice(0, blank), `![one](${LINK})`, `![two](${OTHER_LINK})`, ...lines.slice(blank - 1),
    ].join(separator));
  });

  /* A blank line inside a list is a gap too. A link dropped there takes the
     content column of the item above it, so it joins that item and the list
     goes on; a nested item whose own list ends there gives way to its
     parent's item. */
  it.each([
    ['between two items', '\n', ['- a', '', '- b'], 2, '  '],
    ['between two items', '\r\n', ['- a', '', '- b'], 2, '  '],
    ['between an item\'s paragraphs', '\n', ['1. a', '', '   b'], 2, '   '],
    ['after a nested list', '\n', ['- a', '  - n', '', '- b'], 3, '  '],
    ['after the list\'s last item', '\n', ['- a', '', 'End'], 2, ''],
  ] as const)('writes the images of a drop on the blank line %s inside that item (%j)', async (_where, separator, lines, blank, indent) => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: lines.join(separator), separator, phrases: libraryPagePhrases });
    expect(drop(view, [image('one.png', KB), image('two.png', KB)], view.state.doc.line(blank).from)).toBe(true);
    await answer({ ok: true, link: LINK });
    await answer({ ok: true, link: OTHER_LINK });
    expect(view.state.sliceDoc()).toBe([
      ...lines.slice(0, blank), `${indent}![one](${LINK})`, `${indent}![two](${OTHER_LINK})`, ...lines.slice(blank - 1),
    ].join(separator));
  });

  it('writes the images of two drops on one blank line under a drawn table apart from each other, the table and the text after', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: '| a | b |\n|---|---|\n\nEnd', phrases: libraryPagePhrases, more: [drawnLines(1, 2)] });
    drop(view, [image('one.png', KB)], view.state.doc.line(3).from);
    drop(view, [image('two.png', KB)], view.state.doc.line(3).from);
    await answer({ ok: true, link: LINK });
    await answer({ ok: true, link: OTHER_LINK });
    expect(view.state.sliceDoc()).toBe(`| a | b |\n|---|---|\n\n![one](${LINK})\n\n![two](${OTHER_LINK})\n\nEnd`);
  });

  it('changes no text for images dropped on a blank line and refused, at once or after the upload', async () => {
    const { upload, answer } = heldUpload();
    const text = '| a | b |\n|---|---|\n\nEnd';
    const view = renderEditor({ upload, text, phrases: libraryPagePhrases, more: [drawnLines(1, 2)] });
    drop(view, [image('huge.png', 14 * MB), image('one.png', KB)], view.state.doc.line(3).from);
    expect(screen.getByRole('alert')).toHaveTextContent('That image is 14 MB. Images up to 10 MB can be added.');
    await answer({ ok: false, refusal: 'unsupported' });
    expect(screen.getAllByRole('alert').at(-1)).toHaveTextContent('Only PNG, JPEG, GIF and WebP images can be added.');
    expect(view.state.sliceDoc()).toBe(text);
  });

  it('writes the images of two drops on one drawn block\'s upper half apart from each other and from the block', async () => {
    const { upload, answer } = heldUpload();
    const text = 'Intro\n\n| a | b |\n|---|---|';
    const view = renderEditor({ upload, text, phrases: libraryPagePhrases, more: [drawnLines(3, 4)] });
    drop(view, [image('one.png', KB)], view.state.doc.line(3).from);
    drop(view, [image('two.png', KB)], view.state.doc.line(3).from);
    await answer({ ok: true, link: LINK });
    await answer({ ok: true, link: OTHER_LINK });
    expect(view.state.sliceDoc()).toBe(`Intro\n\n![one](${LINK})\n\n![two](${OTHER_LINK})\n\n| a | b |\n|---|---|`);
  });

  it.each([
    ['upper', 3, 'before'],
    ['lower', 4, 'after'],
  ] as const)('shows Saving image beside a drawn block while a drop on its %s half uploads, then on the link\'s line', async (_half, line, side) => {
    const { upload, answer } = heldUpload();
    const text = 'Intro\n\n| a | b |\n|---|---|\n\nEnd';
    const view = renderEditor({ upload, text, phrases: libraryPagePhrases, more: [drawnLines(3, 4)] });
    const edge = line === 3 ? view.state.doc.line(line).from : view.state.doc.line(line).to;
    drop(view, [image('one.png', KB), image('two.png', KB)], edge);
    expect(besideBlock(view, '.cm-page-image-saving')).toBe(side);
    expect(screen.getByRole('status')).toHaveTextContent('Saving image…');
    expect(view.state.sliceDoc()).toBe(text);
    await answer({ ok: true, link: LINK });
    /* The next image's mark sits inline, at the end of the first link's line. */
    const saving = view.contentDOM.querySelector('.cm-page-image-saving');
    expect(saving?.closest('.cm-line')).toHaveTextContent(`![one](${LINK})`);
    await answer({ ok: true, link: OTHER_LINK });
    expect(view.contentDOM.querySelector('.cm-page-image-saving')).toBeNull();
  });

  it.each([
    ['upper', 3, 'before'],
    ['lower', 4, 'after'],
  ] as const)('shows the red line of an image refused on a drawn block\'s %s half beside the block, and changes no text', async (_half, line, side) => {
    const { upload, answer } = heldUpload();
    const text = 'Intro\n\n| a | b |\n|---|---|\n\nEnd';
    const view = renderEditor({ upload, text, phrases: libraryPagePhrases, more: [drawnLines(3, 4)] });
    const edge = line === 3 ? view.state.doc.line(line).from : view.state.doc.line(line).to;
    drop(view, [image('one.png', KB)], edge);
    await answer({ ok: false, refusal: 'unsupported' });
    expect(besideBlock(view, '.cm-page-image-refused')).toBe(side);
    expect(screen.getByRole('alert')).toHaveTextContent('Only PNG, JPEG, GIF and WebP images can be added.');
    /* An image refused at once, before any upload, shows there too. */
    drop(view, [image('huge.png', 14 * MB)], edge);
    expect(besideBlock(view, '.cm-page-image-refused')).toBe(side);
    expect(screen.getByRole('alert')).toHaveTextContent('That image is 14 MB. Images up to 10 MB can be added.');
    expect(view.state.sliceDoc()).toBe(text);
  });

  it('writes the image of a drop at a block\'s edge inline when the block shows its source', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Intro\n\n| a | b |\n|---|---|', phrases: libraryPagePhrases });
    expect(drop(view, [image('one.png', KB)], view.state.doc.line(3).from)).toBe(true);
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(`Intro\n\n![one](${LINK})| a | b |\n|---|---|`);
  });

  it('stops a drop of files at the editor, so the window\'s guard and a file drop zone around it never see it', () => {
    const { upload } = heldUpload();
    const view = renderEditor({ upload, text: 'Text', phrases: libraryPagePhrases });
    const around = vi.fn();
    document.addEventListener('drop', around);
    try {
      drop(view, [image('a.png', KB)], 0);
      expect(around).not.toHaveBeenCalled();
      const dispatch = vi.spyOn(view, 'dispatch').mockImplementation(() => {});
      drop(view, [], 0, { Text: 'moved' });
      dispatch.mockRestore();
      expect(around).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener('drop', around);
    }
  });

  it('marks a drag of files over the editor as a copy, and leaves a drag of text to the editor', () => {
    const upload = vi.fn<(file: File) => Promise<PageImageUploadResult>>();
    const view = renderEditor({ upload, text: 'Text', phrases: libraryPagePhrases });
    const files = createEvent.dragOver(view.contentDOM, { dataTransfer: clipboard([image('a.png', KB)]) });
    act(() => { fireEvent(view.contentDOM, files); });
    expect(files.defaultPrevented).toBe(true);
    expect((files as DragEvent).dataTransfer?.dropEffect).toBe('copy');
    const text = createEvent.dragOver(view.contentDOM, { dataTransfer: clipboard([], { Text: 'moved' }) });
    act(() => { fireEvent(view.contentDOM, text); });
    expect(text.defaultPrevented).toBe(false);
  });

  it('keeps a refusal that arrives after the drop through typing until it has shown for a while', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Text', phrases: libraryPagePhrases });
    drop(view, [image('photo.png', 40 * KB)], 'Text'.length);
    type(view, view.state.doc.length, ' more');
    await answer({ ok: false, refusal: 'failed', reason: 'the disk is full' });
    type(view, view.state.doc.length, ' typing');
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t save the image: the disk is full.');
    act(() => { vi.advanceTimersByTime(REFUSAL_HOLD_MS); });
    type(view, view.state.doc.length, ' on');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(view.state.sliceDoc()).toBe('Text more typing on');
  });
});
