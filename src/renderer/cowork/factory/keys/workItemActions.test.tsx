import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { patchWorkItem } from '../workItems';
import { WorkItemActionsProvider, WorkItemBulkBar } from './workItemActions';

vi.mock('../workItems', () => ({ patchWorkItem: vi.fn() }));
afterEach(() => vi.resetAllMocks());

const ids = ['00000009-0000-4000-8000-000000000009', '00000012-0000-4000-8000-000000000012', '00000014-0000-4000-8000-000000000014'];

describe('the selection bar', () => {
  it('offers Priority and Due before the lifecycle actions land', () => {
    render(<WorkItemBulkBar ids={ids} onClear={vi.fn()} />);
    expect(screen.getByRole('group', { name: '3 selected' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Priority' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Due' })).toBeEnabled();
    for (const action of [/Remind me later/, /Combine/, /^Close/, /^Drop/]) {
      expect(screen.queryByRole('button', { name: action })).toBeNull();
    }
  });

  it("draws each level's priority mark before its word in the Priority menu", async () => {
    const user = userEvent.setup();
    render(<WorkItemBulkBar ids={ids} onClear={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Priority' }));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map(item => item.textContent)).toEqual(['!Urgent', 'High', 'Medium', 'Low', '···No priority']);
    expect(items.map(item => item.querySelector('.factory-work-priority')?.getAttribute('data-priority')))
      .toEqual(['1', '2', '3', '4', '0']);
    /* The word names the level, so the mark stays out of the item's name. */
    for (const item of items) expect(item.querySelector('.factory-work-priority')).toHaveAttribute('aria-hidden', 'true');
  });

  it('sends one selection to each owner, including the owner of the single bulk confirmation', async () => {
    const actions = { close: vi.fn(), drop: vi.fn(), remind: vi.fn(), combine: vi.fn() };
    const user = userEvent.setup();
    render(<WorkItemActionsProvider value={actions}><WorkItemBulkBar ids={ids} onClear={vi.fn()} /></WorkItemActionsProvider>);
    for (const [name, callback] of [[/^Close/, actions.close], [/^Drop/, actions.drop], [/Combine/, actions.combine]] as const) {
      await user.click(screen.getByRole('button', { name }));
      expect(callback).toHaveBeenCalledExactlyOnceWith(ids);
    }
    /* The bar takes the menu's pick, to report a failure in its own row. */
    await user.click(screen.getByRole('button', { name: /Remind me later/ }));
    expect(actions.remind).toHaveBeenCalledExactlyOnceWith(ids, expect.any(Function));
  });

  it('shows a reminder that failed for some work items in the failure row, and Retry sends the same time', async () => {
    const user = userEvent.setup();
    const until = '2026-12-15T14:00:00.000Z';
    const setReminder = vi.fn<(targets: readonly string[], time: string) => Promise<string[]>>()
      .mockResolvedValueOnce([ids[1]]).mockResolvedValueOnce([]);
    const actions = { remind: vi.fn((_: readonly string[], onPick?: (time: string) => void) => onPick?.(until)), setReminder };
    const titleOf = (id: string) => id === ids[1] ? 'Release notes' : id;
    render(<WorkItemActionsProvider value={actions}><WorkItemBulkBar ids={ids} onClear={vi.fn()} titleOf={titleOf} /></WorkItemActionsProvider>);
    await user.click(screen.getByRole('button', { name: /Remind me later/ }));
    expect(setReminder).toHaveBeenCalledExactlyOnceWith(ids, until);
    const failure = await screen.findByRole('alert');
    expect(failure).toHaveTextContent('Remind me later · Couldn’t update Release notes.');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(setReminder).toHaveBeenLastCalledWith([ids[1]], until);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(patchWorkItem).not.toHaveBeenCalled();
  });

  it('turns Remind me later off for a selection with a closed work item and says which', () => {
    const actions = { close: vi.fn(), drop: vi.fn(), remind: vi.fn() };
    const blockedTitles = (_: readonly string[], action: 'done' | 'drop' | 'remind') => action === 'remind' ? ['Release notes'] : [];
    render(<WorkItemActionsProvider value={actions}>
      <WorkItemBulkBar ids={ids} onClear={vi.fn()} blockedTitles={blockedTitles} />
    </WorkItemActionsProvider>);
    const remind = screen.getByRole('button', { name: /Remind me later/ });
    expect(remind).toBeDisabled();
    expect(remind).toHaveAttribute('title', 'Remind me later is unavailable for Release notes.');
    expect(screen.getByRole('button', { name: /^Close/ })).toBeEnabled();
    expect(screen.getByText('Remind me later is unavailable for Release notes.')).toBeInTheDocument();
  });

  it('sets a priority on each selected record and retries only the failed edit', async () => {
    const user = userEvent.setup();
    let rejectFirst!: (error: Error) => void;
    vi.mocked(patchWorkItem).mockReturnValueOnce(new Promise((_, reject) => { rejectFirst = reject; }));
    const titleOf = (id: string) => id === '00000009-0000-4000-8000-000000000009' ? 'Release notes' : id;
    const { rerender } = render(<WorkItemBulkBar ids={ids} onClear={vi.fn()} titleOf={titleOf} />);
    await user.click(screen.getByRole('button', { name: 'Priority' }));
    await user.click(await screen.findByRole('menuitem', { name: 'High' }));
    expect(patchWorkItem).toHaveBeenCalledTimes(3);
    for (const id of ids) expect(patchWorkItem).toHaveBeenCalledWith(id, { priority: 2 });
    rerender(<WorkItemBulkBar ids={[]} onClear={vi.fn()} titleOf={titleOf} />);
    rejectFirst(new Error('Failed to save'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Release notes');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(patchWorkItem).toHaveBeenCalledTimes(4);
    expect(patchWorkItem).toHaveBeenLastCalledWith('00000009-0000-4000-8000-000000000009', { priority: 2 });
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('dismisses the date editor when the selection is cleared', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<WorkItemBulkBar ids={ids} onClear={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Due' }));
    expect(screen.getByLabelText('Due', { selector: 'input' })).toBeVisible();
    rerender(<WorkItemBulkBar ids={[]} onClear={vi.fn()} />);
    rerender(<WorkItemBulkBar ids={['00000017-0000-4000-8000-000000000017']} onClear={vi.fn()} />);
    expect(screen.queryByLabelText('Due', { selector: 'input' })).toBeNull();
    expect(patchWorkItem).not.toHaveBeenCalled();
  });

  it('writes a due date or an explicit clear once for each selected item', async () => {
    const user = userEvent.setup();
    render(<WorkItemBulkBar ids={ids} onClear={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Due' }));
    const input = screen.getByLabelText('Due', { selector: 'input' });
    fireEvent.change(input, { target: { value: '2026-12-11' } });
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    for (const id of ids) expect(patchWorkItem).toHaveBeenCalledWith(id, { due: '2026-12-11' });
    await user.click(screen.getByRole('button', { name: 'Due' }));
    await user.click(screen.getByRole('button', { name: /Clear due date/i }));
    for (const id of ids) expect(patchWorkItem).toHaveBeenCalledWith(id, { due: null });
    expect(patchWorkItem).toHaveBeenCalledTimes(6);
  });
  it('a failed priority change is still retryable after a successful due-date change', async () => {
    const user = userEvent.setup();
    vi.mocked(patchWorkItem).mockRejectedValueOnce(new Error('offline'));
    render(<WorkItemBulkBar ids={ids} onClear={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Priority' }));
    await user.click(await screen.findByRole('menuitem', { name: 'High' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('00000009-0000-4000-8000-000000000009');
    await user.click(screen.getByRole('button', { name: 'Due' }));
    await user.click(screen.getByRole('button', { name: /Clear due date/i }));
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(patchWorkItem).toHaveBeenCalledTimes(7);
    expect(patchWorkItem).toHaveBeenLastCalledWith('00000009-0000-4000-8000-000000000009', { priority: 2 });
  });

  it('supersedes only the failed records covered by a newer change to the same field', async () => {
    const user = userEvent.setup();
    vi.mocked(patchWorkItem).mockRejectedValueOnce(new Error()).mockRejectedValueOnce(new Error());
    const view = render(<WorkItemBulkBar ids={ids} onClear={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Priority' }));
    await user.click(await screen.findByRole('menuitem', { name: 'High' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('00000009-0000-4000-8000-000000000009');
    view.rerender(<WorkItemBulkBar ids={['00000009-0000-4000-8000-000000000009']} onClear={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Priority' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Low' }));
    expect(screen.getByRole('alert')).not.toHaveTextContent('00000009-0000-4000-8000-000000000009');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(patchWorkItem).toHaveBeenCalledTimes(5);
    expect(patchWorkItem).toHaveBeenLastCalledWith('00000012-0000-4000-8000-000000000012', { priority: 2 });
  });
});
