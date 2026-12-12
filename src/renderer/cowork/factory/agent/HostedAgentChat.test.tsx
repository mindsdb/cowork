import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionEvent, SessionEventCutField, ToolUsedData, TurnStartedData } from '../../../../shared/factory-contract';
import { factoryLaunch } from '../../../platform/host';

vi.mock('./useSessionEvents', () => ({ useSessionEvents: vi.fn() }));
import { useSessionEvents, type SessionEvents } from './useSessionEvents';
import { HostedAgentChat, type HostedAgentChatProps } from './HostedAgentChat';

const AT = '2026-12-12T15:04:00Z';

function envelope(seq: number, partial_fields: SessionEventCutField[] = [], source = 'hook') {
  return { seq, at: AT, session_id: 's1', harness: 'claude_code', source, prompt_id: null, partial_fields };
}

function started(seq: number, data: Partial<TurnStartedData>, partial: SessionEventCutField[] = []): SessionEvent {
  return { ...envelope(seq, partial), kind: 'turn.started', data: { turn_index: seq, opened_by: 'user', prompt: null, spans: [], command: null, ...data } };
}

function tool(seq: number, data: Partial<ToolUsedData>, partial: SessionEventCutField[] = [], source = 'hook'): SessionEvent {
  return { ...envelope(seq, partial, source), kind: 'tool.used', data: {
    tool_name: 'Bash', tool_use_id: `t${seq}`, success: true, input: null, output: null, from_agent: false, measurement_source: null, ...data,
  } };
}

function ended(seq: number, reply: string | null, partial: SessionEventCutField[] = []): SessionEvent {
  return { ...envelope(seq, partial), kind: 'turn.ended', data: {
    turn_index: 1, reason: 'stop', reply, historical: false, phantom: false, restored: false,
  } };
}

const retry = vi.fn();

function history(state: Partial<SessionEvents>) {
  vi.mocked(useSessionEvents).mockReturnValue({
    events: [], loaded: true, error: false, unavailable: false, syncedAt: Date.parse(AT), retry, ...state,
  });
}

const onOpenTerminal = vi.fn();
const props: HostedAgentChatProps = {
  sessionId: 's1', harness: 'claude_code', agentName: 'Build', watchLevel: 'full', recordsDeleted: false, active: true, onOpenTerminal,
};

let write: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  retry.mockReset();
  onOpenTerminal.mockReset();
  vi.mocked(useSessionEvents).mockReset();
  write = vi.spyOn(factoryLaunch, 'write');
});
afterEach(() => { write.mockRestore(); });

