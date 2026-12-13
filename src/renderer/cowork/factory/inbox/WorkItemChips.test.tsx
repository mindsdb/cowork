import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { patchWorkItem } from '../workItems';
import { workItem, workItemUuid } from './inboxFixtures';
import { WorkItemChips } from './WorkItemChips';

vi.mock('../workItems', () => ({ patchWorkItem: vi.fn() }));
afterEach(() => vi.resetAllMocks());

describe("the work item page's chip row", () => {
  it('shows the priority with its mark, the due date, and the kind of work and project as one line', () => {
    const { container } = render(<WorkItemChips item={workItem(4, { priority: 1, due: '2026-12-11', work_kind: 'feature', work_kind_fixed: true })}
      projectName="general" />);
    const priority = screen.getByRole('button', { name: 'Urgent' });
    expect(priority.querySelector('.factory-work-priority')).toHaveAttribute('data-priority', '1');
    expect(screen.getByRole('button', { name: 'Due Dec 11' })).toBeVisible();
    expect(container.querySelector('[data-work-item-line]')).toHaveTextContent(/^Feature · general$/);
  });

  it("shows Start work's pick of kind with Change before the project", () => {
    const { container } = render(<WorkItemChips item={workItem(4, { work_kind: 'feature', work_kind_fixed: false })} projectName="general" />);
    expect(container.querySelector('[data-work-item-line]')).toHaveTextContent(/^Feature, picked by Start work Change · general$/);
  });

  it('keeps both chips as editors with their empty words, and shows the project alone with no kind of work, then Change', () => {
    const { container } = render(<WorkItemChips item={workItem(4, { priority: 0, due: null, work_kind: null })} projectName="general" />);
    expect(container.querySelector('[data-work-item-line]')).toHaveTextContent(/^general Change$/);
    const priority = screen.getByRole('button', { name: 'No priority' });
    expect(priority.querySelector('.factory-work-priority')).toHaveAttribute('data-priority', '0');
    expect(screen.getByRole('button', { name: 'Set due date' })).toBeVisible();
    expect(screen.getByText('general')).toBeVisible();
  });

  it("sets this work item's priority from the chip's menu, and retries a failed write", async () => {
    const user = userEvent.setup();
    vi.mocked(patchWorkItem).mockRejectedValueOnce(new Error('Failed to save'));
    render(<WorkItemChips item={workItem(4, { title: 'Fix login', priority: 1 })} />);
    await user.click(screen.getByRole('button', { name: 'Urgent' }));
    const items = await screen.findAllByRole('menuitemradio');
    expect(items.map(item => item.textContent)).toEqual(['!Urgent1', 'High2', 'Medium3', 'Low4', '—No priority0']);
    expect(items.map(item => item.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false', 'false']);
    await user.click(screen.getByRole('menuitemradio', { name: /^High/ }));
    expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(4), { priority: 2 });
    expect(await screen.findByRole('alert')).toHaveTextContent('Priority · Couldn’t update Fix login.');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(patchWorkItem).toHaveBeenLastCalledWith(workItemUuid(4), { priority: 2 });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it("picks a level with its digit while the Priority menu is open, and only then", async () => {
    const user = userEvent.setup();
    render(<WorkItemChips item={workItem(4, { priority: 1 })} />);
    await user.keyboard('3');
    expect(patchWorkItem).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Urgent' }));
    await screen.findAllByRole('menuitemradio');
    await user.keyboard('{Meta>}1{/Meta}');
    expect(patchWorkItem).not.toHaveBeenCalled();
    await user.keyboard('0');
    expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(4), { priority: 0 });
    expect(screen.queryByRole('menuitemradio')).toBeNull();
    await user.keyboard('2');
    expect(patchWorkItem).toHaveBeenCalledOnce();
  });

  it("sets and clears this work item's due date from the chip", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<WorkItemChips item={workItem(4, { due: null })} />);
    await user.click(screen.getByRole('button', { name: 'Set due date' }));
    expect(screen.queryByRole('button', { name: 'Clear due date' })).toBeNull();
    const field = screen.getByLabelText('Due');
    await user.type(field, '2026-12-18');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(4), { due: '2026-12-18' });
    expect(screen.queryByLabelText('Due')).toBeNull();
    rerender(<WorkItemChips item={workItem(4, { due: '2026-12-18' })} />);
    await user.click(screen.getByRole('button', { name: 'Due Dec 18' }));
    expect(screen.getByLabelText('Due')).toHaveValue('2026-12-18');
    await user.click(screen.getByRole('button', { name: 'Clear due date' }));
    expect(patchWorkItem).toHaveBeenLastCalledWith(workItemUuid(4), { due: null });
  });
});
