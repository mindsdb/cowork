import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { hasOpenPageEdit, storeOpenPageEdit } from './PageEditor';
import type { SendBring } from '../coordinator/coordinatorOnStart';
import { listThreads, writeThread, type LibraryThread, type ReplyResult } from './threadModel';
import { useLibraryThreads } from './useLibraryThreads';
import type { LibraryTray } from './useLibraryTray';
import type { TraySendOutcome } from '../../../../shared/factory-tray';

vi.mock('./threadModel', async importOriginal => ({
  ...await importOriginal<typeof import('./threadModel')>(), listThreads: vi.fn(), writeThread: vi.fn(),
}));
vi.mock('./PageEditor', () => ({ hasOpenPageEdit: vi.fn(() => false), storeOpenPageEdit: vi.fn(async () => null) }));
const traySend = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../../platform/host')>(), factoryTray: { send: traySend },
}));

it.each<[SendBring, ReplyResult]>([['ready', 'accepted'], ['failed', 'not_started'], ['starting', 'starting'], ['replacing', 'replacing']])(
  'starts a coordinator that isn’t running before a reply to it, and sends nothing when it isn’t ready (%s)', async (bring, answer) => {
  vi.mocked(listThreads).mockResolvedValue([]);
  const queued: TraySendOutcome = { kind: 'queued', sendId: 'snd', agentName: 'Coordinator', reason: 'no_input_state' };
  traySend.mockReset().mockResolvedValue(queued);
  const thread: LibraryThread = {
    thread_id: 'th', page_id: 'page', revision: 1, state: 'open', to: 'coordinator', send_ids: [], entries: [], resolve_wait: null,
    anchor: { page_id: 'page', version: 3, block_line: 1, quote: 'passage', prefix: '', suffix: '', end_quote: null },
  };
  const startCoordinator = vi.fn(async () => {
    expect(traySend).not.toHaveBeenCalled();
    return bring;
  });
  const tray = { sends: { reload: vi.fn() }, coordinatorOff: true, coordinatorReplacing: false, startCoordinator } as unknown as LibraryTray;
  const hook = renderHook(() => useLibraryThreads('page', 3, true, 0, tray, 'Build', 'Coordinator', async () => true));
  await waitFor(() => expect(hook.result.current.threads).toBeDefined());
  let result: string | undefined;
  await act(async () => { result = await hook.result.current.threads!.reply(thread, 'coordinator', 'Look', 3, 1, 'req', false); });
  expect(startCoordinator).toHaveBeenCalledTimes(1);
  expect(result).toBe(answer);
  expect(traySend).toHaveBeenCalledTimes(bring === 'ready' ? 1 : 0);
});

it('sends nothing, and starts nothing, while a Replace card holds the coordinator', async () => {
  vi.mocked(listThreads).mockResolvedValue([]);
  traySend.mockReset();
  const thread: LibraryThread = {
    thread_id: 'th', page_id: 'page', revision: 1, state: 'open', to: 'coordinator', send_ids: [], entries: [], resolve_wait: null,
    anchor: { page_id: 'page', version: 3, block_line: 1, quote: 'passage', prefix: '', suffix: '', end_quote: null },
  };
  const startCoordinator = vi.fn();
  const tray = { sends: { reload: vi.fn() }, coordinatorOff: false, coordinatorReplacing: true, startCoordinator } as unknown as LibraryTray;
  const hook = renderHook(() => useLibraryThreads('page', 3, true, 0, tray, 'Build', 'Coordinator', async () => true));
  await waitFor(() => expect(hook.result.current.threads).toBeDefined());
  let result: string | undefined;
  await act(async () => { result = await hook.result.current.threads!.reply(thread, 'coordinator', 'Look', 3, 1, 'req', false); });
  expect(result).toBe('replacing');
  expect(startCoordinator).not.toHaveBeenCalled();
  expect(traySend).not.toHaveBeenCalled();
});

it.each(['reopenWriter', 'transfer'] as const)('accepts a persisted return for the requested send from %s', async action => {
  vi.mocked(listThreads).mockResolvedValue([]);
  const sendId = 'snd_margin';
  const returned = (id: string | null): TraySendOutcome => ({
    kind: 'returned', sendId: id, agentName: 'Build', reason: 'stale_passage', staleNoteIds: [],
  });
  const deliver = vi.fn().mockResolvedValueOnce(returned(null)).mockResolvedValueOnce(returned('snd_other'))
    .mockResolvedValueOnce({ kind: 'failed', failure: 'unavailable' }).mockResolvedValueOnce(returned(sendId));
  const tray = { sends: { reload: vi.fn() }, reopen: deliver, retry: deliver } as unknown as LibraryTray;
  const hook = renderHook(() => useLibraryThreads('page', 3, true, 0, tray, 'Build', 'Coordinator', async () => true));
  await waitFor(() => expect(hook.result.current.threads).toBeDefined());
  await act(async () => {
    const apply = hook.result.current.threads![action];
    expect(await apply(sendId)).toBe(false);
    expect(await apply(sendId)).toBe(false);
    expect(await apply(sendId)).toBe(false);
    expect(await apply(sendId)).toBe(true);
  });
});

