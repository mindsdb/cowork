import { act, fireEvent, render as renderBare, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps, ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/ui/Toast';
import { authFetch } from '../../api';
import { FactoryLibraryTab } from './FactoryLibraryTab';
import { LibraryPage } from './LibraryPage';
import { LibraryRequests } from './libraryRequests';
import { defaultPreferences, type FolderLevel, type LibraryPreferences, type PageDetail } from './pages';
import { emptyTrayAnswer } from './trayFixtures';

vi.mock('../../api', async importOriginal => ({
  ...await importOriginal<typeof import('../../api')>(),
  authFetch: vi.fn(),
  BASE: 'http://localhost/api/v1',
}));

class Stream extends EventTarget {
  static last: Stream | null = null;
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) { super(); Stream.last = this; }
}

const render = (ui: ReactElement) => renderBare(ui, { wrapper: ToastProvider });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const bytes = () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/png' } });

const shot: PageDetail = {
  page_id: 'img1', project_id: 'auth', project_name: 'Auth', kind: 'image', title: 'login-empty-cookie.png',
  path: 'reports/login-empty-cookie.png', work_item_id: null, work_item_title: null, writer_session_id: null, writer_flow_agent: null,
  read_at: '2026-12-12T21:02:00Z', asked: null, head_version: 0, updated_at: '2026-12-12T21:02:00Z', trashed_at: null,
  file_missing: false, file_link: false, file_origin: 'folder', version: 0, body_markdown: '', file_state: 'ok',
};

/* The sidecar's routes for one project whose Library folder is `notes`,
   holding one page. Every answer can change while the page shows. */
function sidecar(page: PageDetail = shot) {
  const state = {
    page, pageStatus: 200, folderStatus: 200, preferences: { ...defaultPreferences } as LibraryPreferences,
    image: async (): Promise<Response> => bytes(),
    /* The page files asked for, and every request that writes, as `<method> <path>`. */
    files: [] as string[], writes: [] as string[], pageReads: 0,
    /* The version each read mark names, and the kind of file each read of the folder asks for. */
    marks: [] as unknown[], folderKinds: [] as (string | null)[],
  };
  vi.mocked(authFetch).mockImplementation(async (url, options = {}) => {
    const tray = emptyTrayAnswer(url);
    if (tray) return tray;
    const { pathname, searchParams } = new URL(url);
    const route = pathname.replace('/api/v1/factory', '');
    if (options.method && options.method !== 'GET') state.writes.push(`${options.method} ${route}`);
    if (route === '/state') return json({ epoch: 5, as_of_seq: 7 });
    if (route === '/library/preferences') return json(state.preferences);
    if (route === '/library/pages') return json({ pages: [], watcher_stopped: null });
    if (route === '/library/folder-tree') {
      state.folderKinds.push(searchParams.get('kind'));
      const level: FolderLevel = {
        dir: '', folder_name: 'notes', total: 0, unread: 0, images: 1, away: false, folders: [], pages: [], next: null,
      };
      return json(level, state.folderStatus);
    }
    const file = route.split(`/library/pages/${page.page_id}/files/`)[1];
    if (file) {
      state.files.push(file);
      return state.image();
    }
    if (route === `/library/pages/${page.page_id}/read`) {
      state.marks.push(JSON.parse(String(options.body)).version);
      return new Response(null, { status: 204 });
    }
    if (route !== `/library/pages/${page.page_id}`) return json({ detail: 'not_found' }, 404);
    if (options.method === 'DELETE') return new Response(null, { status: 204 });
    state.pageReads += 1;
    return state.pageStatus === 200 ? json(state.page) : json({}, state.pageStatus);
  });
  return state;
}

const pageProps = (props: Partial<ComponentProps<typeof LibraryPage>> = {}): ComponentProps<typeof LibraryPage> => ({
  summary: shot, listed: false, connected: true, folderName: 'notes', onLinkedPage: vi.fn(), onDisplayed: vi.fn(), onMarkUnread: vi.fn(),
  markDisabled: false, markError: null, onRemind: vi.fn(), onMoveToTrash: vi.fn(), ...props,
});

/* Happy-dom decodes no image, so the test gives each its natural size and fires its load. */
function decode(image: HTMLElement, width = 1031, height = 644) {
  Object.defineProperties(image, {
    naturalWidth: { value: width, configurable: true }, naturalHeight: { value: height, configurable: true },
  });
  fireEvent.load(image);
}
async function shownImage() {
  const image = await screen.findByRole('img', { name: shot.title });
  decode(image);
  return image;
}

