import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { workItem } from '../inbox/inboxFixtures';
import { readPage, type PageDetail } from '../library/pages';
import { seedTodoDraft, type PageUpdateOpening } from './FactoryStartBox';
import { requestTodoStart, todoStartText, useTodoStart } from './todoStart';

vi.mock('../library/pages', async actual => ({ ...await actual<typeof import('../library/pages')>(), readPage: vi.fn() }));
vi.mock('./FactoryStartBox', () => ({ seedTodoDraft: vi.fn() }));

const first = workItem(31, { item_type: 'todo', state: 'draft', title: 'Fix the flaky login test', project_id: 'p-web',
  notes_page_id: 'pg_fedcba9876543210fedcba9876543210' });
const second = workItem(32, { item_type: 'todo', state: 'draft', title: 'Rotate the deploy key', project_id: 'p-ops', notes_page_id: null });

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.mocked(readPage).mockReset();
  vi.mocked(seedTodoDraft).mockReset();
  vi.mocked(seedTodoDraft).mockImplementation(async (_store, seed) => ({ seed, unsaved: null, number: 1 }) as PageUpdateOpening);
});

describe('todoStartText', () => {
  it('puts the note after the title and a blank line, and leaves out an empty note', () => {
    expect(todoStartText('Fix it', '  Every failure follows a cookie change.\n')).toBe('Fix it\n\nEvery failure follows a cookie change.');
    expect(todoStartText('Fix it', null)).toBe('Fix it');
    expect(todoStartText('Fix it', ' \n ')).toBe('Fix it');
  });
});

describe('useTodoStart', () => {
  it('seeds the store’s Start tab with the to-do and opens it on the to-do’s project', async () => {
    vi.mocked(readPage).mockResolvedValue({ body_markdown: 'Every failure follows a cookie change.' } as PageDetail);
    const openStart = vi.fn();
    renderHook(() => useTodoStart('user1', openStart));
    await act(async () => { requestTodoStart(first); });
    expect(readPage).toHaveBeenCalledExactlyOnceWith(first.notes_page_id, expect.any(AbortSignal), 'p-web');
    expect(seedTodoDraft).toHaveBeenCalledExactlyOnceWith('user1', {
      projectId: 'p-web', text: 'Fix the flaky login test\n\nEvery failure follows a cookie change.', workItemId: first.id,
    });
    expect(openStart).toHaveBeenCalledExactlyOnceWith('p-web', expect.objectContaining({ seed: expect.objectContaining({ workItemId: first.id }) }));
  });

  it('opens only the newest request when an older note answers last', async () => {
    const note = deferred<PageDetail | null>();
    vi.mocked(readPage).mockReturnValue(note.promise);
    const openStart = vi.fn();
    renderHook(() => useTodoStart('user1', openStart));
    await act(async () => { requestTodoStart(first); requestTodoStart(second); });
    await act(async () => { note.resolve({ body_markdown: 'Late note' } as PageDetail); });
    expect(seedTodoDraft).toHaveBeenCalledExactlyOnceWith('user1', { projectId: 'p-ops', text: 'Rotate the deploy key', workItemId: second.id });
    expect(openStart).toHaveBeenCalledExactlyOnceWith('p-ops', expect.anything());
  });

  it('opens nothing when the window’s store changed while the note loaded', async () => {
    const note = deferred<PageDetail | null>();
    vi.mocked(readPage).mockReturnValue(note.promise);
    const openStart = vi.fn();
    const { rerender } = renderHook(({ store }) => useTodoStart(store, openStart), { initialProps: { store: 'user1' } });
    await act(async () => { requestTodoStart(first); });
    rerender({ store: 'user2' });
    await act(async () => { note.resolve(null); });
    expect(seedTodoDraft).toHaveBeenCalledExactlyOnceWith('user1', expect.objectContaining({ text: 'Fix the flaky login test' }));
    expect(openStart).not.toHaveBeenCalled();
  });

  it('starts on the title alone when the note page can’t be read', async () => {
    vi.mocked(readPage).mockRejectedValue(new Error('offline'));
    const openStart = vi.fn();
    renderHook(() => useTodoStart('user1', openStart));
    await act(async () => { requestTodoStart(first); });
    expect(seedTodoDraft).toHaveBeenCalledExactlyOnceWith('user1', expect.objectContaining({ text: 'Fix the flaky login test' }));
    expect(openStart).toHaveBeenCalledOnce();
  });
});
