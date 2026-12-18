import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostedAgentInfo } from '../../../../shared/factory-launch';
import { agent, snapshot, workItem } from './inboxFixtures';
import type { InboxAgent } from './inboxModel';

/* The terminal needs xterm and the chats read the sidecar, so each draws a
   stub that says what it got. The registry read is the test's to answer. */
vi.mock('../agent/AgentTerminal', () => ({
  AgentTerminal: ({ sessionId, focused }: { sessionId: string; focused?: boolean }) =>
    <div data-testid="terminal" data-session={sessionId} data-focused={String(focused)} />,
}));
vi.mock('../agent/HostedAgentChat', () => ({
  HostedAgentChat: ({ active, stepState, outlineRail, terminalPrompt, trustWait }: {
    active: boolean; stepState?: string | null; outlineRail?: boolean; terminalPrompt?: React.ReactNode;
    trustWait?: { projectId: string; folder: { target: string } } | null;
  }) =>
    <div data-testid="hosted-chat" data-active={String(active)} data-step-state={stepState ?? ''} data-rail={String(outlineRail)}
      data-trust-wait={trustWait ? `${trustWait.projectId}:${trustWait.folder.target}` : 'null'}>{terminalPrompt}</div>,
}));
vi.mock('../agent/HostedAgentComposer', () => ({ HostedAgentComposer: () => null }));
vi.mock('../agent/EngineAgentChat', () => ({
  EngineAgentChat: ({ active }: { active: boolean }) => <div data-testid="engine-chat" data-active={String(active)} />,
  EngineAgentRecordsDeleted: () => <p>Records deleted</p>,
}));
vi.mock('../agent/AntonAgentChat', () => ({ AntonAgentChat: () => <div data-testid="anton-chat" /> }));
vi.mock('../queue/SendQueueList', () => ({ SendQueueList: () => <div data-testid="queue" /> }));
vi.mock('../start/WorktreeCheck', () => ({ useWorktreeAuthority: () => ({ call: undefined, refresh: () => {} }), ReclaimWorktree: () => null }));
vi.mock('../agent/useSessionEvents', () => ({
  useSessionEvents: () => ({ events: [], loaded: true, error: false, unavailable: false, syncedAt: null, retry: () => {} }),
}));
vi.mock('../agent/useHostedAgent', () => ({ useHostedAgent: vi.fn(), showSession: vi.fn(() => () => {}) }));
/* Answer shows only where Cowork records Claude Code's trust: Cowork's
   desktop app, off Windows. */
vi.mock('../projects/useClaudeTrust', async actual => ({
  ...await actual<typeof import('../projects/useClaudeTrust')>(), recordsClaudeTrust: () => true,
}));

import { useHostedAgent } from '../agent/useHostedAgent';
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
  vi.mocked(useHostedAgent).mockReset();
  vi.mocked(useHostedAgent).mockReturnValue({ hosted, registry: 'loaded', retry: () => {}, readAgain: () => {} });
});

describe("a work item's session window", () => {
  it('renders nothing while the work item has no agent', () => {
    const view = render(session({ agent: undefined }));
    expect(view.container).toBeEmptyDOMElement();
  });

  it('names the harness, the model, the effort and the folder with its branch on one line over the window', () => {
    render(session());
    expect(infoLine()).toHaveTextContent(/^Claude Code 2\.1\.337 · Opus 5\.5 · xhigh · \/work\/fix-flaky-login-test \(fix\/flaky-login-test\)/);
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

  it("names the folder a Claude Code agent waits to trust in its Chat, and offers Answer only for one the Project's question answers", () => {
    const folder = {
      kind: 'repository', target: 'res_anton', name: 'mindsdb/anton', folder: '/Users/me/wt/anton', library: false, working: true, answerable: true,
    } as const;
    const waiting = (answerable: boolean): InboxAgent => ({
      ...build, state: 'waiting_on_trust', group: 'needs_you', line_code: 'waiting_on_trust',
      line_args: { ...build.line_args, trust_folder: { ...folder, answerable }, more_folders: 2 },
    });
    const view = render(session({ agent: waiting(true), view: 'chat' }));
    const chat = screen.getByTestId('hosted-chat');
    expect(within(chat).getByText('Waiting to trust mindsdb/anton and 2 more folders')).toBeVisible();
    expect(chat).toHaveAttribute('data-trust-wait', `${build.project_id}:res_anton`);
    view.rerender(session({ agent: waiting(false), view: 'chat' }));
    expect(screen.getByTestId('hosted-chat')).toHaveAttribute('data-trust-wait', 'null');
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
    expect(infoLine()).toHaveTextContent(/^Claude Code 2\.1\.337/);
  });

  it.each(['terminal', 'chat'] as const)("shows an engine agent's chat in the window on the %s view, with no terminal", view => {
    vi.mocked(useHostedAgent).mockReturnValue({ hosted: null, registry: 'loaded', retry: () => {}, readAgain: () => {} });
    const engine = agent(SESSION, item.id, { harness: 'codex_engine', pick: { model: 'gpt-sol-6-1', effort: 'high' } });
    render(session({ agent: engine, view }));
    const frame = box() as HTMLElement;
    expect(frame).toHaveAttribute('data-view', 'chat');
    expect(within(frame).getByTestId('engine-chat')).toHaveAttribute('data-active', 'true');
    expect(screen.queryByTestId('terminal')).toBeNull();
    expect(screen.queryByTestId('queue')).toBeNull();
    /* The registry never lists an engine agent, so the window reads none for it. */
    expect(useHostedAgent).toHaveBeenLastCalledWith(null, false);
    expect(infoLine()).toHaveTextContent(/^Codex · MindsHub · .+ · High · fix\/flaky-login-test$/);
  });

  it("says the terminal is unavailable in the window when desktop main holds no tab of the agent", () => {
    vi.mocked(useHostedAgent).mockReturnValue({ hosted: null, registry: 'loaded', retry: () => {}, readAgain: () => {} });
    render(session());
    expect(within(box() as HTMLElement).getByRole('status')).toHaveTextContent('This agent’s Terminal is unavailable.');
  });
});
