import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CodingSession, DeliveryPlan } from './api';

const mocks = vi.hoisted(() => ({
  deliveryPlan: vi.fn(),
  claimDeliveryAutomation: vi.fn(),
  turn: vi.fn(),
  pullRequestAction: vi.fn(),
  completeSource: vi.fn(),
  setArchived: vi.fn(),
  sessions: vi.fn(),
}));

vi.mock('./api', () => ({ codingApi: mocks }));

import { DeliveryAutomationMonitor } from './DeliveryAutomationMonitor';

const policy = {
  fix_failing_checks: true,
  mark_ready_when_passing: false,
  merge_when_approved: false,
  complete_source_after_merge: false,
  archive_after_merge: false,
  max_fix_attempts: 2,
};

function session(id: string, status = 'completed'): CodingSession {
  return {
    id,
    status,
    project_id: 'project',
    archived: false,
    workspaces: [{ workspace_kind: 'git_worktree' }],
    source_contexts: [],
    deliveries: [],
    delivery_policy: policy,
  } as unknown as CodingSession;
}

function failingPlan(): DeliveryPlan {
  return {
    integrations: [],
    items: [{
      folder_id: 'frontend', folder_name: 'Frontend', workspace_path: '/task/frontend',
      remote_url: 'https://github.com/mindsdb/frontend.git', base_branch: 'staging',
      task_branch: 'cowork/task/frontend', status: 'published',
      external_url: 'https://github.com/mindsdb/frontend/pull/42', connection_name: 'work', detail: '',
      pull_request_status: {
        state: 'open', review_state: 'none', ci_state: 'failing', number: 42,
        title: 'Improve delivery', updated_at: '2026-08-25T09:00:00Z', feedback: [], detail: '',
        checks: [{ id: 'check-1', name: 'Tests', state: 'failing', url: '', detail: 'One test failed', annotations: [] }],
      },
    }],
  };
}

describe('DeliveryAutomationMonitor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.deliveryPlan.mockResolvedValue(failingPlan());
    mocks.claimDeliveryAutomation.mockResolvedValue({ claimed: true, attempts: 1, limit: 2 });
    mocks.turn.mockResolvedValue({});
    mocks.sessions.mockResolvedValue({ items: [] });
  });

  it('continues opted-in delivery without requiring the review panel to be open', async () => {
    const loadSessions = vi.fn(async (): Promise<CodingSession[]> => []);
    render(
      <DeliveryAutomationMonitor
        sessions={[session('task-1')]}
        loadSessions={loadSessions}
        onError={vi.fn()}
      />,
    );

    await waitFor(() => expect(mocks.claimDeliveryAutomation).toHaveBeenCalledWith(
      'task-1',
      'https://github.com/mindsdb/frontend/pull/42:2026-08-25T09:00:00Z:check-1',
    ));
    expect(mocks.turn).toHaveBeenCalledWith('task-1', expect.stringContaining('One test failed'));
    /* The task list's own loader publishes the refreshed list, so a pending
       poll cannot overwrite it with an older answer. */
    await waitFor(() => expect(loadSessions).toHaveBeenCalledOnce());
    expect(mocks.sessions).not.toHaveBeenCalled();
  });

  it('does not interrupt an agent that is already working', async () => {
    render(
      <DeliveryAutomationMonitor
        sessions={[session('task-1', 'running')]}
        loadSessions={vi.fn(async (): Promise<CodingSession[]> => [])}
        onError={vi.fn()}
      />,
    );

    await new Promise((resolve) => window.setTimeout(resolve, 20));
    expect(mocks.deliveryPlan).not.toHaveBeenCalled();
  });

  it('runs an opted-in fix on a direct task and skips a Factory agent with the same policy', async () => {
    const agent = { ...session('agent'), factory_owned: true };
    render(<DeliveryAutomationMonitor sessions={[agent, session('direct')]} loadSessions={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(mocks.turn).toHaveBeenCalledWith('direct', expect.any(String)));
    expect(mocks.deliveryPlan.mock.calls).toEqual([['direct']]);
    expect(mocks.pullRequestAction).not.toHaveBeenCalled();
  });

  it('auto-merges only the eligible direct task when the provider reports approval and passing CI', async () => {
    const plan = failingPlan();
    const item = plan.items[0];
    if (!item.pull_request_status) throw new Error('missing PR fixture');
    item.pull_request_status.review_state = 'approved';
    item.pull_request_status.ci_state = 'passing';
    item.pull_request_status.checks = [];
    mocks.deliveryPlan.mockResolvedValue(plan);
    const delivery_policy = { ...policy, merge_when_approved: true };
    const agent = { ...session('agent'), delivery_policy, factory_owned: true };
    const direct = { ...session('direct'), delivery_policy };
    render(<DeliveryAutomationMonitor sessions={[agent, direct]} loadSessions={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(mocks.pullRequestAction).toHaveBeenCalledWith(
      'direct', expect.objectContaining({ action: 'merge', confirmed: true }),
    ));
    expect(mocks.deliveryPlan.mock.calls).toEqual([['direct']]);
    expect(mocks.pullRequestAction).toHaveBeenCalledOnce();
  });

  it('forgets executed actions for tasks that leave the list', async () => {
    const props = { loadSessions: vi.fn(async (): Promise<CodingSession[]> => []), onError: vi.fn() };
    const view = render(<DeliveryAutomationMonitor sessions={[session('task-1')]} {...props} />);
    await waitFor(() => expect(mocks.claimDeliveryAutomation).toHaveBeenCalledTimes(1));

    view.rerender(<DeliveryAutomationMonitor sessions={[]} {...props} />);
    await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 0)); });
    view.rerender(<DeliveryAutomationMonitor sessions={[session('task-1')]} {...props} />);

    await waitFor(() => expect(mocks.claimDeliveryAutomation).toHaveBeenCalledTimes(2));
  });

  it('continues to monitor legacy single-workspace tasks', async () => {
    const legacy = session('task-legacy');
    delete legacy.workspaces;
    legacy.workspace_kind = 'git_worktree';

    render(
      <DeliveryAutomationMonitor
        sessions={[legacy]}
        loadSessions={vi.fn(async (): Promise<CodingSession[]> => [])}
        onError={vi.fn()}
      />,
    );

    await waitFor(() => expect(mocks.deliveryPlan).toHaveBeenCalledWith('task-legacy'));
  });
});
