import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EndAgentResult, EngineAgentInfo, HostedAgentInfo, ResumeResult, TerminalChunk } from '../../../../shared/factory-launch';
import type { WorktreeAuthority, WorktreeCall } from '../../../../shared/factory-worktree';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));

const launch = vi.hoisted(() => ({
  agents: vi.fn(async () => [] as HostedAgentInfo[]),
  setVisible: vi.fn(async () => {}),
  endAgent: vi.fn<(sessionId: string, askIds: readonly string[] | null) => Promise<EndAgentResult>>(async () => ({ ok: true })),
  resumeAgent: vi.fn<(sessionId: string) => Promise<ResumeResult>>(async () => ({ ok: true })),
  /* A writer holds its branch's folder, so its page shows no reclaim line. */
  worktreeAuthority: vi.fn<(sessionId: string) => Promise<WorktreeCall<WorktreeAuthority>>>(async () => ({ kind: 'ok', value: {
    authorized: true, held_by: null, holder_session_id: null, holder_busy: false, holder_background: false, holder_state_since: null,
  } })),
  opened: new Set<(agent: HostedAgentInfo) => void>(),
  exited: new Set<(sessionId: string, exitCode: number | null, resumable?: boolean) => void>(),
  data: new Set<(sessionId: string, chunk: TerminalChunk) => void>(),
  relaunched: new Set<(sessionId: string) => void>(),
}));

vi.mock('../../../platform/host', async actual => ({
  ...await actual<typeof import('../../../platform/host')>(),
  factoryLaunch: {
    agents: launch.agents,
    supportsEngine: () => true,
    setVisible: launch.setVisible,
    endAgent: launch.endAgent,
    resumeAgent: launch.resumeAgent,
    worktreeAuthority: launch.worktreeAuthority,
    onOpened: (listener: (agent: HostedAgentInfo) => void) => {
      launch.opened.add(listener);
      return () => { launch.opened.delete(listener); };
    },
    onExit: (listener: (sessionId: string, exitCode: number | null, resumable?: boolean) => void) => {
      launch.exited.add(listener);
      return () => { launch.exited.delete(listener); };
    },
    onData: (listener: (sessionId: string, chunk: TerminalChunk) => void) => {
      launch.data.add(listener);
      return () => { launch.data.delete(listener); };
    },
    onRelaunched: (listener: (sessionId: string) => void) => {
      launch.relaunched.add(listener);
      return () => { launch.relaunched.delete(listener); };
    },
  },
}));
vi.mock('./EngineAgentChat', () => ({
  EngineAgentChat: ({ agent, active }: { agent: EngineAgentInfo; active: boolean }) =>
    <div data-testid="chat" data-active={String(active)}>{agent.name ?? agent.sessionId}</div>,
  EngineAgentRecordsDeleted: () => <div data-testid="records-deleted" />,
}));
vi.mock('../factoryRead', () => ({ readFactoryRoute: vi.fn() }));
import { readFactoryRoute } from '../factoryRead';
const terminal = vi.hoisted(() => ({ mounts: 0 }));
vi.mock('./AgentTerminal', async () => {
  const { useEffect } = await import('react');
  return {
    AgentTerminal: ({ sessionId }: { sessionId: string }) => {
      useEffect(() => { terminal.mounts += 1; }, []);
      return <div data-testid="terminal">{sessionId}</div>;
    },
  };
});

import { agent, ask, minutesAgo, workItem, snapshot } from '../inbox/inboxFixtures';
import type { InboxSnapshot } from '../inbox/inboxModel';
import { FactoryAgentTab } from './FactoryAgentTab';
import { agentFolderLine, agentTopLine } from './agentPage';

const AGENT: HostedAgentInfo = {
  sessionId: '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55',
  name: 'build-12',
  flowAgent: 'build',
  workItemId: 'wi_12',
  claudeVersion: '2.1.322',
  model: 'claude-opus-5-5',
  effort: 'xhigh',
  ultracode: true,
  permissionMode: 'plan',
  cwd: '/Users/me/.cowork/worktrees/wt_1',
  commit: 'abc1234def5678',
  running: true,
  exitCode: null,
};

