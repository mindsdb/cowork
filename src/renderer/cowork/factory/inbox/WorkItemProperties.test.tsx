import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { patchWorkItem, WorkItemPatchError } from '../workItems';
import { agent, NOW, workItem, workItemUuid } from './inboxFixtures';
import { WorkItemProperties } from './WorkItemProperties';

vi.mock('../workItems', async importActual => ({
  ...await importActual<typeof import('../workItems')>(), patchWorkItem: vi.fn(),
}));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("the work item page's Properties card", () => {
  it('shows its rows in order, with the priority mark, the due day, the kind and project, and None yet for what is missing', () => {
    const { container } = render(<WorkItemProperties item={workItem(4, { priority: 1, due: '2026-12-11', work_kind: 'feature',
      branch: 'feat/add-retry-sync-job', sources: [{ provider: 'linear', ref: 'NW-128', url: 'https://linear.app/northwind/issue/NW-128' }] })}
      projectName="general" />);
    expect(Array.from(container.querySelectorAll('dt'), term => term.textContent))
      .toEqual(['Priority', 'Due', 'Kind', 'Mode', 'Branch', 'PR', 'Ticket', 'Created']);
    const priority = screen.getByRole('button', { name: 'Priority: Urgent' });
    expect(priority.querySelector('.factory-work-priority')).toHaveAttribute('data-priority', '1');
    expect(screen.getByRole('button', { name: 'Due: Dec 11' })).toBeVisible();
    expect(screen.getByText('Feature · general')).toBeVisible();
    expect(screen.getByText('Manual')).toBeVisible();
    expect(screen.getByText('feat/add-retry-sync-job').tagName).toBe('CODE');
    expect(screen.getByText('None yet')).toBeVisible();
    expect(screen.getByRole('link', { name: 'NW-128' })).toBeVisible();
  });

  it('keeps Priority and Due as editors with their empty words, and Kind as Change before the project with no kind of work', () => {
    render(<WorkItemProperties item={workItem(4, { priority: 0, due: null, flow_step: 'start_work', work_kind: null, work_kind_fixed: false })} projectName="general" />);
    const priority = screen.getByRole('button', { name: 'Priority: No priority' });
    expect(priority.querySelector('.factory-work-priority')).toHaveAttribute('data-priority', '0');
    expect(screen.getByRole('button', { name: 'Due: Set due date' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Kind: Change' })).toBeVisible();
    expect(screen.getByText('· general')).toBeVisible();
  });

  it("shows Start work's pick of kind as Kind's editor, with the project after it", () => {
    render(<WorkItemProperties item={workItem(4, { flow_step: 'start_work', work_kind: 'feature', work_kind_fixed: false })} projectName="general" />);
    expect(screen.getByRole('button', { name: 'Kind: Feature, picked by Start work' })).toBeVisible();
    expect(screen.getByText('· general')).toBeVisible();
  });

  it("takes a Linear ticket over a GitHub issue, and never shows a pull request as the ticket", () => {
    const pr = { provider: 'github' as const, ref: 'northwind/app#2', url: 'https://github.com/northwind/app/pull/2' };
    const issue = { provider: 'github' as const, ref: 'northwind/app#7', url: 'https://github.com/northwind/app/issues/7' };
    const { container, rerender } = render(<WorkItemProperties item={workItem(4, { sources: [pr] })} />);
    const ticketRow = () => Array.from(container.querySelectorAll('dt')).find(term => term.textContent === 'Ticket')?.nextElementSibling;
    expect(ticketRow()).toHaveTextContent('None yet');
    rerender(<WorkItemProperties item={workItem(4, { sources: [pr, issue] })} />);
    expect(screen.getByRole('link', { name: 'northwind/app#7' })).toBeVisible();
  });

  it('says who created the work item: you, or the agent that captured it', () => {
    const start = agent('start', workItemUuid(4), { name: 'Start work', flow_agent: 'start_work' });
    const { rerender } = render(<WorkItemProperties item={workItem(4, { created_at: new Date(NOW).toISOString() })} />);
    expect(screen.getByText(/, by you$/)).toBeVisible();
    rerender(<WorkItemProperties item={workItem(4, { created_at: new Date(NOW).toISOString() })} creator={start} />);
    expect(screen.getByText(/, by Start work$/)).toBeVisible();
  });

  it('opens the editor the page asks for, once', async () => {
    const handled = vi.fn();
    const { rerender } = render(<WorkItemProperties item={workItem(4, { due: null })} request="due" onRequestHandled={handled} />);
    expect(screen.getByLabelText('Due')).toBeVisible();
    expect(handled).toHaveBeenCalledOnce();
    rerender(<WorkItemProperties item={workItem(4, { due: null })} request="priority" onRequestHandled={handled} />);
    expect(await screen.findAllByRole('menuitemradio')).toHaveLength(5);
  });

  it("sets this work item's priority from its menu, and retries a failed write", async () => {
    const user = userEvent.setup();
    vi.mocked(patchWorkItem).mockRejectedValueOnce(new Error('Failed to save'));
    render(<WorkItemProperties item={workItem(4, { title: 'Fix login', priority: 1 })} />);
    await user.click(screen.getByRole('button', { name: 'Priority: Urgent' }));
    const items = await screen.findAllByRole('menuitemradio');
    expect(items.map(item => item.textContent)).toEqual(['!Urgent1', 'High2', 'Medium3', 'Low4', '···No priority0']);
    expect(items.map(item => item.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false', 'false']);
    await user.click(screen.getByRole('menuitemradio', { name: /^High/ }));
    expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(4), { priority: 2 });
    expect(await screen.findByRole('alert')).toHaveTextContent('Priority · Couldn’t update Fix login.');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(patchWorkItem).toHaveBeenLastCalledWith(workItemUuid(4), { priority: 2 });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('offers no Retry for a write the sidecar refuses, which a later try would meet the same way', async () => {
    const user = userEvent.setup();
    vi.mocked(patchWorkItem).mockRejectedValueOnce(new WorkItemPatchError(409, 'invalid_transition', null, 'invalid_transition'));
    render(<WorkItemProperties item={workItem(4, { title: 'Fix login', priority: 1 })} />);
    await user.click(screen.getByRole('button', { name: 'Priority: Urgent' }));
    await user.click(await screen.findByRole('menuitemradio', { name: /^High/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Priority · Couldn’t update Fix login.');
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it("picks a level with its digit while the Priority menu is open, and only then", async () => {
    const user = userEvent.setup();
    render(<WorkItemProperties item={workItem(4, { priority: 1 })} />);
    await user.keyboard('3');
    expect(patchWorkItem).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Priority: Urgent' }));
    await screen.findAllByRole('menuitemradio');
    await user.keyboard('{Meta>}1{/Meta}');
    expect(patchWorkItem).not.toHaveBeenCalled();
    await user.keyboard('0');
    expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(4), { priority: 0 });
    expect(screen.queryByRole('menuitemradio')).toBeNull();
    await user.keyboard('2');
    expect(patchWorkItem).toHaveBeenCalledOnce();
  });

  it("sets and clears this work item's due date from its row", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<WorkItemProperties item={workItem(4, { due: null })} />);
    await user.click(screen.getByRole('button', { name: 'Due: Set due date' }));
    expect(screen.queryByRole('button', { name: 'Clear due date' })).toBeNull();
    const field = screen.getByLabelText('Due');
    await user.type(field, '2026-12-18');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(4), { due: '2026-12-18' });
    expect(screen.queryByLabelText('Due')).toBeNull();
    rerender(<WorkItemProperties item={workItem(4, { due: '2026-12-18' })} />);
    await user.click(screen.getByRole('button', { name: 'Due: Dec 18' }));
    expect(screen.getByLabelText('Due')).toHaveValue('2026-12-18');
    await user.click(screen.getByRole('button', { name: 'Clear due date' }));
    expect(patchWorkItem).toHaveBeenLastCalledWith(workItemUuid(4), { due: null });
  });
});
