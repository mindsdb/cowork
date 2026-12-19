import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { SendBring } from '../coordinator/coordinatorOnStart';
import { listThreads, writeThread, type LibraryThread, type ReplyResult } from './threadModel';
import { useLibraryThreads } from './useLibraryThreads';
import type { LibraryTray } from './useLibraryTray';
import type { TraySendOutcome } from '../../../../shared/factory-tray';

vi.mock('./threadModel', async importOriginal => ({
  ...await importOriginal<typeof import('./threadModel')>(), listThreads: vi.fn(), writeThread: vi.fn(),
}));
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
