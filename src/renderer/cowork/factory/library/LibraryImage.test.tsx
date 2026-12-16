import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useRef, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { authFetch } = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('../../api', () => ({ authFetch, BASE: 'http://127.0.0.1:26866/api/v1' }));
vi.mock('../../lib/skillsStore', () => ({ useSkillNames: () => new Set() }));

import { readRenderedText } from './anchorResolver';
import { ImageZoomProvider } from './ImageZoom';
import { InsideHeadingContext, InsideLinkContext, LibraryImage } from './LibraryImage';
import { LibraryReader } from './LibraryReader';
import { LibraryImageContext } from './pageImages';
import { usePageImages } from './usePageImages';

const BASE = 'http://127.0.0.1:26866/api/v1';
const PAGE_ID = 'pg_0123456789abcdef0123456789abcdef';
const PAGE = `findings/2026-12-03-trace-${PAGE_ID}.md`;
const TRACE = '../images/ci-trace.png';
const traceUrl = `${BASE}/factory/library/pages/${PAGE_ID}/files/images/ci-trace.png`;

let made = 0;
const createUrl = vi.fn<(blob: Blob) => string>(() => `blob:image-${++made}`);
const revokeUrl = vi.fn<(url: string) => void>();

type Reply = { status: number; ok: boolean; blob: () => Promise<Blob>; json: () => Promise<unknown> };
/* The route's answer: an image's bytes, or its own refusal body for a 404. */
function reply(status: number, type = 'image/png'): Reply {
  return {
    status, ok: status >= 200 && status < 300,
    blob: async () => new Blob([new Uint8Array([1])], { type }),
    json: async () => (status === 404 ? { detail: 'not_found' } : {}),
  };
}

