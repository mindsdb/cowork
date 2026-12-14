import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { WORK_KIND_FIXED } from '../../../../shared/factory-contract';
import { patchWorkItem, WorkItemPatchError } from '../workItems';
import type { InboxWorkItem } from './inboxModel';
import { workItem, workItemUuid } from './inboxFixtures';
import { WorkItemKind } from './WorkItemKind';

vi.mock('../workItems', async actual => ({ ...await actual<typeof import('../workItems')>(), patchWorkItem: vi.fn() }));
afterEach(() => vi.resetAllMocks());

/* The kind is the button that changes it, named for the Kind row, with Change as its tooltip. */
const change = () => screen.getByRole('button', { name: /^Kind: / });
/* Work item 4 at Start work, whose kind Start work picked, as the sidecar's
   `set_agent_kind_pick` leaves it. */
const picked = (fields: Partial<InboxWorkItem> = {}) => workItem(4, { flow_step: 'start_work', work_kind_fixed: false, ...fields });

describe("a work item's kind of work", () => {
  it('shows a fixed kind as text, with the project after it', () => {
    render(<WorkItemKind item={workItem(4, { work_kind: 'feature', work_kind_fixed: true })} project="general" />);
    expect(screen.getByText('Feature · general')).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it("shows Start work's pick on a started work item as the button that changes it, with the project after it", () => {
    render(<WorkItemKind item={picked({ work_kind: 'debug' })} project="general" />);
    expect(change()).toHaveAccessibleName('Kind: Debug, picked by Start work');
    expect(change()).toHaveAttribute('title', 'Change');
    expect(screen.getByText('· general')).toBeVisible();
  });

  it("reads a started work item's kind as Start work's pick only when the sidecar says it isn't fixed", () => {
    const old = picked({ work_kind: 'debug' });
    delete old.work_kind_fixed;
    const { rerender } = render(<WorkItemKind item={old} project="general" />);
    expect(screen.getByText('Debug · general')).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<WorkItemKind item={picked({ work_kind: 'debug' })} project="general" />);
    expect(change()).toHaveAccessibleName('Kind: Debug, picked by Start work');
    rerender(<WorkItemKind item={picked({ work_kind: 'debug', work_kind_fixed: true })} project="general" />);
    expect(screen.getByText('Debug · general')).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it("shows a closed work item's kind alone, picked or not", () => {
    render(<WorkItemKind item={workItem(4, { state: 'done', work_kind: 'debug', work_kind_fixed: false })} />);
    expect(screen.getByText('Debug')).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows Change as the button with no kind', () => {
    const { container } = render(<WorkItemKind item={picked({ work_kind: null })} />);
    expect(container).toHaveTextContent(/^Change$/);
    expect(change()).toHaveAccessibleName('Kind: Change');
  });

  it("shows a draft's kind as the button, with no agent's name", () => {
    render(<WorkItemKind item={workItem(4, { state: 'draft', work_kind: 'docs', work_kind_fixed: false })} />);
    expect(screen.getByText('Docs')).toBeVisible();
    expect(screen.queryByText(/picked by Start work/)).toBeNull();
    expect(change()).toBeVisible();
  });

  it('offers PR review on a draft only, and Fix my PR only as the kind a work item has', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<WorkItemKind item={workItem(4, { state: 'draft', work_kind: null })} />);
    await user.click(change());
    const draftRows = (await screen.findAllByRole('menuitemradio')).map(row => row.textContent);
    expect(draftRows).toContain('PR review');
    expect(draftRows).not.toContain('Fix my PR');
    await user.keyboard('{Escape}');
    rerender(<WorkItemKind item={workItem(4, { state: 'draft', work_kind: 'pr_fix', work_kind_fixed: false })} />);
    await user.click(screen.getByRole('button', { name: 'Kind: Fix my PR' }));
    expect(screen.getByRole('menuitemradio', { name: 'Fix my PR' })).toHaveAttribute('aria-checked', 'true');
    await user.keyboard('{Escape}');
    rerender(<WorkItemKind item={picked({ work_kind: 'feature' })} />);
    await user.click(change());
    expect(screen.getByRole('menu')).toHaveAttribute('aria-label', 'Kind of work');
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
    const item = picked({ work_kind: 'feature' });
    vi.mocked(patchWorkItem).mockResolvedValue({ ...item, work_kind: 'tests', work_kind_fixed: true });
    render(<WorkItemKind item={item} />);
    await user.click(change());
    await user.click(await screen.findByRole('menuitemradio', { name: 'Tests' }));
    expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(4), { work_kind: 'tests' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('sends nothing for the kind the work item has already, and closes the menu', async () => {
    const user = userEvent.setup();
    render(<WorkItemKind item={picked({ work_kind: 'feature' })} />);
    await user.click(change());
    await user.click(await screen.findByRole('menuitemradio', { name: 'Feature' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(patchWorkItem).not.toHaveBeenCalled();
    expect(change()).toHaveAccessibleName('Kind: Feature, picked by Start work');
  });

  it('keeps Change focusable while a pick is sent, with every kind off', async () => {
    const user = userEvent.setup();
    let answer!: (item: InboxWorkItem) => void;
    const item = picked({ work_kind: 'feature' });
    vi.mocked(patchWorkItem).mockReturnValue(new Promise(resolve => { answer = resolve; }));
    render(<WorkItemKind item={item} />);
    await user.click(change());
    await user.click(await screen.findByRole('menuitemradio', { name: 'Tests' }));
    expect(change()).toHaveAttribute('aria-disabled', 'true');
    expect(change()).not.toHaveAttribute('disabled');
    await user.click(change());
    expect((await screen.findAllByRole('menuitemradio')).every(row => row.getAttribute('aria-disabled') === 'true')).toBe(true);
    await user.keyboard('{Escape}');
    answer({ ...item, work_kind: 'tests', work_kind_fixed: true });
    await vi.waitFor(() => expect(change()).not.toHaveAttribute('aria-disabled'));
    expect(patchWorkItem).toHaveBeenCalledOnce();
  });

  it("says the kind can no longer change on the sidecar's refusal, and keeps the kind it has", async () => {
    const user = userEvent.setup();
    vi.mocked(patchWorkItem).mockRejectedValue(new WorkItemPatchError(409, WORK_KIND_FIXED, { error: WORK_KIND_FIXED }, WORK_KIND_FIXED));
    render(<WorkItemKind item={picked({ work_kind: 'feature' })} />);
    await user.click(change());
    await user.click(await screen.findByRole('menuitemradio', { name: 'Debug' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^The kind of work can no longer change\.$/);
    expect(screen.getByText('Feature, picked by Start work')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('offers no Retry on a refusal a resend gets again, such as a 404 for a work item combined into another', async () => {
    const user = userEvent.setup();
    vi.mocked(patchWorkItem).mockRejectedValue(new WorkItemPatchError(404, 'not_found', { error: 'not_found' }, 'not_found'));
    render(<WorkItemKind item={picked({ title: 'Fix login', work_kind: 'feature' })} />);
    await user.click(change());
    await user.click(await screen.findByRole('menuitemradio', { name: 'Debug' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Couldn’t update Fix login\.$/);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(patchWorkItem).toHaveBeenCalledOnce();
  });

  it.each([
    ['the sidecar failed to answer', new WorkItemPatchError(500, null, null, 'Internal Server Error')],
    ['the pick never got an answer', new Error('offline')],
  ])('retries a pick when %s', async (_case, error) => {
    const user = userEvent.setup();
    vi.mocked(patchWorkItem).mockRejectedValueOnce(error);
    render(<WorkItemKind item={workItem(4, { title: 'Fix login', state: 'draft', work_kind: null })} />);
    await user.click(change());
    await user.click(await screen.findByRole('menuitemradio', { name: 'Debug' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t update Fix login.');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(patchWorkItem).toHaveBeenCalledTimes(2);
    expect(patchWorkItem).toHaveBeenLastCalledWith(workItemUuid(4), { work_kind: 'debug' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('moves the focus from Change to the kind once the sidecar fixes it, and leaves a focus held elsewhere', () => {
    const { rerender } = render(<><button type="button">Elsewhere</button><WorkItemKind item={picked({ work_kind: 'feature' })} project="general" /></>);
    change().focus();
    rerender(<><button type="button">Elsewhere</button><WorkItemKind item={picked({ work_kind: 'tests', work_kind_fixed: true })} project="general" /></>);
    expect(screen.getByText('Tests · general')).toHaveFocus();
    rerender(<><button type="button">Elsewhere</button><WorkItemKind item={picked({ work_kind: 'tests' })} project="general" /></>);
    screen.getByRole('button', { name: 'Elsewhere' }).focus();
    rerender(<><button type="button">Elsewhere</button><WorkItemKind item={picked({ work_kind: 'tests', work_kind_fixed: true })} project="general" /></>);
    expect(screen.getByRole('button', { name: 'Elsewhere' })).toHaveFocus();
  });
});
