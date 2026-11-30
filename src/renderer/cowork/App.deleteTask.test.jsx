// A chat delete the server refuses used to read as success: the row is hidden
// before the call, the failure went to console.error, and the tombstone in
// deletedTaskIdsRef kept the row hidden for the life of the mount. The user
// deleted the same chat again on their next visit and only found out on a
// reload. Nothing but this test stands between the rollback and that silence.
//
// Mounting pattern copied from App.keyProvisioning.test.jsx, which took it from
// App.askUser.send.test.jsx, because performDeleteTask is an inner closure and
// not an exported helper. Third copy of the block; a shared fixture is worth
// doing on the next one.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const spies = vi.hoisted(() => {
  const sessions = [
    { id: 'conv-a', title: 'Daily report run', messages: [], status: 'idle', projectName: 'general' },
    { id: 'conv-b', title: 'Unrelated chat', messages: [], status: 'idle', projectName: 'general' },
  ];
  return {
    sessions,
    deleteConversation: vi.fn(),
    fetchSessions: vi.fn(),
    inspectCodingTask: vi.fn(),
    removeCodingTask: vi.fn(),
    killCodingTerminal: vi.fn(),
  };
});

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchHealth: vi.fn(async () => ({ status: 'ok', config_ready: true })),
  fetchSessions: (...args) => spies.fetchSessions(...args),
  fetchSession: vi.fn(async () => ({ messages: [] })),
  fetchConversationList: vi.fn(async () => []),
  fetchProjects: vi.fn(async () => [{ name: 'general', path: '/tmp/general' }]),
  fetchArtifacts: vi.fn(async () => []),
  fetchSettings: vi.fn(async () => ({})),
  fetchPins: vi.fn(async () => ({ pins: [] })),
  fetchSchedules: vi.fn(async () => []),
  fetchDatasources: vi.fn(async () => ({ connections: [] })),
  fetchInFlightList: vi.fn(async () => []),
  fetchInFlightStatus: vi.fn(async () => ({ in_flight: false })),
  fetchRecommendedModels: vi.fn(async () => []),
  fetchConnector: vi.fn(async () => ({})),
  fetchSavedConnection: vi.fn(async () => ({})),
  updateSettings: vi.fn(async () => ({})),
  recordTaskVisit: vi.fn(async () => ({})),
  unpinTask: vi.fn(async () => ({})),
  deleteConversation: (...args) => spies.deleteConversation(...args),
}));

// Spread the real host and override only what a mount needs. isElectron stays
// false, so every real host method returns its no-Electron default rather than
// reaching for a bridge.
vi.mock('../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    host: {
      ...actual.host,
      isElectron: false,
      isMac: () => false,
      getApiOrigin: () => 'http://localhost:1',
      openPath: vi.fn(),
      openExternal: vi.fn(),
      onUpdateStatus: () => () => {},
      onOAuthRefreshError: () => () => {},
      onMindsHubAuthChanged: () => () => {},
      serverDiagnostics: vi.fn(async () => ({})),
      getShellUpdate: vi.fn(async () => null),
      inspectCodingTask: (...args) => spies.inspectCodingTask(...args),
      removeCodingTask: (...args) => spies.removeCodingTask(...args),
      killCodingTerminal: (...args) => spies.killCodingTerminal(...args),
    },
    getAccessToken: vi.fn(async () => null),
    getVersionInfo: vi.fn(async () => ({ app: '', ui: null, source: 'web' })),
    isElectron: false,
  };
});

import App from './App';
import { __resetDraftsForTests } from './lib/draftStore';

/** Mounts App and drives the sidebar's Delete all the way through the confirm.
 *
 *  The kebab is revealed on hover and carries `pointer-events: none` until then,
 *  so the row has to be entered before it can be clicked. fireEvent rather than
 *  user.hover: userEvent's pointer model refuses to move onto an element that
 *  still has pointer-events none, which is the very state the hover clears.
 *  Every row has a kebab, hence scoping the lookup to this row.
 *
 *  `beforeConfirm` runs after the mount's own fetches have settled and right
 *  before the confirm click — the seam for re-pointing a mock at the state
 *  the delete itself should see. */
