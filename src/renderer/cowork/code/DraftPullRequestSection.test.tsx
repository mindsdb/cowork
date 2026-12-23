import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { DeliveryPlan } from './api';

const mocks = vi.hoisted(() => ({
  deliveryPlan: vi.fn(),
}));

vi.mock('./api', () => ({
  codingApi: {
    deliveryPlan: mocks.deliveryPlan,
  },
}));

import { DraftPullRequestSection } from './DraftPullRequestSection';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const connection = { provider: 'github' as const, name: 'work', label: 'Work GitHub' };
const integration = { provider: 'github' as const, connection_name: 'work', label: 'Work GitHub', status: 'connected' as const, detail: '' };
const readyItems = [
  {
    folder_id: 'frontend', folder_name: 'Frontend', workspace_path: '/task/frontend',
    remote_url: 'https://github.com/mindsdb/frontend.git', base_branch: 'staging',
    task_branch: 'cowork/task/frontend', status: 'ready' as const, detail: '',
  },
  {
    folder_id: 'server', folder_name: 'Server', workspace_path: '/task/server',
    remote_url: 'https://github.com/mindsdb/server.git', base_branch: 'staging',
    task_branch: 'cowork/task/server', head_revision: 'a'.repeat(40), status: 'ready' as const, detail: '',
  },
];

const defaults = {
  sessionId: 'task-1',
  taskTitle: 'Improve project delivery',
  busy: false,
  refreshKey: 'clean',
  connections: [connection],
  onCreate: vi.fn(async () => []),
  onCommit: vi.fn(async () => {}),
  onOpenProjectSettings: vi.fn(),
  onAgentAction: vi.fn(async () => {}),
  onPullRequestAction: vi.fn(async () => {}),
  onArchive: vi.fn(async () => {}),
};

