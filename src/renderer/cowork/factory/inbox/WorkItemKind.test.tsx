import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { WORK_KIND_FIXED } from '../../../../shared/factory-contract';
import { patchWorkItem, WorkItemPatchError } from '../workItems';
import { workItem, workItemUuid } from './inboxFixtures';
import { WorkItemKind } from './WorkItemKind';

vi.mock('../workItems', async actual => ({ ...await actual<typeof import('../workItems')>(), patchWorkItem: vi.fn() }));
afterEach(() => vi.resetAllMocks());

/* The kind is the button that changes it, named for the Kind row, with Change as its tooltip. */
const change = () => screen.getByRole('button', { name: /^Kind: / });

describe("a work item's kind of work", () => {
  it('shows a fixed kind as text, with the project after it', () => {
    render(<WorkItemKind item={workItem(4, { work_kind: 'feature', work_kind_fixed: true })} project="general" />);
    expect(screen.getByText('Feature · general')).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it("shows Start work's pick on a started work item as the button that changes it, with the project after it", () => {
    render(<WorkItemKind item={workItem(4, { state: 'in_progress', work_kind: 'debug', work_kind_fixed: false })} project="general" />);
    expect(change()).toHaveAccessibleName('Kind: Debug, picked by Start work');
    expect(change()).toHaveAttribute('title', 'Change');
    expect(screen.getByText('· general')).toBeVisible();
  });

  it("shows a closed work item's kind alone, picked or not", () => {
    render(<WorkItemKind item={workItem(4, { state: 'done', work_kind: 'debug', work_kind_fixed: false })} />);
    expect(screen.getByText('Debug')).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows Change as the button with no kind', () => {
    const { container } = render(<WorkItemKind item={workItem(4, { work_kind: null, work_kind_fixed: false })} />);
    expect(container).toHaveTextContent(/^Change$/);
    expect(change()).toHaveAccessibleName('Kind: Change');
  });

  it("shows a draft's kind as the button, with no agent's name", () => {
    render(<WorkItemKind item={workItem(4, { state: 'draft', work_kind: 'docs', work_kind_fixed: false })} />);
    expect(screen.getByText('Docs')).toBeVisible();
    expect(screen.queryByText(/picked by Start work/)).toBeNull();
    expect(change()).toBeVisible();
  });

  it('offers every kind on a draft, and no PR review on a started work item', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<WorkItemKind item={workItem(4, { state: 'draft', work_kind: null })} />);
    await user.click(change());
    expect((await screen.findAllByRole('menuitemradio')).map(row => row.textContent)).toContain('PR review');
    await user.keyboard('{Escape}');
    rerender(<WorkItemKind item={workItem(4, { state: 'in_progress', work_kind: 'feature' })} />);
    await user.click(change());
    const rows = await screen.findAllByRole('menuitemradio');
    expect(rows.map(row => row.textContent)).toEqual([
      'Feature', 'Small fix', 'Debug', 'Refactor', 'Tests', 'Docs', 'Dependency update', 'Security', 'Ops', 'Architecture', 'General',
    ]);
    expect(rows.map(row => row.getAttribute('aria-checked'))).toEqual([
      'true', 'false', 'false', 'false', 'false', 'false', 'false', 'false', 'false', 'false', 'false',
    ]);
  });

  it('sends the picked kind to the work item', async () => {
    const user = userEvent.setup();
    const item = workItem(4, { state: 'in_progress', work_kind: 'feature' });
    vi.mocked(patchWorkItem).mockResolvedValue({ ...item, work_kind: 'tests', work_kind_fixed: true });
    render(<WorkItemKind item={item} />);
    await user.click(change());
    await user.click(await screen.findByRole('menuitemradio', { name: 'Tests' }));
    expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(4), { work_kind: 'tests' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it("says the kind can no longer change on the sidecar's refusal, and keeps the kind it has", async () => {
    const user = userEvent.setup();
    vi.mocked(patchWorkItem).mockRejectedValue(new WorkItemPatchError(409, WORK_KIND_FIXED, { error: WORK_KIND_FIXED }, WORK_KIND_FIXED));
    render(<WorkItemKind item={workItem(4, { state: 'in_progress', work_kind: 'feature' })} />);
    await user.click(change());
    await user.click(await screen.findByRole('menuitemradio', { name: 'Debug' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^The kind of work can no longer change\.$/);
    expect(screen.getByText('Feature, picked by Start work')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('retries a pick that failed for another reason', async () => {
    const user = userEvent.setup();
    vi.mocked(patchWorkItem).mockRejectedValueOnce(new Error('offline'));
    render(<WorkItemKind item={workItem(4, { title: 'Fix login', state: 'draft', work_kind: null })} />);
    await user.click(change());
    await user.click(await screen.findByRole('menuitemradio', { name: 'Debug' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t update Fix login.');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(patchWorkItem).toHaveBeenLastCalledWith(workItemUuid(4), { work_kind: 'debug' });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