async function deleteFromSidebar(user, title, { beforeConfirm } = {}) {
  render(<App />);
  const row = await screen.findByRole('button', { name: title });
  fireEvent.mouseOver(row.parentElement);
  await user.click(within(row.parentElement).getByRole('button', { name: 'Task menu' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
  if (beforeConfirm) beforeConfirm();
  await user.click(await screen.findByRole('button', { name: 'Delete' }));
}

beforeEach(() => {
  __resetDraftsForTests();
  spies.deleteConversation.mockReset().mockResolvedValue({ ok: true });
  spies.inspectCodingTask.mockReset().mockResolvedValue({ ok: true, work: { uncommitted: [], unheldCommits: [], unheldCommitCount: 0 } });
  spies.removeCodingTask.mockReset().mockResolvedValue(undefined);
  spies.killCodingTerminal.mockReset();
  spies.fetchSessions.mockReset().mockImplementation(
    async () => spies.sessions.map((s) => ({ ...s })),
  );
});

describe('deleting a chat from the sidebar', () => {
  it('puts the row back and says so when the server refuses', async () => {
    const user = userEvent.setup();
    spies.deleteConversation.mockRejectedValue(new Error('Delete failed (500)'));

    await deleteFromSidebar(user, 'Daily report run');

    // The refusal has to reach the user, and the row has to come back. A
    // reload is not allowed to be how they find out.
    expect(await screen.findByText(/Couldn't delete this chat/)).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Daily report run' })).toBeTruthy();
    });
    expect(spies.deleteConversation).toHaveBeenCalledWith('conv-a');
  });

  it('leaves the row gone and stays quiet when the server accepts', async () => {
    const user = userEvent.setup();

    await deleteFromSidebar(user, 'Daily report run');

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Daily report run' })).toBeNull();
    });
    // The negative case: a successful delete must not toast.
    expect(screen.queryByText(/Couldn't delete this chat/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Unrelated chat' })).toBeTruthy();

    // The tombstone must survive a later refetch, or the row comes straight
    // back: the server still lists the conversation until its delete
    // propagates everywhere, and the mock here still returns it. Nothing in
    // the delete flow itself refetches on success, so drive one through the
    // projects-changed listener, the same consumer path the app uses.
    const callsBefore = spies.fetchSessions.mock.calls.length;
    window.dispatchEvent(new Event('anton:projects-changed'));
    await waitFor(() => {
      expect(spies.fetchSessions.mock.calls.length).toBeGreaterThan(callsBefore);
    });
    await act(async () => {});
    expect(screen.queryByRole('button', { name: 'Daily report run' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Unrelated chat' })).toBeTruthy();
  });

  it('keeps the rest of the list when the restore refetch also fails', async () => {
    const user = userEvent.setup();
    spies.deleteConversation.mockRejectedValue(new Error('Delete failed (500)'));

    // fetchSessions resolves rather than rejecting: `[]` for an empty
    // account, `{ error: true }` for a failed list (ENG-2246). This is the
    // empty-answer arm — the delete failing AND the refetch coming back
    // empty. The restore must re-seat the deleted row from the captured
    // task, not blank the sidebar with the empty answer.
    await deleteFromSidebar(user, 'Daily report run', {
      beforeConfirm: () => spies.fetchSessions.mockResolvedValue([]),
    });

    expect(await screen.findByText(/Couldn't delete this chat/)).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Daily report run' })).toBeTruthy();
    });
    expect(screen.getByRole('button', { name: 'Unrelated chat' })).toBeTruthy();
  });

  it('keeps the rest of the list when the restore refetch fails outright', async () => {
    const user = userEvent.setup();
    spies.deleteConversation.mockRejectedValue(new Error('Delete failed (500)'));

    // The other arm: since ENG-2246 a failed list resolves `{ error: true }`,
    // not `[]`. What this pins is the re-seat — the toast says the chat is
    // back in the list, and on this path the refetch brings nothing to put
    // it back with. Mutation-verified: dropping the `merged.unshift(task)`
    // re-seat fails this test and its empty-answer sibling.
    //
    // It does NOT pin the shape guard above it. mergeTasksFromServer returns
    // `local` for any non-array input, so passing the error object straight
    // through would also be safe — checked by mutation before writing this.
    await deleteFromSidebar(user, 'Daily report run', {
      beforeConfirm: () => spies.fetchSessions.mockResolvedValue({ error: true, status: 500 }),
    });

    expect(await screen.findByText(/Couldn't delete this chat/)).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Daily report run' })).toBeTruthy();
    });
    expect(screen.getByRole('button', { name: 'Unrelated chat' })).toBeTruthy();
  });
});