/* Answers each request by the file it names: 200 unless the test says otherwise. */
const answers = new Map<string, Reply | Promise<Reply>>();
function serve(file: string, answer: Reply | Promise<Reply>) {
  answers.set(file, answer);
}
function deferred() {
  let resolve!: (value: Reply) => void;
  const promise = new Promise<Reply>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  made = 0;
  answers.clear();
  authFetch.mockReset().mockImplementation(async (url: string) => answers.get(url.split('/files/')[1]) ?? reply(200));
  createUrl.mockClear();
  revokeUrl.mockClear();
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = createUrl;
    static revokeObjectURL = revokeUrl;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/* A page's images, and the reader's zoom over them. */
function Page({ text = 'one', path = PAGE, children }: { text?: string; path?: string; children: ReactNode }) {
  const value = usePageImages(PAGE_ID, path, text);
  const container = useRef<HTMLDivElement>(null);
  return (
    <div ref={container}>
      <LibraryImageContext.Provider value={value}>
        <ImageZoomProvider pageId={PAGE_ID} container={container}>{children}</ImageZoomProvider>
      </LibraryImageContext.Provider>
    </div>
  );
}

function image(src: string, alt = 'trace', text = 'one') {
  return <Page text={text}><p>A <LibraryImage src={src} alt={alt} /> here.</p></Page>;
}

const note = () => screen.queryByText('(image not found)');

/* happy-dom decodes no image: give the <img> its natural size, and fire its load. */
function decode(img: HTMLElement, width = 1200, height = 800) {
  Object.defineProperty(img, 'naturalWidth', { configurable: true, value: width });
  Object.defineProperty(img, 'naturalHeight', { configurable: true, value: height });
  fireEvent.load(img);
}

/* The page's image once it shows and has loaded. */
async function loadedImage(alt = 'trace', width?: number, height?: number) {
  const img = await screen.findByRole('img', { name: alt });
  expect(img.tagName).toBe('IMG');
  decode(img, width, height);
  return img;
}

describe('LibraryImage', () => {
  it('shows the alt text, and asks for nothing, outside a page with images', () => {
    render(<p>A <LibraryImage src={TRACE} alt="trace" /> here.</p>);
    expect(screen.getByRole('img', { name: 'trace' })).toHaveTextContent('trace');
    expect(document.querySelector('img')).toBeNull();
    expect(note()).toBeNull();
    expect(authFetch).not.toHaveBeenCalled();
  });

  it('shows a kept image from its blob: URL, with a Zoom button named for it once its size is known', async () => {
    render(image(TRACE));
    const img = await screen.findByRole('img', { name: 'trace' });
    expect(img.tagName).toBe('IMG');
    expect(img).toHaveAttribute('src', 'blob:image-1');
    expect(img).toHaveClass('block', 'h-auto', 'max-w-full');
    expect(img.closest('[data-image-alt]')).toHaveClass('inline-block');
    expect(screen.queryByRole('button', { name: 'Zoom trace' })).toBeNull();
    decode(img);
    expect(screen.getByRole('button', { name: 'Zoom trace' })).toHaveTextContent('Zoom');
    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(authFetch.mock.calls[0][0]).toBe(traceUrl);
  });

  it('names the Zoom button for an image without alt text', async () => {
    render(image(TRACE, ''));
    await waitFor(() => expect(document.querySelector('img')).not.toBeNull());
    decode(document.querySelector('img')!);
    expect(await screen.findByRole('button', { name: 'Zoom image' })).toBeInTheDocument();
  });

  it('sits the Zoom button over an image that holds it, and right after a smaller one such as a badge or an icon', async () => {
    const view = render(<Page><p>Build <LibraryImage src="../images/shot.png" alt="shot" /> <LibraryImage src="../images/badge.png" alt="badge" /> <LibraryImage src="../images/icon.png" alt="icon" /> on main.</p></Page>);
    await loadedImage('shot', 96, 48);
    await loadedImage('badge', 90, 20);
    await loadedImage('icon', 16, 16);
    const over = screen.getByRole('button', { name: 'Zoom shot' });
    expect(over.parentElement).toHaveClass('absolute', 'right-2', 'top-2');
    expect(over.closest('[data-image-alt]')).toHaveClass('relative', 'inline-block');
    for (const name of ['badge', 'icon']) {
      const after = screen.getByRole('button', { name: `Zoom ${name}` });
      const wrapper = after.closest('[data-image-alt]')!;
      expect(after.parentElement).toBe(wrapper);
      expect(wrapper).toHaveClass('inline-flex');
      expect(wrapper.querySelector('img')!.nextElementSibling).toBe(after);
    }
    // The buttons sit inside each image's words, so the sentence reads the same.
    expect(readRenderedText(view.container).text).toBe('Build shot badge icon on main.');
  });

  it('places the Zoom button by the size the reader draws the image, and again when the reader resizes', async () => {
    const observed = new Set<() => void>();
    vi.stubGlobal('ResizeObserver', class {
      report: () => void;
      constructor(report: () => void) { this.report = report; }
      observe() { observed.add(this.report); }
      disconnect() { observed.delete(this.report); }
    });
    render(<Page><p><LibraryImage src="../images/timeline.png" alt="timeline" standalone /></p></Page>);
    const img = await screen.findByRole('img', { name: 'timeline' });
    const draw = (width: number, height: number) => {
      Object.defineProperty(img, 'offsetWidth', { configurable: true, value: width });
      Object.defineProperty(img, 'offsetHeight', { configurable: true, value: height });
    };
    // A 1600 by 60 strip holds the button at its own size, but the reader draws it 760 by 28.
    draw(760, 28);
    decode(img, 1600, 60);
    const wrapper = img.closest('[data-image-alt]')!;
    expect(screen.getByRole('button', { name: 'Zoom timeline' }).parentElement).toBe(wrapper);
    expect(wrapper).toHaveClass('inline-flex');
    // A wider reader draws it 1400 by 52, which holds the button.
    draw(1400, 52);
    act(() => observed.forEach(report => report()));
    expect(screen.getByRole('button', { name: 'Zoom timeline' }).parentElement).toHaveClass('absolute', 'right-2', 'top-2');
    expect(wrapper).toHaveClass('relative', 'inline-block');
  });

  it('gives a block\'s margin only to an image alone in its paragraph', async () => {
    render(<Page><p><LibraryImage src="../images/alone.png" alt="alone" standalone /></p><p>A <LibraryImage src={TRACE} alt="trace" /> here.</p></Page>);
    const alone = await loadedImage('alone');
    const inline = await loadedImage('trace');
    expect(alone.closest('[data-image-alt]')).toHaveClass('my-2');
    expect(inline.closest('[data-image-alt]')).not.toHaveClass('my-2');
  });

  it('leaves the Zoom button out of a heading, and zooms from a click on the image', async () => {
    render(<Page><h1><InsideHeadingContext.Provider value><LibraryImage src={TRACE} alt="Cowork logo" /></InsideHeadingContext.Provider> Release notes</h1></Page>);
    const img = await loadedImage('Cowork logo');
    expect(screen.queryByRole('button', { name: /Zoom/ })).toBeNull();
    expect(screen.getByRole('heading', { level: 1 })).toHaveAccessibleName('Cowork logo Release notes');
    fireEvent.click(img);
    expect(await screen.findByRole('dialog', { name: 'Cowork logo' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(img).toHaveFocus());
  });

  it('shows an https image\'s alt text alone and sends nothing', () => {
    render(image('https://example.com/x.png'));
    expect(screen.getByRole('img', { name: 'trace' }).tagName).toBe('SPAN');
    expect(note()).toBeNull();
    expect(authFetch).not.toHaveBeenCalled();
  });

  it.each([
    ['a loopback http URL', 'http://127.0.0.1:26866/api/v1/settings/raw'],
    ['a climb past the project', '../../cowork.db'],
    ['an empty source', ''],
  ])('shows %s as alt text with "image not found" and sends nothing', (_label, src) => {
    render(image(src));
    expect(screen.getByRole('img', { name: 'trace' }).tagName).toBe('SPAN');
    expect(note()).toBeInTheDocument();
    expect(authFetch).not.toHaveBeenCalled();
  });

  it('shows a missing file as alt text with "image not found", inline in its sentence', async () => {
    serve('images/ci-trace.png', reply(404));
    render(image(TRACE));
    expect(await screen.findByText('(image not found)')).toBeInTheDocument();
    const alt = screen.getByRole('img', { name: 'trace' });
    expect(alt.tagName).toBe('SPAN');
    expect(alt.closest('[data-image-alt]')).not.toHaveClass('inline-block');
    expect(alt.closest('p')).toHaveTextContent('A trace(image not found) here.');
  });

  it('shows "image not found" alone for a missing image without alt text', async () => {
    serve('images/ci-trace.png', reply(404));
    render(image(TRACE, ''));
    expect(await screen.findByText('(image not found)')).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it.each([
    ['a file over the limit', reply(413, 'application/json')],
    ['a server error', reply(500, 'application/json')],
    ['a body that is not an image', reply(200, 'text/html')],
  ])('shows %s as alt text alone', async (_label, answer) => {
    serve('images/ci-trace.png', answer);
    render(image(TRACE));
    await waitFor(() => expect(screen.getByRole('img', { name: 'trace' }).tagName).toBe('SPAN'));
    expect(note()).toBeNull();
    expect(screen.queryByRole('button', { name: /Zoom/ })).toBeNull();
  });

  it('shows the alt text when the browser cannot draw the file, and asks again at the next version', async () => {
    const view = render(image(TRACE, 'trace', 'one'));
    fireEvent.error(await screen.findByRole('img', { name: 'trace' }));
    expect(screen.getByRole('img', { name: 'trace' }).tagName).toBe('SPAN');
    expect(screen.queryByRole('button', { name: /Zoom/ })).toBeNull();
    expect(revokeUrl).toHaveBeenCalledWith('blob:image-1');
    view.rerender(image(TRACE, 'trace', 'two'));
    await waitFor(() => expect(screen.getByRole('img', { name: 'trace' })).toHaveAttribute('src', 'blob:image-2'));
    expect(authFetch).toHaveBeenCalledTimes(2);
  });

  it('keeps showing alt text for a broken image when it mounts again', async () => {
    const view = render(<Page><p key="first"><LibraryImage src={TRACE} alt="trace" /></p></Page>);
    fireEvent.error(await screen.findByRole('img', { name: 'trace' }));
    view.rerender(<Page><p key="second"><LibraryImage src={TRACE} alt="trace" /></p></Page>);
    expect(screen.getByRole('img', { name: 'trace' }).tagName).toBe('SPAN');
    expect(authFetch).toHaveBeenCalledTimes(1);
  });

  it('never shows the answer for an earlier source once the source changes', async () => {
    const first = deferred();
    serve('images/first.png', first.promise);
    const view = render(image('../images/first.png'));
    view.rerender(image('../images/second.png'));
    expect(await screen.findByRole('img', { name: 'trace' })).toHaveAttribute('src', 'blob:image-1');
    await act(async () => { first.resolve(reply(200)); });
    expect(screen.getByRole('img', { name: 'trace' })).toHaveAttribute('src', 'blob:image-1');
    expect(document.querySelectorAll('img')).toHaveLength(1);
    expect(authFetch.mock.calls.map(([url]) => url.split('/files/')[1])).toEqual(['images/first.png', 'images/second.png']);
  });

  it('asks again when a new version keeps the source, showing the earlier image in the same <img> until the new one arrives', async () => {
    const view = render(image(TRACE, 'trace', 'one'));
    const img = await screen.findByRole('img', { name: 'trace' });
    const later = deferred();
    serve('images/ci-trace.png', later.promise);
    view.rerender(image(TRACE, 'trace', 'two'));
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('img', { name: 'trace' })).toBe(img);
    expect(img).toHaveAttribute('src', 'blob:image-1');
    expect(revokeUrl).not.toHaveBeenCalled();
    await act(async () => { later.resolve(reply(200)); });
    expect(screen.getByRole('img', { name: 'trace' })).toBe(img);
    expect(img).toHaveAttribute('src', 'blob:image-2');
    expect(revokeUrl).toHaveBeenCalledWith('blob:image-1');
  });

  it('shows the earlier image in its first commit when it mounts again while a new version asks', async () => {
    const view = render(<Page text="one"><p key="first"><LibraryImage src={TRACE} alt="trace" /></p></Page>);
    await screen.findByRole('img', { name: 'trace' });
    serve('images/ci-trace.png', deferred().promise);
    view.rerender(<Page text="two"><p key="second"><LibraryImage src={TRACE} alt="trace" /></p></Page>);
    expect(screen.getByRole('img', { name: 'trace' })).toHaveAttribute('src', 'blob:image-1');
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('img', { name: 'trace' })).toHaveAttribute('src', 'blob:image-1');
  });

  it('shows a file deleted since the last version as missing', async () => {
    const view = render(image(TRACE, 'trace', 'one'));
    await screen.findByRole('img', { name: 'trace' });
    serve('images/ci-trace.png', reply(404));
    view.rerender(image(TRACE, 'trace', 'two'));
    expect(await screen.findByText('(image not found)')).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
    expect(revokeUrl).toHaveBeenCalledWith('blob:image-1');
  });

  it('asks again for a failed image when a new version arrives, keeping the alt text until it shows', async () => {
    serve('images/ci-trace.png', reply(500));
    const view = render(image(TRACE, 'trace', 'one'));
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('img', { name: 'trace' }).tagName).toBe('SPAN'));
    const later = deferred();
    serve('images/ci-trace.png', later.promise);
    view.rerender(image(TRACE, 'trace', 'two'));
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('img', { name: 'trace' }).tagName).toBe('SPAN');
    await act(async () => { later.resolve(reply(200)); });
    expect(screen.getByRole('img', { name: 'trace' }).tagName).toBe('IMG');
  });

  it('reads as the same words in every state, so passages saved over it still match', async () => {
    const pending = deferred();
    serve('images/ci-trace.png', pending.promise);
    const view = render(image(TRACE));
    const words = () => readRenderedText(view.container).text;
    expect(words()).toBe('A trace here.');
    await act(async () => { pending.resolve(reply(200)); });
    expect(screen.getByRole('img', { name: 'trace' }).tagName).toBe('IMG');
    expect(words()).toBe('A trace here.');
    view.unmount();
    serve('images/ci-trace.png', reply(404));
    const missing = render(image(TRACE));
    expect(await screen.findByText('(image not found)')).toBeInTheDocument();
    expect(readRenderedText(missing.container).text).toBe('A trace here.');
  });

  it('offers no zoom for an image inside a link, whose click follows the link', async () => {
    render(<Page><p><InsideLinkContext.Provider value><LibraryImage src={TRACE} alt="trace" /></InsideLinkContext.Provider></p></Page>);
    const img = await loadedImage();
    expect(img).not.toHaveClass('cursor-zoom-in');
    fireEvent.click(img);
    expect(screen.queryByRole('button', { name: /Zoom/ })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('LibraryImage zoom', () => {
  it('opens the same blob: URL fitted to the window, toggles actual size, and closes on Esc back to Zoom', async () => {
    render(image(TRACE));
    await loadedImage();
    const zoom = await screen.findByRole('button', { name: 'Zoom trace' });
    fireEvent.click(zoom);
    const dialog = await screen.findByRole('dialog', { name: 'trace' });
    const zoomed = dialog.querySelector('img')!;
    expect(zoomed).toHaveAttribute('src', 'blob:image-1');
    expect(dialog.querySelector('a, iframe')).toBeNull();
    expect(dialog.querySelector('[data-image-zoom]')).toHaveAttribute('data-image-zoom', 'fit');
    const actual = screen.getByRole('button', { name: 'Actual size' });
    expect(actual).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(actual);
    expect(actual).toHaveAttribute('aria-pressed', 'true');
    expect(dialog.querySelector('[data-image-zoom]')).toHaveAttribute('data-image-zoom', 'actual');
    fireEvent.click(zoomed);
    expect(dialog.querySelector('[data-image-zoom]')).toHaveAttribute('data-image-zoom', 'fit');
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(authFetch).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(document.activeElement ?? dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(zoom).toHaveFocus());
  });

  it('closes from Close', async () => {
    render(image(TRACE));
    await loadedImage();
    fireEvent.click(await screen.findByRole('button', { name: 'Zoom trace' }));
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('opens from a click on the image, but not from a click that ends a selection', async () => {
    render(image(TRACE));
    const img = await screen.findByRole('img', { name: 'trace' });
    const selection = vi.spyOn(window, 'getSelection').mockReturnValue({ isCollapsed: false } as Selection);
    fireEvent.click(img);
    expect(screen.queryByRole('dialog')).toBeNull();
    selection.mockRestore();
    fireEvent.click(img);
    expect(await screen.findByRole('dialog', { name: 'trace' })).toBeInTheDocument();
  });

  it('closes when the image gets a new source while it is open', async () => {
    const view = render(image('../images/first.png'));
    await loadedImage();
    fireEvent.click(await screen.findByRole('button', { name: 'Zoom trace' }));
    await screen.findByRole('dialog');
    view.rerender(image('../images/second.png'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByRole('img', { name: 'trace' })).toHaveAttribute('src', 'blob:image-2');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('titles the view "Image" for an image without alt text', async () => {
    render(image(TRACE, ''));
    await waitFor(() => expect(document.querySelector('img')).not.toBeNull());
    decode(document.querySelector('img')!);
    fireEvent.click(await screen.findByRole('button', { name: 'Zoom image' }));
    expect(await screen.findByRole('dialog', { name: 'Image' })).toBeInTheDocument();
  });
});

describe('LibraryImage in the Library reader', () => {
  const reader = (text: string, version?: number) =>
    <LibraryReader pageId={PAGE_ID} path={PAGE} text={text} version={version} loadPage={async () => null} />;
  const SHOT = `![trace](${TRACE})`;

  it('asks again for the image when the host passes a new version with the same text', async () => {
    const view = render(reader(SHOT, 1));
    await loadedImage();
    view.rerender(reader(SHOT, 2));
    await waitFor(() => expect(view.container.querySelector('.library-reader img')).toHaveAttribute('src', 'blob:image-2'));
    expect(authFetch.mock.calls.map(([url]) => url.split('/files/')[1])).toEqual(['images/ci-trace.png', 'images/ci-trace.png']);
  });

  it('keeps the view open through a version that adds a block above the image, and gives focus to its new Zoom button', async () => {
    const view = render(reader(`Intro.\n\n${SHOT}`));
    await loadedImage();
    const zoom = screen.getByRole('button', { name: 'Zoom trace' });
    fireEvent.click(zoom);
    const dialog = await screen.findByRole('dialog', { name: 'trace' });
    expect(dialog.querySelector('img')).toHaveAttribute('src', 'blob:image-1');

    view.rerender(reader(`Intro.\n\nA paragraph the agent added.\n\n${SHOT}`));
    await waitFor(() => expect(dialog.querySelector('img')).toHaveAttribute('src', 'blob:image-2'));
    // The image's paragraph moved to a new key, so its Zoom button is a new one.
    expect(zoom.isConnected).toBe(false);
    expect(screen.getByRole('dialog', { name: 'trace' })).toBe(dialog);
    // The new bytes load in the page, which places the new Zoom button.
    const shown = view.container.querySelector<HTMLImageElement>('.library-reader img')!;
    expect(shown).toHaveAttribute('src', 'blob:image-2');
    decode(shown);

    fireEvent.keyDown(document.activeElement ?? dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Zoom trace' })).toHaveFocus());
  });

  it('closes the view when a version no longer names the image, and gives focus to the reader', async () => {
    const view = render(reader(`Intro.\n\n${SHOT}`));
    await loadedImage();
    fireEvent.click(screen.getByRole('button', { name: 'Zoom trace' }));
    await screen.findByRole('dialog', { name: 'trace' });
    view.rerender(reader('Intro.\n\nThe screenshot is gone.'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(view.container.querySelector('.library-reader')).toHaveFocus());
  });

  it.each([
    ['a link to its own file', `[${SHOT}](${TRACE})`],
    ['a link to a file that is not a page', `[${SHOT}](../images/ci-trace-full.png)`],
    ['a link the reader blocks', `[${SHOT}](?x=1)`],
    ['a fragment with a malformed escape', `[${SHOT}](#%FF)`],
  ])('keeps zoom for an image inside %s, which opens nothing', async (_label, text) => {
    render(reader(text));
    const img = await loadedImage();
    expect(screen.getByRole('button', { name: 'Zoom trace' })).toBeInTheDocument();
    fireEvent.click(img);
    expect(await screen.findByRole('dialog', { name: 'trace' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('follows a linked image to a heading named by its words', async () => {
    render(reader(`## Intro\n\n[${SHOT}](#two%20words)\n\n## Two words`));
    const img = await loadedImage();
    fireEvent.click(screen.getByRole('button', { name: 'Intro' }));
    const target = screen.getByRole('button', { name: 'Two words' });
    expect(screen.queryByRole('button', { name: 'Zoom trace' })).toBeNull();
    expect(target).not.toHaveAttribute('aria-current', 'location');
    fireEvent.click(img);
    expect(target).toHaveAttribute('aria-current', 'location');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    ['a link to another page', `[${SHOT}](../plan/2026-12-03-plan-pg_${'a'.repeat(32)}.md)`],
    ['a link to a passage', `[${SHOT}](#L1)`],
    ['a link to a heading by its slug', `[${SHOT}](#nothing-here)`],
    ['a link to a heading by its words', `[${SHOT}](#two%20words)`],
    ['a web address', `[${SHOT}](https://example.com/trace)`],
  ])('offers no zoom for an image inside %s, whose click follows the link', async (_label, text) => {
    render(reader(text));
    const img = await loadedImage();
    expect(img).not.toHaveClass('cursor-zoom-in');
    expect(screen.queryByRole('button', { name: 'Zoom trace' })).toBeNull();
  });

  it('shows an https image\'s alt text alone, and an upper-case HTTPS one, whose src sanitize drops, with "image not found"', () => {
    render(reader('A ![lower](https://example.com/x.png) and an ![upper](HTTPS://example.com/x.png) image.'));
    expect(screen.getByRole('img', { name: 'lower' }).tagName).toBe('SPAN');
    expect(screen.getByRole('img', { name: 'upper' }).tagName).toBe('SPAN');
    expect(screen.getAllByText('(image not found)')).toHaveLength(1);
    expect(screen.getByRole('img', { name: 'upper' }).closest('[data-image-alt]')).toHaveTextContent('upper(image not found)');
    expect(authFetch).not.toHaveBeenCalled();
  });

  it('leaves the Zoom button out of a heading\'s name', async () => {
    render(reader(`# ![Cowork logo](${TRACE}) Release notes`));
    await loadedImage('Cowork logo');
    expect(screen.queryByRole('button', { name: /Zoom/ })).toBeNull();
    expect(screen.getByRole('heading', { level: 1 })).toHaveAccessibleName('Cowork logo Release notes');
  });

  it('gives a block\'s margin to an image alone in its paragraph, and none to one in a sentence', async () => {
    render(reader(`${SHOT}\n\nA ![badge](../images/badge.png) here.`));
    expect((await loadedImage()).closest('[data-image-alt]')).toHaveClass('my-2');
    expect((await loadedImage('badge')).closest('[data-image-alt]')).not.toHaveClass('my-2');
  });
});
