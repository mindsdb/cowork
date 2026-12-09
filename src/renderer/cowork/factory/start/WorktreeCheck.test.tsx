import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WORKTREE_RECORDS_DELETED, type WorktreeAuthority, type WorktreeCall } from '../../../../shared/factory-worktree';

const host = vi.hoisted(() => ({
  reacquireWorktree: vi.fn<(sessionId: string, expectedHolder: string | null) => Promise<WorktreeCall<true>>>(),
}));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(),
  factoryLaunch: host,
}));

import { ReclaimWorktree } from './WorktreeCheck';

const SESSION = 'build-session';
const NAME = 'build-12';
const HELD: WorktreeAuthority = {
  authorized: false, held_by: 'review-12', holder_session_id: 'review-session', holder_busy: false, holder_background: false, holder_state_since: null,
};

function show(call: WorktreeCall<WorktreeAuthority>) {
  const refresh = vi.fn();
  render(<ReclaimWorktree sessionId={SESSION} name={NAME} call={call} refresh={refresh} />);
  return refresh;
}

const resume = () => screen.getByRole('button', { name: 'Resume agent' });

beforeEach(() => {
  host.reacquireWorktree.mockReset();
});

describe('ReclaimWorktree', () => {
  it('shows nothing while the agent holds its folder', () => {
    const { container } = render(<ReclaimWorktree sessionId={SESSION} name={NAME} call={{ kind: 'ok', value: { ...HELD, authorized: true } }} refresh={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('says Cowork is reconnecting while it cannot answer, and offers no Resume', () => {
    show({ kind: 'unreachable' });
    expect(screen.getByRole('status')).toHaveTextContent('Reconnecting to Cowork… Keys you type reach the agent once it answers.');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows why the sidecar refuses, and offers no Resume', () => {
    show({ kind: 'refused', status: 409, error: 'worktree_not_available', detail: null });
    expect(screen.getByRole('alert')).toHaveTextContent('This branch’s folder isn’t available. The work item may be closed, or the agent ended.');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('keeps Resume off while the holder is working', () => {
    show({ kind: 'ok', value: { ...HELD, holder_busy: true } });
    expect(screen.getByRole('status')).toHaveTextContent('review-12 is working in this branch’s folder. Resume when it’s idle.');
    expect(resume()).toBeDisabled();
  });

  it.each([
    [{ kind: 'unreachable' } as const, 'Cowork couldn’t give this agent its folder back. Try Resume again.'],
    [{ kind: 'refused', status: 409, error: 'holder_changed', detail: null } as const, 'This start changed. Open the ask again to check the folder.'],
    /* desktop main's reading of reacquire's 409 for a Codex · MindsHub agent
       whose records were deleted (worktreeCall in launch-client.ts) */
    [WORKTREE_RECORDS_DELETED, 'build-12’s records were deleted, so it can’t continue. Start a new agent.'],
  ])('takes the folder back from the idle holder, and says why a Resume failed (%o)', async (answer, text) => {
    host.reacquireWorktree.mockResolvedValue(answer);
    const refresh = show({ kind: 'ok', value: HELD });
    expect(screen.getByRole('status')).toHaveTextContent('Resume stops review-12 and returns this branch’s folder to this agent.');
    fireEvent.click(resume());
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(host.reacquireWorktree).toHaveBeenCalledExactlyOnceWith(SESSION, 'review-session');
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('shows no failure after a Resume that took the folder back', async () => {
    host.reacquireWorktree.mockResolvedValue({ kind: 'ok', value: true });
    const refresh = show({ kind: 'ok', value: HELD });
    fireEvent.click(resume());
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