const OTHER: HostedAgentInfo = { ...AGENT, sessionId: '7c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e', name: 'review-12' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const t = (key: string, options?: Record<string, unknown>) => `${key}${options ? JSON.stringify(options) : ''}`;

beforeEach(() => {
  // End agent's confirm reads its close check through the same route reader.
  vi.mocked(readFactoryRoute).mockImplementation(async (path: string) => (path.endsWith('/close-check')
    ? { kind: 'body', body: {
      session_id: AGENT.sessionId, name: AGENT.name, open_asks: [], running_turn: true, background_tasks: 0, recurring_crons: 0,
      pending_wakeups: 0,
    } }
    : { kind: 'body', body: { epoch: 1, as_of_seq: 0 } }));
  vi.mocked(readFactoryRoute).mockClear();
  launch.setVisible.mockClear();
  launch.endAgent.mockClear();
  launch.resumeAgent.mockReset();
  launch.resumeAgent.mockResolvedValue({ ok: true });
  launch.agents.mockReset();
  launch.agents.mockResolvedValue([AGENT]);
  terminal.mounts = 0;
  launch.opened.clear();
  launch.exited.clear();
  launch.data.clear();
  launch.relaunched.clear();
});

describe('the agent lines', () => {
  it('name the version, model, effort, ultracode and permission mode', () => {
    expect(agentTopLine(AGENT, t)).toBe(
      'agent.claudeCodeVersion{"version":"2.1.322"} · Opus 5.5 · xhigh · agent.ultracode · agent.permissionModes.plan',
    );
  });

  it("fall back to the harness's defaults, and name no mode Claude Code picks itself", () => {
    const plain = { ...AGENT, claudeVersion: null, model: null, effort: null, ultracode: false, permissionMode: null };
    expect(agentTopLine(plain, t)).toBe('agent.claudeCode · agent.defaultModel');
    expect(agentTopLine({ ...plain, permissionMode: 'yolo' }, t)).toBe('agent.claudeCode · agent.defaultModel');
    expect(agentTopLine({ ...plain, permissionMode: 'default' }, t)).toBe('agent.claudeCode · agent.defaultModel · agent.permissionModes.default');
  });

  it("show the folder under the home folder as ~, with the branch, else the worktree's commit", () => {
    expect(agentFolderLine(AGENT, '/Users/me', 'feat/add-retry')).toBe('~/.cowork/worktrees/wt_1 (feat/add-retry)');
    expect(agentFolderLine(AGENT, '/Users/me')).toBe('~/.cowork/worktrees/wt_1 (abc1234)');
    expect(agentFolderLine({ ...AGENT, commit: null }, '/Users/me')).toBe('~/.cowork/worktrees/wt_1');
    expect(agentFolderLine({ ...AGENT, commit: null }, '')).toBe('/Users/me/.cowork/worktrees/wt_1');
  });
});


function inboxWith(data: InboxSnapshot | null, failed = false) {
  return {
    load: { snapshot: data, failed, stale: false, loading: !data && !failed, syncedAt: null, retry: vi.fn() },
    asks: [], answer: vi.fn(), latest: [],
  };
}

const item = workItem(12, { title: 'Fix the flaky login test', flow_step: 'build', agent_step: 'plan' });
const agentRow = agent(AGENT.sessionId, item.id);
const loaded = inboxWith(snapshot({ work_items: [item], sessions: [agentRow] }));
const props = { sessionId: AGENT.sessionId, inbox: loaded, onOutcome: vi.fn(), onClose: vi.fn(), active: true };
/* A Codex · your sign-in agent: hosted in a Terminal, its page keeps Chat and Messages. */
const codexTab = inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, harness: 'codex_tab' }] }));

