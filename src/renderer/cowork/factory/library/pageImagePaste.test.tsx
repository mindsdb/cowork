import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { isolateHistory, redo, undo } from '@codemirror/commands';
import { StateField, type ChangeSet, type Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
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

  it('drops a stored image\'s block when the user writes over exactly its link, and undo brings both back', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Text ' });
    placeCaret(view, 'Text '.length);
    paste(view, [image('a.png', KB)]);
    await answer({ ok: true, link: LINK });
    act(() => view.dispatch({
      changes: { from: 'Text '.length, to: view.state.doc.length, insert: 'x' }, userEvent: 'input.type',
      annotations: isolateHistory.of('full'),
    }));
    expect(view.state.sliceDoc()).toBe('Text x');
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

  it('keeps a stored image\'s block on its link when the link lands inside a CRLF line of an LF file, which moves it', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'a\r\nb' });
    /* The caret sits between the line's carriage return and its line feed. */
    placeCaret(view, 'a\r'.length);
    paste(view, [image('x.png', KB)]);
    await answer({ ok: true, link: LINK });
    const link = `![x](${LINK})`;
    expect(view.state.sliceDoc()).toBe(`a${link}\r\nb`);
    expect(screen.getByText('x.png · pasted · 1 KB')).toBeInTheDocument();
    act(() => view.dispatch({ changes: { from: 1, to: 1 + link.length } }));
    expect(view.state.sliceDoc()).toBe('a\r\nb');
    expect(screen.queryByText('x.png · pasted · 1 KB')).toBeNull();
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
   edges stays outside it. */
function drawnLines(first: number, last: number): Extension {
  const draw = (from: number, to: number): DecorationSet => Decoration.set(
    Decoration.replace({ widget: new DrawnBlock(), block: true }).range(from, to));
  return StateField.define<DecorationSet>({
    create: state => draw(state.doc.line(first).from, state.doc.line(last).to),
    update: (drawn, tr) => {
      let next = drawn;
      drawn.between(0, tr.startState.doc.length, (from, to) => {
        next = draw(tr.changes.mapPos(from, 1), tr.changes.mapPos(to, -1));
      });
      return next;
    },
    provide: field => EditorView.decorations.from(field),
  });
}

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