describe('DraftPullRequestSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.deliveryPlan.mockResolvedValue({ items: readyItems, integrations: [integration] });
  });

  it('creates drafts only for the repositories the user selected, pinned to what they reviewed', async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn(async () => []);
    render(<DraftPullRequestSection {...defaults} onCreate={onCreate} />);

    await user.click(await screen.findByText('Repositories'));
    await user.click(screen.getByRole('checkbox', { name: /Frontend/ }));
    await user.click(screen.getByRole('button', { name: 'Create 1 draft pull request' }));
    await user.click(screen.getByRole('button', { name: 'Create drafts' }));

    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(
      'Improve project delivery',
      '',
      'work',
      [{
        folder_id: 'server',
        title: 'Improve project delivery',
        body: '',
        head_revision: 'a'.repeat(40),
        base_branch: 'staging',
        task_branch: 'cowork/task/server',
        remote_url: 'https://github.com/mindsdb/server.git',
      }],
    ));
  });

  it.each([
    ['its commit and destination change', { ...readyItems[1], head_revision: 'b'.repeat(40), task_branch: 'other', remote_url: 'https://github.com/mindsdb/other.git' }],
    ['only its base branch changes', { ...readyItems[1], base_branch: 'release' }],
    ['the selected folder disappears', readyItems[0]],
  ] as const)('preserves the open confirmation when %s during refresh', async (_case, refreshedItem) => {
    const user = userEvent.setup();
    const onCreate = vi.fn(async () => []);
    const view = render(<DraftPullRequestSection {...defaults} onCreate={onCreate} />);
    await user.click(await screen.findByText('Repositories'));
    await user.click(screen.getByRole('checkbox', { name: /Frontend/ }));
    await user.click(screen.getByRole('button', { name: 'Create 1 draft pull request' }));

    mocks.deliveryPlan.mockResolvedValue({
      items: [{ ...refreshedItem, folder_name: 'Refreshed folder' }],
      integrations: [integration],
    });
    view.rerender(<DraftPullRequestSection {...defaults} refreshKey="updated" onCreate={onCreate} />);
    await screen.findByText('Refreshed folder');
    await user.click(screen.getByRole('button', { name: 'Create drafts' }));

    expect(onCreate).toHaveBeenCalledWith(defaults.taskTitle, '', 'work', [{
      folder_id: 'server', title: defaults.taskTitle, body: '', head_revision: 'a'.repeat(40),
      base_branch: 'staging', task_branch: 'cowork/task/server', remote_url: 'https://github.com/mindsdb/server.git',
    }]);
  });

  it('resolves all uncommitted project repositories in one explicit action', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn(async () => {});
    mocks.deliveryPlan
      .mockResolvedValueOnce({
        integrations: [integration],
        items: readyItems.map((item) => ({ ...item, status: 'needs_commit' as const, detail: 'Commit required' })),
      })
      .mockResolvedValue({ items: readyItems, integrations: [integration] });
    render(<DraftPullRequestSection {...defaults} onCommit={onCommit} />);

    await user.click(await screen.findByRole('button', { name: 'Commit 2 repositories' }));

    expect(onCommit).toHaveBeenCalledWith('Improve project delivery');
    expect(await screen.findByRole('button', { name: 'Create 2 draft pull requests' })).toBeEnabled();
  });

  it('persists delivery automation while keeping the shared menu open', async () => {
    const user = userEvent.setup();
    const onDeliveryPolicyChange = vi.fn(async () => {});
    render(<DraftPullRequestSection {...defaults} onDeliveryPolicyChange={onDeliveryPolicyChange} />);

    await user.click(await screen.findByRole('button', { name: 'Automation' }));
    await user.click(screen.getByRole('menuitem', { name: /Fix failing checks/ }));

    await waitFor(() => expect(onDeliveryPolicyChange).toHaveBeenCalledWith(expect.objectContaining({ fix_failing_checks: true })));
    expect(screen.getByRole('menu', { name: 'Automation' })).toBeInTheDocument();
  });

  it('shows named checks and confirms lifecycle actions for a published pull request', async () => {
    const user = userEvent.setup();
    const onPullRequestAction = vi.fn(async () => {});
    const published = {
      ...readyItems[0],
      status: 'published' as const,
      external_url: 'https://github.com/mindsdb/frontend/pull/42',
      connection_name: 'work',
      pull_request_status: {
        state: 'draft' as const,
        review_state: 'none' as const,
        ci_state: 'passing' as const,
        number: 42,
        title: 'Improve project delivery',
        checks: [{ name: 'Frontend tests', state: 'passing' as const, url: 'https://github.com/checks/1' }],
        feedback: [],
        detail: '',
      },
    };
    mocks.deliveryPlan.mockResolvedValue({ items: [published], integrations: [integration] });
    render(<DraftPullRequestSection {...defaults} onPullRequestAction={onPullRequestAction} />);

    await user.click(await screen.findByText('Checks'));
    expect(screen.getByRole('link', { name: 'Frontend tests' })).toHaveAttribute('href', 'https://github.com/checks/1');
    expect(screen.getByRole('link', { name: 'Frontend #42' })).toHaveAttribute('rel', 'noopener noreferrer');
    for (const name of ['Frontend tests', 'Frontend #42']) expect(screen.getByRole('link', { name })).toHaveClass('btn-link', { exact: true });
    await user.click(screen.getByRole('button', { name: 'Mark ready' }));
    await user.click(screen.getAllByRole('button', { name: 'Mark ready' }).at(-1)!);

    await waitFor(() => expect(onPullRequestAction).toHaveBeenCalledWith(published, 'ready'));
  });

  it('uses concrete check evidence and resolves individual review threads', async () => {
    const user = userEvent.setup();
    const onAgentAction = vi.fn(async () => {});
    const onPullRequestAction = vi.fn(async () => {});
    const published = {
      ...readyItems[0],
      status: 'published' as const,
      external_url: 'https://github.com/mindsdb/frontend/pull/42',
      connection_name: 'work',
      pull_request_status: {
        state: 'open' as const,
        review_state: 'changes_requested' as const,
        ci_state: 'failing' as const,
        number: 42,
        title: 'Improve project delivery',
        updated_at: '2026-08-25T09:00:00Z',
        checks: [{
          id: 'check-1', name: 'Frontend tests', state: 'failing' as const,
          url: 'https://github.com/checks/1', detail: 'One test failed',
          annotations: [{ path: 'src/App.tsx', start_line: 27, level: 'failure' as const, title: 'Expected button', message: 'Button missing' }],
        }],
        feedback: [{
          id: 'comment-1', author: 'reviewer', state: 'commented', body: 'Keep the old keyboard shortcut.',
          url: 'https://github.com/mindsdb/frontend/pull/42#discussion_r1', path: 'src/App.tsx', line: 27,
          thread_id: 'thread-1', resolved: false, outdated: false, created_at: '2026-08-25T08:30:00Z',
        }],
        detail: '',
      },
    };
    mocks.deliveryPlan.mockResolvedValue({ items: [published], integrations: [integration] });
    render(<DraftPullRequestSection {...defaults} onAgentAction={onAgentAction} onPullRequestAction={onPullRequestAction} />);

    await user.click(await screen.findByText('Checks'));
    await user.click(screen.getAllByRole('button', { name: 'Fix with agent' })[0]);
    expect(onAgentAction).toHaveBeenCalledWith(expect.stringContaining('src/App.tsx:27'));

    await user.click(screen.getByText('Review feedback'));
    await user.click(screen.getByRole('button', { name: 'Resolve' }));
    await user.click(screen.getByRole('button', { name: 'Resolve thread' }));
    await waitFor(() => expect(onPullRequestAction).toHaveBeenCalledWith(published, 'resolve_thread', 'thread-1'));
  });

  it('ignores a delivery plan that arrives after the task changed', async () => {
    const late = deferred<DeliveryPlan>();
    mocks.deliveryPlan
      .mockReturnValueOnce(late.promise)
      .mockResolvedValue({ items: [readyItems[1]], integrations: [integration] });
    const view = render(<DraftPullRequestSection {...defaults} sessionId="task-1" />);

    view.rerender(<DraftPullRequestSection {...defaults} sessionId="task-2" />);
    expect(await screen.findByText('Server')).toBeInTheDocument();

    late.resolve({ items: readyItems, integrations: [integration] });
    await act(async () => { await late.promise; });

    expect(screen.queryByText('Frontend')).toBeNull();
    expect(screen.getByText('Server')).toBeInTheDocument();
  });
});
