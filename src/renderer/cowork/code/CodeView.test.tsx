import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CodingEvent, CodingSession, EngineCapability } from './api';


const mocks = vi.hoisted(() => ({
  engines: vi.fn(),
  sessions: vi.fn(),
  session: vi.fn(),
  events: vi.fn(async () => ({ items: [], next_seq: 0 })),
  deleteSession: vi.fn(),
  steer: vi.fn(),
  turn: vi.fn(),
  runQueued: vi.fn(),
  recoveryOptions: vi.fn(),
  recover: vi.fn(),
  approve: vi.fn(),
  answerQuestion: vi.fn(),
  modeTurn: vi.fn(),
  steerQueued: vi.fn(),
  cancel: vi.fn(),
  runProjectAction: vi.fn(),
  commit: vi.fn(),
  setGitIdentity: vi.fn(),
  updateProject: vi.fn(),
  updateSession: vi.fn(),
  projectsLoad: vi.fn(async () => {}),
  projectsReplace: vi.fn(),
  projectsSetSelectedId: vi.fn(),
  unifiedProjects: vi.fn(() => false),
  projectsRemove: vi.fn(),
  useCodingSession: vi.fn(),
  composerRender: vi.fn(),
  trackBillingOpened: vi.fn(),
  openCodeExternalUrl: vi.fn<(url: string) => Promise<boolean>>(async () => true),
  create: vi.fn(),
}));

const credentialListeners = vi.hoisted(() => new Set<() => void>());
vi.mock('../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../platform/host')>(),
  onMindsHubCredentialChanged: (listener: () => void) => {
    credentialListeners.add(listener);
    return () => credentialListeners.delete(listener);
  },
}));

vi.mock('./api', () => ({
  codingApi: {
    engines: mocks.engines,
    projectActions: vi.fn(async () => ({ items: [], preview_url: null })),
    skillLibrary: vi.fn(async () => ({ sources: [], items: [] })),
    git: vi.fn(async () => ({ is_git: false, detached: false, dirty: false, status_lines: [], worktree_path: '', source_path: '' })),
    diff: vi.fn(async () => ({ files: [] })),
    sessions: mocks.sessions,
    session: mocks.session,
    events: mocks.events,
    deleteSession: mocks.deleteSession,
    steer: mocks.steer,
    turn: mocks.turn,
    runQueued: mocks.runQueued,
    recoveryOptions: mocks.recoveryOptions,
    recover: mocks.recover,
    approve: mocks.approve,
    answerQuestion: mocks.answerQuestion,
    modeTurn: mocks.modeTurn,
    steerQueued: mocks.steerQueued,
    cancel: mocks.cancel,
    runProjectAction: mocks.runProjectAction,
    commit: mocks.commit,
    setGitIdentity: mocks.setGitIdentity,
    updateProject: mocks.updateProject,
    create: mocks.create,
    updateSession: mocks.updateSession,
  },
  openCodingEventStream: vi.fn(() => () => {}),
  codingErrorCode: (reason: unknown) => (reason instanceof Error ? (reason as Error & { code?: string }).code : undefined),
}));
vi.mock('./useCodingSession', () => ({ useCodingSession: mocks.useCodingSession }));
vi.mock('./CodeCommandPalette', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./CodeCommandPalette')>();
  return {
    ...actual,
    // Called once per CodeComposer render, so it doubles as a composer render probe.
    useCodePaletteItems: (...args: Parameters<typeof actual.useCodePaletteItems>) => {
      mocks.composerRender();
      return actual.useCodePaletteItems(...args);
    },
  };
});
vi.mock('./fixtures', () => ({ codeFixtureReviewOpen: () => false }));
vi.mock('./TaskBar', () => ({
  TaskBar: ({ onDelete, onStatus, onRunProjectAction, onToggleReview, onOpenControls }: {
    onDelete: () => void;
    onStatus: () => void;
    onToggleReview: () => void;
    onOpenControls: () => void;
    onRunProjectAction: (action: { id: string; label: string; resource_id: string; resource_name: string; command: string; preview: boolean }) => void;
  }) => (
    <>
      <button type="button" onClick={onDelete}>Delete menu action</button>
      <button type="button" onClick={onStatus}>Status menu action</button>
      <button type="button" onClick={onToggleReview}>Review menu action</button>
      <button type="button" onClick={onOpenControls}>Task controls menu action</button>
      <button type="button" onClick={() => onRunProjectAction({
        id: 'preview', label: 'Start preview', resource_id: 'resource-1', resource_name: 'App', command: 'npm run dev', preview: true,
      })}>Run project action</button>
    </>
  ),
}));
vi.mock('./NewTaskPanel', () => ({
  NewTaskPanel: ({ error, onCreate, onConnectMindsHub }: {
    error: string;
    onCreate: (input: object) => Promise<void>;
    onConnectMindsHub?: () => Promise<void>;
  }) => (
    <div data-testid="new-task-panel" data-error={error}>
      New task panel
      <button type="button" onClick={() => void onCreate({ path: '/work/app', prompt: 'Fix it', attachments: [] })}>Create stub</button>
      {onConnectMindsHub && <button type="button" onClick={() => void onConnectMindsHub()}>Connect MindsHub stub</button>}
    </div>
  ),
}));
vi.mock('./useCodeProjects', () => ({
  useCodeProjects: () => ({
    unified: mocks.unifiedProjects(),
    projects: [{
      schema_version: 1, id: 'project-1', name: 'Web app', resources: [], folders: [], connections: [],
      environment: { variables: {}, port_names: [] }, default_engine_id: 'codex', default_model: 'gpt',
      permission_mode: 'supervised', created_at: '2026-09-03T09:00:00Z', updated_at: '2026-09-03T09:00:00Z',
    }],
    selected: null, selectedId: 'project-1', setSelectedId: mocks.projectsSetSelectedId,
    loading: false, error: '', load: mocks.projectsLoad, save: vi.fn(), replace: mocks.projectsReplace, remove: mocks.projectsRemove,
  }),
}));
vi.mock('./CodeConnectorsView', () => ({
  CodeConnectorsView: ({ returnProjectName, backLabel, onBack, onConnected }: {
    returnProjectName?: string; backLabel?: string; onBack?: () => void;
    onConnected?: (provider: 'github' | 'linear', connection: { engine: string; name: string; display_name: string; status: string }) => Promise<void> | void;
  }) => (
    <div>
      <span>Connectors view for {returnProjectName || 'nobody'}</span>
      {onBack && <button type="button" onClick={onBack}>{backLabel}</button>}
      <button type="button" onClick={() => void onConnected?.('github', { engine: 'github', name: 'octo', display_name: 'Octo Cat', status: 'ready' })}>Connect GitHub stub</button>
    </div>
  ),
}));
vi.mock('./CodeProjectsView', () => ({
  CodeProjectsView: ({ onEdit, onOpen }: { onEdit: (id: string) => void; onOpen: (id: string) => void }) => <><button type="button" onClick={() => onEdit('project-1')}>Edit project stub</button><button type="button" onClick={() => onOpen('project-1')}>View project tasks stub</button></>,
}));
vi.mock('./ProjectSettingsModal', () => ({
  ProjectSettingsModal: ({ open, suspended, onOpenConnectors, onOpenProjectKinds }: {
    open: boolean; suspended?: boolean; onOpenConnectors?: () => void; onOpenProjectKinds?: (id: string) => void;
  }) => (
    open || suspended ? <div>{open ? 'Project settings modal' : 'Project settings modal (suspended)'}
      <button type="button" onClick={onOpenConnectors}>Open Connectors from settings</button>
      {onOpenProjectKinds && <button type="button" onClick={() => onOpenProjectKinds('project-1')}>Edit project kinds</button>}
    </div> : null
  ),
}));
vi.mock('./EventTimeline', () => ({ EventTimeline: () => <div>Timeline</div> }));
vi.mock('../lib/analytics', async importOriginal => ({
  ...await importOriginal<typeof import('../lib/analytics')>(),
  trackBillingOpened: mocks.trackBillingOpened,
}));
vi.mock('./shellLinks', async importOriginal => ({
  ...await importOriginal<typeof import('./shellLinks')>(),
  openCodeExternalUrl: mocks.openCodeExternalUrl,
}));
vi.mock('./FilesPanel', () => ({
  FilesPanel: ({ onReference }: { onReference: (item: { name: string; path: string; kind: 'mention' }) => void }) => (
    <button type="button" onClick={() => onReference({ name: 'notes.md', path: '/work/first-task/notes.md', kind: 'mention' })}>Reference file</button>
  ),
}));
vi.mock('./ApprovalCard', () => ({
  ApprovalCard: ({ busy, onDecision }: { busy: boolean; onDecision: (decision: 'approve_once') => void }) => (
    <button type="button" disabled={busy} onClick={() => onDecision('approve_once')}>Approval</button>
  ),
}));
vi.mock('./ReviewPanel', () => ({
  ReviewPanel: ({ open, error, onCommit, gitIdentitySetup }: {
    open: boolean;
    error: string;
    onCommit: (message: string) => Promise<void>;
    gitIdentitySetup?: { name: string; email: string; onSubmit: (name: string, email: string) => Promise<void> } | null;
  }) => (open ? (
    <div>
      {error && <div role="alert">{error}</div>}
      <button type="button" onClick={() => void onCommit('Prepare change').catch(() => {})}>Commit stub</button>
      {gitIdentitySetup && (
        <button type="button" onClick={() => void gitIdentitySetup.onSubmit(gitIdentitySetup.name, gitIdentitySetup.email)}>
          Identity stub {gitIdentitySetup.name} {gitIdentitySetup.email}
        </button>
      )}
    </div>
  ) : null),
}));
vi.mock('./TaskTerminal', () => ({
  TaskTerminal: ({ focusTerminalId }: { focusTerminalId?: string | null }) => <div>Terminal {focusTerminalId || 'loading'}</div>,
}));
vi.mock('../components/ui/Alert', () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('../components/ui/Spinner', () => ({ default: () => <span>Loading</span> }));
vi.mock('../components/ConfirmModal', () => ({
  ConfirmModal: ({ open, onConfirm }: { open: boolean; onConfirm: () => void }) => (
    open ? <button type="button" onClick={onConfirm}>Confirm delete</button> : null
  ),
}));

import { installShowSignInTab } from '../terminal/showSignInTabForTests';
import { useWaitForSignInTab } from '../terminal/signInTab';
import CodeView from './CodeView';
import { MINDS_ADD_FUNDS_URL, MINDS_BILLING_URL, consoleUrlFor } from '../../lib/mindsUrls';

// Console links name the session's organization and account (ENG-4333).
const forOrg = (url: string) => consoleUrlFor(url, { organizationId: 'org-1', subject: 'u1' });
import { HubUsageContext } from '../lib/hubUsageContext';

const { useCodingSession: actualUseCodingSession } = await vi.importActual<typeof import('./useCodingSession')>('./useCodingSession');


function session(id: string): CodingSession {
  return {
    schema_version: 1,
    id,
    title: `Task ${id}`,
    engine_id: 'codex',
    engine_adapter_version: '1',
    model: 'fable',
    permission_mode: 'supervised',
    status: 'completed',
    source_path: `/work/${id}`,
    workspace_path: `/work/${id}-task`,
    workspace_kind: 'git_worktree',
    source_dirty: false,
    event_count: 0,
    created_at: '2026-08-21T09:00:00Z',
    updated_at: '2026-08-21T09:05:00Z',
    task_capabilities: {
      files: true, review: true, terminal: true, project_actions: true, slash_commands: true,
      task_controls: true, extensions: true, platform_settings: true, fork: true, open_workspace: true,
    },
  };
}


function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}


