import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { factoryLaunch } from '../../../platform/host';
import { ToastProvider } from '../../components/ui/Toast';
import { FactoryWorkItemActions, useWorkItemActions, WorkItemBulkBar } from '../keys/workItemActions';
import { WorkItemLifecycleHost } from './WorkItemLifecycleHost';
import { buildEntries } from './inboxModel';
import { minutesAgo, snapshot, workItem } from './inboxFixtures';
import type { CloseCheck } from './workItemLifecycle';

vi.mock('../../api', () => ({ BASE: '/api/v1', authFetch: vi.fn() }));
vi.mock('../../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../../platform/host')>(),
  factoryLaunch: { stop: vi.fn(), stopNow: vi.fn() },
}));

const items = [workItem(12), workItem(14)];
const ids = items.map(item => item.id);
const retry = vi.fn();
const applyUpdates = vi.fn();
const latest = buildEntries(snapshot({ work_items: items }));

function response(fields: Partial<CloseCheck> = {}) {
  const check: CloseCheck = { closed: true, dropped: false, needs_confirm: false, results: items, open_asks: [], running_agents: [],
    uncommitted_files: [], unpushed_branches: [], unavailable: [], confirmation_token: null, undo_token: null, ...fields };
  return Response.json(check);
}
function reply(fields: Partial<CloseCheck> = {}) {
  vi.mocked(authFetch).mockResolvedValueOnce(response(fields));
}
const findings: Partial<CloseCheck> = {
  needs_confirm: true, confirmation_token: 'checked-1',
  open_asks: [{ work_item_id: ids[0], ask_id: 'plan-12', summary: 'Plan waits for approval' }],
  running_agents: [
    { work_item_id: ids[0], session_id: 'build-12', name: 'Build', harness: 'claude_code', launch_seq: 32 },
    { work_item_id: ids[1], session_id: 'answer-14', name: 'Answer', harness: 'anton', launch_seq: 34 },
  ],
  uncommitted_files: ['part-a', 'part-b'].map(branch => ({ work_item_id: ids[0], repo: 'sync', branch, path: 'scratch.txt' })),
  unpushed_branches: [{ work_item_id: ids[1], repo: 'queue', branch: 'retry-a' }],
};

function Single() {
  const actions = useWorkItemActions();
  return <button onClick={() => actions.reopen?.(ids[0])}>Reopen item</button>;
}
function host(entries = latest, showPending = false) {
  return <ToastProvider><FactoryWorkItemActions>
    <WorkItemBulkBar ids={ids} onClear={vi.fn()} /><Single />
    <WorkItemLifecycleHost inbox={{ latest: entries, applyUpdates, load: { retry, stale: false, failed: false } }} showPending={showPending} />
  </FactoryWorkItemActions></ToastProvider>;
}
function mount(entries = latest, showPending = false) {
  return render(host(entries, showPending));
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(factoryLaunch.stop).mockResolvedValue(true);
  vi.mocked(factoryLaunch.stopNow).mockResolvedValue(true);
});