let made = 0;
const revokeUrl = vi.fn<(url: string) => void>();
beforeEach(() => {
  made = 0;
  revokeUrl.mockClear();
  Stream.last = null;
  vi.stubGlobal('EventSource', Stream);
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = () => `blob:image-${++made}`;
    static revokeObjectURL = revokeUrl;
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

describe('an image page', () => {
  it('shows the file name, its folder, its date and the image, with none of a Markdown page\'s parts', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-15T12:00:00Z'), toFake: ['Date'] });
    const state = sidecar();
    const onDisplayed = vi.fn();
    render(<LibraryPage {...pageProps({ onDisplayed })} />);
    const heading = screen.getByRole('heading', { level: 1, name: shot.title });
    expect(heading).toHaveFocus();
    expect(screen.getByText('Kind: Image')).toBeInTheDocument();
    expect(await screen.findByText('notes/reports')).toBeInTheDocument();
    expect(screen.getByText('Changed Sat, Dec 12')).toHaveAttribute('dateTime', shot.updated_at);
    const image = await shownImage();
    expect(image).toHaveAttribute('src', 'blob:image-1');
    expect(state.files).toEqual(['reports/login-empty-cookie.png']);
    expect(await screen.findByRole('button', { name: `Zoom ${shot.title}` })).toBeInTheDocument();
    expect(image.parentElement).toHaveClass('rounded-[10px]', 'border', 'border-line');
    expect(screen.queryByRole('tab')).toBeNull();
    for (const name of ['Mark unread', 'Edit', 'Read', 'Details']) expect(screen.queryByRole('button', { name })).toBeNull();
    // The host marks what it displays read, which puts an image whose reminder fell due back among the others.
    expect(onDisplayed).toHaveBeenCalledWith(expect.objectContaining({ page_id: shot.page_id, version: 0 }));
    vi.useRealTimers();
  });

  it('names the Library folder alone for an image at its root, and the image\'s own folder when that name can\'t be read', async () => {
    const root = { ...shot, path: shot.title };
    const state = sidecar(root);
    const view = render(<LibraryPage {...pageProps({ summary: root })} />);
    expect(screen.getByText('notes')).toBeInTheDocument();
    view.unmount();
    state.page = shot;
    const nested = render(<LibraryPage {...pageProps({ folderName: undefined })} />);
    await shownImage();
    expect(screen.queryByText('reports')).toBeNull();
    nested.rerender(<LibraryPage {...pageProps({ folderName: null })} />);
    expect(screen.getByText('reports')).toBeInTheDocument();
  });

  it('draws no frame on an image too small to hold the Zoom button, which sits after it', async () => {
    sidecar();
    render(<LibraryPage {...pageProps()} />);
    const image = await screen.findByRole('img', { name: shot.title });
    decode(image, 40, 20);
    const zoom = await screen.findByRole('button', { name: `Zoom ${shot.title}` });
    expect(image.nextElementSibling).toBe(zoom);
    expect(image.parentElement).not.toHaveClass('border');
    expect(image.parentElement).not.toHaveClass('rounded-[10px]');
  });

  it('zooms as a page\'s image does, and Escape gives focus back to Zoom', async () => {
    sidecar();
    render(<LibraryPage {...pageProps()} />);
    await shownImage();
    const zoom = await screen.findByRole('button', { name: `Zoom ${shot.title}` });
    fireEvent.click(zoom);
    const dialog = await screen.findByRole('dialog', { name: shot.title });
    expect(within(dialog).getByRole('img', { name: shot.title })).toHaveAttribute('src', 'blob:image-1');
    fireEvent.keyDown(document.activeElement ?? dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(zoom).toHaveFocus());
  });

  it('offers Remind me later, Copy address and Archive alone', async () => {
    const user = userEvent.setup();
    sidecar();
    const props = pageProps();
    render(<LibraryPage {...props} />);
    await shownImage();
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    expect((await screen.findAllByRole('menuitem')).map(item => item.textContent)).toEqual(['Remind me laterZ', 'Copy address', 'Archive']);
    await user.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(props.onMoveToTrash).toHaveBeenCalledWith(expect.objectContaining({ page_id: shot.page_id }));
    screen.getByRole('heading', { level: 1 }).focus();
    await user.keyboard('z');
    expect(props.onRemind).toHaveBeenCalledWith(expect.objectContaining({ page_id: shot.page_id }), expect.any(HTMLElement));
  });
});

/* The image page has its own copy of what every Library page does around its content. */
describe('an image page, as every Library page', () => {
  it('shows a page read that fails, with Retry', async () => {
    const state = sidecar();
    state.pageStatus = 500;
    render(<LibraryPage {...pageProps()} />);
    expect(await screen.findByText('Couldn’t load this page.')).toBeInTheDocument();
    state.pageStatus = 200;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await shownImage();
    expect(screen.queryByText('Couldn’t load this page.')).toBeNull();
  });

  it('tells its host once its page is gone', async () => {
    const state = sidecar();
    state.pageStatus = 404;
    const onMissing = vi.fn();
    render(<LibraryPage {...pageProps({ onMissing })} />);
    await waitFor(() => expect(onMissing).toHaveBeenCalledWith(shot.page_id));
  });

  it('shows the host\'s failed mark, a stopped watcher and an address it couldn\'t copy', async () => {
    const user = userEvent.setup();
    sidecar({ ...shot, watcher_stopped: { entries: 10_001, largest_folder: 'reports' } });
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('refused'));
    render(<LibraryPage {...pageProps({ markError: <p>The mark failed</p> })} />);
    expect(screen.getByText('The mark failed')).toBeInTheDocument();
    expect(await screen.findByText(/^The folder reports\/ holds over 10,000 items/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Copy address' }));
    expect(await screen.findByText('Couldn’t copy address')).toBeInTheDocument();
  });

  it('draws the crumb back to the list and Back outside the workspace, and takes no focus in a pane without it', async () => {
    sidecar();
    const props = pageProps({ onList: vi.fn(), onBack: vi.fn(), navigationActive: false });
    render(<LibraryPage {...props} />);
    await shownImage();
    expect(screen.getByRole('heading', { level: 1 })).not.toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    expect(props.onList).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: /Back/ }));
    expect(props.onBack).toHaveBeenCalledOnce();
  });

  it('turns off Remind me later, its Z and Archive while they can\'t run, and leaves Cmd-Z and a field\'s Z alone', async () => {
    const user = userEvent.setup();
    sidecar();
    const props = pageProps({ remindDisabled: true, trashDisabled: true, markError: <input aria-label="A field" /> });
    const view = render(<LibraryPage {...props} />);
    await shownImage();
    const heading = screen.getByRole('heading', { level: 1 });
    fireEvent.keyDown(heading, { key: 'z' });
    expect(props.onRemind).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    expect(await screen.findByRole('menuitem', { name: /^Remind me later/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: 'Archive' })).toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull());

    view.rerender(<LibraryPage {...props} remindDisabled={false} />);
    heading.focus();
    for (const modifier of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey']) fireEvent.keyDown(heading, { key: 'z', [modifier]: true });
    const field = screen.getByRole('textbox', { name: 'A field' });
    field.focus();
    fireEvent.keyDown(field, { key: 'z' });
    expect(props.onRemind).not.toHaveBeenCalled();
    heading.focus();
    fireEvent.keyDown(heading, { key: 'z' });
    expect(props.onRemind).toHaveBeenCalledOnce();
  });
});

