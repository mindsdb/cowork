import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { authFetch } from '../../api';
import MarkdownEditor from '../../components/markdown/MarkdownEditor';
import type { LineSeparator } from '../../components/markdown/markdownEditorText';
import { pastedImagePhrases, uploadPastedImage } from './PageEditor';
import { imageAltText, imageSize, pageImagePaste, type PageImageUploadResult } from './pageImagePaste';

vi.mock('../../api', async importOriginal => ({
  ...await importOriginal<typeof import('../../api')>(),
  authFetch: vi.fn(),
  BASE: 'http://localhost/api/v1',
}));

afterEach(() => {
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
  /* Answers the oldest open upload, and lets the editor take the answer. */
  const answer = async (result: PageImageUploadResult) => {
    const next = answers.shift();
    if (!next) throw new Error('No upload is waiting.');
    await act(async () => {
      next(result);
      await Promise.resolve();
    });
  };
  return { upload, answer };
}

function renderEditor({ upload, text = '', separator = '\n', readOnly = false }: {
  upload: (file: File) => Promise<PageImageUploadResult>; text?: string; separator?: LineSeparator; readOnly?: boolean;
}) {
  const extensions = [pageImagePaste({ upload, phrases: pastedImagePhrases })];
  render(<MarkdownEditor initialText={text} separator={separator} docKey="pg_1" onChange={() => {}} onSave={() => {}}
    ariaLabel="Markdown" readOnly={readOnly} extensions={extensions} />);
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

  it('writes nothing for an image the Library refuses as unsupported, and clears the line at the next change', async () => {
    const { upload, answer } = heldUpload();
    const view = renderEditor({ upload, text: 'Text' });
    paste(view, [image('photo.heic.png', 40 * KB)]);
    await answer({ ok: false, refusal: 'unsupported' });
    expect(view.state.sliceDoc()).toBe('Text');
    const line = screen.getByRole('alert');
    expect(line).toHaveTextContent('Only PNG, JPEG, GIF and WebP images paste into a page.');
    expect(line).toHaveClass('cm-page-image-refused');
    type(view, 0, 'x');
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
    paste(view, [image('logo.png', KB)], { 'text/html': '<img src="https://example.com/logo.png">' });
    expect(upload).toHaveBeenCalledTimes(1);
    await answer({ ok: true, link: LINK });
    expect(view.state.sliceDoc()).toBe(`![logo](${LINK})`);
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
});

describe('imageAltText', () => {
  it.each([
    ['ci-failure.png', 'ci-failure'],
    ['my.photo.jpeg', 'my.photo'],
    ['.png', 'image'],
    ['', 'image'],
    ['line\nbreak\r\nname.png', 'line break name'],
  ])('reads %j as %j', (name, alt) => {
    expect(imageAltText(name)).toBe(alt);
  });
});

describe('imageSize', () => {
  it.each([
    [412 * KB, 'en', { unit: 'kilobytes', value: '412' }],
    [Math.round(14.2 * MB), 'en', { unit: 'megabytes', value: '14.2' }],
    [10 * MB, 'en', { unit: 'megabytes', value: '10' }],
    [Math.round(1.5 * MB), 'de', { unit: 'megabytes', value: '1,5' }],
  ])('names %d bytes in %s', (bytes, locale, size) => {
    expect(imageSize(bytes, locale)).toEqual(size);
  });
});

describe('uploadPastedImage', () => {
  const answered = (body: unknown, status: number) => vi.mocked(authFetch).mockResolvedValueOnce(Response.json(body, { status }));
  const file = image('a.png', KB);

  it('answers the link of a stored image', async () => {
    answered({ path: 'images/x.png', link: LINK, size: 8, media_type: 'image/png' }, 201);
    await expect(uploadPastedImage('pg_1', file)).resolves.toEqual({ ok: true, link: LINK });
  });

  it.each([
    [{ detail: { error: 'too_large', max_bytes: 10 * MB } }, 413, { ok: false, refusal: 'too_large' }],
    [{ detail: { error: 'unsupported_image' } }, 415, { ok: false, refusal: 'unsupported' }],
    [{ detail: { error: 'disk_full' } }, 507, { ok: false, refusal: 'failed', reason: 'the disk is full' }],
    [{ detail: 'window_proof_required' }, 403, { ok: false, refusal: 'failed', reason: 'this window can’t prove it may write' }],
    [{ detail: 'not_found' }, 404, { ok: false, refusal: 'failed', reason: 'the page no longer exists' }],
    [{ detail: { error: 'images_folder_link' } }, 409, { ok: false, refusal: 'failed', reason: 'the project’s images folder is a link' }],
  ])('reads %j with status %d', async (body, status, result) => {
    answered(body, status);
    await expect(uploadPastedImage('pg_1', file)).resolves.toEqual(result);
  });

  it('reads a request with no answer as Cowork not reaching the Library', async () => {
    vi.mocked(authFetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(uploadPastedImage('pg_1', file)).resolves.toEqual({
      ok: false, refusal: 'failed', reason: 'Cowork can’t reach the Library',
    });
  });
});
