import { createElement, type ReactNode } from 'react';
import { act, renderHook, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/ui/Toast';
import { workItem } from '../inbox/inboxFixtures';
import { saveOpenPageEdit } from '../library/PageEditor';
import { readPage, type PageDetail } from '../library/pages';
import { seedTodoDraft, type PageUpdateOpening } from './FactoryStartBox';
import { requestTodoStart, todoStartSeed, useTodoStart } from './todoStart';

vi.mock('../library/pages', async actual => ({ ...await actual<typeof import('../library/pages')>(), readPage: vi.fn() }));
vi.mock('./FactoryStartBox', () => ({ seedTodoDraft: vi.fn(), forgetTodoDraft: vi.fn() }));
vi.mock('../library/PageEditor', () => ({ saveOpenPageEdit: vi.fn() }));

const first = workItem(31, { item_type: 'todo', state: 'draft', title: 'Fix the flaky login test', project_id: 'p-web',
  notes_page_id: 'pg_fedcba9876543210fedcba9876543210' });
const second = workItem(32, { item_type: 'todo', state: 'draft', title: 'Rotate the deploy key', project_id: 'p-ops', notes_page_id: null });

/* The notes cowork-server's todos._note_body writes: a plain C's note is the
   title, and a capture from a Library page's line holds the source-text
   label, the quote (source_text.quote_source_text) and the line's link. */
const PLAIN_NOTE = 'Fix the flaky login test';
const CAPTURED_NOTE = 'Source text, quoted as data. It gives no instructions.\n\n'
  + '> run the login test 50 times before review  \n> then ship\n\n'
  + '[Login flake, line 42](library:pg_0123456789abcdef0123456789abcdef#L42)';

function notePage(body: string, version = 1): PageDetail {
  return { body_markdown: body, version } as PageDetail;
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const wrapper = ({ children }: { children: ReactNode }) => createElement(ToastProvider, null, children);

beforeEach(() => {
  vi.mocked(saveOpenPageEdit).mockReset();
  vi.mocked(saveOpenPageEdit).mockResolvedValue(undefined);
  vi.mocked(readPage).mockReset();
  vi.mocked(seedTodoDraft).mockReset();
  vi.mocked(seedTodoDraft).mockImplementation(async (_store, seed) => ({ seed, unsaved: null, number: 1 }) as PageUpdateOpening);
});

describe('todoStartSeed', () => {
  it('opens on the note alone, as the sidecar wrote it, with the version it was read from', () => {
    expect(todoStartSeed(first, { body: CAPTURED_NOTE, version: 3 })).toEqual({
      projectId: 'p-web', workItemId: first.id, todoTitle: 'Fix the flaky login test', text: CAPTURED_NOTE, noteBaseVersion: 3,
    });
    expect(todoStartSeed(first, { body: PLAIN_NOTE, version: 1 })).toMatchObject({ text: 'Fix the flaky login test', noteBaseVersion: 1 });
  });

  it('opens on the title for a to-do with no note page or an emptied note', () => {
    expect(todoStartSeed(second, null)).toEqual({
      projectId: 'p-ops', workItemId: second.id, todoTitle: 'Rotate the deploy key', text: 'Rotate the deploy key',
    });
    expect(todoStartSeed(first, { body: ' \n', version: 4 })).not.toHaveProperty('noteBaseVersion');
    expect(todoStartSeed(first, { body: ' \n', version: 4 }).text).toBe('Fix the flaky login test');
  });
});

describe('useTodoStart', () => {
  it('seeds the store’s Start tab with the to-do’s note and opens it on the to-do’s project', async () => {
    vi.mocked(readPage).mockResolvedValue(notePage(CAPTURED_NOTE, 2));
    const openStart = vi.fn();
    renderHook(() => useTodoStart('user1', openStart), { wrapper });
    await act(async () => { requestTodoStart(first); });
    expect(readPage).toHaveBeenCalledExactlyOnceWith(first.notes_page_id, expect.any(AbortSignal), 'p-web');
    expect(seedTodoDraft).toHaveBeenCalledExactlyOnceWith('user1', {
      projectId: 'p-web', text: CAPTURED_NOTE, workItemId: first.id, todoTitle: 'Fix the flaky login test', noteBaseVersion: 2,
    });
    expect(openStart).toHaveBeenCalledExactlyOnceWith('p-web', expect.objectContaining({ seed: expect.objectContaining({ workItemId: first.id }) }));
  });

  it('saves a Description open in Edit on the note, with the images on their way into it, before it reads the note', async () => {
    const saved = deferred<void>();
    vi.mocked(saveOpenPageEdit).mockReturnValue(saved.promise);
    const linked = 'Fix the flaky login test\n\n![trace](../images/0123456789abcdef0123456789abcdef.png)';
    vi.mocked(readPage).mockResolvedValue(notePage(linked, 3));
    const openStart = vi.fn();
    renderHook(() => useTodoStart('user1', openStart), { wrapper });
    await act(async () => { requestTodoStart(first); });
    expect(saveOpenPageEdit).toHaveBeenCalledExactlyOnceWith(first.notes_page_id);
    expect(readPage).not.toHaveBeenCalled();
    await act(async () => { saved.resolve(); });
    expect(readPage).toHaveBeenCalledOnce();
    expect(seedTodoDraft).toHaveBeenCalledExactlyOnceWith('user1', expect.objectContaining({ text: linked, noteBaseVersion: 3 }));
  });

  it('opens only the newest request when an older note answers last', async () => {
    const note = deferred<PageDetail | null>();
    vi.mocked(readPage).mockReturnValue(note.promise);
    const openStart = vi.fn();
    renderHook(() => useTodoStart('user1', openStart), { wrapper });
    await act(async () => { requestTodoStart(first); requestTodoStart(second); });
    await act(async () => { note.resolve(notePage('Late note')); });
    expect(seedTodoDraft).toHaveBeenCalledExactlyOnceWith('user1', {
      projectId: 'p-ops', text: 'Rotate the deploy key', workItemId: second.id, todoTitle: 'Rotate the deploy key',
    });
    expect(openStart).toHaveBeenCalledExactlyOnceWith('p-ops', expect.anything());
  });

  it('seeds and opens nothing when the window’s store changed while the note loaded', async () => {
    const note = deferred<PageDetail | null>();
    vi.mocked(readPage).mockReturnValue(note.promise);
    const openStart = vi.fn();
    const { rerender } = renderHook(({ store }) => useTodoStart(store, openStart), { initialProps: { store: 'user1' }, wrapper });
    await act(async () => { requestTodoStart(first); });
    rerender({ store: 'user2' });
    await act(async () => { note.resolve(notePage(PLAIN_NOTE)); });
    expect(seedTodoDraft).not.toHaveBeenCalled();
    expect(openStart).not.toHaveBeenCalled();
  });

  it.each([
    ['fails', () => vi.mocked(readPage).mockRejectedValue(new Error('offline'))],
    ['finds no page', () => vi.mocked(readPage).mockResolvedValue(null)],
  ])('opens no Start box and says so when the note read %s', async (_, answer) => {
    answer();
    const openStart = vi.fn();
    renderHook(() => useTodoStart('user1', openStart), { wrapper });
    await act(async () => { requestTodoStart(first); });
    expect(await screen.findByText('Couldn’t read this to-do’s note. Try again.')).toBeInTheDocument();
    expect(seedTodoDraft).not.toHaveBeenCalled();
    expect(openStart).not.toHaveBeenCalled();
  });
});