it('cancels the whole selection at the file warning before either Stop, and rereads the checks on a second Close', async () => {
  reply(findings);
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  expect(await screen.findByRole('dialog')).toHaveTextContent('Plan waits for approval');
  expect(screen.getByRole('radio', { name: /Stop Build/ })).toBeChecked();
  expect(screen.getByRole('radio', { name: /Stop Answer now/ })).not.toBeChecked();
  fireEvent.click(screen.getByRole('radio', { name: /Stop Answer now/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Close anyway' }));
  expect(await screen.findByText('sync · part-a · scratch.txt')).toBeVisible();
  expect(screen.getByText('sync · part-b · scratch.txt')).toBeVisible();
  expect(screen.getByText(/retry-a/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(authFetch).toHaveBeenCalledTimes(1);
  expect(applyUpdates).not.toHaveBeenCalled();
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
  expect(factoryLaunch.stopNow).not.toHaveBeenCalled();
  reply(findings);
  fireEvent.click(screen.getByTitle('Close (E)'));
  expect(await screen.findByRole('radio', { name: /Stop Answer now/ })).not.toBeChecked();
});

it('rechecks changed findings, then stops only the selected agents after the final confirmation', async () => {
  reply(findings);
  reply({ ...findings, confirmation_token: 'changed-2', uncommitted_files: [], unpushed_branches: [] });
  reply({ running_agents: findings.running_agents });
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  fireEvent.click(await screen.findByRole('button', { name: 'Close anyway' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Discard and continue' }));
  expect(await screen.findByText('The checks changed. Review them again.')).toBeVisible();
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('radio', { name: /Stop Answer now/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Close anyway' }));
  await waitFor(() => expect(factoryLaunch.stop).toHaveBeenCalledExactlyOnceWith('build-12', 32, ids[0]));
  expect(factoryLaunch.stopNow).toHaveBeenCalledExactlyOnceWith('answer-14', false, false, 34, ids[1]);
  expect(vi.mocked(authFetch).mock.calls.map(([url, request]) => [url, JSON.parse(String(request?.body))])).toEqual([
    ['/api/v1/factory/work-items/bulk', { ids, action: 'done' }],
    ['/api/v1/factory/work-items/bulk', { ids, action: 'done', confirm: true, confirmation_token: 'checked-1' }],
    ['/api/v1/factory/work-items/bulk', { ids, action: 'done', confirm: true, confirmation_token: 'changed-2' }],
  ]);
});

it('drops a clean group without a dialog, groups its Undo, and reopens a single work item', async () => {
  reply({ closed: false, dropped: true, undo_token: 'group-1' }); reply(); reply();
  mount();
  fireEvent.click(screen.getByTitle('Drop (X)'));
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole('button', { name: 'Reopen item' }));
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(3));
  expect(applyUpdates).toHaveBeenCalledTimes(3);
  expect(vi.mocked(authFetch).mock.calls[1][0]).toBe('/api/v1/factory/work-items/bulk/undo');
  expect(JSON.parse(String(vi.mocked(authFetch).mock.calls[1][1]?.body))).toEqual({ undo_token: 'group-1' });
  expect(vi.mocked(authFetch).mock.lastCall?.[0]).toBe('/api/v1/factory/work-items/' + ids[0] + '/reopen');
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
});

it('waits for both restored work items when a grouped Undo overtakes the Drop snapshot', async () => {
  const dropped = items.map(item => ({ ...item, state: 'dropped' as const, updated_at: minutesAgo(2) }));
  const restored = items.map(item => ({ ...item, updated_at: minutesAgo(1) }));
  reply({ closed: false, dropped: true, undo_token: 'group-1', results: dropped });
  reply({ results: restored });
  const app = mount();
  fireEvent.click(screen.getByTitle('Drop (X)'));
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(2));
  // The initial snapshot has the restored state but predates both mutations.
  expect(applyUpdates).not.toHaveBeenCalled();
  app.rerender(host(buildEntries(snapshot({ work_items: dropped }))));
  expect(applyUpdates).not.toHaveBeenCalled();
  app.rerender(host(buildEntries(snapshot({ work_items: restored }))));
  expect(applyUpdates).toHaveBeenCalledTimes(1);
  app.rerender(host(buildEntries(snapshot({ work_items: [...restored, workItem(17)] }))));
  expect(applyUpdates).toHaveBeenCalledTimes(1);
});

it('presents the merge checks restored from the store and leaves an unavailable worktree pending', async () => {
  reply({ needs_confirm: true, unavailable: [{ work_item_id: ids[0], reason: 'The verified checkout was moved.' }] });
  const entries = buildEntries(snapshot({ work_items: [{ ...items[0], pending_close: 'merge' }] }));
  mount(entries, true);
  expect(await screen.findByRole('alert')).toHaveTextContent('Cowork could not check');
  expect(screen.getByRole('alert')).toHaveTextContent('The verified checkout was moved.');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(authFetch).toHaveBeenCalledTimes(1);
  expect(vi.mocked(authFetch).mock.lastCall?.[0]).toBe('/api/v1/factory/work-items/' + ids[0] + '/done');
});

it('keeps the agent running when the response does not confirm the requested transition', async () => {
  reply({ ...findings, uncommitted_files: [], unpushed_branches: [] });
  reply({ closed: false, dropped: false, running_agents: findings.running_agents });
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  fireEvent.click(await screen.findByRole('button', { name: 'Close anyway' }));
  expect(await screen.findByText(/Could not update the work item/)).toBeVisible();
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
  expect(factoryLaunch.stopNow).not.toHaveBeenCalled();
});

it('drops the previous account’s late confirmation before sending Stop in the next account', async () => {
  reply({ ...findings, uncommitted_files: [], unpushed_branches: [] });
  let release!: (response: Response) => void;
  vi.mocked(authFetch).mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const mounted = mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  fireEvent.click(await screen.findByRole('button', { name: 'Close anyway' }));
  const previous = vi.mocked(authFetch).mock.lastCall?.[1]?.signal;
  mounted.unmount();
  mount();
  expect(previous?.aborted).toBe(true);
  await act(async () => release(response({
    ...findings, closed: true, dropped: false, needs_confirm: false, results: items,
  })));
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
  expect(factoryLaunch.stopNow).not.toHaveBeenCalled();
  expect(retry).not.toHaveBeenCalled();
});

it('checks restored cleanup on the original dropped item and asks again about its new contents', async () => {
  const id = ids[0];
  reply({ needs_confirm: true, confirmation_token: 'new-local-contents',
    uncommitted_files: [{ work_item_id: id, repo: 'sync', branch: 'retry-sync', path: 'after-close.txt' }] });
  reply({ closed: false, dropped: true, results: [items[0]] });
  const entries = buildEntries(snapshot({ work_items: [{ ...items[0], state: 'dropped', pending_close: 'cleanup' }] }));
  mount(entries, true);
  expect(await screen.findByText('sync · retry-sync · after-close.txt')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Discard and continue' }));
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
  expect(vi.mocked(authFetch).mock.calls.map(([url, init]) => [url, JSON.parse(String(init?.body))])).toEqual([
    ['/api/v1/factory/work-items/' + id + '/drop', {}],
    ['/api/v1/factory/work-items/' + id + '/drop', { confirm: true, confirmation_token: 'new-local-contents' }],
  ]);
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
});

it('reports the individual failed graceful Stop and keeps Anton running on its default', async () => {
  reply({ ...findings, uncommitted_files: [], unpushed_branches: [] });
  reply({ running_agents: findings.running_agents });
  vi.mocked(factoryLaunch.stop).mockResolvedValue(false);
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  fireEvent.click(await screen.findByRole('button', { name: 'Close anyway' }));
  expect(await screen.findByText(/Could not stop Build/)).toBeVisible();
  expect(factoryLaunch.stop).toHaveBeenCalledExactlyOnceWith('build-12', 32, ids[0]);
  expect(factoryLaunch.stopNow).not.toHaveBeenCalled();
});

it.each([null, 33])('does not dispatch a Stop to an unverified launch %s', async launch_seq => {
  const agent = findings.running_agents![0];
  reply({ ...findings, running_agents: [{ ...agent, launch_seq }], uncommitted_files: [], unpushed_branches: [] });
  reply({ running_agents: [{ ...agent, launch_seq: launch_seq === null ? null : launch_seq + 1 }] });
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  fireEvent.click(await screen.findByRole('button', { name: 'Close anyway' }));
  expect(await screen.findByText(/Could not stop Build/)).toBeVisible();
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
  expect(factoryLaunch.stopNow).not.toHaveBeenCalled();
});

it('surfaces a safe restore conflict returned by the sidecar', async () => {
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ detail: 'Branch retry-sync now belongs to another checkout.' }, { status: 409 }));
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Reopen item' }));
  expect(await screen.findByText('Branch retry-sync now belongs to another checkout.')).toBeVisible();
  expect(applyUpdates).not.toHaveBeenCalled();
});