describe('an agent in the workspace', () => {
  it('shows only its own open hand-off above Terminal and answers it without leaving the tab', async () => {
    const gate = ask('gate', { kind: 'sign_off', opened_seq: 6, session_id: AGENT.sessionId, work_item_id: AGENT.workItemId,
      handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true }, summary: 'Check the parser.' });
    const asks = [gate, { ...gate, ask_id: 'other-agent', session_id: OTHER.sessionId, summary: 'Other agent' },
      { ...gate, ask_id: 'other-project', project_id: 'p2', summary: 'Other project' },
      { ...gate, ask_id: 'other-item', work_item_id: 'wi_11', summary: 'Other work item' },
      { ...gate, ask_id: 'closed', state: 'answered' as const, summary: 'Closed sign-off' }];
    const answer = vi.fn().mockResolvedValue(undefined);
    render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks, answer }} receipt={AGENT} section="terminal" />);
    expect(await screen.findByText('Check the parser.')).toBeVisible();
    for (const summary of ['Other agent', 'Other project', 'Other work item', 'Closed sign-off']) {
      expect(screen.queryByText(summary)).toBeNull();
    }
    await userEvent.click(screen.getByRole('button', { name: 'Sign off' }));
    expect(answer).toHaveBeenCalledExactlyOnceWith('gate', { decision: 'sign_off', opened_seq: 6 });
    expect(screen.getByTestId('terminal')).toHaveTextContent(AGENT.sessionId);
  });

  it("shows the questions on its own pages above Terminal and opens the finding at the item", async () => {
    const question = ask('page-question', { kind: 'question', opened_seq: 7, session_id: AGENT.sessionId, work_item_id: AGENT.workItemId,
      answerable_in: ['inbox'], summary: 'Ship both together?', questions: [{ text: 'Ship both together?', options: [], multi_select: false, is_other: true }],
      page_id: 'pg_plan', line: 9, item_key: 'q1', page_title: 'Release plan' });
    const asks = [question, { ...question, ask_id: 'other-agent', session_id: OTHER.sessionId, summary: 'Other agent' }];
    const onOpenPage = vi.fn();
    render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks }} receipt={AGENT} section="terminal" onOpenPage={onOpenPage} />);
    expect(await screen.findByRole('heading', { name: 'Ship both together?' })).toBeVisible();
    expect(screen.queryByText('Other agent')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Open the finding' }));
    expect(onOpenPage).toHaveBeenCalledExactlyOnceWith({ id: 'pg_plan', title: 'Release plan', projectId: 'p1', line: 9 }, false);
  });

  it.each([false, true])('retries an unavailable registry from Terminal when a cached receipt is present: %s', async cached => {
    launch.agents.mockRejectedValueOnce(new Error('offline')).mockResolvedValue([AGENT]);
    render(<FactoryAgentTab {...props} receipt={cached ? AGENT : null} section="terminal" />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Couldn’t load your agents.');
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(await screen.findByTestId('terminal')).toHaveTextContent(AGENT.sessionId);
    expect(launch.agents).toHaveBeenCalledTimes(2);
  });

  it('drops an evicted receipt when a retained tab reopens Terminal', async () => {
    const view = render(<FactoryAgentTab {...props} section="terminal" receipt={AGENT} />);
    expect(await screen.findByTestId('terminal')).toBeVisible();
    view.rerender(<FactoryAgentTab {...props} section="terminal" receipt={AGENT} active={false} />);
    launch.agents.mockResolvedValue([]);
    view.rerender(<FactoryAgentTab {...props} section="terminal" receipt={AGENT} />);
    expect(await screen.findByText('This agent’s Terminal is unavailable.')).toBeVisible();
    expect(screen.queryByTestId('terminal')).toBeNull();
  });

  it('honors an opened broadcast received during an older registry lookup', async () => {
    const old = deferred<HostedAgentInfo[]>();
    launch.agents.mockReturnValue(old.promise);
    render(<FactoryAgentTab {...props} section="terminal" />);
    act(() => { for (const opened of launch.opened) opened(AGENT); });
    await act(async () => { old.resolve([]); await old.promise; });
    expect(screen.getByTestId('terminal')).toBeVisible();
  });

  it('activates the engine stream only while its Chat is visible', async () => {
    launch.agents.mockResolvedValue([]);
    const engine = { ...props, inbox: inboxWith(snapshot({ sessions: [{ ...agentRow, harness: 'codex_engine' }] })) };
    const view = render(<FactoryAgentTab {...engine} />);
    expect(screen.getByTestId('chat')).toHaveAttribute('data-active', 'true');
    await userEvent.click(screen.getByRole('tab', { name: 'Messages' }));
    expect(screen.getByTestId('chat')).toHaveAttribute('data-active', 'false');
    await userEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    view.rerender(<FactoryAgentTab {...engine} active={false} />);
    expect(screen.getByTestId('chat')).toHaveAttribute('data-active', 'false');
    view.rerender(<FactoryAgentTab {...engine} />);
    expect(screen.getByTestId('chat')).toHaveAttribute('data-active', 'true');
  });

  it.each(['general', 'small_fix'] as const)('shows only the Start work steps for %s', async kind => {
    const inbox = inboxWith(snapshot({ work_items: [workItem(12, { work_kind: kind, flow_step: 'start_work' })],
      sessions: [{ ...agentRow, flow_agent: 'start_work' }] }));
    render(<FactoryAgentTab {...props} inbox={inbox} />);
    expect(screen.getByText('Your sign-off')).toBeVisible();
    if (kind === 'general') expect(screen.queryByText('Create the ticket')).toBeNull();
    else expect(screen.getByText('Create the ticket')).toBeVisible();
  });

  it('opens a tab-only hand-off in the same agent’s Terminal', async () => {
    const gate = ask('gate', { kind: 'sign_off', opened_seq: 6, session_id: AGENT.sessionId, work_item_id: AGENT.workItemId,
      answerable_in: ['tab'], handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true } });
    render(<FactoryAgentTab {...props} inbox={{ ...codexTab, asks: [gate] }} receipt={AGENT} />);
    await userEvent.click(screen.getByRole('button', { name: 'Open Terminal' }));
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('terminal')).toHaveTextContent(AGENT.sessionId);
    expect(codexTab.answer).not.toHaveBeenCalled();
  });

  it('opens on Terminal, shows its work-item position and steps, and replays its terminal', async () => {
    launch.agents.mockResolvedValue([AGENT]);
    const view = render(<FactoryAgentTab {...props} receipt={AGENT} />);
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Plan').closest('li')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByText('Agent 2 of 3')).toBeVisible();
    expect(screen.getByText('Manual')).toBeVisible();
    expect(await screen.findByTestId('terminal')).toHaveTextContent(AGENT.sessionId);
    const same = { ...AGENT, setupOutput: 'Set up complete' };
    view.rerender(<FactoryAgentTab {...props} receipt={same} />);
    expect(terminal.mounts).toBe(1);
    expect(await screen.findByText('Set up complete')).toBeInTheDocument();
    view.unmount();
    expect(launch.setVisible.mock.calls).toEqual([[AGENT.sessionId, true], [AGENT.sessionId, false]]);
    expect(launch.endAgent).not.toHaveBeenCalled();
  });

  it("names End agent's confirm by the agent's kind, and keeps its handle where it is mid-turn", async () => {
    const startWork = { ...AGENT, flowAgent: 'start_work', name: 'start-work-12' };
    launch.agents.mockResolvedValue([startWork]);
    render(<FactoryAgentTab {...props} inbox={inboxWith(snapshot())} receipt={startWork} />);
    await userEvent.click(screen.getByRole('button', { name: 'End agent' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'End Start work?' }));
    expect(dialog.getByText(
      'The work item keeps going. You can start a new Start work from its page. To stop it and resume it later, use Stop instead.',
    )).toBeVisible();
    expect(await dialog.findByText('start-work-12 is mid-turn.')).toBeVisible();
    await userEvent.click(dialog.getByRole('button', { name: 'End agent' }));
    expect(launch.endAgent).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId, []);
  });

  it("says a coordinator's End leaves its project's work items going, since it has no work item of its own", async () => {
    const coordinator: HostedAgentInfo = { ...AGENT, name: 'coord-general', flowAgent: 'coordinator', workItemId: null };
    launch.agents.mockResolvedValue([coordinator]);
    render(<FactoryAgentTab {...props} inbox={inboxWith(snapshot())} receipt={coordinator} />);
    await userEvent.click(screen.getByRole('button', { name: 'End agent' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'End Coordinator?' }));
    expect(dialog.getByText('It stops now, without writing a note.')).toBeVisible();
    expect(dialog.getByText(
      'Its project’s work items keep going. You can start a new coordinator from the coordinator’s panel.',
    )).toBeVisible();
    expect(dialog.queryByText(/this work item|The work item/)).toBeNull();
    expect(await dialog.findByText('coord-general is mid-turn.')).toBeVisible();
    await userEvent.click(dialog.getByRole('button', { name: 'End agent' }));
    expect(launch.endAgent).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId, []);
  });

  it('preserves an exit that arrives during the registry read, and keeps an open End confirm', async () => {
    const late = deferred<HostedAgentInfo[]>();
    launch.agents.mockReturnValue(late.promise);
    render(<FactoryAgentTab {...props} section="terminal" receipt={AGENT} />);
    await userEvent.click(screen.getByRole('button', { name: 'End agent' }));
    act(() => { for (const exit of launch.exited) exit(AGENT.sessionId, 7); });
    await act(async () => { late.resolve([AGENT]); await late.promise; });
    expect(screen.getByText('Exited with code 7')).toBeVisible();
    const dialog = within(screen.getByRole('dialog'));
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'End agent' })).toBeNull();
  });

  it('reapplies an explicit Terminal open after a local section switch', async () => {
    const view = render(<FactoryAgentTab {...props} inbox={codexTab} section="terminal" navigation={{}} receipt={AGENT} />);
    await userEvent.click(screen.getByRole('tab', { name: 'Messages' }));
    expect(screen.getByRole('tab', { name: 'Messages' })).toHaveAttribute('aria-selected', 'true');
    view.rerender(<FactoryAgentTab {...props} inbox={codexTab} section="terminal" navigation={{}} receipt={AGENT} />);
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
  });

  it('supports separate readers of the same agent without marking it hidden when one leaves', async () => {
    const first = render(<FactoryAgentTab {...props} receipt={AGENT} />);
    const second = render(<FactoryAgentTab {...props} receipt={AGENT} />);
    await waitFor(() => expect(launch.setVisible.mock.calls).toEqual([[AGENT.sessionId, true]]));
    first.unmount();
    expect(launch.setVisible.mock.calls).toHaveLength(1);
    second.unmount();
    expect(launch.setVisible).toHaveBeenLastCalledWith(AGENT.sessionId, false);
  });

  it('does not replace the new agent with an earlier lookup that answers late', async () => {
    const late = deferred<HostedAgentInfo[]>();
    launch.agents.mockReturnValueOnce(late.promise).mockResolvedValue([OTHER]);
    const view = render(<FactoryAgentTab {...props} section="terminal" />);
    view.rerender(<FactoryAgentTab {...props} sessionId={OTHER.sessionId} section="terminal" receipt={OTHER} />);
    expect(await screen.findByTestId('terminal')).toHaveTextContent(OTHER.sessionId);
    await act(async () => { late.resolve([AGENT]); await late.promise; });
    expect(screen.getByTestId('terminal')).toHaveTextContent(OTHER.sessionId);
  });

  it('distinguishes a fresh snapshot missing the session from an inaccessible store and retries', async () => {
    const unavailable = inboxWith(null, true);
    launch.agents.mockRejectedValueOnce(Error('offline')).mockResolvedValue([]);
    const report = vi.fn();
    const view = render(<FactoryAgentTab {...props} inbox={unavailable} onOutcome={report} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(unavailable.load.retry).toHaveBeenCalled();
    expect(report).toHaveBeenCalledWith('error', undefined);
    expect(report).not.toHaveBeenCalledWith('missing', undefined);
    view.rerender(<FactoryAgentTab {...props} inbox={inboxWith(snapshot())} onOutcome={report} />);
    await waitFor(() => expect(report).toHaveBeenCalledWith('missing', undefined));
  });

  it("shows an engine agent's deleted records in its Chat while the window's snapshot says so", async () => {
    launch.agents.mockResolvedValue([]);
    const deleted = (records_deleted: boolean) => inboxWith(snapshot({ work_items: [item],
      sessions: [{ ...agentRow, harness: 'codex_engine', group: 'stopped', state: 'stopped', records_deleted }] }));
    const view = render(<FactoryAgentTab {...props} inbox={deleted(true)} />);
    expect(await screen.findByTestId('records-deleted')).toBeVisible();
    expect(screen.queryByTestId('chat')).toBeNull();
    /* Code refuses an engine agent's turn while the flag is set, so only a
       new launch clears it, and the chat comes back. */
    view.rerender(<FactoryAgentTab {...props} inbox={deleted(false)} />);
    expect(screen.getByTestId('chat')).toHaveTextContent(agentRow.name);
    expect(screen.queryByTestId('records-deleted')).toBeNull();
  });

  /* When a start applies the records marker of a store no process serves
     again, a quarantine bucket or the store of an organization the person
     left, that store's engine agent loses its Code task whatever its state,
     so if that store is ever served after all, it shows the agent still
     running with its records deleted. */
  it("shows a running engine agent's deleted records in its Chat in place of the chat, and still offers End agent", async () => {
    launch.agents.mockResolvedValue([]);
    const inbox = inboxWith(snapshot({ work_items: [item],
      sessions: [{ ...agentRow, harness: 'codex_engine', group: 'working', state: 'working', records_deleted: true }] }));
    render(<FactoryAgentTab {...props} inbox={inbox} />);
    expect(await screen.findByTestId('records-deleted')).toBeVisible();
    expect(screen.queryByTestId('chat')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('tab', { name: 'Terminal' })).toBeNull();
    expect(screen.getByText('Working')).toBeVisible();
    expect(screen.getByRole('button', { name: 'End agent' })).toBeVisible();
  });

  it("keeps a hosted Claude Code agent's Terminal when its row says its records were deleted", async () => {
    const inbox = inboxWith(snapshot({ work_items: [item],
      sessions: [{ ...agentRow, harness: 'claude_code', group: 'stopped', state: 'stopped', records_deleted: true }] }));
    render(<FactoryAgentTab {...props} inbox={inbox} section="terminal" />);
    expect(await screen.findByTestId('terminal')).toHaveTextContent(AGENT.sessionId);
    expect(screen.queryByTestId('records-deleted')).toBeNull();
  });

  it.each(['codex_engine', 'anton'] as const)('opens a %s agent with Chat and Messages and no Terminal', async harness => {
    launch.agents.mockResolvedValue([]);
    const row = { ...agentRow, harness };
    render(<FactoryAgentTab {...props} inbox={inboxWith(snapshot({ work_items: [item], sessions: [row] }))} />);
    expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(screen.queryByRole('tab', { name: 'Terminal' })).toBeNull();
    if (harness === 'codex_engine') expect(await screen.findByTestId('chat')).toHaveTextContent(row.name);
  });
});

