import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionEvent, TurnOpener } from '../../../../shared/factory-contract';
import type { HostedAgentInfo } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';
import { agent, snapshot, workItem } from './inboxFixtures';
import type { InboxAgent } from './inboxModel';

/* The terminal needs xterm and the chats read the sidecar, so each draws a
   stub that says what it got. The registry read is the test's to answer. */
vi.mock('../agent/AgentTerminal', () => ({
  AgentTerminal: ({ sessionId, focused }: { sessionId: string; focused?: boolean }) =>
    <div data-testid="terminal" data-session={sessionId} data-focused={String(focused)} />,
}));
vi.mock('../agent/HostedAgentChat', () => ({
  HostedAgentChat: ({ active, stepState, stopState, outlineRail, terminalPrompt, trustWait, footer }: {
    active: boolean; stepState?: string | null; stopState?: string | null; outlineRail?: boolean; terminalPrompt?: ReactNode; footer?: ReactNode;
    trustWait?: { projectId: string; folder: { target: string } } | null;
  }) =>
    <div data-testid="hosted-chat" data-active={String(active)} data-step-state={stepState ?? ''} data-stop-state={stopState ?? ''} data-rail={String(outlineRail)}
      data-trust-wait={trustWait ? `${trustWait.projectId}:${trustWait.folder.target}` : 'null'}>{terminalPrompt}{footer}</div>,
}));
/* The composer records the props it got, so a test reads whether it takes sends. */
vi.mock('../agent/HostedAgentComposer', () => ({ HostedAgentComposer: vi.fn(() => null) }));
vi.mock('../agent/EngineAgentChat', () => ({
  EngineAgentChat: ({ active }: { active: boolean }) => <div data-testid="engine-chat" data-active={String(active)} />,
  EngineAgentRecordsDeleted: () => <p>Records deleted</p>,
}));
vi.mock('../agent/AntonAgentChat', () => ({ AntonAgentChat: () => <div data-testid="anton-chat" /> }));
vi.mock('../queue/SendQueueList', () => ({ SendQueueList: () => <div data-testid="queue" /> }));
vi.mock('../start/WorktreeCheck', () => ({ useWorktreeAuthority: () => ({ call: undefined, refresh: () => {} }), ReclaimWorktree: () => null }));
const sessionEvents = vi.hoisted(() => ({ events: [] as SessionEvent[] }));
vi.mock('../agent/useSessionEvents', () => ({
  useSessionEvents: () => ({ events: sessionEvents.events, loaded: true, error: false, unavailable: false, syncedAt: null, retry: () => {} }),
}));
vi.mock('../agent/useHostedAgent', () => ({ useHostedAgent: vi.fn(), showSession: vi.fn(() => () => {}) }));
/* Answer shows only where Cowork records Claude Code's trust: Cowork's
   desktop app, off Windows. */
vi.mock('../projects/useClaudeTrust', async actual => ({
  ...await actual<typeof import('../projects/useClaudeTrust')>(), recordsClaudeTrust: () => true,
}));

import { HostedAgentComposer } from '../agent/HostedAgentComposer';
import { showSession, useHostedAgent } from '../agent/useHostedAgent';
import { WorkItemSession, type WorkItemSessionProps } from './WorkItemSession';

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';
const item = workItem(12, { branch: 'fix/flaky-login-test' });
const build = agent(SESSION, item.id, { state: 'needs_you', group: 'needs_you' });
const hosted: HostedAgentInfo = {
  sessionId: SESSION, launchSeq: 41, name: 'Build', flowAgent: 'build', workItemId: item.id, harness: 'claude_code',
  cliVersion: '2.1.337', model: 'claude-opus-5-5', effort: 'xhigh', ultracode: false, permissionMode: null,
  cwd: '/work/fix-flaky-login-test', commit: null, running: true, exitCode: null,
};
const load = { loading: false, failed: false, snapshot: snapshot(), retry: () => {} };

function session(props: Partial<WorkItemSessionProps> & { agent?: InboxAgent | undefined } = {}) {
  return <WorkItemSession item={item} agent={build} view="terminal" active load={load} models={undefined} {...props} />;
}