it.each(['create', 'reanchor', 'reopen'] as const)('refreshes another pane when %s commits after its originating pane leaves', async action => {
  const anchor = { page_id: 'page', version: 1, block_line: 1, quote: 'passage', prefix: '', suffix: '', end_quote: null };
  const thread: LibraryThread = {
    thread_id: 'comment', page_id: 'page', revision: 1, state: 'open', anchor,
    to: 'writer', send_ids: [], entries: [], resolve_wait: null,
  };
  let rows: LibraryThread[] = action === 'create' ? [] : [{ ...thread, state: action === 'reanchor' ? 'orphaned' as const : 'resolved' as const }];
  const committed: LibraryThread[] = [{ ...thread, revision: action === 'create' ? 1 : 2 }];
  let acknowledge!: () => void;
  vi.mocked(listThreads).mockImplementation(async () => [...rows]);
  vi.mocked(writeThread).mockImplementation(async () => {
    await new Promise<void>(resolve => { acknowledge = resolve; });
    rows = committed;
  });
  const tray = { sends: { reload: vi.fn() } } as unknown as LibraryTray;
  const useThreads = () => useLibraryThreads('page', 1, true, 0, tray, 'Build', 'Coordinator', async () => false);
  const source = renderHook(useThreads);
  const other = renderHook(useThreads);
  await waitFor(() => expect(source.result.current.threads?.rows).toEqual(rows));
  await waitFor(() => expect(other.result.current.threads?.rows).toEqual(rows));
  const actions = source.result.current.threads!;
  const save = action === 'create' ? actions.create(anchor, 'draft', 'request') :
    actions.change(rows[0], action, 1, action === 'reanchor' ? anchor : undefined);
  source.unmount();
  await act(async () => { acknowledge(); await save; });
  await waitFor(() => expect(other.result.current.threads?.rows).toEqual(committed));
});

describe('a reply while the page has an open edit', () => {
  const thread: LibraryThread = {
    thread_id: 'th', page_id: 'page', revision: 1, state: 'open', to: 'writer', send_ids: [], entries: [], resolve_wait: null,
    anchor: { page_id: 'page', version: 3, block_line: 1, quote: 'passage', prefix: '', suffix: '', end_quote: null },
  };
  async function replies(on = thread) {
    vi.mocked(listThreads).mockResolvedValue([]);
    vi.mocked(hasOpenPageEdit).mockReturnValue(true);
    onTestFinished(() => { vi.mocked(hasOpenPageEdit).mockReturnValue(false); });
    traySend.mockReset().mockResolvedValue({ kind: 'queued', sendId: 'snd', agentName: 'Build', reason: 'no_input_state' });
    const tray = { sends: { reload: vi.fn() }, coordinatorOff: false, coordinatorReplacing: false } as unknown as LibraryTray;
    const hook = renderHook(() => useLibraryThreads('page', 3, true, 0, tray, 'Build', 'Coordinator', async () => true));
    await waitFor(() => expect(hook.result.current.threads).toBeDefined());
    return async (id = 'req') => {
      let result: ReplyResult | undefined;
      await act(async () => { result = await hook.result.current.threads!.reply(on, 'writer', 'Look', 3, 1, id, false); });
      return result;
    };
  }

  it('finds a passage across two starred questions of shared findings, which the page draws without their keys', async () => {
    vi.mocked(storeOpenPageEdit).mockResolvedValueOnce({
      save: 'saved', stored: { version: 4, body: '## Needs your word\n\n* [q1] First?\n* [q2] Second?\n' }, sharedFindings: true,
    });
    const reply = await replies({ ...thread, anchor: { ...thread.anchor, quote: 'First? Second?' } });
    expect(await reply()).toBe('accepted');
    expect(traySend).toHaveBeenLastCalledWith(expect.objectContaining({ threadReply: expect.objectContaining({ version: 4, line: 3 }) }));
  });

  it('finds a passage on the page’s own file card, whatever words its link has', async () => {
    vi.mocked(storeOpenPageEdit).mockResolvedValueOnce({
      save: 'saved', stored: { version: 4, body: 'New.\n\nSee [the raw sheet](project-file:runs.csv).\n' }, attachmentName: 'runs.csv',
    });
    const reply = await replies({ ...thread, anchor: { ...thread.anchor, quote: 'runs.csv' } });
    expect(await reply()).toBe('accepted');
    expect(traySend).toHaveBeenLastCalledWith(expect.objectContaining({ threadReply: expect.objectContaining({ version: 4, line: 3 }) }));
  });

  it('names the passage on the version the save made, and keeps that place when the same reply goes again', async () => {
    vi.mocked(storeOpenPageEdit).mockResolvedValueOnce({ save: 'saved', stored: { version: 4, body: 'New line.\n\nA passage here.\n' } })
      .mockResolvedValue({ save: 'saved', stored: { version: 5, body: 'One.\n\nTwo.\n\nA passage here.\n' } });
    const reply = await replies();
    expect(await reply()).toBe('accepted');
    expect(traySend).toHaveBeenLastCalledWith(expect.objectContaining({ threadReply: expect.objectContaining({ version: 4, line: 3 }) }));
    await reply();
    expect(traySend).toHaveBeenLastCalledWith(expect.objectContaining({ threadReply: expect.objectContaining({ version: 4, line: 3 }) }));
    await reply('another');
    expect(traySend).toHaveBeenLastCalledWith(expect.objectContaining({ threadReply: expect.objectContaining({ version: 5, line: 5 }) }));
  });

  it.each([
    [{ save: 'newer', stored: null }, 'page_newer'], [{ save: 'failed', stored: null }, 'page_unsaved'],
    [{ save: 'saved', stored: { version: 4, body: 'The words are gone.\n' } }, 'rejected'],
  ] as const)('sends nothing when the save leaves %j', async (left, answer) => {
    vi.mocked(storeOpenPageEdit).mockResolvedValueOnce(left);
    const reply = await replies();
    expect(await reply()).toBe(answer);
    expect(traySend).not.toHaveBeenCalled();
  });
});
