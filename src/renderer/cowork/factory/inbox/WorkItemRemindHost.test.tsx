import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/ui/Toast';
import { FactoryWorkItemActions, useWorkItemActions, WorkItemBulkBar } from '../keys/workItemActions';
import { snoozeWorkItem, WorkItemPatchError } from '../workItems';
import { WorkItemRemindHost } from './WorkItemRemindHost';
import { answeredWorkItem, ask, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries } from './inboxModel';

vi.mock('../workItems', async importOriginal => ({ ...await importOriginal<typeof import('../workItems')>(), snoozeWorkItem: vi.fn() }));

const ids = [workItemUuid(12), workItemUuid(14)];
const retry = vi.fn();
const applyUpdates = vi.fn();
const markAsksSeen = vi.fn();

/* Work item 14 waits on an ask; work item 16 is closed. `updated` is work
   item 14's updated_at in the snapshot, and `shown` the one its entry shows,
   as when a pending move lays the click's time over it (withMoves). */
function inbox(fields: { updated?: string; shown?: string } = {}) {
  const data = (updated: string | undefined) => snapshot({
    work_items: [workItem(12), workItem(14, { updated_at: updated }), workItem(16, { state: 'done', title: 'Release notes' })],
    open_asks: [ask('ask-14', { work_item_id: ids[1] })],
  });
  return { latest: buildEntries(data(fields.shown ?? fields.updated)), applyUpdates, markAsksSeen, load: { retry, snapshot: data(fields.updated) } };
}

/* A row of a closed work item, whose Z the list's keys skip; the host refuses it too. */
function ClosedRow() {
  const { remind } = useWorkItemActions();
  return <button onClick={() => remind?.([workItemUuid(16)])}>Row 16</button>;
}

/* Z on a focused row calls remind with that row's ID, as the list's keys do. */
function Row() {
  const { remind, clearReminder } = useWorkItemActions();
  return <>
    <button onClick={() => remind?.([ids[1]])}>Row 14</button>
    <button onClick={() => clearReminder?.(ids[0])}>Clear 12</button>
  </>;
}

function shell(fields: Parameters<typeof inbox>[0] = {}) {
  return <ToastProvider><FactoryWorkItemActions>
    <WorkItemBulkBar ids={ids} onClear={vi.fn()} /><Row />
    <WorkItemRemindHost inbox={inbox(fields)} />
  </FactoryWorkItemActions></ToastProvider>;
}

function mount() {
  return render(shell());
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 28, 8));
  /* The host reads the snapshot again and keeps only the answer's `updated_at`. */
  vi.mocked(snoozeWorkItem).mockImplementation(async id => ({ ...answeredWorkItem(12), id, updated_at: new Date().toISOString() }));
});
afterEach(() => vi.useRealTimers());

it('puts one reminder per selected work item from the selection bar, then reads the Inbox again', async () => {
  mount();
  await userEvent.click(screen.getByRole('button', { name: 'Remind me later (Z)' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: /Tomorrow/ }));
  const until = new Date(2026, 10, 29, 9).toISOString();
  await waitFor(() => expect(retry).toHaveBeenCalledOnce());
  expect(snoozeWorkItem).toHaveBeenCalledTimes(2);
  expect(snoozeWorkItem).toHaveBeenCalledWith(ids[0], until);
  expect(snoozeWorkItem).toHaveBeenCalledWith(ids[1], until);
  expect(screen.queryByRole('menu')).toBeNull();
});

it('opens the menu for the focused row alone, and sends nothing when it closes without a pick', async () => {
  mount();
  const row = screen.getByRole('button', { name: 'Row 14' });
  await userEvent.click(row);
  expect(await screen.findByRole('menu', { name: 'Remind me later' })).toBeVisible();
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  expect(snoozeWorkItem).not.toHaveBeenCalled();
  await userEvent.click(row);
  await userEvent.click(await screen.findByRole('menuitem', { name: /Later today/ }));
  await waitFor(() => expect(snoozeWorkItem).toHaveBeenCalledExactlyOnceWith(ids[1], new Date(2026, 10, 28, 18).toISOString()));
});

it('clears a reminder with a null time, and says so when a write is refused', async () => {
  mount();
  await userEvent.click(screen.getByRole('button', { name: 'Clear 12' }));
  await waitFor(() => expect(retry).toHaveBeenCalledOnce());
  expect(snoozeWorkItem).toHaveBeenCalledExactlyOnceWith(ids[0], null);
  vi.mocked(snoozeWorkItem).mockRejectedValueOnce(new Error('refused'));
  await userEvent.click(screen.getByRole('button', { name: 'Clear 12' }));
  expect(await screen.findByText('Couldn’t clear the reminder. Try again.')).toBeVisible();
  expect(retry).toHaveBeenCalledTimes(2);
});

it('drops its actions when it unmounts, so the selection bar hides Remind me later', () => {
  const view = mount();
  expect(screen.getByRole('button', { name: 'Remind me later (Z)' })).toBeVisible();
  act(() => view.rerender(<ToastProvider><FactoryWorkItemActions>
    <WorkItemBulkBar ids={ids} onClear={vi.fn()} /><Row />
  </FactoryWorkItemActions></ToastProvider>));
  expect(screen.queryByRole('button', { name: 'Remind me later (Z)' })).toBeNull();
});