describe("deleting a saved Claude Code task", () => {
  const codingTask = {
    id: 'conv-code', title: 'Saved Claude Code task', messages: [], status: 'idle',
    projectName: 'general', projectPath: '/tmp/general', harness: 'claude-code',
  };

  beforeEach(() => {
    spies.fetchSessions.mockImplementation(async () => [...spies.sessions, codingTask].map((s) => ({ ...s })));
    spies.inspectCodingTask.mockResolvedValue({
      ok: true,
      work: { uncommitted: ['notes.md'], unheldCommits: [{ sha: 'abc1234', subject: 'Add the feature' }], unheldCommitCount: 1 },
    });
  });

  async function openDelete(user) {
    render(<App />);
    const row = await screen.findByRole('button', { name: codingTask.title });
    fireEvent.mouseOver(row.parentElement);
    await user.click(within(row.parentElement).getByRole('button', { name: 'Task menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    // The prompt names the work before Delete can be pressed.
    expect(await screen.findByText('notes.md')).toBeTruthy();
    expect(screen.getByText('abc1234 Add the feature')).toBeTruthy();
    expect(spies.inspectCodingTask).toHaveBeenCalledWith('conv-code', '/tmp/general');
  }

  it('names the work it would lose, and removes the worktree only after the server delete succeeds', async () => {
    const user = userEvent.setup();
    await openDelete(user);

    await user.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(spies.removeCodingTask).toHaveBeenCalledWith('conv-code', '/tmp/general'));
    expect(spies.killCodingTerminal).toHaveBeenCalledWith('conv-code');
    expect(spies.deleteConversation.mock.invocationCallOrder[0]).toBeLessThan(spies.removeCodingTask.mock.invocationCallOrder[0]);
  });

  it('keeps the worktree and branch when the user cancels', async () => {
    const user = userEvent.setup();
    await openDelete(user);

    await user.click(screen.getByRole('button', { name: 'Keep' }));

    expect(spies.deleteConversation).not.toHaveBeenCalled();
    expect(spies.removeCodingTask).not.toHaveBeenCalled();
  });

  it('keeps the worktree and branch when the server refuses the delete', async () => {
    const user = userEvent.setup();
    spies.deleteConversation.mockRejectedValue(new Error('Delete failed (500)'));
    await openDelete(user);

    await user.click(screen.getByRole('button', { name: 'Delete' }));

    expect(await screen.findByText(/Couldn't delete this chat/)).toBeTruthy();
    expect(spies.removeCodingTask).not.toHaveBeenCalled();
  });

  it('holds Delete until the check answers', async () => {
    const user = userEvent.setup();
    let answer;
    spies.inspectCodingTask.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    render(<App />);
    const row = await screen.findByRole('button', { name: codingTask.title });
    fireEvent.mouseOver(row.parentElement);
    await user.click(within(row.parentElement).getByRole('button', { name: 'Task menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));

    expect(await screen.findByText(/Checking the task's worktree/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
    await act(async () => answer({ ok: false, reason: 'fatal: not a git repository' }));
    expect(screen.getByText(/couldn't check the task's worktree for unsaved work: fatal: not a git repository/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete' })).not.toBeDisabled();
  });

  it('says so when the worktree could not be removed after the delete', async () => {
    const user = userEvent.setup();
    spies.removeCodingTask.mockRejectedValue(new Error('Permission denied'));
    await openDelete(user);

    await user.click(screen.getByRole('button', { name: 'Delete' }));

    expect(await screen.findByText("The task is deleted, but Cowork couldn't remove its worktree.")).toBeTruthy();
  });
});

describe('the recents list tells loading, empty and failed apart end-to-end (ENG-2246)', () => {
  // The Sidebar states and the api return shape each had their own tests, but
  // nothing asserted App wires them: deleting both `setTasksStatus` calls from
  // refreshData left the whole suite green. These mount the real App so the
  // wiring itself is load-bearing.
  it('shows a retry when the list fetch fails, and recovers when it succeeds', async () => {
    const user = userEvent.setup();
    spies.fetchSessions.mockReset().mockResolvedValue({ error: true, status: 500 });

    render(<App />);

    // Failure must be visibly distinct from an empty account.
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('No tasks yet')).toBeNull();

    // Retry has to actually re-fetch and clear the error.
    spies.fetchSessions.mockResolvedValue(spies.sessions.map((s) => ({ ...s })));
    await user.click(screen.getByText('Retry'));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Daily report run' })).toBeTruthy();
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('warms the transcripts once per session, not once per refreshData', async () => {
    // The warm-up is the fix's actual win: without the gate a desktop cold
    // start fires 100 /items instead of 50. refreshData re-enters on the
    // serverOnline false->true flip that its OWN fetchHealth causes, so the
    // gate only holds if warmedRef is set before that second entry.
    spies.fetchSessions.mockReset().mockImplementation(
      async () => spies.sessions.map((s) => ({ ...s })),
    );

    render(<App />);
    await screen.findByRole('button', { name: 'Daily report run' });

    const warming = spies.fetchSessions.mock.calls.filter(([opts]) => opts && opts.onItems);
    expect(warming).toHaveLength(1);
  });

  it('still warms after a failed first list — the claim is released', async () => {
    // The gate is claimed synchronously to survive the re-entry above, which
    // means a first list that FAILS would otherwise hold the claim forever and
    // leave the Retry that fixes it warming nothing for the rest of the session.
    const user = userEvent.setup();
    spies.fetchSessions.mockReset().mockResolvedValue({ error: true, status: 500 });

    render(<App />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(spies.fetchSessions.mock.calls.filter(([o]) => o && o.onItems)).not.toHaveLength(0);

    const before = spies.fetchSessions.mock.calls.length;
    spies.fetchSessions.mockResolvedValue(spies.sessions.map((s) => ({ ...s })));
    await user.click(screen.getByText('Retry'));
    await screen.findByRole('button', { name: 'Daily report run' });

    const afterRetry = spies.fetchSessions.mock.calls.slice(before);
    expect(afterRetry.filter(([o]) => o && o.onItems)).not.toHaveLength(0);
  });

  it('recovering into a genuinely empty account says so, and drops the alert', async () => {
    // The two terminal states must stay distinguishable through a real
    // transition, not just as isolated props: retrying a failed fetch into an
    // account that really has no tasks has to land on "No tasks yet", never on
    // a lingering alert.
    const user = userEvent.setup();
    spies.fetchSessions.mockReset().mockResolvedValue({ error: true, status: 503 });

    render(<App />);
    expect(await screen.findByRole('alert')).toBeTruthy();

    spies.fetchSessions.mockResolvedValue([]);
    await user.click(screen.getByText('Retry'));

    expect(await screen.findByText('No tasks yet')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
