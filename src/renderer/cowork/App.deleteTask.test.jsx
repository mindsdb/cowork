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
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const spies = vi.hoisted(() => {
  const sessions = [
    { id: 'conv-a', title: 'Daily report run', messages: [], status: 'idle', projectName: 'general' },
    { id: 'conv-b', title: 'Unrelated chat', messages: [], status: 'idle', projectName: 'general' },
  ];
  return {
    sessions,
    serverInfo: vi.fn(),
    native: false,
    deleteConversation: vi.fn(),
    fetchSessions: vi.fn(),
    inspectCodingTask: vi.fn(),
    removeCodingTask: vi.fn(),
    killCodingTerminal: vi.fn(),
    createProject: vi.fn(),
    moveTaskToProject: vi.fn(),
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
  createProject: (...args) => spies.createProject(...args),
  moveTaskToProject: (...args) => spies.moveTaskToProject(...args),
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
      get isWeb() { return spies.native ? false : actual.host.isWeb; },
      serverInfo: (...args) => spies.serverInfo(...args),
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
import { fetchHealth } from './api';
import { __resetDraftsForTests } from './lib/draftStore';

/* A clean task with no worktree or branch: nothing to lose and nothing to remove. */
const NOTHING = {
  worktree: null, branch: null, uncommitted: [], ignored: [],
  unheldCommits: [], unheldCommitCount: 0, unheldShas: [], head: null, branchTip: null,
};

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
  spies.native = false;
  spies.serverInfo.mockReset().mockResolvedValue({ running: true });
  __resetDraftsForTests();
  spies.deleteConversation.mockReset().mockResolvedValue({ ok: true });
  spies.inspectCodingTask.mockReset().mockResolvedValue({ ok: true, work: NOTHING });
  spies.removeCodingTask.mockReset().mockResolvedValue({ ok: true });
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

  const WORK = {
    worktree: '/tmp/general/.claude-mindshub/tasks/conv-code',
    branch: 'claude/conv-code',
    uncommitted: ['notes.md'],
    ignored: ['.env'],
    unheldCommits: [{ sha: 'abc1234', subject: 'Add the feature' }],
    unheldCommitCount: 1,
    unheldShas: ['abc1234'.padEnd(40, '0')],
    head: 'a'.repeat(40),
    branchTip: 'a'.repeat(40),
  };

  beforeEach(() => {
    spies.fetchSessions.mockImplementation(async () => [...spies.sessions, codingTask].map((s) => ({ ...s })));
    spies.inspectCodingTask.mockResolvedValue({ ok: true, work: WORK });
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
    expect(spies.inspectCodingTask).toHaveBeenCalledWith('conv-code', '/tmp/general', []);
  }

  it('names the work it would lose, and removes the worktree only after the server delete succeeds', async () => {
    const user = userEvent.setup();
    await openDelete(user);
    expect(screen.getByText(`Deleting also removes its worktree ${WORK.worktree} and its branch claude/conv-code.`)).toBeTruthy();
    expect(screen.getByText('.env')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Delete' }));

    // Main compares the worktree with the work the prompt named, after it stops the session.
    await waitFor(() => expect(spies.removeCodingTask).toHaveBeenCalledWith('conv-code', '/tmp/general', WORK, []));
    expect(spies.killCodingTerminal).not.toHaveBeenCalled();
    expect(spies.deleteConversation.mock.invocationCallOrder[0]).toBeLessThan(spies.removeCodingTask.mock.invocationCallOrder[0]);
  });

  it('keeps the worktree and branch, names where they stay, and names the new work when it appeared after the confirm', async () => {
    const user = userEvent.setup();
    spies.removeCodingTask.mockResolvedValue({
      ok: false,
      step: 'newWork',
      newWork: {
        ...NOTHING,
        worktree: WORK.worktree,
        branch: WORK.branch,
        uncommitted: ['later.md'],
        ignored: ['dist/'],
        unheldCommits: [{ sha: 'def5678', subject: 'Write more' }],
        unheldCommitCount: 1,
        unheldShas: ['def5678'.padEnd(40, '0')],
      },
    });
    await openDelete(user);

    await user.click(screen.getByRole('button', { name: 'Delete' }));

    expect(await screen.findByText(`The task is deleted, but Cowork kept its worktree ${WORK.worktree} and its branch claude/conv-code, because new work appeared after you confirmed.`)).toBeTruthy();
    expect(screen.getByText('1 new or changed file: later.md. 1 new file or folder that Git ignores: dist/. 1 commit that no other branch holds: def5678 Write more.')).toBeTruthy();
  });

  it('keeps the worktree and branch when the user cancels', async () => {
    const user = userEvent.setup();
    await openDelete(user);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(spies.deleteConversation).not.toHaveBeenCalled();
    expect(spies.removeCodingTask).not.toHaveBeenCalled();
  });

  it('keeps the worktree, the branch and the running session when the server refuses the delete', async () => {
    const user = userEvent.setup();
    spies.deleteConversation.mockRejectedValue(new Error('Delete failed (500)'));
    await openDelete(user);

    await user.click(screen.getByRole('button', { name: 'Delete' }));

    expect(await screen.findByText(/Couldn't delete this chat/)).toBeTruthy();
    expect(spies.removeCodingTask).not.toHaveBeenCalled();
    // Main stops the session only inside the removal, after the server delete.
    expect(spies.killCodingTerminal).not.toHaveBeenCalled();
  });

  it('holds Delete until the check answers, and removes under a failed check with nothing confirmed', async () => {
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

    await user.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(spies.removeCodingTask).toHaveBeenCalledWith('conv-code', '/tmp/general', null, []));
  });

  it('passes no note for a clean task with no worktree or branch', async () => {
    const user = userEvent.setup();
    spies.inspectCodingTask.mockResolvedValue({ ok: true, work: NOTHING });
    render(<App />);
    const row = await screen.findByRole('button', { name: codingTask.title });
    fireEvent.mouseOver(row.parentElement);
    await user.click(within(row.parentElement).getByRole('button', { name: 'Task menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Delete' })).not.toBeDisabled());
    // ConfirmModal pads every note it gets, so only the message's row may be there.
    expect(dialog.querySelectorAll('.s-body')).toHaveLength(1);
  });

  it("says where the worktree and branch stay when the worktree could not be removed, with main's reason", async () => {
    const user = userEvent.setup();
    spies.removeCodingTask.mockResolvedValue({ ok: false, step: 'worktree', reason: 'Permission denied' });
    await openDelete(user);

    await user.click(screen.getByRole('button', { name: 'Delete' }));

    // Main's answer names no worktree here, so the warning names the one the prompt's check named.
    expect(await screen.findByText(`The task is deleted, but Cowork couldn't remove its worktree ${WORK.worktree}. The worktree and its branch claude/conv-code stay in your project.`)).toBeTruthy();
    expect(screen.getByText('Permission denied')).toBeTruthy();
  });

  it("names the worktree main kept, and words a session that didn't stop instead of main's English", async () => {
    const user = userEvent.setup();
    spies.removeCodingTask.mockResolvedValue({
      ok: false, step: 'worktree', reason: 'MAIN REASON', code: 'stillRunning', worktree: '/tmp/general/.claude-mindshub/tasks/moved', branch: 'claude/conv-code',
    });
    await openDelete(user);

    await user.click(screen.getByRole('button', { name: 'Delete' }));

    expect(await screen.findByText("The task is deleted, but Cowork couldn't remove its worktree /tmp/general/.claude-mindshub/tasks/moved. The worktree and its branch claude/conv-code stay in your project.")).toBeTruthy();
    expect(screen.getByText("Claude Code didn't stop in time, so Cowork left everything in place.")).toBeTruthy();
    expect(screen.queryByText('MAIN REASON')).toBeNull();
  });

  it('translates a refusal main names by code in the worktree warning', async () => {
    const user = userEvent.setup();
    spies.removeCodingTask.mockResolvedValue({
      ok: false, step: 'worktree', reason: 'MAIN REASON', code: 'link', path: '/tmp/general/.claude-mindshub',
    });
    await openDelete(user);

    await user.click(screen.getByRole('button', { name: 'Delete' }));

    expect(await screen.findByText("Cowork won't use /tmp/general/.claude-mindshub, because it is a link.")).toBeTruthy();
    expect(screen.queryByText('MAIN REASON')).toBeNull();
  });

  it('says only the branch stayed when only the branch delete failed', async () => {
    const user = userEvent.setup();
    spies.removeCodingTask.mockResolvedValue({ ok: false, step: 'branch', reason: 'error: cannot lock ref', branch: 'claude/conv-code' });
    await openDelete(user);

    await user.click(screen.getByRole('button', { name: 'Delete' }));

    expect(await screen.findByText("The task is deleted, but Cowork couldn't remove its branch claude/conv-code.")).toBeTruthy();
    expect(screen.queryByText(/couldn't remove its worktree/)).toBeNull();
  });

  it('says Cowork kept the branch because only it holds some commits', async () => {
    const user = userEvent.setup();
    spies.removeCodingTask.mockResolvedValue({
      ok: false, step: 'branch', reason: 'MAIN REASON', code: 'branchHasUnheldCommits', branch: 'claude/conv-code', count: 2,
    });
    await openDelete(user);

    await user.click(screen.getByRole('button', { name: 'Delete' }));

    expect(await screen.findByText('The task is deleted, but Cowork kept its branch claude/conv-code, because it holds 2 commits that no other branch has.')).toBeTruthy();
    expect(screen.queryByText('MAIN REASON')).toBeNull();
  });

  it('says the worktree and branch stay until a desktop update on an older shell', async () => {
    const user = userEvent.setup();
    spies.inspectCodingTask.mockResolvedValue({ ok: false, reason: 'updateDesktop', code: 'updateDesktop' });
    spies.removeCodingTask.mockResolvedValue({ ok: false, step: 'updateDesktop' });
    render(<App />);
    const row = await screen.findByRole('button', { name: codingTask.title });
    fireEvent.mouseOver(row.parentElement);
    await user.click(within(row.parentElement).getByRole('button', { name: 'Task menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(await screen.findByText("Update the desktop app to check this task's worktree. Until then, deleting the task leaves its worktree and branch in your project.")).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Delete' }));

    expect(await screen.findByText('The task is deleted. Its worktree and branch stay in your project until you update the desktop app.')).toBeTruthy();
  });
});

describe('deleting several tasks from the Tasks page (ENG-4937)', () => {
  afterEach(() => window.history.replaceState(null, '', '/'));

  it('asks once, then deletes each selected task', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    window.history.replaceState(null, '', '/tasks');
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Select' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select all' }));
    await user.click(within(screen.getByRole('toolbar', { name: 'Selection' })).getByRole('button', { name: 'Delete' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Delete 2 tasks?')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(spies.deleteConversation).toHaveBeenCalledTimes(2));
    expect(spies.deleteConversation.mock.calls.map(([id]) => id).sort()).toEqual(['conv-a', 'conv-b']);
    expect(screen.queryByText(/Couldn't delete this chat/)).toBeNull();
  });

  it('notes only the selected Claude Code tasks with something to show, and passes each its own check', async () => {
    const clean = {
      id: 'conv-clean', title: 'Clean Claude Code task', messages: [], status: 'idle',
      projectName: 'general', projectPath: '/tmp/general', harness: 'claude-code',
    };
    const busy = { ...clean, id: 'conv-busy', title: 'Busy Claude Code task' };
    const busyWork = { ...NOTHING, uncommitted: ['notes.md'] };
    spies.fetchSessions.mockImplementation(async () => [...spies.sessions, clean, busy].map((s) => ({ ...s })));
    spies.inspectCodingTask.mockImplementation(async (id) => ({ ok: true, work: id === 'conv-busy' ? busyWork : NOTHING }));
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    window.history.replaceState(null, '', '/tasks');
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Select' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select all' }));
    await user.click(within(screen.getByRole('toolbar', { name: 'Selection' })).getByRole('button', { name: 'Delete' }));

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('notes.md')).toBeTruthy();
    expect(within(dialog).getByText('Busy Claude Code task')).toBeTruthy();
    expect(within(dialog).queryByText('Clean Claude Code task')).toBeNull();
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Delete' })).not.toBeDisabled());
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(spies.removeCodingTask).toHaveBeenCalledTimes(2));
    expect(spies.removeCodingTask).toHaveBeenCalledWith('conv-busy', '/tmp/general', busyWork, expect.any(Array));
    expect(spies.removeCodingTask).toHaveBeenCalledWith('conv-clean', '/tmp/general', NOTHING, expect.any(Array));
  });

  /* Each task's branch would hold a commit the other's branch also holds, so
     each check and each removal has to know the other goes too, or no prompt
     names a commit that the delete leaves on no branch. */
  it('tells main, for each of two Claude Code tasks, that the other goes in the same delete', async () => {
    const one = {
      id: 'code-one', title: 'First Claude Code task', messages: [], status: 'idle',
      projectName: 'general', projectPath: '/tmp/general', harness: 'claude-code',
    };
    const two = { ...one, id: 'code-two', title: 'Second Claude Code task' };
    const shared = { ...NOTHING, unheldCommits: [{ sha: 'abc1234', subject: 'Shared' }], unheldCommitCount: 1, unheldShas: ['abc1234'.padEnd(40, '0')] };
    spies.fetchSessions.mockImplementation(async () => [one, two].map((s) => ({ ...s })));
    spies.inspectCodingTask.mockImplementation(async (id) => ({ ok: true, work: { ...shared, branch: `claude/${id}` } }));
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    window.history.replaceState(null, '', '/tasks');
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Select' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select all' }));
    await user.click(within(screen.getByRole('toolbar', { name: 'Selection' })).getByRole('button', { name: 'Delete' }));

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Delete' })).not.toBeDisabled());
    expect(spies.inspectCodingTask).toHaveBeenCalledWith('code-one', '/tmp/general', ['code-two']);
    expect(spies.inspectCodingTask).toHaveBeenCalledWith('code-two', '/tmp/general', ['code-one']);
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(spies.removeCodingTask).toHaveBeenCalledTimes(2));
    expect(spies.removeCodingTask).toHaveBeenCalledWith('code-one', '/tmp/general', { ...shared, branch: 'claude/code-one' }, ['code-two']);
    expect(spies.removeCodingTask).toHaveBeenCalledWith('code-two', '/tmp/general', { ...shared, branch: 'claude/code-two' }, ['code-one']);
  });

  it('moves every selected task into a new project, creating it once', async () => {
    spies.createProject.mockReset().mockResolvedValue({ name: 'q4-review', path: '/tmp/q4-review' });
    spies.moveTaskToProject.mockReset().mockResolvedValue({});
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    window.history.replaceState(null, '', '/tasks');
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Select' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select all' }));
    await user.click(within(screen.getByRole('toolbar', { name: 'Selection' })).getByRole('button', { name: 'Move to project…' }));

    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByPlaceholderText(/Search projects/), 'Q4 review');
    await user.click(within(dialog).getByRole('button', { name: 'Move to Q4 review' }));

    await waitFor(() => expect(spies.moveTaskToProject).toHaveBeenCalledTimes(2));
    expect(spies.createProject).toHaveBeenCalledTimes(1);
    expect(spies.moveTaskToProject.mock.calls.map(([id, name]) => [id, name]).sort()).toEqual([
      ['conv-a', 'q4-review'], ['conv-b', 'q4-review'],
    ]);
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

  it('loads the initial conversation list once when native status and health first report ready', async () => {
    spies.native = true;
    let finishStatus;
    spies.serverInfo.mockImplementation(() => new Promise(resolve => { finishStatus = resolve; }));
    render(<App />);
    await screen.findByRole('button', { name: 'Daily report run' });
    await act(async () => finishStatus({ running: true }));
    expect(spies.fetchSessions).toHaveBeenCalledTimes(1);
  });

  it('reloads the initial conversation list when a confirmed offline server comes back', async () => {
    spies.native = true;
    spies.serverInfo.mockResolvedValueOnce({ running: false, starting: true }).mockResolvedValue({ running: true });
    fetchHealth.mockResolvedValueOnce({ status: 'offline' });
    render(<App />);
    await waitFor(() => expect(spies.fetchSessions).toHaveBeenCalledTimes(2), { timeout: 4000 });
    expect(await screen.findByRole('button', { name: 'Daily report run' })).toBeVisible();
  });

  it('warms the transcripts once per session, not once per refreshData', async () => {
    // The warm-up is the fix's actual win: without the gate a desktop cold
    // start fires 100 /items instead of 50. refreshData can re-enter before
    // the list returns (the server coming online), so the gate only holds if
    // warmedRef is set before that second entry.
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