function renderCode(
  overrides: Partial<React.ComponentProps<typeof CodeView>> = {},
  { isBillingOwner, usage }: { isBillingOwner?: boolean; usage?: Record<string, unknown> } = {},
) {
  const props: React.ComponentProps<typeof CodeView> = {
    sessions: [],
    selectedId: null,
    newTask: false,
    defaultEngineId: 'codex',
    defaultModel: 'fable',
    models: [{ id: 'fable', name: 'Claude Fable 5' }],
    modelMeta: {},
    onSessionsChange: vi.fn(),
    onSelectionChange: vi.fn(),
    ...overrides,
  };
  const view = <CodeView {...props} />;
  return {
    ...render(isBillingOwner === undefined && !usage ? view : (
      <HubUsageContext.Provider value={{ usage: usage ?? { isBillingOwner }, providerType: 'minds-cloud', refresh: () => {} }}>{view}</HubUsageContext.Provider>
    )),
    props,
  };
}

function interruptedTask(overrides: Partial<CodingSession> = {}): CodingSession {
  return {
    ...session('interrupted'), status: 'interrupted', run_status: 'interrupted',
    run_id: 'run-1', computer_id: 'local', computer_is_local: true, workspace_path: '',
    ...overrides,
  };
}

function recoveryOption(name: string, local = false) {
  return {
    computer: { id: name, name, is_local: local, capabilities: { platform: local ? 'darwin' : 'linux' } },
    mode: local ? 'restore' : 'recreate', recommended: local,
  };
}

function renderInterruptedTask(task: CodingSession) {
  mocks.useCodingSession.mockReturnValue({
    session: null, events: [], latestEvents: {}, git: null, diff: [], loading: false, error: '',
    refresh: vi.fn(async () => {}), refreshReview: vi.fn(async () => {}),
  });
  return renderCode({ sessions: [task], selectedId: task.id });
}