describe("a hosted agent's Chat", () => {
  it('follows its events only while it shows, and passes the row’s records-deleted flag', () => {
    history({});
    const view = render(<HostedAgentChat {...props} recordsDeleted active />);
    expect(useSessionEvents).toHaveBeenLastCalledWith('s1', { active: true, recordsDeleted: true });
    view.rerender(<HostedAgentChat {...props} active={false} />);
    expect(useSessionEvents).toHaveBeenLastCalledWith('s1', { active: false, recordsDeleted: false });
  });

  it('shows placeholder turns while its first read runs', () => {
    history({ loaded: false });
    render(<HostedAgentChat {...props} />);
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(status).toHaveTextContent('Loading this agent’s chat…');
    expect(status.querySelectorAll('.collection-shimmer').length).toBeGreaterThan(0);
  });

  it('says a first read failed, with Retry, when it holds nothing', async () => {
    /* Gated on the history held, not on a time: a reload after a records delete holds none. */
    history({ loaded: false, error: true, syncedAt: Date.parse(AT) });
    render(<HostedAgentChat {...props} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Couldn’t load this agent’s chat.');
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledOnce();
    expect(screen.queryByText(/Reconnecting/)).toBeNull();
  });

  it('keeps the history it holds through a failed read, with the time it was last current', () => {
    history({ error: true, syncedAt: Date.parse(AT), events: [started(1, { prompt: 'Fix the flake' })] });
    render(<HostedAgentChat {...props} />);
    expect(screen.getByText('Fix the flake')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent(/^Reconnecting… this chat as of \d{1,2}:04/);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says the Chat is not on this build when the route is missing', () => {
    history({ loaded: false, unavailable: true });
    render(<HostedAgentChat {...props} />);
    expect(screen.getByText('Chat: not on this build yet')).toBeVisible();
    expect(screen.queryByText(/No prompts yet/)).toBeNull();
  });

  it('says an empty session has no prompts yet, under a new conversation divider', () => {
    history({ events: [{ ...envelope(1), kind: 'conversation.started', data: { opened_by: 'startup' } }] });
    render(<HostedAgentChat {...props} />);
    expect(screen.getByText('New conversation')).toBeVisible();
    expect(screen.getByText('No prompts yet. What you type in the Terminal shows here.')).toBeVisible();
  });

  it('draws prompts as bubbles keyed by seq, Cowork lines, steps, replies and marks, in seq order', async () => {
    history({ events: [
      started(1, { prompt: 'Look at these notes', spans: [{ start: 0, end: 19, origin: 'tray_fence' }] }),
      tool(2, { tool_name: 'Bash', input: { command: 'npm test' }, output: '3 passed', success: false }),
      tool(3, { tool_name: 'Read', input: { file_path: 'src/app.ts' }, from_agent: true }),
      tool(4, { tool_name: 'Grep', tool_use_id: 'otel-only' }, [], 'otel'),
      { ...envelope(5), kind: 'compacted', data: { trigger: 'auto' } },
      ended(6, 'Fixed **the flake**.'),
      started(7, { opened_by: 'wrap_up', prompt: 'Write your resume card, then stop.' }),
      started(8, { opened_by: 'user', prompt: null }),
      started(9, { opened_by: 'peer_message', prompt: 'Review says hi' }),
    ] });
    const view = render(<HostedAgentChat {...props} />);
    const bubble = view.container.querySelector('[data-seq="1"]')!;
    expect(within(bubble as HTMLElement).getByText('Look at these notes')).toBeVisible();
    expect(within(bubble as HTMLElement).getByText('From the Library tray')).toBeVisible();
    expect([...view.container.querySelectorAll('[data-seq]')].map(node => node.getAttribute('data-seq')))
      .toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9']);

    const bash = screen.getByRole('button', { name: /Bash npm test/ });
    expect(bash).toHaveTextContent('Failed');
    await userEvent.click(bash);
    expect(screen.getByText('3 passed')).toBeVisible();
    expect(view.container.querySelector('[data-seq="3"]')).toHaveTextContent('subagent');
    /* An otel-only step shows its name and nothing to open. */
    const otel = view.container.querySelector('[data-seq="4"]')!;
    expect(otel).toHaveTextContent('Grep');
    expect(within(otel as HTMLElement).queryByRole('button')).toBeNull();

    expect(screen.getByText('Context compacted')).toBeVisible();
    const reply = screen.getByRole('article', { name: 'Build’s reply' });
    expect(within(reply).getByText('the flake').tagName).toBe('STRONG');
    expect(reply).toHaveTextContent(/Done/);
    expect(screen.getByText('Stop asked Build to write its note')).toBeVisible();
    expect(screen.queryByText('Write your resume card, then stop.')).toBeNull();
    expect(screen.getByText('A turn Cowork saw without its prompt')).toBeVisible();
    expect(screen.getByText('Another agent’s message opened this turn')).toBeVisible();
    expect(screen.getByText('Review says hi')).toBeVisible();
  });

  it("says a Codex tab's replies show in its terminal when its Stop carries none", () => {
    history({ events: [started(1, { prompt: 'Go' }), ended(2, null)] });
    render(<HostedAgentChat {...props} harness="codex_tab" />);
    expect(screen.getByText('replies show in the terminal')).toBeVisible();
  });

  it("puts each note under its item, and each note's Open Terminal only selects the Terminal", async () => {
    history({ events: [
      started(1, { prompt: 'A long prompt' }, ['prompt']),
      tool(2, { input: { file_path: 'a.ts' }, output: 'lots' }, ['input', 'output']),
      tool(3, { tool_name: 'AskUserQuestion', input: { answer_chars: [4] } }),
      tool(4, { input: { command: '[redacted]' }, output: '[redacted]' }),
      ended(5, 'A long reply', ['reply']),
    ] });
    const view = render(<HostedAgentChat {...props} />);
    const notes = {
      1: ['Showing the first 8,192 characters of this prompt. The rest is in the Terminal: press Ctrl+O there.'],
      2: ['Showing the start of this input. The rest is in the Terminal: press Ctrl+O there.',
        'Showing the first 8 KiB of this output, redacted. The full output is in the Terminal: press Ctrl+O there.'],
      3: ['Cowork keeps only the answer’s length. The answer is in the Terminal.'],
      4: ['Cowork didn’t store this command or its output. They’re in the Terminal.'],
      5: ['Showing the first 8,192 characters of this reply. The rest is in the Terminal: press Ctrl+O there.'],
    };
    for (const [seq, lines] of Object.entries(notes)) {
      const item = view.container.querySelector(`[data-seq="${seq}"]`) as HTMLElement;
      for (const line of lines) expect(within(item).getByText(line, { exact: false })).toBeVisible();
    }
    const links = screen.getAllByRole('button', { name: 'Open Terminal' });
    expect(links).toHaveLength(6);
    for (const link of links) await userEvent.click(link);
    expect(onOpenTerminal).toHaveBeenCalledTimes(6);
    expect(write).not.toHaveBeenCalled();
  });

  it.each([
    ['claude_code', 'agent_list', 'chat view unavailable: watching from Claude Code’s agent view'],
    ['codex_tab', 'telemetry', 'chat view unavailable: watching from telemetry'],
    ['codex_tab', 'none', 'terminal only · chat view and cost unavailable'],
  ] as const)('says above the history what a %s agent at %s watch can’t show, and keeps the history', (harness, watchLevel, line) => {
    history({ events: [started(1, { prompt: 'Still here' })] });
    render(<HostedAgentChat {...props} harness={harness} watchLevel={watchLevel} />);
    const degraded = screen.getByText(line);
    expect(degraded).toBeVisible();
    expect(degraded.compareDocumentPosition(screen.getByText('Still here')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it.each([
    ['claude_code', 'full'], ['claude_code', 'none'], ['claude_code', null], ['codex_tab', 'full'], ['codex_tab', 'agent_list'], ['claude_code', 'telemetry'],
  ] as const)('shows no degraded line for a %s agent at %s watch', (harness, watchLevel) => {
    history({ events: [] });
    render(<HostedAgentChat {...props} harness={harness} watchLevel={watchLevel} />);
    expect(screen.queryByText(/chat view unavailable|chat view and cost unavailable/)).toBeNull();
  });
});