describe('an image Cowork can\'t show', () => {
  it('says a file replaced by a link is one, not that it is missing, and asks for no image', async () => {
    const state = sidecar({ ...shot, file_state: 'link' });
    render(<LibraryPage {...pageProps()} />);
    expect(await screen.findByText('This file is a link, so Cowork doesn\'t read it.')).toBeInTheDocument();
    expect(screen.queryByText(/missing on disk/)).toBeNull();
    expect(state.files).toEqual([]);
  });

  it('says a missing file is missing, asks for no image and offers Remove from the Library', async () => {
    const state = sidecar({ ...shot, file_state: 'missing' });
    const props = pageProps();
    render(<LibraryPage {...props} />);
    expect(await screen.findByText('login-empty-cookie.png: its file is missing on disk.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restore file' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove from the Library' }));
    expect(props.onMoveToTrash).toHaveBeenCalledTimes(1);
    expect(state.files).toEqual([]);
  });

  it.each([
    ['over the limit', 413, { detail: { error: 'too_large' } }, 'This image is over 10 MB, so Cowork can’t show it.'],
    ['that is no image', 415, { detail: { error: 'unsupported_image' } }, 'Cowork can’t show this file as an image.'],
    ['that is there but can\'t be read', 404, { detail: 'not_found' }, 'Cowork can’t read this file.'],
  ])('says why for a file %s, with no Retry', async (_file, status, body, line) => {
    const state = sidecar();
    state.image = async () => json(body, status);
    render(<LibraryPage {...pageProps()} />);
    expect(await screen.findByText(line)).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: shot.title })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('says so for bytes the window can\'t decode', async () => {
    sidecar();
    render(<LibraryPage {...pageProps()} />);
    fireEvent.error(await screen.findByRole('img', { name: shot.title }));
    expect(await screen.findByText('Cowork can’t show this file as an image.')).toBeInTheDocument();
  });

  it('offers Retry for any other failure, which reads the image again and hands focus to the heading', async () => {
    const state = sidecar();
    state.image = async () => json({}, 500);
    render(<LibraryPage {...pageProps()} />);
    expect(await screen.findByText('Couldn’t load this page.')).toBeInTheDocument();
    state.image = async () => bytes();
    const retry = screen.getByRole('button', { name: 'Retry' });
    retry.focus();
    fireEvent.click(retry);
    await shownImage();
    expect(screen.queryByText('Couldn’t load this page.')).toBeNull();
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
  });

  it('shows the image once a later read of the page finds the file readable again', async () => {
    const state = sidecar();
    state.image = async () => json({ detail: 'not_found' }, 404);
    const props = pageProps({ refreshRead: 1 });
    const view = render(<LibraryPage {...props} />);
    await screen.findByText('Cowork can’t read this file.');
    state.image = async () => bytes();
    view.rerender(<LibraryPage {...props} refreshRead={2} />);
    await shownImage();
    expect(screen.queryByText('Cowork can’t read this file.')).toBeNull();
  });
});

describe('an image in a Library tab', () => {
  const tabProps = (): ComponentProps<typeof FactoryLibraryTab> => ({
    pageId: shot.page_id, requests: new LibraryRequests(), serverOnline: true,
    onOpenPage: vi.fn(), onList: vi.fn(), onBack: vi.fn(), onOutcome: vi.fn(), onRemoved: vi.fn(),
  });
  const changed = () => act(async () => { Stream.last!.dispatchEvent(new Event('factory-state-changed')); });

  it('opens on the image page, tells the breadcrumb its kind, and marks the image read once, at version 0', async () => {
    const state = sidecar();
    const props = tabProps();
    render(<FactoryLibraryTab {...props} />);
    await shownImage();
    expect(props.onOutcome).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'ready', title: shot.title, kind: 'image' }));
    await waitFor(() => expect(Stream.last).not.toBeNull());
    await changed();
    expect(state.writes).toEqual([`POST /library/pages/${shot.page_id}/read`]);
    expect(state.marks).toEqual([0]);
  });

  it('names the Library folder from the list\'s own reads, once one answers after a failure', async () => {
    const state = sidecar();
    state.folderStatus = 503;
    render(<FactoryLibraryTab {...tabProps()} />);
    await shownImage();
    expect(await screen.findByText('reports')).toBeInTheDocument();
    state.folderStatus = 200;
    expect(await screen.findByText('notes/reports', {}, { timeout: 3000 })).toBeInTheDocument();
  });

  it.each([
    ['an image while All is saved', shot, 'all', 'image'],
    ['a note while Images is saved', { ...shot, kind: 'source', title: 'Login notes', path: 'reports/login.md', head_version: 1, version: 1,
      body_markdown: 'Before' }, 'images', 'source'],
  ] as const)('reads the folder\'s files of its own kind for %s', async (_page, page, kindTab, kind) => {
    const state = sidecar(page);
    state.preferences.kind_tab = kindTab;
    render(<FactoryLibraryTab {...tabProps()} />);
    await screen.findByRole('heading', { level: 1, name: page.title });
    await waitFor(() => expect(Stream.last).not.toBeNull());
    // Once the saved pill has loaded too, the next read still asks for the page's kind.
    await changed();
    expect(new Set(state.folderKinds)).toEqual(new Set([kind]));
  });

  it('reads a changed file again and keeps the old picture until the new one lands', async () => {
    const state = sidecar();
    render(<FactoryLibraryTab {...tabProps()} />);
    await shownImage();
    await waitFor(() => expect(Stream.last).not.toBeNull());
    // Another change of the project reads the page, and not the image, again.
    const reads = state.pageReads;
    await changed();
    await waitFor(() => expect(state.pageReads).toBeGreaterThan(reads));
    expect(state.files).toHaveLength(1);

    let land!: (response: Response) => void;
    state.image = () => new Promise(resolve => { land = resolve; });
    state.page = { ...shot, updated_at: '2026-12-14T09:00:00Z' };
    await changed();
    await waitFor(() => expect(state.files).toHaveLength(2));
    expect(screen.getByRole('img', { name: shot.title })).toHaveAttribute('src', 'blob:image-1');
    expect(revokeUrl).not.toHaveBeenCalled();
    await act(async () => { land(bytes()); });
    await waitFor(() => expect(screen.getByRole('img', { name: shot.title })).toHaveAttribute('src', 'blob:image-2'));
    expect(revokeUrl).toHaveBeenCalledWith('blob:image-1');
  });

  it('reads a replacement with the same date once, and leaves an unchanged revision alone', async () => {
    const state = sidecar({ ...shot, image_revision: 'first' });
    render(<FactoryLibraryTab {...tabProps()} />);
    await shownImage();
    await waitFor(() => expect(Stream.last).not.toBeNull());
    const reads = state.pageReads;
    await changed();
    await waitFor(() => expect(state.pageReads).toBeGreaterThan(reads));
    expect(state.files).toHaveLength(1);
    state.page = { ...shot, image_revision: 'second' };
    await changed();
    await waitFor(() => expect(screen.getByRole('img', { name: shot.title })).toHaveAttribute('src', 'blob:image-2'));
    expect(state.files).toHaveLength(2);
    expect(revokeUrl).toHaveBeenCalledWith('blob:image-1');
  });

  it.each([413, 415])('clears a %i when a valid replacement keeps the original date', async status => {
    const state = sidecar({ ...shot, image_revision: 'first' });
    state.image = async () => json({}, status);
    render(<FactoryLibraryTab {...tabProps()} />);
    await screen.findByText(status === 413 ? 'This image is over 10 MB, so Cowork can’t show it.' : 'Cowork can’t show this file as an image.');
    await waitFor(() => expect(Stream.last).not.toBeNull());
    state.image = async () => bytes();
    state.page = { ...shot, image_revision: 'second' };
    await changed();
    await shownImage();
    expect(state.files).toHaveLength(2);
  });

  it('drops the preview while its folder is unreadable and fetches it again when access returns', async () => {
    const state = sidecar({ ...shot, image_revision: 'same' });
    render(<FactoryLibraryTab {...tabProps()} />);
    await shownImage();
    await waitFor(() => expect(Stream.last).not.toBeNull());
    state.page = { ...shot, file_state: 'unreadable' };
    await changed();
    await screen.findByText('Cowork can’t read this file.');
    expect(screen.queryByRole('img', { name: shot.title })).toBeNull();
    expect(revokeUrl).toHaveBeenCalledWith('blob:image-1');
    expect(state.files).toHaveLength(1);
    state.page = { ...shot, image_revision: 'same' };
    await changed();
    await shownImage();
    expect(state.files).toHaveLength(2);
  });

  it('says the file is missing once the watcher sees it go, and archives it from there', async () => {
    const state = sidecar();
    const props = tabProps();
    render(<FactoryLibraryTab {...props} />);
    await shownImage();
    await waitFor(() => expect(Stream.last).not.toBeNull());
    state.page = { ...shot, file_state: 'missing', file_missing: true };
    await changed();
    expect(await screen.findByText('login-empty-cookie.png: its file is missing on disk.')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: shot.title })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove from the Library' }));
    await waitFor(() => expect(props.onRemoved).toHaveBeenCalledWith(shot.page_id));
    expect(state.writes.at(-1)).toBe(`DELETE /library/pages/${shot.page_id}`);
  });
});

it('keeps a Markdown page in the reader, its images with no frame and their alt text when they are no image', async () => {
  const note: PageDetail = { ...shot, kind: 'source', title: 'Login notes', path: 'reports/login.md', head_version: 1, version: 1,
    body_markdown: 'Before\n\n![shot](login-empty-cookie.png)' };
  const state = sidecar(note);
  const view = render(<LibraryPage {...pageProps({ summary: note })} />);
  const image = await screen.findByRole('img', { name: 'shot' });
  decode(image);
  expect(await screen.findByRole('button', { name: 'Zoom shot' })).toBeInTheDocument();
  expect(image.parentElement).not.toHaveClass('border');
  expect(screen.getByRole('tab', { name: 'Page' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'View Markdown' })).toBeInTheDocument();
  view.unmount();
  state.image = async () => json({ detail: { error: 'unsupported_image' } }, 415);
  render(<LibraryPage {...pageProps({ summary: note })} />);
  await waitFor(() => expect(screen.queryByRole('img', { name: 'shot' })).toBeNull());
  expect(await screen.findByText('shot')).toBeInTheDocument();
  expect(screen.queryByText('Cowork can’t show this file as an image.')).toBeNull();
});
