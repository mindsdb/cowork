// "Where should this run?" (ENG-4938): a new task on the desktop with a
// MindsHub cloud picks This computer or MindsHub cloud. Cloud uses the
// cloud's projects and connections and sends the task to the cloud; signed
// out or unreachable, Cloud is offered but can't be picked.
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../../../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, host: { ...actual.host, isWeb: false, isElectron: true } };
});

import ScheduleTaskModal from './ScheduleTaskModal';

const localProjects = [{ id: 'p-local', name: 'local-proj', path: '/Users/me/local-proj' }];
const cloud = (state, extra = {}) => ({
  state,
  scheduled: [],
  projects: [{ id: 'p-cloud', name: 'Cloud reports' }],
  connectors: [],
  refresh: vi.fn(),
  ...extra,
});

function renderModal(props = {}) {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  render(
    <ScheduleTaskModal open onClose={vi.fn()} onSubmit={onSubmit} projects={localProjects} agentLabel="Anton" {...props} />,
  );
  return { onSubmit };
}

describe('ScheduleTaskModal — where it runs', () => {
  it('asks nothing without a cloud', () => {
    renderModal();
    expect(screen.queryByText('Where should this run?')).toBeNull();
  });

  it('starts on This computer and sends a local task', async () => {
    const { onSubmit } = renderModal({ cloud: cloud('ready') });
    expect(screen.getByText('Where should this run?')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /This computer/ })).toHaveAttribute('aria-checked', 'true');
    fireEvent.change(screen.getByPlaceholderText(/Ask Anton to/), { target: { value: 'Send the report' } });
    fireEvent.click(screen.getByRole('button', { name: /^Schedule$/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][2]).toEqual({ runOnce: false, location: 'local' });
  });

  it('switches to the cloud and offers the cloud projects', async () => {
    const { onSubmit } = renderModal({ cloud: cloud('ready') });
    fireEvent.click(screen.getByRole('radio', { name: /MindsHub cloud/ }));
    fireEvent.change(screen.getByPlaceholderText(/Ask Anton to/), { target: { value: 'Send the report' } });
    fireEvent.click(screen.getByRole('button', { name: /^Schedule$/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const [payload, id, options] = onSubmit.mock.calls[0];
    expect(id).toBeNull();
    expect(options).toEqual({ runOnce: false, location: 'cloud' });
    // A local project means nothing in the cloud.
    expect(payload.project_id).toBeNull();
    // The cloud's models aren't reachable here: the account default runs.
    expect(payload.model).toBe('default');
  });

  it('shows Cloud disabled with a sign-in reason when signed out', () => {
    renderModal({ cloud: cloud('signedOut') });
    const radio = screen.getByRole('radio', { name: /MindsHub cloud/ });
    expect(radio).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Sign in to MindsHub to run tasks in the cloud.')).toBeInTheDocument();
  });

  it("shows Cloud disabled when the cloud can't be reached", () => {
    renderModal({ cloud: cloud('unreachable') });
    expect(screen.getByRole('radio', { name: /MindsHub cloud/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText("Can't reach MindsHub cloud right now.")).toBeInTheDocument();
  });

  it("keeps a cloud task's model from the cloud's own catalog", async () => {
    const { onSubmit } = renderModal({
      cloud: cloud('ready', { models: [{ id: 'claude-x', name: 'Claude X' }], modelMeta: { modelEnabled: { 'claude-x': true } } }),
      task: { id: 't1', title: 'Report', prompt: 'Send it', cadence: 'daily', model: 'claude-x', __cloud__: true },
    });
    expect(screen.getByText('Claude X')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0].model).toBe('claude-x');
  });

  it('edits a cloud task in place, without asking again', () => {
    renderModal({
      cloud: cloud('ready'),
      task: { id: 't1', title: 'Report', prompt: 'Send it', cadence: 'daily', projectId: 'p-cloud', __cloud__: true },
    });
    expect(screen.queryByText('Where should this run?')).toBeNull();
  });
});