it('marks the asks of a work item it reminds seen, so they are not new when it comes back', async () => {
  mount();
  await userEvent.click(screen.getByRole('button', { name: 'Row 14' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: /Tomorrow/ }));
  await waitFor(() => expect(retry).toHaveBeenCalledOnce());
  expect(markAsksSeen).toHaveBeenCalledExactlyOnceWith(['id:ask-14']);
  /* A clear brings the work item back, with nothing to mark. */
  await userEvent.click(screen.getByRole('button', { name: 'Clear 12' }));
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(2));
  expect(markAsksSeen).toHaveBeenCalledOnce();
});

it('advances a held list once the snapshot holds the reminder', async () => {
  const view = mount();
  await userEvent.click(screen.getByRole('button', { name: 'Row 14' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: /Tomorrow/ }));
  await waitFor(() => expect(retry).toHaveBeenCalledOnce());
  expect(applyUpdates).not.toHaveBeenCalled();
  /* A snapshot from before the write leaves the hold. */
  view.rerender(shell({ updated: new Date(2026, 10, 28, 7).toISOString() }));
  expect(applyUpdates).not.toHaveBeenCalled();
  view.rerender(shell({ updated: new Date(2026, 10, 28, 8).toISOString() }));
  expect(applyUpdates).toHaveBeenCalledOnce();
  view.rerender(shell({ updated: new Date(2026, 10, 28, 8, 1).toISOString() }));
  expect(applyUpdates).toHaveBeenCalledOnce();
});

it('keeps a held list while only a move the window lays over the snapshot is newer than the reminder', async () => {
  const view = mount();
  await userEvent.click(screen.getByRole('button', { name: 'Row 14' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: /Tomorrow/ }));
  await waitFor(() => expect(retry).toHaveBeenCalledOnce());
  /* A Close of the same work item shows it with the click's time, while the
     snapshot is still from before the reminder. */
  view.rerender(shell({ updated: new Date(2026, 10, 28, 7).toISOString(), shown: new Date(2026, 10, 28, 8, 1).toISOString() }));
  expect(applyUpdates).not.toHaveBeenCalled();
  view.rerender(shell({ updated: new Date(2026, 10, 28, 8).toISOString(), shown: new Date(2026, 10, 28, 8, 1).toISOString() }));
  expect(applyUpdates).toHaveBeenCalledOnce();
});

it('opens no menu for a closed work item', async () => {
  render(<ToastProvider><FactoryWorkItemActions>
    <ClosedRow /><WorkItemRemindHost inbox={inbox()} />
  </FactoryWorkItemActions></ToastProvider>);
  await userEvent.click(screen.getByRole('button', { name: 'Row 16' }));
  expect(screen.queryByRole('menu')).toBeNull();
  expect(snoozeWorkItem).not.toHaveBeenCalled();
});

it('says why the sidecar refused a reminder: a closed work item or a time out of range', async () => {
  mount();
  vi.mocked(snoozeWorkItem).mockRejectedValueOnce(new WorkItemPatchError(409, 'work_item_closed', null, 'closed'));
  await userEvent.click(screen.getByRole('button', { name: 'Row 14' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: /Tomorrow/ }));
  expect(await screen.findByText('Couldn’t set the reminder: Work item 14 is closed.')).toBeVisible();
  vi.mocked(snoozeWorkItem).mockRejectedValueOnce(new WorkItemPatchError(422, 'until_out_of_range', null, 'until_out_of_range'));
  await userEvent.click(screen.getByRole('button', { name: 'Row 14' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: /Tomorrow/ }));
  expect(await screen.findByText('Couldn’t set the reminder: pick a time between now and a year from now.')).toBeVisible();
  expect(screen.queryByText('Couldn’t set the reminder. Try again.')).toBeNull();
  expect(markAsksSeen).not.toHaveBeenCalled();
  /* A 409 for another reason may pass when tried again. */
  vi.mocked(snoozeWorkItem).mockRejectedValueOnce(new WorkItemPatchError(409, 'conflict', null, 'conflict'));
  await userEvent.click(screen.getByRole('button', { name: 'Row 14' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: /Tomorrow/ }));
  expect(await screen.findByText('Couldn’t set the reminder. Try again.')).toBeVisible();
});

it('puts a failed reminder from the selection bar in its failure row, and Retry sends the same time', async () => {
  mount();
  vi.mocked(snoozeWorkItem).mockRejectedValueOnce(new Error('offline'));
  await userEvent.click(screen.getByRole('button', { name: 'Remind me later (Z)' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: /Tomorrow/ }));
  const until = new Date(2026, 10, 29, 9).toISOString();
  expect(await screen.findByRole('alert')).toHaveTextContent(`Remind me later · Couldn’t update ${ids[0]}.`);
  expect(screen.queryByText('Couldn’t set the reminder. Try again.')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(snoozeWorkItem).toHaveBeenCalledTimes(3);
  expect(snoozeWorkItem).toHaveBeenLastCalledWith(ids[0], until);
});
