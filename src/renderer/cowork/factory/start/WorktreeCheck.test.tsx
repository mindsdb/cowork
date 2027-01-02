import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EndAgentResult } from '../../../../shared/factory-launch';
import {
  WORKTREE_RECORDS_DELETED, type WorktreeAuthority, type WorktreeCall, type WorktreePreview,
} from '../../../../shared/factory-worktree';

const host = vi.hoisted(() => ({
  reacquireWorktree: vi.fn<(sessionId: string, expectedHolder: string | null) => Promise<WorktreeCall<true>>>(),
}));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(),
  factoryLaunch: host,
}));
const requests = vi.hoisted(() => ({
  endAgent: vi.fn<(sessionId: string, askIds: readonly string[] | null) => Promise<EndAgentResult>>(),
}));
vi.mock('../agents/agentsRequests', async importActual => ({
  ...await importActual<typeof import('../agents/agentsRequests')>(),
  readCloseCheck: async (sessionId: string) => ({
    session_id: sessionId, name: 'review-12', open_asks: [], running_turn: false, background_tasks: 0, recurring_crons: 0, pending_wakeups: 0,
  }),
  endAgent: requests.endAgent,
}));

import { agent, snapshot } from '../inbox/inboxFixtures';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { ReclaimWorktree, WorktreeCheck } from './WorktreeCheck';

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
  requests.endAgent.mockReset();
  requests.endAgent.mockResolvedValue({ ok: true });
});

/* The one holder is a Codex tab whose turns Cowork can't see: it reads busy
   until the user ends it. */
const CODEX_HOLDER = { holder_busy: true, holder_reason: 'holder_codex_terminal' } as const;

describe('WorktreeCheck', () => {
  const PREVIEW: WorktreePreview = {
    held_by: 'build-12', holder_session_id: 'build-session', holder_busy: true, holder_background: false, holder_state_since: null,
    uncommitted: [], ports: {},
  };

  function preview(value: WorktreePreview) {
    const onHolderEnded = vi.fn();
    render(<WorktreeCheck call={{ kind: 'ok', value }} agent="Review" onHolderEnded={onHolderEnded} />);
    return onHolderEnded;
  }

  it('says a working holder holds the folder until it goes idle, with no End agent', () => {
    preview(PREVIEW);
    expect(screen.getByText('build-12 is working in this branch’s folder. Start when it’s idle.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'End agent' })).toBeNull();
    preview({ ...PREVIEW, holder_reason: null });
    expect(screen.getAllByText('build-12 is working in this branch’s folder. Start when it’s idle.')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'End agent' })).toBeNull();
  });

  it('says what a Start that queues does in place of asking to wait, and nothing beside a queue', () => {
    const offer = 'Build is still working in this folder. Review starts when Build is idle.';
    const view = render(<WorktreeCheck call={{ kind: 'ok', value: PREVIEW }} agent="Review" busyLine={offer} onHolderEnded={vi.fn()} />);
    expect(screen.getByText(offer)).not.toHaveAttribute('data-level');
    expect(screen.queryByText(/Start when it’s idle/)).toBeNull();
    view.rerender(<WorktreeCheck call={{ kind: 'ok', value: { ...PREVIEW, ...CODEX_HOLDER } }} agent="Review" busyLine={null} onHolderEnded={vi.fn()} />);
    expect(view.container.querySelector('.factory-launch-checks__check')).toBeNull();
    /* An idle holder still reads as it does for any Start. */
    view.rerender(<WorktreeCheck call={{ kind: 'ok', value: { ...PREVIEW, holder_busy: false } }} agent="Review" busyLine={offer} onHolderEnded={vi.fn()} />);
    expect(screen.queryByText(offer)).toBeNull();
    expect(view.container.querySelector('.factory-launch-checks__check')).not.toBeNull();
  });

  it("gives a Codex holder its own line with End agent, and reads the folder again once it ended", async () => {
    const onHolderEnded = preview({ ...PREVIEW, ...CODEX_HOLDER });
    const line = screen.getByText('build-12’s Codex runs in its terminal. End it to start Review here.');
    expect(line).toHaveAttribute('data-level', 'warning');
    expect(screen.queryByText(/Start when it’s idle/)).toBeNull();
    fireEvent.click(within(line).getByRole('button', { name: 'End agent' }));
    const confirm = await screen.findByRole('dialog', { name: 'End build-12?' });
    await waitFor(() => expect(within(confirm).getByRole('button', { name: 'End agent' })).toBeEnabled());
    fireEvent.click(within(confirm).getByRole('button', { name: 'End agent' }));
    await waitFor(() => expect(onHolderEnded).toHaveBeenCalledOnce());
    expect(requests.endAgent).toHaveBeenCalledExactlyOnceWith('build-session', []);
  });

  it("names the Codex holder by its kind on its line and in End agent's confirm when the Inbox lists it", async () => {
    render(<InboxSnapshotProvider value={snapshot({ sessions: [agent('build-session', '00000012-0000-4000-8000-000000000012', { name: 'build-12', harness: 'codex_tab' })] })}>
      <WorktreeCheck call={{ kind: 'ok', value: { ...PREVIEW, ...CODEX_HOLDER } }} agent="Review" onHolderEnded={vi.fn()} />
    </InboxSnapshotProvider>);
    expect(screen.getByText('Build’s Codex runs in its terminal. End it to start Review here.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'End agent' }));
    expect(await screen.findByRole('dialog', { name: 'End Build?' })).toBeVisible();
  });
});

describe('a refusal because another agent holds the folder', () => {
  const held = { kind: 'refused', status: 409, error: 'worktree_held', detail: 'build-12' } as const;
  const listed = snapshot({ sessions: [agent('build-session', '00000012-0000-4000-8000-000000000012', { name: 'build-12' })] });

  it.each([
    ['a Start', <WorktreeCheck call={held} agent="Review" onHolderEnded={vi.fn()} />],
    ['a Resume', <ReclaimWorktree sessionId={SESSION} name={NAME} call={held} refresh={vi.fn()} />],
  ])('names the holder by its kind for %s when the Inbox lists it', (_, check) => {
    render(<InboxSnapshotProvider value={listed}>{check}</InboxSnapshotProvider>);
    expect(screen.getByRole('alert')).toHaveTextContent('Build holds this branch’s folder.');
  });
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
    expect(screen.queryByRole('button', { name: 'End agent' })).toBeNull();
  });

  it('offers End agent on a Codex holder in place of a Resume that would wait for good, and reads the folder again once it ended', async () => {
    const refresh = show({ kind: 'ok', value: { ...HELD, ...CODEX_HOLDER } });
    expect(screen.getByRole('status')).toHaveTextContent('review-12’s Codex runs in its terminal. End it to resume this agent here.');
    expect(screen.queryByRole('button', { name: 'Resume agent' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'End agent' }));
    const confirm = await screen.findByRole('dialog', { name: 'End review-12?' });
    await waitFor(() => expect(within(confirm).getByRole('button', { name: 'End agent' })).toBeEnabled());
    fireEvent.click(within(confirm).getByRole('button', { name: 'End agent' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(requests.endAgent).toHaveBeenCalledExactlyOnceWith('review-session', []);
    expect(host.reacquireWorktree).not.toHaveBeenCalled();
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