describe('CodeView session-list reconciliation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.recoveryOptions.mockReset();
    mocks.recover.mockReset();
    credentialListeners.clear();
    mocks.engines.mockResolvedValue([]);
    mocks.sessions.mockResolvedValue({ items: [] });
    mocks.deleteSession.mockResolvedValue(undefined);
    mocks.steer.mockResolvedValue(session('active'));
    mocks.turn.mockResolvedValue(session('idle'));
    mocks.runQueued.mockResolvedValue(session('queued'));
    mocks.approve.mockResolvedValue(session('approved'));
    mocks.runProjectAction.mockResolvedValue({
      terminal_id: 'terminal-preview',
      label: 'Start preview',
      preview_url: 'http://127.0.0.1:41004',
    });
    mocks.useCodingSession.mockImplementation((id: string | null) => ({
      session: id ? session(id) : null,
      events: [],
      latestEvents: {},
      git: null,
      diff: [],
      loading: false,
      error: '',
      refresh: vi.fn(async () => {}),
      refreshReview: vi.fn(async () => {}),
    }));
  });

  it.each([false, true])('checks fresh-copy destinations after local preparation stops (worker available: %s)', async (workerAvailable) => {
    const task = interruptedTask();
    // Rendering with an older server must also discard its option to restore the missing local copy.
    const options = [recoveryOption('Original computer', true)];
    if (workerAvailable) options.push(recoveryOption('Linux worker'));
    mocks.recoveryOptions.mockResolvedValue({ run_id: 'run-1', options });
    mocks.recover.mockResolvedValue({ ...task, computer_is_local: false, computer_id: 'Linux worker' });
    renderInterruptedTask(task);

    const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });
    expect(input).toBeDisabled();
    expect(mocks.recoveryOptions).toHaveBeenCalledWith(task.id);
    if (workerAvailable) {
      fireEvent.click(await screen.findByRole('button', { name: 'Reopen task' }));
      const dialog = await screen.findByRole('dialog', { name: 'Reopen task' });
      expect(within(dialog).getByRole('radio', { name: /Linux worker/ })).toBeChecked();
      expect(within(dialog).queryByText('Original computer')).toBeNull();
      expect(mocks.recover).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Start fresh copy' }));
      await waitFor(() => expect(mocks.recover).toHaveBeenCalledWith(task.id, 'Linux worker', true));
    } else {
      await waitFor(() => expect(input).toHaveAttribute('placeholder', 'Start a new task to continue'));
      expect(screen.getByText('Task did not start.')).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Reopen task' })).toBeNull();
    }
  });

  it.each([false, true])('keeps interrupted Plan tasks local with an older server (workspace prepared: %s)', async prepared => {
    const task = interruptedTask({ task_mode: 'plan', workspace_path: prepared ? '/work/saved' : '' });
    mocks.recoveryOptions.mockResolvedValue({
      run_id: task.run_id, options: [recoveryOption('worker'), recoveryOption('local', true)],
    });
    renderInterruptedTask(task);

    if (prepared) {
      fireEvent.click(screen.getByRole('button', { name: 'Reopen task' }));
      await waitFor(() => expect(mocks.recover).toHaveBeenCalledWith(task.id, 'local', false));
    } else {
      expect(screen.getByRole('textbox', { name: 'Follow-up instruction' })).toBeDisabled();
      expect(screen.queryByRole('button', { name: 'Reopen task' })).toBeNull();
      expect(mocks.recoveryOptions).not.toHaveBeenCalled();
    }
    expect(screen.queryByRole('dialog', { name: 'Reopen task' })).toBeNull();
  });

  it.each([false, true])('refreshes workers on reopen and after rejection (selected worker still available: %s)', async stillAvailable => {
    const task = interruptedTask();
    const workers = (...names: string[]) => ({ run_id: task.run_id, options: names.map(name => recoveryOption(name)) });
    mocks.recoveryOptions
      .mockResolvedValueOnce(workers('old worker'))
      .mockResolvedValueOnce(workers('worker A', 'worker B'))
      .mockResolvedValueOnce(stillAvailable ? workers('worker C', 'worker B') : workers('worker C'));
    mocks.recover.mockRejectedValueOnce(new Error('Worker unavailable')).mockResolvedValue(task);
    renderInterruptedTask(task);

    fireEvent.click(await screen.findByRole('button', { name: 'Reopen task' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Reopen task' }));
    expect(dialog.queryByText('old worker')).toBeNull();
    fireEvent.click(dialog.getByRole('radio', { name: /worker B/ }));
    fireEvent.click(dialog.getByRole('button', { name: 'Start fresh copy' }));
    await dialog.findByRole('radio', { name: /worker C/ });
    expect(dialog.getByText('Worker unavailable')).toBeVisible();
    const selected = stillAvailable ? 'worker B' : 'worker C';
    expect(dialog.getByRole('radio', { name: new RegExp(selected) })).toBeChecked();
    expect(mocks.recover).toHaveBeenCalledTimes(1);
    fireEvent.click(dialog.getByRole('button', { name: 'Start fresh copy' }));
    await waitFor(() => expect(mocks.recover).toHaveBeenLastCalledWith(task.id, selected, true));
  });

  it('ignores a late restore option after the user selects another task', async () => {
    const task = interruptedTask({ workspace_path: '/work/saved' });
    const pending = deferred<{ run_id: string; options: ReturnType<typeof recoveryOption>[] }>();
    mocks.recoveryOptions.mockReturnValueOnce(pending.promise);
    const { props, rerender } = renderInterruptedTask(task);
    fireEvent.click(screen.getByRole('button', { name: 'Reopen task' }));
    const next = session('other');
    rerender(<CodeView {...props} sessions={[task, next]} selectedId={next.id} />);
    await act(async () => pending.resolve({ run_id: 'run-1', options: [recoveryOption('local', true)] }));
    expect(mocks.recover).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Reopen task' })).toBeNull();
  });

  it('bills an Add credits click in the composer lip to the Code workspace', () => {
    const failed: CodingSession = { ...session('task-1'), status: 'failed', run_status: 'failed', last_error: 'The turn failed.' };
    const allowance: CodingEvent = {
      schema_version: 1,
      seq: 1,
      timestamp: '2026-08-21T09:05:00Z',
      type: 'error',
      title: '',
      text: 'The turn failed.',
      phase: 'failed',
      data: { code: 'included_allowance_exhausted', detail: 'upstream 429' },
    };
    mocks.useCodingSession.mockReturnValue({
      session: failed,
      events: [allowance],
      latestEvents: { error: { latest: allowance } },
      git: null,
      diff: [],
      loading: false,
      error: '',
      refresh: vi.fn(async () => {}),
      refreshReview: vi.fn(async () => {}),
    });
    renderCode({ sessions: [failed], selectedId: failed.id });

    fireEvent.click(screen.getByRole('button', { name: 'Add credits' }));

    expect(mocks.trackBillingOpened).toHaveBeenCalledWith('included_allowance_exhausted', 'code');
    expect(mocks.openCodeExternalUrl).toHaveBeenCalledWith(MINDS_BILLING_URL);
  });

  it('warns in the composer lip before a Code task stops, by the chat rule, and opens Settings from View usage', () => {
    // Air runs on the free allowance, so a low allowance is this task's news.
    const idle: CodingSession = { ...session('task-1'), model: 'mindshub_air', status: 'completed', run_status: 'completed', last_error: null };
    mocks.useCodingSession.mockReturnValue({
      session: idle,
      events: [],
      latestEvents: {},
      git: null,
      diff: [],
      loading: false,
      error: '',
      refresh: vi.fn(async () => {}),
      refreshReview: vi.fn(async () => {}),
    });
    // Free, 8% of the allowance left, no balance to carry on past it.
    const usage = {
      reachable: true,
      isBillingOwner: true,
      freeTokens: { limit: 100, remaining: 8, resetsAt: new Date(Date.now() + 3600 * 1000).toISOString() },
      balance: { usd: 0, canConsume: false, alert: 'depleted' },
      autoTopUp: { enabled: false, status: 'ok' },
    };
    const onOpenUsage = vi.fn();
    render(
      // Chat on an own key: Code tasks still run on MindsHub, so the warning still shows.
      <HubUsageContext.Provider value={{ usage, providerType: 'openai', refresh: () => {} }}>
        <CodeView
          sessions={[idle]}
          selectedId={idle.id}
          newTask={false}
          defaultEngineId="codex"
          defaultModel="mindshub_air"
          models={[{ id: 'mindshub_air', name: 'MindsHub Air' }]}
          modelMeta={{}}
          onSessionsChange={vi.fn()}
          onSelectionChange={vi.fn()}
          onOpenUsage={onOpenUsage}
        />
      </HubUsageContext.Provider>,
    );
    expect(screen.getByText(/of your free allowance left/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View usage' }));
    expect(onOpenUsage).toHaveBeenCalledTimes(1);
  });

  it("keeps the task's own controls ahead of an account usage warning", () => {
    // A task held to reading on a folder without a commit, on an account that is nearly out.
    const held: CodingSession = { ...session('task-1'), model: 'mindshub_air', status: 'completed', run_status: 'completed', last_error: null, writes_allowed: false };
    mocks.useCodingSession.mockReturnValue({
      session: held,
      events: [],
      latestEvents: {},
      git: null,
      diff: [],
      loading: false,
      error: '',
      refresh: vi.fn(async () => {}),
      refreshReview: vi.fn(async () => {}),
    });
    const usage = {
      reachable: true,
      isBillingOwner: true,
      freeTokens: { limit: 100, remaining: 8, resetsAt: new Date(Date.now() + 3600 * 1000).toISOString() },
      balance: { usd: 0, canConsume: false, alert: 'depleted' },
      autoTopUp: { enabled: false, status: 'ok' },
    };
    render(
      <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud', refresh: () => {} }}>
        <CodeView
          sessions={[held]}
          selectedId={held.id}
          newTask={false}
          defaultEngineId="codex"
          defaultModel="mindshub_air"
          models={[{ id: 'mindshub_air', name: 'MindsHub Air' }]}
          modelMeta={{}}
          onSessionsChange={vi.fn()}
          onSelectionChange={vi.fn()}
        />
      </HubUsageContext.Provider>,
    );
    expect(screen.getByRole('button', { name: 'Allow edits' })).toBeInTheDocument();
    expect(screen.queryByText(/of your free allowance left/)).toBeNull();
  });

  it('says a billing stop once: the failure, not the usage warning beside it', () => {
    const failed: CodingSession = { ...session('task-1'), model: 'mindshub_air', status: 'failed', run_status: 'failed', last_error: 'The turn failed.' };
    const allowance: CodingEvent = {
      schema_version: 1,
      seq: 1,
      timestamp: '2026-08-21T09:05:00Z',
      type: 'error',
      title: '',
      text: 'The turn failed.',
      phase: 'failed',
      data: { code: 'included_allowance_exhausted', detail: 'upstream 429' },
    };
    mocks.useCodingSession.mockReturnValue({
      session: failed,
      events: [allowance],
      latestEvents: { error: { latest: allowance } },
      git: null,
      diff: [],
      loading: false,
      error: '',
      refresh: vi.fn(async () => {}),
      refreshReview: vi.fn(async () => {}),
    });
    const usage = {
      reachable: true,
      isBillingOwner: true,
      freeTokens: { limit: 100, remaining: 0, resetsAt: new Date(Date.now() + 3600 * 1000).toISOString() },
      balance: { usd: 0, canConsume: false, alert: 'depleted' },
      autoTopUp: { enabled: false, status: 'ok' },
    };
    render(
      <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud', refresh: () => {} }}>
        <CodeView
          sessions={[failed]}
          selectedId={failed.id}
          newTask={false}
          defaultEngineId="codex"
          defaultModel="mindshub_air"
          models={[{ id: 'mindshub_air', name: 'MindsHub Air' }]}
          modelMeta={{}}
          onSessionsChange={vi.fn()}
          onSelectionChange={vi.fn()}
        />
      </HubUsageContext.Provider>,
    );
    expect(screen.getAllByRole('button', { name: 'Add credits' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Show 1 more/ })).toBeNull();
  });

  it("opens the session organization's Budgets tab from View budgets in the composer lip", () => {
    const failed: CodingSession = { ...session('task-1'), status: 'failed', run_status: 'failed', last_error: 'The turn failed.' };
    const budget: CodingEvent = {
      schema_version: 1,
      seq: 1,
      timestamp: '2026-08-21T09:05:00Z',
      type: 'error',
      title: '',
      text: 'The turn failed.',
      phase: 'failed',
      data: { code: 'budget_exceeded', detail: 'upstream 402' },
    };
    mocks.useCodingSession.mockReturnValue({
      session: failed,
      events: [budget],
      latestEvents: { error: { latest: budget } },
      git: null,
      diff: [],
      loading: false,
      error: '',
      refresh: vi.fn(async () => {}),
      refreshReview: vi.fn(async () => {}),
    });
    renderCode({
      sessions: [failed],
      selectedId: failed.id,
      account: { name: 'Ian', email: 'ian@example.com', orgId: 'org-123', sub: 'user-9' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'View budgets' }));

    expect(mocks.trackBillingOpened).toHaveBeenCalledWith('budget_exceeded', 'code');
    const opened = new URL(mocks.openCodeExternalUrl.mock.calls[0][0]);
    expect(opened.searchParams.get('tab')).toBe('budgets');
    expect(opened.searchParams.get('organization')).toBe('org-123');
    expect(opened.searchParams.get('subject')).toBe('user-9');
    // The lip shows it for a spent budget, so the visit counts as a denial's.
    expect(opened.searchParams.get('from')).toBe('budget_denial');
  });

  it.each([
    [true, MINDS_ADD_FUNDS_URL],
    [false, MINDS_BILLING_URL],
  ])('sends Add credits in the composer lip to the console (billing owner: %s)', (isBillingOwner, url) => {
    const failed: CodingSession = { ...session('task-1'), status: 'failed', run_status: 'failed', last_error: 'The turn failed.' };
    const allowance: CodingEvent = {
      schema_version: 1,
      seq: 1,
      timestamp: '2026-08-21T09:05:00Z',
      type: 'error',
      title: '',
      text: 'The turn failed.',
      phase: 'failed',
      data: { code: 'included_allowance_exhausted', detail: 'upstream 429' },
    };
    mocks.useCodingSession.mockReturnValue({
      session: failed,
      events: [allowance],
      latestEvents: { error: { latest: allowance } },
      git: null,
      diff: [],
      loading: false,
      error: '',
      refresh: vi.fn(async () => {}),
      refreshReview: vi.fn(async () => {}),
    });
    renderCode({ sessions: [failed], selectedId: failed.id, account: { name: 'Ian', email: 'ian@example.com', orgId: 'org-1', sub: 'u1' } }, { isBillingOwner });

    fireEvent.click(screen.getByRole('button', { name: 'Add credits' }));

    expect(mocks.openCodeExternalUrl).toHaveBeenCalledWith(forOrg(url));
  });

  it('asks a member who cannot add funds to get an admin to, with no Add credits in the composer lip', () => {
    const failed: CodingSession = { ...session('task-1'), status: 'failed', run_status: 'failed', last_error: 'The turn failed.' };
    const allowance: CodingEvent = {
      schema_version: 1,
      seq: 1,
      timestamp: '2026-08-21T09:05:00Z',
      type: 'error',
      title: '',
      text: 'The turn failed.',
      phase: 'failed',
      data: { code: 'included_allowance_exhausted', detail: 'upstream 429' },
    };
    mocks.useCodingSession.mockReturnValue({
      session: failed,
      events: [allowance],
      latestEvents: { error: { latest: allowance } },
      git: null,
      diff: [],
      loading: false,
      error: '',
      refresh: vi.fn(async () => {}),
      refreshReview: vi.fn(async () => {}),
    });
    renderCode(
      { sessions: [failed], selectedId: failed.id, account: { name: 'Ian', email: 'ian@example.com', orgId: 'org-1', sub: 'u1' } },
      { usage: { reachable: true, isBillingOwner: false, walletCanConsume: false } },
    );

    expect(screen.getByText(/Ask an admin of your organization to add funds, or wait for the allowance to reset/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add credits' })).toBeNull();
  });

  it('opens project history instead of starting a task when a project is selected', async () => {
    const onOpenTasks = vi.fn();
    const { props } = renderCode({ projectsOpen: true, onOpenTasks });
    fireEvent.click(screen.getByRole('button', { name: 'View project tasks stub' }));
    expect(onOpenTasks).toHaveBeenCalledWith('project-1');
    await act(async () => {});
    expect(props.onSelectionChange).not.toHaveBeenCalled();
  });

  it('keeps the task browser open during polling and opens a task without creating one', async () => {
    const existing = session('existing');
    mocks.sessions.mockResolvedValue({ items: [existing] });
    const { props } = renderCode({ sessions: [existing], selectedId: 'existing', tasksOpen: true });
    await waitFor(() => expect(mocks.sessions).toHaveBeenCalledWith(true));
    expect(mocks.useCodingSession).toHaveBeenLastCalledWith(null, true);
    expect(screen.queryByText('Delete menu action')).not.toBeInTheDocument();
    expect(screen.queryByText('Timeline')).not.toBeInTheDocument();
    expect(props.onSelectionChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Task existing' }));
    expect(props.onSelectionChange).toHaveBeenCalledWith('existing', false);
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(mocks.turn).not.toHaveBeenCalled();
  });

  it('clears the refused-task error once the user connects MindsHub', async () => {
    mocks.create.mockRejectedValueOnce(new Error('MindsHub is not connected. Sign in or configure a MindsHub API key first.'));
    const onConnectMindsHub = vi.fn(async () => {});
    renderCode({ newTask: true, onConnectMindsHub });
    fireEvent.click(await screen.findByRole('button', { name: 'Create stub' }));
    const panel = screen.getByTestId('new-task-panel');
    await waitFor(() => expect(panel).toHaveAttribute('data-error', expect.stringMatching(/^MindsHub is not connected/)));

    fireEvent.click(screen.getByRole('button', { name: 'Connect MindsHub stub' }));

    await waitFor(() => expect(panel).toHaveAttribute('data-error', ''));
    expect(onConnectMindsHub).toHaveBeenCalledTimes(1);
  });

  it('creates a draft with the browsed project selected', async () => {
    const { props } = renderCode({ tasksOpen: true, tasksProjectId: 'project-1' });
    const newTaskButton = await screen.findByRole('button', { name: 'New task' });
    await waitFor(() => expect(newTaskButton).not.toBeDisabled());
    fireEvent.click(newTaskButton);
    expect(mocks.projectsSetSelectedId).toHaveBeenCalledWith('project-1');
    expect(props.onSelectionChange).toHaveBeenCalledWith(null, true);
  });

  it('deletes a project from its page and returns to Projects', async () => {
    const user = userEvent.setup();
    const onOpenProjects = vi.fn();
    renderCode({ tasksOpen: true, tasksProjectId: 'project-1', onOpenProjects });
    await user.click(await screen.findByRole('button', { name: 'Web app actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete project' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    await waitFor(() => expect(onOpenProjects).toHaveBeenCalledOnce());
    expect(mocks.projectsRemove).toHaveBeenCalledWith('project-1');
  });

  it.each([
    { tasksOpen: false, tasksProjectId: 'project-1' },
    { tasksOpen: true, tasksProjectId: null },
  ])('closes project settings when task-list navigation changes to %j', async (destination) => {
    const { props, rerender } = renderCode({ tasksOpen: true, tasksProjectId: 'project-1' });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Web app actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Project settings' }));
    expect(screen.getByText('Project settings modal')).toBeInTheDocument();
    rerender(<CodeView {...props} {...destination} />);
    expect(screen.queryByText('Project settings modal')).not.toBeInTheDocument();
  });

  it('does not send a Build turn while a Plan draft waits for refreshed capabilities', async () => {
    const engines: EngineCapability[] = [{ id: 'codex', label: 'Codex', available: true, adapter_version: '1', features: { planning: 'supported' } }];
    mocks.engines.mockResolvedValue(engines);
    const idle = session('plan-refresh');
    mocks.modeTurn.mockResolvedValue(idle);
    renderCode({ sessions: [idle], selectedId: idle.id });
    await waitFor(() => expect(mocks.engines).toHaveBeenCalled());
    const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });
    fireEvent.change(input, { target: { value: '/plan' } });
    fireEvent.click(await screen.findByRole('option', { name: /Plan mode/ }));
    fireEvent.change(input, { target: { value: 'Only plan this change' } });
    const refresh = deferred<EngineCapability[]>();
    mocks.engines.mockReturnValueOnce(refresh.promise);
    act(() => credentialListeners.forEach(listener => listener()));
    expect(screen.getByRole('button', { name: 'Turn plan mode off' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send follow-up' })).toBeDisabled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(mocks.turn).not.toHaveBeenCalled();
    expect(mocks.modeTurn).not.toHaveBeenCalled();
    await act(async () => { refresh.resolve(engines); });
    fireEvent.click(screen.getByRole('button', { name: 'Send follow-up' }));
    await waitFor(() => expect(mocks.modeTurn).toHaveBeenCalledWith(idle.id, 'Only plan this change', 'plan', idle.event_count, []));
    expect(mocks.turn).not.toHaveBeenCalled();
  });

  it('does not let a late initial list response cancel a new-task surface', async () => {
    const pending = deferred<{ items: CodingSession[] }>();
    mocks.sessions.mockReturnValueOnce(pending.promise);
    const { props } = renderCode({ newTask: true });

    pending.resolve({ items: [session('existing')] });
    await waitFor(() => expect(props.onSessionsChange).toHaveBeenCalled());

    expect(props.onSelectionChange).not.toHaveBeenCalled();
    expect(screen.getByText('New task panel')).toBeInTheDocument();
  });

  it('replaces a stale selected id with the first available coding task', async () => {
    mocks.sessions.mockResolvedValue({ items: [session('available')] });
    const { props } = renderCode({ selectedId: 'missing' });

    await waitFor(() => expect(props.onSelectionChange).toHaveBeenCalledWith('available', false));
  });

  it('keeps a cached task interactive while detailed history restores', () => {
    const cached = session('cached');
    mocks.useCodingSession.mockReturnValue({
      session: null,
      events: [],
      latestEvents: {},
      git: null,
      diff: [],
      loading: true,
      error: '',
      refresh: vi.fn(async () => {}),
      refreshReview: vi.fn(async () => {}),
    });

    renderCode({ sessions: [cached], selectedId: cached.id });

    expect(screen.getByText('Timeline')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Follow-up instruction' })).toBeInTheDocument();
    expect(screen.queryByText('Restoring task…')).toBeNull();
  });

  it('does not carry a file referenced in one task into the next task’s composer', async () => {
    const first = session('first');
    const second = session('second');
    mocks.sessions.mockResolvedValue({ items: [first, second] });
    const view = renderCode({ sessions: [first, second], selectedId: first.id });
    await waitFor(() => expect(mocks.sessions).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: 'Reference file' }));
    expect(screen.getByLabelText('Attached context')).toHaveTextContent('notes.md');

    view.rerender(<CodeView {...view.props} selectedId={second.id} />);

    expect(screen.queryByLabelText('Attached context')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reference file' }));
    expect(screen.getByLabelText('Attached context')).toHaveTextContent('notes.md');
  });

  it('dismisses an approval immediately while the server confirms it', () => {
    const pending = deferred<CodingSession>();
    const awaiting = {
      ...session('awaiting'),
      status: 'awaiting_approval' as const,
      pending_approval: {
        id: 'approval-1', kind: 'command', title: 'Run command', detail: 'npm test',
        risk: 'May run a command', scope: 'This task only', allow_session: false, session_rule: null, session_warning: null,
      },
    };
    mocks.approve.mockReturnValueOnce(pending.promise);
    mocks.useCodingSession.mockReturnValue({
      session: awaiting,
      events: [],
      latestEvents: {},
      git: null,
      diff: [],
      loading: false,
      error: '',
      refresh: vi.fn(async () => {}),
      refreshReview: vi.fn(async () => {}),
    });

    renderCode({ sessions: [awaiting], selectedId: awaiting.id });
    fireEvent.click(screen.getByRole('button', { name: 'Approval' }));

    expect(screen.queryByRole('button', { name: 'Approval' })).toBeNull();
    expect(mocks.approve).toHaveBeenCalledWith(awaiting.id, 'approval-1', 'approve_once');
  });

  it('restores the approval card and shows the failure when the decision is rejected', async () => {
    const pending = deferred<CodingSession>();
    const awaiting = {
      ...session('awaiting'),
      status: 'awaiting_approval' as const,
      pending_approval: {
        id: 'approval-1', kind: 'command', title: 'Run command', detail: 'npm test',
        risk: 'May run a command', scope: 'This task only', allow_session: false, session_rule: null, session_warning: null,
      },
    };
    mocks.approve.mockReturnValueOnce(pending.promise);
    mocks.useCodingSession.mockReturnValue({
      session: awaiting, events: [], latestEvents: {}, git: null, diff: [], loading: false, error: '',
      refresh: vi.fn(async () => {}), refreshReview: vi.fn(async () => {}),
    });

    renderCode({ sessions: [awaiting], selectedId: awaiting.id });
    fireEvent.click(screen.getByRole('button', { name: 'Approval' }));
    expect(screen.queryByRole('button', { name: 'Approval' })).toBeNull();

    pending.reject(new Error('The approval could not be delivered to the task computer.'));

    expect(await screen.findByText('The approval could not be delivered to the task computer.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approval' })).toBeEnabled();
  });

  it('only sends the cancelled queue head after the user clicks Send', async () => {
    const stopped = {
      ...session('stopped'),
      status: 'cancelled' as const,
      queued_instructions: [{ id: 'queued-1', prompt: 'Run tests', created_at: '2026-08-21T09:01:00Z' }],
    };
    mocks.useCodingSession.mockReturnValue({
      session: stopped, events: [], latestEvents: {}, git: null, diff: [], loading: false, error: '',
      refresh: vi.fn(async () => {}), refreshReview: vi.fn(async () => {}),
    });
    renderCode({ sessions: [stopped], selectedId: stopped.id });
    expect(mocks.runQueued).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Send the first queued instruction' }));
    await waitFor(() => expect(mocks.runQueued).toHaveBeenCalledWith(stopped.id, 'queued-1', { userRequested: true }));
  });

  it('re-enables the composer and shows the failure when a steer is rejected', async () => {
    const pending = deferred<CodingSession>();
    const active = {
      ...session('active'),
      status: 'running' as const,
      queued_instructions: [{ id: 'queued-1', prompt: 'Run Windows tests', created_at: '2026-08-21T09:01:00Z' }],
    };
    mocks.steerQueued.mockReturnValueOnce(pending.promise);
    mocks.useCodingSession.mockReturnValue({
      session: active, events: [], latestEvents: {}, git: null, diff: [], loading: false, error: '',
      refresh: vi.fn(async () => {}), refreshReview: vi.fn(async () => {}),
    });

    renderCode({ sessions: [active], selectedId: active.id });
    fireEvent.click(screen.getByRole('button', { name: 'Steer with queued instruction 1' }));
    expect(screen.getByRole('button', { name: 'Steer with queued instruction 1' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add to prompt' })).toBeDisabled();

    pending.reject(new Error('The agent is between turns; queue this instruction instead.'));

    expect(await screen.findByText('The agent is between turns; queue this instruction instead.')).toBeInTheDocument();
    expect(mocks.steerQueued).toHaveBeenCalledWith(active.id, 'queued-1');
    // The error takes the lip's one place; the queue waits one step behind it.
    expect(screen.queryByRole('button', { name: 'Steer with queued instruction 1' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 more notice' }));
    expect(screen.getByRole('button', { name: 'Steer with queued instruction 1' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Add to prompt' })).toBeEnabled();
  });

  it.each(['approval', 'question'] as const)('keeps the pending %s actionable without offering a new queued steer', async kind => {
    const awaiting: CodingSession = {
      ...session('waiting'), status: 'awaiting_approval',
      queued_instructions: [{ id: 'queued-1', prompt: 'Also add a README', created_at: '2026-09-21T09:00:00Z' }],
      ...(kind === 'approval' ? { pending_approval: {
        id: 'approval-1', kind: 'command', title: 'Run command', detail: 'npm test', risk: '', scope: '', allow_session: false, session_rule: null, session_warning: null,
      } } : { pending_question: { id: 'q1', questions: [{ id: 'layout', header: 'Layout', question: 'Which layout?', isOther: true, isSecret: false }] } }),
    };
    mocks.answerQuestion.mockResolvedValue(awaiting);
    mocks.useCodingSession.mockReturnValue({
      session: awaiting, events: [], latestEvents: {}, git: null, diff: [], loading: false, error: '',
      refresh: vi.fn(async () => {}), refreshReview: vi.fn(async () => {}),
    });
    renderCode({ sessions: [awaiting], selectedId: awaiting.id });
    expect(screen.queryByRole('button', { name: 'Steer with queued instruction 1' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove queued instruction 1' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Stop coding agent' })).toBeEnabled();
    if (kind === 'approval') {
      fireEvent.click(screen.getByRole('button', { name: 'Approval' }));
      await waitFor(() => expect(mocks.approve).toHaveBeenCalledWith(awaiting.id, 'approval-1', 'approve_once'));
    } else {
      fireEvent.change(screen.getByRole('textbox', { name: 'Your answer' }), { target: { value: 'Compact' } });
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      await waitFor(() => expect(mocks.answerQuestion).toHaveBeenCalledWith(awaiting.id, 'q1', { layout: ['Compact'] }));
    }
    expect(mocks.steerQueued).not.toHaveBeenCalled();
  });

  it('keeps a newly arriving approval actionable while a steer is still in flight', () => {
    const pending = deferred<CodingSession>();
    const awaiting = {
      ...session('awaiting'),
      status: 'awaiting_approval' as const,
      pending_approval: {
        id: 'approval-1', kind: 'command', title: 'Run command', detail: 'npm install',
        risk: 'May run a command', scope: 'This task only', allow_session: false, session_rule: null, session_warning: null,
      },
      queued_instructions: [{ id: 'queued-1', prompt: 'Also add a README', created_at: '2026-08-21T09:01:00Z' }],
    };
    mocks.steerQueued.mockReturnValueOnce(pending.promise);
    let current: CodingSession = { ...awaiting, status: 'running', pending_approval: null };
    mocks.useCodingSession.mockImplementation(() => ({
      session: current, events: [], latestEvents: {}, git: null, diff: [], loading: false, error: '',
      refresh: vi.fn(async () => {}), refreshReview: vi.fn(async () => {}),
    }));

    const view = renderCode({ sessions: [current], selectedId: current.id });
    fireEvent.click(screen.getByRole('button', { name: 'Steer with queued instruction 1' }));
    current = awaiting;
    view.rerender(<CodeView {...view.props} sessions={[current]} />);
    expect(screen.getByRole('button', { name: 'Add to prompt' })).toBeDisabled();

    expect(screen.getByRole('button', { name: 'Approval' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Approval' }));
    expect(mocks.approve).toHaveBeenCalledWith(awaiting.id, 'approval-1', 'approve_once');
  });

  it('keeps the controls busy until every overlapping action has settled', async () => {
    const steer = deferred<CodingSession>();
    const approval = deferred<CodingSession>();
    const awaiting = {
      ...session('awaiting'),
      status: 'awaiting_approval' as const,
      pending_approval: {
        id: 'approval-1', kind: 'command', title: 'Run command', detail: 'npm install',
        risk: 'May run a command', scope: 'This task only', allow_session: false, session_rule: null, session_warning: null,
      },
      queued_instructions: [{ id: 'queued-1', prompt: 'Also add a README', created_at: '2026-08-21T09:01:00Z' }],
    };
    mocks.steerQueued.mockReturnValueOnce(steer.promise);
    mocks.approve.mockReturnValueOnce(approval.promise);
    let current: CodingSession = { ...awaiting, status: 'running', pending_approval: null };
    mocks.useCodingSession.mockImplementation(() => ({
      session: current, events: [], latestEvents: {}, git: null, diff: [], loading: false, error: '',
      refresh: vi.fn(async () => {}), refreshReview: vi.fn(async () => {}),
    }));

    const view = renderCode({ sessions: [current], selectedId: current.id });
    fireEvent.click(screen.getByRole('button', { name: 'Steer with queued instruction 1' }));
    current = awaiting;
    view.rerender(<CodeView {...view.props} sessions={[current]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Approval' }));
    expect(screen.getByRole('button', { name: 'Add to prompt' })).toBeDisabled();

    // The approval answers first; the steer is still outstanding.
    await act(async () => { approval.resolve(awaiting); for (let i = 0; i < 5; i += 1) await Promise.resolve(); });
    expect(screen.getByRole('button', { name: 'Add to prompt' })).toBeDisabled();

    await act(async () => { steer.resolve(awaiting); for (let i = 0; i < 5; i += 1) await Promise.resolve(); });
    expect(screen.getByRole('button', { name: 'Add to prompt' })).toBeEnabled();
  });

  it('can answer a question that arrives while a steer RPC is still pending', async () => {
    const steer = deferred<CodingSession>();
    let current: CodingSession = { ...session('question'), status: 'running', queued_instructions: [{ id: 'queued-1', prompt: 'Keep it small', created_at: '2026-09-18T09:00:00Z' }] };
    mocks.steerQueued.mockReturnValueOnce(steer.promise);
    mocks.answerQuestion.mockResolvedValue(current);
    mocks.useCodingSession.mockImplementation(() => ({
      session: current, events: [], latestEvents: {}, git: null, diff: [], loading: false, error: '',
      refresh: vi.fn(async () => {}), refreshReview: vi.fn(async () => {}),
    }));
    const view = renderCode({ sessions: [current], selectedId: current.id });
    fireEvent.click(screen.getByRole('button', { name: 'Steer with queued instruction 1' }));
    current = { ...current, status: 'awaiting_approval', pending_question: { id: 'q1', questions: [{ id: 'layout', header: 'Layout', question: 'Which layout?', isOther: true, isSecret: false }] } };
    view.rerender(<CodeView {...view.props} sessions={[current]} />);
    expect(screen.getByRole('button', { name: 'Add to prompt' })).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox', { name: 'Your answer' }), { target: { value: 'Compact' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(mocks.answerQuestion).toHaveBeenCalledWith(current.id, 'q1', { layout: ['Compact'] }));
    await act(async () => { steer.resolve(current); });
  });

  it('keeps a restored Factory plan out of Code and ignores its Build shortcut', async () => {
    const agent = { ...session('factory'), task_mode: 'plan' as const, factory_owned: true };
    mocks.sessions.mockResolvedValue({ items: [agent] });
    mocks.useCodingSession.mockReturnValue({
      session: agent, events: [], latestEvents: {}, git: null, diff: [], loading: false, error: '',
      refresh: vi.fn(), refreshReview: vi.fn(),
    });
    const view = renderCode({ sessions: [], selectedId: agent.id });
    await waitFor(() => expect(view.props.onSelectionChange).toHaveBeenCalledWith(null, true));
    expect(screen.queryByRole('button', { name: 'Build from plan' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Review menu action' })).not.toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'Enter' });
    expect(mocks.modeTurn).not.toHaveBeenCalled();
  });

  it('approves the displayed plan revision and preserves edits through session polling', async () => {
    let current: CodingSession = { ...session('plan'), task_mode: 'plan', event_count: 20 };
    mocks.modeTurn.mockResolvedValue(current);
    mocks.useCodingSession.mockImplementation(() => ({
      session: current, events: [], latestEvents: {}, git: null, diff: [], loading: false, error: '',
      refresh: vi.fn(async () => {}), refreshReview: vi.fn(async () => {}),
    }));
    const view = renderCode({ sessions: [current], selectedId: current.id });
    fireEvent.click(screen.getByRole('button', { name: 'Revise plan' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Changes to the plan' }), { target: { value: 'Keyboard controls' } });
    current = { ...current, event_count: 21 };
    view.rerender(<CodeView {...view.props} sessions={[current]} />);
    expect(screen.getByRole('textbox', { name: 'Changes to the plan' })).toHaveValue('Keyboard controls');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel revision' }));
    fireEvent.click(screen.getByRole('button', { name: 'Build from plan' }));
    await waitFor(() => expect(mocks.modeTurn).toHaveBeenCalledWith(current.id, expect.any(String), 'build', 21));
  });

  it('re-enables the composer and reports the failure when a steer never answers', async () => {
    vi.useFakeTimers();
    try {
      const active = {
        ...session('active'),
        status: 'running' as const,
        queued_instructions: [{ id: 'queued-1', prompt: 'Run Windows tests', created_at: '2026-08-21T09:01:00Z' }],
      };
      mocks.steerQueued.mockReturnValueOnce(new Promise<CodingSession>(() => {}));
      mocks.useCodingSession.mockReturnValue({
        session: active, events: [], latestEvents: {}, git: null, diff: [], loading: false, error: '',
        refresh: vi.fn(async () => {}), refreshReview: vi.fn(async () => {}),
      });

      renderCode({ sessions: [active], selectedId: active.id });
      fireEvent.click(screen.getByRole('button', { name: 'Steer with queued instruction 1' }));
      expect(screen.getByRole('button', { name: 'Add to prompt' })).toBeDisabled();

      await act(async () => {
        vi.advanceTimersByTime(20_000);
        for (let index = 0; index < 5; index += 1) await Promise.resolve();
      });

      expect(screen.getByText(/did not accept the steer in time/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add to prompt' })).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-enables the stop control and shows the failure when a cancel is rejected', async () => {
    const pending = deferred<CodingSession>();
    const active = { ...session('active'), status: 'running' as const };
    mocks.cancel.mockReturnValueOnce(pending.promise);
    mocks.useCodingSession.mockReturnValue({
      session: active, events: [], latestEvents: {}, git: null, diff: [], loading: false, error: '',
      refresh: vi.fn(async () => {}), refreshReview: vi.fn(async () => {}),
    });

    renderCode({ sessions: [active], selectedId: active.id });
    fireEvent.click(screen.getByRole('button', { name: 'Stop coding agent' }));
    expect(screen.getByRole('button', { name: 'Stop coding agent' })).toBeDisabled();

    pending.reject(new Error('The task computer did not acknowledge the stop request.'));

    expect(await screen.findByText('The task computer did not acknowledge the stop request.')).toBeInTheDocument();
    expect(mocks.cancel).toHaveBeenCalledWith(active.id);
    expect(screen.getByRole('button', { name: 'Stop coding agent' })).toBeEnabled();
  });

  it('reports a rejected task settings update in the modal only and keeps it open', async () => {
    const user = userEvent.setup();
    mocks.updateSession.mockRejectedValueOnce(new Error('Stop the task terminal before changing task controls'));
    renderCode({ sessions: [session('task-1')], selectedId: 'task-1' });

    await user.click(screen.getByRole('button', { name: 'Task controls menu action' }));
    await user.click(screen.getByRole('button', { name: 'Apply' }));

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Stop the task terminal before changing task controls')).toBeInTheDocument();
    expect(screen.getAllByText('Stop the task terminal before changing task controls')).toHaveLength(1);
    expect(dialog).toBeInTheDocument();
  });

  it('does not present a local folder as a warning just because it is not a Git repository', async () => {
    const directFolder = {
      ...session('direct-folder'),
      workspace_kind: 'direct_folder' as const,
      workspace_path: '/work/direct-folder',
      workspace_warning: 'This folder is not a Git repository.',
    };
    mocks.sessions.mockResolvedValue({ items: [directFolder] });
    mocks.useCodingSession.mockReturnValue({
      session: directFolder,
      events: [],
      latestEvents: {},
      git: null,
      diff: [],
      loading: false,
      error: '',
      refresh: vi.fn(async () => {}),
      refreshReview: vi.fn(async () => {}),
    });

    renderCode({ sessions: [directFolder], selectedId: directFolder.id });
    await waitFor(() => expect(mocks.sessions).toHaveBeenCalled());

    expect(screen.queryByText(/not a Git repository/i)).toBeNull();
  });

  it('continues to show meaningful workspace warnings for Git-backed tasks', async () => {
    const gitSession = {
      ...session('git-warning'),
      workspace_warning: 'The source repository has local changes.',
    };
    mocks.sessions.mockResolvedValue({ items: [gitSession] });
    mocks.useCodingSession.mockReturnValue({
      session: gitSession,
      events: [],
      latestEvents: {},
      git: null,
      diff: [],
      loading: false,
      error: '',
      refresh: vi.fn(async () => {}),
      refreshReview: vi.fn(async () => {}),
    });

    renderCode({ sessions: [gitSession], selectedId: gitSession.id });

    expect(await screen.findByText('The source repository has local changes.')).toBeInTheDocument();
  });

  it('opens the terminal immediately and focuses a completed project action', async () => {
    const pending = deferred<{ terminal_id: string; label: string; preview_url: string }>();
    const active = session('project-action');
    mocks.runProjectAction.mockReturnValueOnce(pending.promise);
    mocks.sessions.mockResolvedValue({ items: [active] });

    renderCode({ sessions: [active], selectedId: active.id });
    fireEvent.click(screen.getByRole('button', { name: 'Run project action' }));

    expect(screen.getByText('Terminal loading')).toBeInTheDocument();
    pending.resolve({
      terminal_id: 'terminal-preview',
      label: 'Start preview',
      preview_url: 'http://127.0.0.1:41004',
    });
    expect(await screen.findByText('Terminal terminal-preview')).toBeInTheDocument();
  });

  it('keeps an open terminal outside the stage the composer dock floats over', async () => {
    const active = session('terminal-layout');
    mocks.runProjectAction.mockReturnValueOnce(deferred().promise);
    mocks.sessions.mockResolvedValue({ items: [active] });

    const { container } = renderCode({ sessions: [active], selectedId: active.id });
    fireEvent.click(screen.getByRole('button', { name: 'Run project action' }));

    const terminal = screen.getByText('Terminal loading');
    const stage = container.querySelector('.code-conversation__stage');
    expect(stage?.querySelector(':scope > .code-composer-dock')).toBeInTheDocument();
    expect(stage).toContainElement(screen.getByText('Timeline'));
    expect(stage).not.toContainElement(terminal);
    expect(stage?.parentElement).toContainElement(terminal);
  });

  it('does not re-render the composer across a reconcile poll that returns identical data', async () => {
    vi.useFakeTimers();
    try {
      const polled = session('polled');
      mocks.sessions.mockResolvedValue({ items: [polled] });
      mocks.session.mockImplementation(async () => ({ ...polled }));
      mocks.useCodingSession.mockImplementation(actualUseCodingSession);
      renderCode({ sessions: [polled], selectedId: polled.id });
      await act(async () => { for (let index = 0; index < 5; index += 1) await Promise.resolve(); });
      const loadsBeforePoll = mocks.session.mock.calls.length;
      const rendersBeforePoll = mocks.composerRender.mock.calls.length;

      await act(async () => {
        vi.advanceTimersByTime(2_500);
        for (let index = 0; index < 5; index += 1) await Promise.resolve();
      });

      expect(mocks.session.mock.calls.length).toBeGreaterThan(loadsBeforePoll);
      expect(mocks.composerRender.mock.calls.length).toBe(rendersBeforePoll);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not re-render the composer when a poll changes only fields the composer ignores', async () => {
    const streaming = { ...session('streaming'), status: 'running' as const, event_count: 4 };
    mocks.sessions.mockResolvedValue({ items: [streaming] });
    const detail = {
      session: streaming, events: [], latestEvents: {}, git: null, diff: [], loading: false, error: '',
      refresh: vi.fn(async () => {}), refreshReview: vi.fn(async () => {}),
    };
    mocks.useCodingSession.mockReturnValue(detail);
    const view = renderCode({ sessions: [streaming], selectedId: streaming.id });
    await act(async () => { for (let index = 0; index < 5; index += 1) await Promise.resolve(); });
    const rendersBeforePoll = mocks.composerRender.mock.calls.length;

    mocks.useCodingSession.mockReturnValue({
      ...detail,
      session: { ...streaming, event_count: 5, updated_at: '2026-08-21T09:06:00Z', task_capabilities: { ...streaming.task_capabilities! } },
    });
    view.rerender(<CodeView {...view.props} />);

    expect(mocks.composerRender.mock.calls.length).toBe(rendersBeforePoll);
  });

  it('does not rescan the transcript for prompt history on a re-render that adds no events', async () => {
    const streaming = { ...session('streaming'), status: 'running' as const };
    mocks.sessions.mockResolvedValue({ items: [streaming] });
    const events: CodingEvent[] = Array.from({ length: 6_000 }, (_, index) => ({
      schema_version: 1,
      seq: index + 1,
      timestamp: '2026-08-21T09:00:00Z',
      type: 'user_message',
      title: '',
      text: `Prompt ${index + 1}`,
      phase: 'completed',
      data: {},
    }));
    let indexReads = 0;
    const counted = new Proxy(events, {
      get(target, property, receiver) {
        if (typeof property === 'string' && /^\d+$/.test(property)) indexReads += 1;
        return Reflect.get(target, property, receiver);
      },
    });
    const detail = {
      session: streaming, events: counted, latestEvents: {}, git: null, diff: [], loading: false, error: '',
      refresh: vi.fn(async () => {}), refreshReview: vi.fn(async () => {}),
    };
    mocks.useCodingSession.mockReturnValue(detail);
    const view = renderCode({ sessions: [streaming], selectedId: streaming.id });
    await act(async () => { for (let index = 0; index < 5; index += 1) await Promise.resolve(); });

    indexReads = 0;
    mocks.useCodingSession.mockReturnValue({ ...detail, session: { ...streaming, updated_at: '2026-08-21T09:06:00Z' } });
    view.rerender(<CodeView {...view.props} />);

    expect(indexReads).toBeLessThan(10);
  });

  it('checks for external edits each time Review opens', async () => {
    const refreshReview = vi.fn(async () => {});
    mocks.useCodingSession.mockReturnValue({
      session: session('task-1'), events: [], latestEvents: {}, git: null, diff: [], loading: false,
      error: '', refresh: vi.fn(), refreshReview,
    });
    renderCode({ sessions: [session('task-1')], selectedId: 'task-1' });
    const toggle = await screen.findByText('Review menu action');
    fireEvent.click(toggle);
    expect(refreshReview).toHaveBeenCalledWith('task-1');
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(refreshReview).toHaveBeenCalledTimes(2);
  });

  it('asks for the identity, prefilled from the account, then saves it and reruns the same commit', async () => {
    const missing = Object.assign(new Error('Git needs your name and email before it can commit on this computer.'), { status: 409, code: 'git_identity_missing' });
    mocks.commit.mockRejectedValueOnce(missing).mockResolvedValueOnce({ is_git: true, worktree_path: '', source_path: '' });
    mocks.setGitIdentity.mockResolvedValue({ name: 'Ian Unsworth', email: 'ian@example.com' });
    renderCode({ sessions: [session('task-1')], selectedId: 'task-1', account: { name: 'Ian Unsworth', email: 'ian@example.com' } });
    fireEvent.click(await screen.findByText('Review menu action'));

    fireEvent.click(await screen.findByText('Commit stub'));

    const identity = await screen.findByText('Identity stub Ian Unsworth ian@example.com');
    // The missing identity is a setup step, not an error banner.
    expect(screen.queryByText(/Git needs your name and email/)).toBeNull();

    fireEvent.click(identity);

    await waitFor(() => expect(mocks.setGitIdentity).toHaveBeenCalledWith({ name: 'Ian Unsworth', email: 'ian@example.com' }));
    await waitFor(() => expect(mocks.commit).toHaveBeenCalledTimes(2));
    expect(mocks.commit).toHaveBeenLastCalledWith('task-1', 'Prepare change');
    await waitFor(() => expect(screen.queryByText(/Identity stub/)).toBeNull());
  });

  it('drops the pending setup when the user switches to another task', async () => {
    const missing = Object.assign(new Error('Git needs your name and email.'), { status: 409, code: 'git_identity_missing' });
    mocks.commit.mockRejectedValueOnce(missing);
    mocks.sessions.mockResolvedValue({ items: [session('task-1'), session('task-2')] });
    const { rerender, props } = renderCode({ sessions: [session('task-1'), session('task-2')], selectedId: 'task-1', account: { name: 'Ian', email: 'ian@example.com' } });
    fireEvent.click(await screen.findByText('Review menu action'));
    fireEvent.click(await screen.findByText('Commit stub'));
    await screen.findByText('Identity stub Ian ian@example.com');

    mocks.useCodingSession.mockReturnValue({
      session: session('task-2'), events: [], latestEvents: {}, git: null, diff: [], loading: false, error: '',
      refresh: vi.fn(async () => {}), refreshReview: vi.fn(async () => {}),
    });
    rerender(<CodeView {...props} selectedId="task-2" />);

    await waitFor(() => expect(screen.queryByText(/Identity stub/)).toBeNull());
    expect(mocks.setGitIdentity).not.toHaveBeenCalled();
  });

  it('still reports any other commit failure', async () => {
    mocks.commit.mockRejectedValueOnce(Object.assign(new Error('No repositories were committed: hook failed. All task changes remain available to retry.'), { status: 409 }));
    renderCode({ sessions: [session('task-1')], selectedId: 'task-1' });
    fireEvent.click(await screen.findByText('Review menu action'));

    fireEvent.click(await screen.findByText('Commit stub'));

    expect(await screen.findByText(/hook failed/)).toBeInTheDocument();
    expect(screen.queryByText(/Identity stub/)).toBeNull();
  });
});

describe('CodeView connector return flow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sessions.mockResolvedValue({ items: [] });
    mocks.updateProject.mockImplementation(async (id: string, body: { connections: unknown[] }) => ({ id, name: 'Web app', connections: body.connections }));
    mocks.useCodingSession.mockReturnValue({
      session: null, events: [], latestEvents: {}, git: null, diff: [], loading: false, error: '',
      refresh: vi.fn(async () => {}), refreshReview: vi.fn(async () => {}),
    });
  });

  it('adds each connected account to the project and only leaves the Connectors view on Back', async () => {
    const onOpenNewTask = vi.fn();
    const onOpenConnectors = vi.fn();
    const onOpenProjects = vi.fn();
    const { rerender, props } = renderCode({ newTask: true, onOpenNewTask, onOpenConnectors, onOpenProjects });
    // The New Task panel is stubbed; arm the return flow the way it does.
    // (CodeView only exposes it through the panel's onOpenConnectors prop.)
    rerender(<CodeView {...props} newTask={false} projectsOpen />);
    fireEvent.click(screen.getByText('Edit project stub'));
    fireEvent.click(screen.getByText('Open Connectors from settings'));
    expect(onOpenConnectors).toHaveBeenCalledOnce();

    rerender(<CodeView {...props} newTask={false} projectsOpen={false} connectorsOpen />);
    expect(screen.getByText('Connectors view for Web app')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Connect GitHub stub'));
    await waitFor(() => expect(mocks.updateProject).toHaveBeenCalledWith('project-1', {
      connections: [{ provider: 'github', name: 'octo', label: 'Octo Cat' }],
    }));
    // The saved project lands in the list before the refresh, so a failed
    // refresh cannot make the next account replace this one.
    await waitFor(() => expect(mocks.projectsReplace).toHaveBeenCalledWith(expect.objectContaining({
      id: 'project-1', connections: [{ provider: 'github', name: 'octo', label: 'Octo Cat' }],
    })));
    await waitFor(() => expect(mocks.projectsLoad).toHaveBeenCalled());
    // Connecting does not throw the user out; they can connect the next account.
    expect(onOpenNewTask).not.toHaveBeenCalled();
    expect(screen.getByText('Connectors view for Web app')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Back to project settings' }));
    expect(mocks.projectsSetSelectedId).toHaveBeenCalledWith('project-1');
    expect(onOpenProjects).toHaveBeenCalledOnce();
    expect(onOpenNewTask).not.toHaveBeenCalled();
    // The parent switches back to the Projects view; the editor resumes there.
    rerender(<CodeView {...props} newTask={false} projectsOpen connectorsOpen={false} />);
    expect(screen.getByText('Project settings modal')).toBeInTheDocument();
  });

  it('forgets the hand-back when Connectors is left by another route', async () => {
    const onOpenConnectors = vi.fn();
    const { rerender, props } = renderCode({ newTask: true, onOpenConnectors });
    rerender(<CodeView {...props} newTask={false} projectsOpen />);
    fireEvent.click(screen.getByText('Edit project stub'));
    fireEvent.click(screen.getByText('Open Connectors from settings'));
    rerender(<CodeView {...props} newTask={false} projectsOpen={false} connectorsOpen />);
    expect(screen.getByText('Connectors view for Web app')).toBeInTheDocument();

    // The sidebar takes the user elsewhere, then back to the standalone Connectors page.
    rerender(<CodeView {...props} newTask projectsOpen={false} connectorsOpen={false} />);
    rerender(<CodeView {...props} newTask={false} projectsOpen={false} connectorsOpen />);

    expect(screen.getByText('Connectors view for nobody')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Back to/ })).toBeNull();
    fireEvent.click(screen.getByText('Connect GitHub stub'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.updateProject).not.toHaveBeenCalled();
  });

  it.each([['its page', true], ['another mode', false], ['Connectors', false]])('counts the open project editor as waiting for a sign-in tab only where it shows: %s', (where, waits) => {
    const terminal = installShowSignInTab();
    const onPage = vi.fn();
    const wait = renderHook(() => useWaitForSignInTab(false));
    try {
      const { rerender, props } = renderCode({ projectsOpen: true, onOpenConnectors: vi.fn() });
      render(<button onClick={onPage}>Page</button>);
      fireEvent.click(screen.getByText('Edit project stub'));
      if (where === 'another mode') rerender(<CodeView {...props} active={false} />);
      if (where === 'Connectors') {
        fireEvent.click(screen.getByText('Open Connectors from settings'));
        rerender(<CodeView {...props} projectsOpen={false} connectorsOpen />);
      }
      expect(screen.getByText(waits ? 'Project settings modal' : 'Project settings modal (suspended)')).toBeInTheDocument();
      terminal.show();
      expect(wait.result.current).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Page' }));
      expect(onPage).toHaveBeenCalledTimes(waits ? 0 : 1);
      expect(wait.result.current).toBe(false);
    } finally {
      wait.unmount();
      terminal.restore();
    }
  });

  it('suspends the unified project editor until Factory Settings closes', async () => {
    await mocks.unifiedProjects.withImplementation(() => true, async () => {
      const onOpenProjectKinds = vi.fn();
      const { rerender, props } = renderCode({ projectsOpen: true, onOpenProjectKinds });
      fireEvent.click(screen.getByText('Edit project stub'));
      fireEvent.click(screen.getByRole('button', { name: 'Edit project kinds' }));
      expect(onOpenProjectKinds).toHaveBeenCalledExactlyOnceWith('project-1');
      rerender(<CodeView {...props} settingsOpen />);
      expect(screen.getByText('Project settings modal (suspended)')).toBeInTheDocument();
      rerender(<CodeView {...props} />);
      expect(screen.getByText('Project settings modal')).toBeInTheDocument();
    });
  });
});