const box = () => document.querySelector('.factory-wi-session__window');
const infoLine = () => document.querySelector('.factory-wi-session > .factory-agent__line');

beforeEach(() => {
  sessionEvents.events = [];
  vi.mocked(useHostedAgent).mockReset();
  vi.mocked(useHostedAgent).mockReturnValue({ hosted, registry: 'loaded', starting: false, restarted: false, retry: () => {}, readAgain: () => {} });
  vi.mocked(HostedAgentComposer).mockClear();
  vi.mocked(showSession).mockReset();
  vi.mocked(showSession).mockImplementation(() => () => {});
});
afterEach(() => { vi.restoreAllMocks(); });

/* The registry read as the window makes it, over desktop main's factoryLaunch. */
async function readRegistry() {
  const actual = await vi.importActual<typeof import('../agent/useHostedAgent')>('../agent/useHostedAgent');
  vi.mocked(useHostedAgent).mockImplementation(actual.useHostedAgent);
}

/* The `live` the chat's composer got last. */
const composerLive = () => vi.mocked(HostedAgentComposer).mock.lastCall?.[0].live;

describe("a work item's session window", () => {
  it('renders nothing while the work item has no agent', () => {
    const view = render(session({ agent: undefined }));
    expect(view.container).toBeEmptyDOMElement();
  });

  it('names the harness, the model, the effort, the version and the folder with its branch on one line over the window', () => {
    render(session());
    expect(infoLine()).toHaveTextContent(/^Claude · your sign-inOpus 5\.5HighClaude Code 2\.1\.337 · \/work\/fix-flaky-login-test \(fix\/flaky-login-test\)/);
    /* The line sits over the box, never inside it. */
    expect(box()?.contains(infoLine())).toBe(false);
  });

  it("shows the terminal alone in the window, with no ask, notice or queue over it, and the queue under it", () => {
    render(session());
    const frame = box() as HTMLElement;
    expect(frame).toHaveAttribute('data-view', 'terminal');
    const terminal = within(frame).getByTestId('terminal');
    expect(terminal).toHaveAttribute('data-focused', 'true');
    /* The terminal's pane holds the terminal and nothing else. */
    expect(terminal.parentElement?.children).toHaveLength(1);
    expect(within(frame).queryByRole('status')).toBeNull();
    expect(within(frame).queryByRole('alert')).toBeNull();
    expect(within(frame).queryByTestId('queue')).toBeNull();
    const queue = screen.getByTestId('queue');
    expect(frame.compareDocumentPosition(queue) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    /* The chat stays mounted, hidden, and reads nothing while it hides. */
    expect(screen.getByTestId('hosted-chat').closest('[hidden]')).not.toBeNull();
    expect(screen.getByTestId('hosted-chat')).toHaveAttribute('data-active', 'false');
  });

  it('keeps the queue first in the foot, over the lines that show only while they apply', () => {
    vi.mocked(useHostedAgent).mockReturnValue({
      hosted: { ...hosted, planRestart: { effort: 'high', ultracode: false } }, registry: 'loaded', starting: true, restarted: false, retry: () => {}, readAgain: () => {},
    });
    render(session());
    const foot = document.querySelector('.factory-wi-session__foot') as HTMLElement;
    expect(foot.firstElementChild).toBe(screen.getByTestId('queue'));
    expect(within(foot).getByRole('status')).toBeInTheDocument();
    expect(screen.queryByText('Starting Build…')).toBeNull();
  });

  it("names the folder a Claude Code agent waits to trust in its Chat, and offers Answer only while the Project's question answers one", () => {
    const folder = {
      kind: 'repository', target: 'res_anton', name: 'mindsdb/anton', folder: '/Users/me/wt/anton', library: false, working: true, answerable: true,
    } as const;
    const waiting = (answerable: boolean, answerable_any: boolean): InboxAgent => ({
      ...build, state: 'waiting_on_trust', group: 'needs_you', line_code: 'waiting_on_trust',
      line_args: { ...build.line_args, trust_folder: { ...folder, answerable }, more_folders: 2, answerable_any },
    });
    const view = render(session({ agent: waiting(true, true), view: 'chat' }));
    const chat = screen.getByTestId('hosted-chat');
    expect(within(chat).getByText('Needs you to trust mindsdb/anton and 2 more folders')).toBeVisible();
    expect(chat).toHaveAttribute('data-trust-wait', `${build.project_id}:res_anton`);
    /* The question answers a later folder, though not the first. */
    view.rerender(session({ agent: waiting(false, true), view: 'chat' }));
    expect(screen.getByTestId('hosted-chat')).toHaveAttribute('data-trust-wait', `${build.project_id}:res_anton`);
    view.rerender(session({ agent: waiting(false, false), view: 'chat' }));
    expect(screen.getByTestId('hosted-chat')).toHaveAttribute('data-trust-wait', 'null');
  });

  it('tells the chat a stop nobody approved is Stopped once the agent is done, and the plain state while it runs, pauses or rests', () => {
    const states = (row: InboxAgent) => {
      const view = render(session({ view: 'chat', agent: row }));
      const chat = screen.getByTestId('hosted-chat');
      const read = [chat.dataset.stepState, chat.dataset.stopState];
      view.unmount();
      return read;
    };
    expect(states({ ...build, state: 'done', group: 'ended' })).toEqual(['Done', 'Stopped']);
    expect(states(build)).toEqual(['Needs you', 'Needs you']);
    expect(states({ ...build, state: 'stopping', group: 'working', line_code: 'stopping_wrap_up' })).toEqual(['Pausing', 'Pausing']);
    expect(states({ ...build, state: 'stopped', group: 'stopped', line_code: 'stopped_wrote_note' })).toEqual(['Paused', 'Paused']);
    expect(states({ ...build, state: 'stopped', group: 'stopped', line_code: 'stopped_no_note' })).toEqual(['Stopped', 'Stopped']);
  });

  it('shows the chat in the same box on the Chat view, and keeps the terminal mounted under it, hidden', () => {
    const view = render(session());
    const frame = box();
    view.rerender(session({ view: 'chat' }));
    expect(box()).toBe(frame);
    expect(frame).toHaveAttribute('data-view', 'chat');
    const chat = within(frame as HTMLElement).getByTestId('hosted-chat');
    expect(chat.closest('[hidden]')).toBeNull();
    expect(chat).toHaveAttribute('data-active', 'true');
    /* Its current step reads the agent's state, and no Prompts rail shows. */
    expect(chat).toHaveAttribute('data-step-state', 'Needs you');
    expect(chat).toHaveAttribute('data-rail', 'false');
    const terminal = screen.getByTestId('terminal');
    expect(terminal.closest('[hidden]')).not.toBeNull();
    expect(terminal).toHaveAttribute('data-focused', 'false');
    /* The chat's composer holds its own queue. */
    expect(screen.queryByTestId('queue')).toBeNull();
    /* The info line reads the same on both views. */
    expect(infoLine()).toHaveTextContent(/^Claude · your sign-inOpus 5\.5HighClaude Code 2\.1\.337/);
  });

  it.each(['terminal', 'chat'] as const)("shows an engine agent's chat in the window on the %s view, with no terminal", view => {
    vi.mocked(useHostedAgent).mockReturnValue({ hosted: null, registry: 'loaded', starting: false, restarted: false, retry: () => {}, readAgain: () => {} });
    const engine = agent(SESSION, item.id, { harness: 'codex_engine', pick: { model: 'gpt-sol-6-1', effort: 'high' } });
    render(session({ agent: engine, view }));
    const frame = box() as HTMLElement;
    expect(frame).toHaveAttribute('data-view', 'chat');
    expect(within(frame).getByTestId('engine-chat')).toHaveAttribute('data-active', 'true');
    expect(screen.queryByTestId('terminal')).toBeNull();
    expect(screen.queryByTestId('queue')).toBeNull();
    /* The registry never lists an engine agent, so the window reads none for it. */
    expect(useHostedAgent).toHaveBeenLastCalledWith(null, false, null, null, undefined, false);
    expect(infoLine()).toHaveTextContent(/^Codex · MindsHub · .+ · High · fix\/flaky-login-test$/);
  });

  /* Build runs on the launch at seq 41, whose go desktop main didn't type.
     Another session's message starts a turn and leaves the go held. */
  it("keeps a plan's go that Cowork didn't type while only another session's message started a turn in its launch, and clears it on the next prompt", () => {
    const GO = 'Your plan is approved. Go on to Code.';
    const NOTE = /paste this line there/;
    const turn = (seq: number, opened_by: TurnOpener): SessionEvent => ({
      seq, at: '2026-12-15T12:00:00Z', session_id: SESSION, harness: 'claude_code', source: 'hook', prompt_id: null, partial_fields: [],
      kind: 'turn.started', data: { turn_index: 1, opened_by, prompt: 'Hello', spans: [], command: null },
    });
    vi.mocked(useHostedAgent).mockReturnValue({ hosted: { ...hosted, untypedPlanGo: GO }, registry: 'loaded', starting: false, restarted: false, retry: () => {}, readAgain: () => {} });
    sessionEvents.events = [turn(30, 'user')];
    const view = render(session());
    expect(screen.getByText(NOTE)).toBeVisible();
    sessionEvents.events = [turn(30, 'user'), turn(44, 'peer_message')];
    view.rerender(session());
    expect(screen.getByText(NOTE)).toBeVisible();
    expect(screen.getByText(GO)).toBeVisible();
    sessionEvents.events = [turn(30, 'user'), turn(44, 'peer_message'), turn(50, 'user')];
    view.rerender(session());
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it.each(['claude_code', 'codex_tab'] as const)('shows %s starting until desktop main opens its Terminal', harness => {
    const plan = agent(SESSION, item.id, { harness, flow_agent: 'start_work', name: 'Plan', launch_seq: 41 });
    vi.mocked(useHostedAgent).mockReturnValue({ hosted: null, registry: 'loading', starting: false, restarted: false, retry: vi.fn(), readAgain: vi.fn() });
    const view = render(session({ agent: plan, launching: true }));
    expect(within(box() as HTMLElement).getByRole('status')).toHaveTextContent('Starting Plan…');
    vi.mocked(useHostedAgent).mockReturnValue({ hosted: null, registry: 'loaded', starting: true, restarted: false, retry: vi.fn(), readAgain: vi.fn() });
    view.rerender(session({ agent: plan }));
    expect(within(box() as HTMLElement).getByRole('status')).toHaveTextContent('Starting Plan…');
    expect(screen.queryByRole('button', { name: 'Open Chat' })).toBeNull();
    expect(screen.queryByText(/unavailable/)).toBeNull();
    vi.mocked(useHostedAgent).mockReturnValue({ hosted: { ...hosted, harness }, registry: 'loaded', starting: false, restarted: false, retry: vi.fn(), readAgain: vi.fn() });
    view.rerender(session({ agent: plan }));
    expect(screen.getByTestId('terminal')).toBeVisible();
    expect(screen.queryByText('Starting Plan…')).toBeNull();
  });

  it('shows why the Terminal is empty and opens the work item’s Chat without resuming', async () => {
    const onViewChange = vi.fn();
    const stopped = agent(SESSION, item.id, { group: 'stopped', state: 'stopped', action_code: 'resume', launch_seq: 8 });
    vi.mocked(useHostedAgent).mockReturnValue({ hosted: null, registry: 'loaded', starting: false, restarted: true, retry: vi.fn(), readAgain: vi.fn() });
    const view = render(session({ agent: stopped, canResume: true, onViewChange }));
    expect(screen.getByText('Cowork doesn’t keep Build’s Terminal output across restarts.')).toBeVisible();
    expect(screen.getByText('Resume starts it again in a new Terminal.')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Open Chat' }));
    expect(onViewChange).toHaveBeenCalledExactlyOnceWith('chat');
    view.rerender(session({ agent: stopped, view: 'chat', onViewChange }));
    expect(screen.getByTestId('hosted-chat')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Open Chat' })).toBeNull();
  });

  it('gives a neutral reason for a missing tab and omits Resume when the transcript is gone', () => {
    const stopped = agent(SESSION, item.id, { group: 'stopped', state: 'stopped', line_code: 'transcript_missing', action_code: 'resume' });
    vi.mocked(useHostedAgent).mockReturnValue({ hosted: null, registry: 'loaded', starting: false, restarted: false, retry: vi.fn(), readAgain: vi.fn() });
    const view = render(session({ agent: stopped }));
    expect(screen.getByText('Build’s Terminal output isn’t on this computer.')).toBeVisible();
    expect(screen.getByText('Open Chat to read the saved conversation.')).toBeVisible();
    expect(screen.queryByText(/Resume starts/)).toBeNull();
    view.rerender(session({ agent: { ...stopped, records_deleted: true } }));
    expect(screen.queryByRole('button', { name: 'Open Chat' })).toBeNull();
  });

  it('explains a silent exit while keeping the tab for Resume, and preserves printed errors and silent running tabs', () => {
    const stopped = agent(SESSION, item.id, { group: 'stopped', state: 'stopped', action_code: 'resume' });
    const exited = { ...hosted, running: false, resumable: true, exitCode: 1 };
    const status = { hosted: exited, registry: 'loaded', starting: false, restarted: false, hasOutput: false, retry: vi.fn(), readAgain: vi.fn() } as const;
    vi.mocked(useHostedAgent).mockReturnValue(status);
    const view = render(session({ agent: stopped, canResume: true }));
    expect(screen.queryByTestId('terminal')).toBeNull();
    expect(screen.getByText('Build’s Terminal output isn’t on this computer.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Open Chat' })).toBeVisible();
    expect(vi.mocked(HostedAgentComposer).mock.lastCall?.[0]).toMatchObject({ picks: { control: 'on', running: false }, picksOnLine: true, live: true });
    vi.mocked(useHostedAgent).mockReturnValue({ ...status, hasOutput: true });
    view.rerender(session({ agent: stopped }));
    expect(screen.getByTestId('terminal')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Open Chat' })).toBeNull();
    vi.mocked(useHostedAgent).mockReturnValue({ ...status, hosted });
    view.rerender(session({ agent: stopped }));
    expect(screen.getByTestId('terminal')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Open Chat' })).toBeNull();
  });

  it.each(['opens', 'fails'])('keeps the previous Terminal and shows progress until Resume %s', result => {
    const stopped = agent(SESSION, item.id, { group: 'stopped', state: 'stopped', action_code: 'resume' });
    const exited = { ...hosted, running: false, resumable: true, exitCode: 1 };
    const status = { hosted: exited, registry: 'loaded', starting: true, restarted: false, hasOutput: true, retry: vi.fn(), readAgain: vi.fn() } as const;
    vi.mocked(useHostedAgent).mockReturnValue(status);
    const view = render(session({ agent: stopped }));
    const previous = screen.getByTestId('terminal');
    expect(previous).toBeVisible();
    expect(within(document.querySelector<HTMLElement>('.factory-wi-session__foot')!).getByRole('status')).toHaveTextContent('Starting Build…');
    const next = result === 'opens' ? { ...hosted, launchSeq: 42 } : exited;
    vi.mocked(useHostedAgent).mockReturnValue({ ...status, hosted: next, starting: false });
    view.rerender(session({ agent: stopped }));
    expect(screen.queryByText('Starting Build…')).toBeNull();
    expect(screen.getByTestId('terminal')).toBeVisible();
    if (result === 'opens') expect(screen.getByTestId('terminal')).not.toBe(previous);
    else expect(screen.getByTestId('terminal')).toBe(previous);
  });

  it('shows only Starting through pending Codex setup and defers to a confirmed setup on a newer desktop', () => {
    const tab = agent(SESSION, item.id, { harness: 'codex_tab', state: 'stopped', group: 'stopped', owes_start_line: true, launch_seq: 5 });
    const pending = { hosted: null, registry: 'loaded', starting: true, restarted: false, retry: vi.fn(), readAgain: vi.fn() } as const;
    const previous = factoryLaunch.agentStatus;
    factoryLaunch.agentStatus = vi.fn();
    try {
      vi.mocked(useHostedAgent).mockReturnValue(pending);
      const view = render(session({ agent: tab, launching: true }));
      expect(infoLine()).toBeNull();
      expect(screen.getByText('Starting Build…')).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
      vi.mocked(useHostedAgent).mockReturnValue({ ...pending, starting: false });
      view.rerender(session({ agent: tab, launching: true }));
      expect(screen.getByRole('button', { name: 'Start' })).toBeVisible();
      expect(screen.queryByText('Starting Build…')).toBeNull();
    } finally {
      factoryLaunch.agentStatus = previous;
    }
  });

  it('opens the agent page without a view callback and omits the Resume hint for a row without an action', async () => {
    const { onOpenFactoryAgentPage } = await import('../agent/agentPage');
    const opened = vi.fn();
    const off = onOpenFactoryAgentPage(opened);
    try {
      const tab = agent(SESSION, item.id, { state: 'stopped', group: 'stopped', action_code: null });
      vi.mocked(useHostedAgent).mockReturnValue({ hosted: null, registry: 'loaded', starting: false, restarted: false, retry: vi.fn(), readAgain: vi.fn() });
      render(session({ agent: tab }));
      expect(screen.queryByText(/Resume starts/)).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Open Chat' }));
      expect(opened).toHaveBeenCalledExactlyOnceWith(SESSION);
    } finally {
      off();
    }
  });

  it('reserves the new Terminal hint for stopped agents even when a restored Idle agent offers Resume', async () => {
    const { terminalCanResume } = await import('../agent/terminalState');
    const restored = agent(SESSION, item.id, { state: 'idle', group: 'idle', action_code: 'resume', line_code: 'interrupted_step' });
    expect(terminalCanResume(restored)).toBe(false);
  });

  it('keeps a local Start visible when an older desktop lists no tab yet', async () => {
    await readRegistry();
    vi.spyOn(factoryLaunch, 'agents').mockResolvedValue([]);
    const view = render(session({ launching: true }));
    await waitFor(() => expect(vi.mocked(useHostedAgent).mock.results.at(-1)?.value.registry).toBe('loaded'));
    expect(screen.getByText('Starting Build…')).toBeVisible();
    view.rerender(session({ launching: false }));
    expect(screen.queryByText('Starting Build…')).toBeNull();
  });

  it('uses a starting row on an older desktop after the local Start settles, until the tab opens', async () => {
    await readRegistry();
    vi.spyOn(factoryLaunch, 'agents').mockResolvedValue([]);
    const opened = vi.spyOn(factoryLaunch, 'onOpened');
    const pending = agent(SESSION, item.id, { state: 'starting', line_code: 'starting', launch_seq: 41 });
    render(session({ agent: pending }));
    expect(await screen.findByText('Starting Build…')).toBeVisible();
    expect(screen.queryByText(/unavailable/)).toBeNull();
    act(() => opened.mock.lastCall![0](hosted));
    expect(screen.getByTestId('terminal')).toBeVisible();
    expect(screen.queryByText('Starting Build…')).toBeNull();
  });

  it('honors a modern desktop ending a launch before the starting row changes', async () => {
    await readRegistry();
    const previous = factoryLaunch.agentStatus;
    factoryLaunch.agentStatus = async () => ({ hosted: null, starting: false, restarted: false });
    try {
      render(session({ agent: agent(SESSION, item.id, { state: 'starting', line_code: 'starting' }), launching: true }));
      expect(await screen.findByText('This agent’s Terminal is unavailable.')).toBeVisible();
      expect(screen.queryByText('Starting Build…')).toBeNull();
    } finally {
      factoryLaunch.agentStatus = previous;
    }
  });

  it("says the terminal is unavailable in the window when desktop main holds no tab of the agent", () => {
    vi.mocked(useHostedAgent).mockReturnValue({ hosted: null, registry: 'loaded', starting: false, restarted: false, retry: () => {}, readAgain: () => {} });
    render(session());
    expect(within(box() as HTMLElement).getByRole('status')).toHaveTextContent('This agent’s Terminal is unavailable.');
  });
  /* The page's pane holds the focus or not: the terminal takes focus only in the pane that holds it. */
  it.each([[false, 'false'], [true, 'true']] as const)("passes the pane's focused %s to the shown terminal as %s", (focused, shown) => {
    render(session({ active: true, view: 'terminal', focused }));
    expect(within(box() as HTMLElement).getByTestId('terminal')).toHaveAttribute('data-focused', shown);
  });

  /* A stopped agent can come back, so its composer takes a message meanwhile
     and queues it; an ended agent's composer takes none. */
  it("lets a stopped agent's composer take a message on the Chat view, which waits in the queue until it resumes", () => {
    const stopped = agent(SESSION, item.id, { state: 'stopped', group: 'stopped' });
    const exited: HostedAgentInfo = { ...hosted, running: false, exitCode: 0, resumable: true };
    vi.mocked(useHostedAgent).mockReturnValue({ hosted: exited, registry: 'loaded', starting: false, restarted: false, retry: () => {}, readAgain: () => {} });
    render(session({ agent: stopped, view: 'chat' }));
    expect(composerLive()).toBe(true);
  });

  it.each([true, false])("gives an ended agent's composer no sends, with its process running %s", running => {
    const ended = agent(SESSION, item.id, { state: 'done', group: 'ended' });
    const tab: HostedAgentInfo = { ...hosted, running, exitCode: running ? null : 0, resumable: true };
    vi.mocked(useHostedAgent).mockReturnValue({ hosted: tab, registry: 'loaded', starting: false, restarted: false, retry: () => {}, readAgain: () => {} });
    render(session({ agent: ended, view: 'chat' }));
    expect(composerLive()).toBe(false);
  });

  it('says the registry could not load, with Retry, which reads it again', async () => {
    await readRegistry();
    const agents = vi.spyOn(factoryLaunch, 'agents').mockRejectedValueOnce(new Error('main is gone')).mockResolvedValue([hosted]);
    render(session());
    const alert = await within(box() as HTMLElement).findByRole('alert');
    expect(agents).toHaveBeenCalledOnce();
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(agents).toHaveBeenCalledTimes(2);
    expect(await within(box() as HTMLElement).findByTestId('terminal')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says the terminal loads while the registry read runs', () => {
    vi.mocked(useHostedAgent).mockReturnValue({ hosted: null, registry: 'loading', starting: false, restarted: false, retry: () => {}, readAgain: () => {} });
    render(session());
    expect(within(box() as HTMLElement).getByRole('status')).toHaveTextContent('Loading');
    expect(screen.queryByTestId('terminal')).toBeNull();
  });

  it('tells desktop main the session shows while the window is active with a hosted agent, and releases it once the window hides', () => {
    const release = vi.fn();
    vi.mocked(showSession).mockImplementation(() => release);
    const view = render(session({ active: false }));
    expect(showSession).not.toHaveBeenCalled();
    view.rerender(session({ active: true }));
    expect(showSession).toHaveBeenCalledExactlyOnceWith(SESSION);
    expect(release).not.toHaveBeenCalled();
    view.rerender(session({ active: false }));
    expect(release).toHaveBeenCalledOnce();
    expect(showSession).toHaveBeenCalledOnce();
  });

  it('tells desktop main nothing shows while the registry holds no tab of the agent', () => {
    vi.mocked(useHostedAgent).mockReturnValue({ hosted: null, registry: 'loaded', starting: false, restarted: false, retry: () => {}, readAgain: () => {} });
    render(session({ active: true }));
    expect(showSession).not.toHaveBeenCalled();
  });
});