describe('an agent whose process exited', () => {
  const exit = (sessionId: string, code: number | null, resumable?: boolean) => act(() => {
    for (const listener of launch.exited) listener(sessionId, code, resumable);
  });
  const open = (agent: HostedAgentInfo) => act(() => { for (const listener of launch.opened) listener(agent); });
  /* The tab with the registry holding `agent`, after its read settled. */
  async function shown(agent: HostedAgentInfo = AGENT, inbox = loaded) {
    launch.agents.mockResolvedValue([agent]);
    const view = render(<FactoryAgentTab {...props} sessionId={agent.sessionId} inbox={inbox} section="terminal" receipt={agent} />);
    await act(async () => {});
    expect(screen.getByTestId('terminal')).toBeVisible();
    return view;
  }

  it('shows the exit code once the agent exits, and drops End agent after an exit Cowork asked for', async () => {
    await shown();
    expect(screen.getByRole('button', { name: 'End agent' })).toBeVisible();
    exit(AGENT.sessionId, 0, false);
    expect(screen.getByText('Exited with code 0')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'End agent' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  });

  it('keeps End agent and offers Resume after an exit Cowork did not ask for, and an older shell offers neither', async () => {
    const view = await shown();
    exit(AGENT.sessionId, 137, true);
    expect(screen.getByText('Exited with code 137')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'End agent' })).toBeVisible();
    view.unmount();

    await shown(OTHER);
    exit(OTHER.sessionId, 137);
    expect(screen.getByText('Exited with code 137')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'End agent' })).toBeNull();
  });

  it('offers End agent while the agent runs, and after an exit Cowork did not ask for, but not after an exit it asked for', async () => {
    const cases: [HostedAgentInfo, boolean][] = [
      [AGENT, true],
      [{ ...AGENT, running: false, exitCode: 0 }, false],
      [{ ...AGENT, running: false }, false],
      [{ ...AGENT, running: false, exitCode: 137, resumable: false }, false],
      [{ ...AGENT, running: false, exitCode: 137, resumable: true }, true],
    ];
    for (const [agent, offered] of cases) {
      const view = await shown(agent);
      if (offered) expect(screen.getByRole('button', { name: 'End agent' })).toBeVisible();
      else expect(screen.queryByRole('button', { name: 'End agent' })).toBeNull();
      view.unmount();
    }
  });

  it('shows Resume only after an exit Cowork did not ask for, before End agent, and keeps the exit code', async () => {
    let view = await shown({ ...AGENT, resumable: true });
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    view.unmount();
    view = await shown({ ...AGENT, running: false, exitCode: 0 });
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    view.unmount();
    await shown({ ...AGENT, running: false, exitCode: 137, resumable: true });
    const resume = screen.getByRole('button', { name: 'Resume' });
    expect(resume).toBeEnabled();
    expect(resume.nextElementSibling).toBe(screen.getByRole('button', { name: 'End agent' }));
    expect(screen.getByText('Exited with code 137')).toBeVisible();
  });

  it('draws an exit Cowork did not ask for in the warning tone, and one it asked for muted', async () => {
    const view = await shown({ ...AGENT, running: false, exitCode: 137, resumable: true });
    expect(screen.getByText('Exited with code 137')).toHaveClass('text-warning');
    view.unmount();
    await shown({ ...AGENT, running: false, exitCode: 0, resumable: false });
    expect(screen.getByText('Exited with code 0')).toHaveClass('text-ink-3');
  });

  it('offers neither Resume nor End agent once the agent was ended', async () => {
    const ended = inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, group: 'ended', state: 'done' }] }));
    await shown({ ...AGENT, running: false, exitCode: 137, resumable: true }, ended);
    expect(screen.getByText('Exited with code 137')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'End agent' })).toBeNull();
  });

  /* A records delete that took the closed launch a Resume relaunches drops
     the row's `resume` action, and the sidecar refuses every Resume. The
     agent still holds its worktree, which only End agent releases. */
  it("offers End agent and no Resume once a records delete took the agent's closed launch", async () => {
    const deleted = inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, harness: 'claude_code',
      group: 'stopped', state: 'failed', action_code: null, records_deleted: true }] }));
    await shown({ ...AGENT, running: false, exitCode: 137, resumable: true }, deleted);
    expect(screen.getByText('Exited with code 137')).toHaveClass('text-warning');
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(screen.getByRole('button', { name: 'End agent' })).toBeVisible();
    expect(launch.resumeAgent).not.toHaveBeenCalled();
  });

  /* A delete while the process still ran keeps its launch, so the row keeps
     `resume` and a Resume after the exit relaunches the kept conversation. */
  it('still offers Resume after an exit when the records delete kept the open launch', async () => {
    const kept = inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, harness: 'claude_code',
      group: 'stopped', state: 'failed', action_code: 'resume', records_deleted: true }] }));
    await shown({ ...AGENT, running: false, exitCode: 137, resumable: true }, kept);
    expect(screen.getByText('Exited with code 137')).toHaveClass('text-warning');
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(launch.resumeAgent).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId);
    expect(screen.getByRole('button', { name: 'End agent' })).toBeVisible();
  });

  it('drops Resume and End agent once End agent ends an agent that exited alone, before the snapshot catches up', async () => {
    const stoppedRow = inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, group: 'stopped', state: 'stopped' }] }));
    await shown({ ...AGENT, running: false, exitCode: 137, resumable: true }, stoppedRow);
    await userEvent.click(screen.getByRole('button', { name: 'End agent' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'End Build?' }));
    await waitFor(() => expect(dialog.getByRole('button', { name: 'End agent' })).toBeEnabled());
    launch.agents.mockResolvedValue([{ ...AGENT, running: false, exitCode: 137, resumable: false }]);
    await userEvent.click(dialog.getByRole('button', { name: 'End agent' }));

    expect(launch.endAgent).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId, []);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'End agent' })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Exited with code 137')).toBeVisible();
  });

  it('keeps an exit Cowork did not ask for that arrives during the registry read', async () => {
    const late = deferred<HostedAgentInfo[]>();
    launch.agents.mockReturnValue(late.promise);
    render(<FactoryAgentTab {...props} section="terminal" receipt={AGENT} />);
    exit(AGENT.sessionId, 137, true);
    await act(async () => { late.resolve([AGENT]); await late.promise; });
    expect(screen.getByText('Exited with code 137')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeVisible();
  });

  it("resumes in the same tab, and the new launch's open replays its Terminal in place", async () => {
    const first = { ...AGENT, launchSeq: 41 };
    const view = await shown(first);
    exit(AGENT.sessionId, 137, true);
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(launch.resumeAgent).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId);
    expect(terminal.mounts).toBe(1);

    open({ ...AGENT, launchSeq: 42 });
    expect(terminal.mounts).toBe(2);
    expect(screen.getByRole('status')).toHaveTextContent('Working');
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(view.container.querySelectorAll('.factory-agent')).toHaveLength(1);
    expect(launch.setVisible.mock.calls).toEqual([[AGENT.sessionId, true]]);
  });

  it('resumes the agent once, stays off until the new launch shows, and lets a later exit resume again', async () => {
    await shown({ ...AGENT, launchSeq: 41, running: false, exitCode: 137, resumable: true });
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(launch.resumeAgent).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId);
    expect(screen.getByRole('button', { name: 'Resume' })).toBeDisabled();
    expect(screen.queryByRole('alert')).toBeNull();

    open({ ...AGENT, launchSeq: 42 });
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Working');
    exit(AGENT.sessionId, 137, true);
    expect(screen.getByRole('button', { name: 'Resume' })).toBeEnabled();
  });

  /* Main's order: the new launch's open reaches the tab before Resume's ok
     answer, which waits for the row's write. */
  it("keeps the next Resume on when Resume's ok answer lands after the new launch opened", async () => {
    const answer = deferred<ResumeResult>();
    launch.resumeAgent.mockReturnValueOnce(answer.promise);
    await shown({ ...AGENT, launchSeq: 41, running: false, exitCode: 137, resumable: true });
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));

    open({ ...AGENT, launchSeq: 42 });
    await act(async () => { answer.resolve({ ok: true }); await answer.promise; });
    exit(AGENT.sessionId, 137, true);
    expect(screen.getByRole('button', { name: 'Resume' })).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('turns Resume off while the relaunch is pending, and leaves a short line when it is refused', async () => {
    let answer!: (result: ResumeResult) => void;
    launch.resumeAgent.mockImplementationOnce(() => new Promise(done => { answer = done; }));
    await shown({ ...AGENT, launchSeq: 41, running: false, exitCode: 137, resumable: true });
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(screen.getByRole('button', { name: 'Resume' })).toBeDisabled();
    await act(async () => answer({ ok: false, reason: 'not_resumable' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t resume this agent.');
    expect(screen.getByRole('button', { name: 'Resume' })).toBeEnabled();

    launch.resumeAgent.mockRejectedValueOnce(new Error('IPC closed'));
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(launch.resumeAgent).toHaveBeenCalledTimes(2);
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t resume this agent.');
    expect(screen.getByRole('button', { name: 'Resume' })).toBeEnabled();
  });
});

describe('a restored agent tab', () => {
  const output = (sessionId: string) => act(() => {
    for (const listener of [...launch.data]) listener(sessionId, { seq: 1, data: 'Claude Code' });
  });

  it("reads the registry again when a restore's relaunch starts writing, since a restore announces nothing", async () => {
    launch.agents.mockResolvedValue([]);
    render(<FactoryAgentTab {...props} section="terminal" />);
    expect(await screen.findByText('This agent’s Terminal is unavailable.')).toBeVisible();
    expect(launch.agents).toHaveBeenCalledTimes(1);

    output(OTHER.sessionId);
    expect(launch.agents).toHaveBeenCalledTimes(1);
    launch.agents.mockResolvedValue([{ ...AGENT, launchSeq: 2 }]);
    output(AGENT.sessionId);
    output(AGENT.sessionId);
    expect(await screen.findByTestId('terminal')).toHaveTextContent(AGENT.sessionId);
    expect(screen.queryByText('This agent’s Terminal is unavailable.')).toBeNull();
    expect(launch.agents).toHaveBeenCalledTimes(2);
    expect(launch.opened.size).toBe(1);

    output(AGENT.sessionId);
    expect(launch.agents).toHaveBeenCalledTimes(2);
    expect(launch.data.size).toBe(0);
  });

  it("reads the registry again when main says a restore's row is confirmed, before any output", async () => {
    const relaunched = (sessionId: string) => act(() => {
      for (const listener of [...launch.relaunched]) listener(sessionId);
    });
    launch.agents.mockResolvedValue([]);
    render(<FactoryAgentTab {...props} section="terminal" />);
    expect(await screen.findByText('This agent’s Terminal is unavailable.')).toBeVisible();
    expect(launch.agents).toHaveBeenCalledTimes(1);

    relaunched(OTHER.sessionId);
    expect(launch.agents).toHaveBeenCalledTimes(1);
    launch.agents.mockResolvedValue([{ ...AGENT, launchSeq: 2 }]);
    relaunched(AGENT.sessionId);
    expect(await screen.findByTestId('terminal')).toHaveTextContent(AGENT.sessionId);
    expect(screen.queryByText('This agent’s Terminal is unavailable.')).toBeNull();
    expect(launch.agents).toHaveBeenCalledTimes(2);
    expect(launch.relaunched.size).toBe(0);
    expect(launch.data.size).toBe(0);
  });

  it('replaces an exited launch the tab still shows with the restored one', async () => {
    const stopped = { ...AGENT, launchSeq: 1, running: false, exitCode: 129 };
    launch.agents.mockResolvedValue([stopped]);
    render(<FactoryAgentTab {...props} section="terminal" receipt={stopped} />);
    await act(async () => {});
    expect(screen.getByRole('status')).toHaveTextContent('Exited with code 129');
    expect(terminal.mounts).toBe(1);

    launch.agents.mockResolvedValue([{ ...AGENT, launchSeq: 2 }]);
    output(AGENT.sessionId);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Working'));
    expect(terminal.mounts).toBe(2);
  });
});

describe("a hosted Claude Code agent's page", () => {
  /* A permission ask from this agent, as the store's snapshot lists it. */
  const permission = (askId: string, command: string, fields: Parameters<typeof ask>[1] = {}) => ask(askId, {
    session_id: AGENT.sessionId, agent_name: 'build-12', work_item_id: AGENT.workItemId, harness: 'claude_code', storeEpoch: 1,
    grant: { type: 'command', command, remember: null, paths: [], hosts: [] }, ...fields,
  });
  const card = async (command: string) => (await screen.findByText(command)).closest('article')!;

  it('shows its Terminal as its only section, with no Chat or Messages, wherever the link points', async () => {
    for (const section of [undefined, 'chat', 'messages'] as const) {
      const view = render(<FactoryAgentTab {...props} receipt={AGENT} section={section} />);
      expect(await screen.findByTestId('terminal')).toHaveTextContent(AGENT.sessionId);
      expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Terminal']);
      expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.queryByText(/not on this build yet/)).toBeNull();
      view.unmount();
    }
  });

  it('shows Terminal alone from a receipt before its row loads, since only Claude Code launched receipts with no harness', async () => {
    render(<FactoryAgentTab {...props} inbox={inboxWith(snapshot())} receipt={AGENT} />);
    expect(await screen.findByTestId('terminal')).toBeVisible();
    expect(screen.queryByRole('tab', { name: 'Chat' })).toBeNull();
  });

  it("leaves the work item's branch off a reader's line, since a reader may sit on another branch", async () => {
    const startWork = { ...AGENT, flowAgent: 'start_work' };
    launch.agents.mockResolvedValue([startWork]);
    const branched = inboxWith(snapshot({ work_items: [{ ...item, branch: 'fix/flaky-login' }], sessions: [agentRow] }));
    render(<FactoryAgentTab {...props} inbox={branched} receipt={startWork} />);
    const line = (await screen.findByRole('button', { name: 'About this Terminal' })).closest('p')!;
    expect(line).toHaveTextContent(/ · \/Users\/me\/\.cowork\/worktrees\/wt_1 \(abc1234\)Background/);
  });

  it("names the version, picks, folder and a writer's branch on one line, with both notes behind its info button", async () => {
    const branched = inboxWith(snapshot({ work_items: [{ ...item, branch: 'fix/flaky-login' }], sessions: [agentRow] }));
    render(<FactoryAgentTab {...props} inbox={branched} receipt={AGENT} />);
    const about = await screen.findByRole('button', { name: 'About this Terminal' });
    expect(about).toHaveAccessibleDescription(
      'Background sessions are off in Cowork tabs, and /fork starts a subagent. Messages from your other agents arrive unchecked here.',
    );
    const line = about.closest('p')!;
    expect(line).toHaveTextContent(/^Claude Code 2\.1\.322 · Opus 5\.5 · xhigh · ultracode · plan mode · \/Users\/me\/\.cowork\/worktrees\/wt_1 \(fix\/flaky-login\)Background/);
    expect(screen.getAllByText(/Background sessions are off/).every(node => node.closest('[hidden]'))).toBe(true);
    /* The line sits above the cards and the Terminal. */
    expect(line.compareDocumentPosition(screen.getByTestId('terminal')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    /* A click shows both notes and a second click keeps them, where the
       hint's default would close them. */
    const shown = () => screen.queryAllByText(/^Background sessions are off.*arrive unchecked here\.$/).filter(node => !node.closest('[hidden]'));
    await userEvent.click(about);
    expect(about).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(shown()).toHaveLength(1));
    await userEvent.click(about);
    expect(about).toHaveAttribute('aria-expanded', 'true');
    expect(shown()).toHaveLength(1);
  });

  it("shows its own permission ask above Terminal, answers it there, and leaves out another agent's", async () => {
    const own = permission('own', 'touch factory-check.txt', { opened_seq: 3 });
    const other = permission('other', 'rm -rf build', { session_id: OTHER.sessionId });
    const answer = vi.fn().mockResolvedValue(undefined);
    render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [own, other], answer }} receipt={AGENT} />);
    const ownCard = await card('touch factory-check.txt');
    expect(screen.queryByText('rm -rf build')).toBeNull();
    /* The card names the agent as its page does, not by its session name. */
    expect(within(ownCard).getByRole('button', { name: 'Build · Fix the flaky login test' })).toBeVisible();
    expect(ownCard.compareDocumentPosition(screen.getByTestId('terminal')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('Or answer in the Terminal below. The first answer counts.')).toBeVisible();
    /* The Terminal sits right below, so the card offers no Open Terminal. */
    expect(screen.queryByRole('button', { name: 'Open Terminal' })).toBeNull();
    await userEvent.click(within(ownCard).getByRole('button', { name: /Allow once/ }));
    expect(answer).toHaveBeenCalledOnce();
    expect(answer.mock.calls[0][0]).toBe('own');
  });

  it('shows a question or a permission only its Terminal can take as a card that says so, with no answer line under it', async () => {
    const question = permission('question', '', { kind: 'question', grant: null, answerable_in: ['tab'], summary: 'Keep it under 300 words?',
      questions: [{ text: 'Keep it under 300 words?', options: [{ label: 'Yes', description: null }], multi_select: false, is_other: false }] });
    /* Cowork could not build this permission's grant, so only Claude Code's dialog takes the answer. */
    const bare = permission('bare', '', { grant: null, summary: 'Edit settings.json?' });
    render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [question, bare] }} receipt={AGENT} />);
    const card = (await screen.findByRole('heading', { name: 'Keep it under 300 words?' })).closest('article')!;
    expect(within(card).getByText(/Answer in its terminal/)).toBeVisible();
    expect(within(card).queryByRole('button', { name: 'Yes' })).toBeNull();
    const bareCard = (await screen.findByText('Edit settings.json?')).closest('article')!;
    expect(within(bareCard).getByText(/Answer in its terminal/)).toBeVisible();
    expect(within(bareCard).queryByRole('button', { name: /Allow once/ })).toBeNull();
    expect(screen.queryByText('Or answer in the Terminal below. The first answer counts.')).toBeNull();
  });

  it("shows its own Approve or Revise question above Terminal, and leaves out another agent's", async () => {
    const approve = permission('approve', '', { kind: 'question', grant: null, source: 'mcp', expiry_effect: 'no_answer',
      summary: 'Approve this draft?', questions: [{ text: 'Approve this draft?', options: [{ label: 'Approve', description: null }], multi_select: false, is_other: false }] });
    const otherApprove = { ...approve, ask_id: 'other-approve', session_id: OTHER.sessionId, summary: 'Approve the other draft?',
      questions: [{ ...approve.questions[0], text: 'Approve the other draft?' }] };
    render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [approve, otherApprove] }} receipt={AGENT} />);
    const card = (await screen.findByRole('heading', { name: 'Approve this draft?' })).closest('article')!;
    expect(within(card).getByRole('button', { name: /Approve/ })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Approve the other draft?' })).toBeNull();
    expect(card.compareDocumentPosition(screen.getByTestId('terminal')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("puts the notification's ask first among its open cards", async () => {
    const older = permission('older', 'touch older.txt', { opened_seq: 2, opened_at: minutesAgo(10) });
    const notified = permission('notified', 'touch notified.txt', { opened_seq: 5 });
    const notification = { kind: 'agent' as const, workItemId: 'wi_12', sessionId: AGENT.sessionId, askId: 'notified', storeEpoch: 1, openedSeq: 5 };
    render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [older, notified] }} receipt={AGENT} notification={notification} />);
    const first = await card('touch notified.txt');
    expect(first.compareDocumentPosition(await card('touch older.txt')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("puts the prompt waiting in its Terminal before an older hand-off, so a tall card never hides it", async () => {
    const gate = ask('gate', { kind: 'sign_off', opened_seq: 4, opened_at: minutesAgo(10), session_id: AGENT.sessionId, work_item_id: AGENT.workItemId,
      handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true }, summary: 'Check the parser.' });
    const waiting = permission('waiting', 'touch factory-check.txt', { opened_seq: 9 });
    render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [gate, waiting] }} receipt={AGENT} />);
    const prompt = await card('touch factory-check.txt');
    expect(prompt.compareDocumentPosition(screen.getByText('Check the parser.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps one Terminal, and the focus in it, while a card opens and closes above it', async () => {
    const view = render(<FactoryAgentTab {...props} receipt={AGENT} />);
    const screenNode = await screen.findByTestId('terminal');
    screenNode.tabIndex = -1;
    screenNode.focus();
    view.rerender(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [permission('late', 'touch late.txt')] }} receipt={AGENT} />);
    expect(await screen.findByText('touch late.txt')).toBeVisible();
    view.rerender(<FactoryAgentTab {...props} receipt={AGENT} />);
    expect(screen.queryByText('touch late.txt')).toBeNull();
    expect(screen.getByTestId('terminal')).toBe(screenNode);
    expect(screenNode).toHaveFocus();
    expect(terminal.mounts).toBe(1);
  });
});
