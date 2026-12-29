import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeScrollBox, type FakeScrollBox } from '../../../../../tests/helpers/scrollBox';
import type { SessionEvent, SessionEventCutField, ToolUsedData, TurnStartedData } from '../../../../shared/factory-contract';
import { factoryLaunch } from '../../../platform/host';

vi.mock('./useSessionEvents', () => ({ useSessionEvents: vi.fn() }));
vi.mock('../../lib/clipboard', async actual => ({ ...await actual<typeof import('../../lib/clipboard')>(), copyText: vi.fn() }));
/* The question Answer opens is tested beside it (ClaudeTrustWait.test.tsx). */
vi.mock('../projects/ClaudeTrustWait', () => ({
  ClaudeTrustWaitQuestion: ({ projectId, sessionId, agentName, onClose }: {
    projectId: string; sessionId: string; agentName: string; onClose: () => void;
  }) => <div role="dialog" aria-label={`Question for ${agentName}`} data-project={projectId} data-session={sessionId}>
    <button type="button" onClick={onClose}>Close question</button>
  </div>,
}));
import { copyText } from '../../lib/clipboard';
import { useSessionEvents, type SessionEvents } from './useSessionEvents';
import { HostedAgentChat, type HostedAgentChatProps } from './HostedAgentChat';

const AT = '2026-12-12T15:04:00Z';

/* The declarations of hosted-chat.css's top-level rule for `selector`. */
const css = readFileSync(resolve(process.cwd(), 'src/renderer/cowork/factory/agent/hosted-chat.css'), 'utf8');
const rule = (selector: string) => new RegExp(`(^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(css)?.[2] ?? '';

function envelope(seq: number, partial_fields: SessionEventCutField[] = [], source = 'hook') {
  return { seq, at: AT, session_id: 's1', harness: 'claude_code', source, prompt_id: null, partial_fields };
}

function started(seq: number, data: Partial<TurnStartedData>, partial: SessionEventCutField[] = []): SessionEvent {
  return { ...envelope(seq, partial), kind: 'turn.started', data: { turn_index: seq, opened_by: 'user', prompt: null, spans: [], command: null, ...data } };
}

function tool(seq: number, data: Partial<ToolUsedData>, partial: SessionEventCutField[] = [], source = 'hook'): SessionEvent {
  return { ...envelope(seq, partial, source), kind: 'tool.used', data: {
    tool_name: 'Bash', tool_use_id: `t${seq}`, turn_index: null, success: true, input: null, output: null, from_agent: false, measurement_source: null,
    ...data,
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
  sessionId: 's1', harness: 'claude_code', agentName: 'Build', watchLevel: 'full', watchCause: null, terminalPrompt: null, trustWait: null, recordsDeleted: false,
  store: null, active: true, onOpenTerminal,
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
  it('follows its events only while it shows, and passes the row’s records-deleted flag and the store position', () => {
    history({});
    const store = { epoch: 2, as_of_seq: 40 };
    const view = render(<HostedAgentChat {...props} recordsDeleted store={store} active />);
    expect(useSessionEvents).toHaveBeenLastCalledWith('s1', { active: true, recordsDeleted: true, store });
    view.rerender(<HostedAgentChat {...props} active={false} />);
    expect(useSessionEvents).toHaveBeenLastCalledWith('s1', { active: false, recordsDeleted: false, store: null });
    /* Before the row loads, the flag is unknown, never false. */
    view.rerender(<HostedAgentChat {...props} recordsDeleted={null} />);
    expect(useSessionEvents).toHaveBeenLastCalledWith('s1', { active: true, recordsDeleted: null, store: null });
  });

  it('keeps the draft slot available during a failed read and puts it after replies when history loads', async () => {
    history({ loaded: false, error: true });
    const draftSlot = vi.fn<(node: HTMLDivElement | null) => void>();
    const view = render(<HostedAgentChat {...props} draftSlot={draftSlot} />);
    const fallback = draftSlot.mock.lastCall?.[0];
    expect(fallback?.parentElement).toContainElement(screen.getByRole('alert'));
    history({ events: [ended(4, 'Here is the draft.')] });
    view.rerender(<HostedAgentChat {...props} draftSlot={draftSlot} />);
    const reply = await screen.findByText('Here is the draft.');
    const slot = draftSlot.mock.lastCall?.[0];
    expect(slot).toBe(fallback);
    expect(slot?.closest('.chat-column')).toContainElement(reply);
    expect(reply.compareDocumentPosition(slot!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows placeholder turns while its first read runs', () => {
    history({ loaded: false });
    render(<HostedAgentChat {...props} />);
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(status).toHaveTextContent('Loading this agent’s chat…');
    /* R14-AgentChat-States' two turns: a prompt bar and two reply lines each. */
    expect([...status.querySelectorAll('.factory-chat__placeholder')].map(turn => turn.children.length)).toEqual([3, 3]);
    expect(status.querySelectorAll('.factory-chat__bar:not(.collection-shimmer)')).toHaveLength(0);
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

  /* happy-dom does no layout, so the rule is locked as written. */
  it.each([
    ['a failed read', { loaded: false, error: true }, '.factory-chat__failed'],
    ['the first read', { loaded: false }, '.factory-chat__placeholders'],
    ['a missing route', { loaded: false, unavailable: true }, '.factory-agent-tab__empty'],
  ] as const)('fills the room over the composer through %s, so the composer stays at the foot', (_state, read, stand) => {
    history(read);
    const view = render(<HostedAgentChat {...props} footer={<footer data-testid="composer" />} />);
    const fill = '.factory-hosted-chat__main > :is(.factory-chat__failed, .factory-chat__placeholders, .factory-agent-tab__empty)';
    const body = view.container.querySelector(fill);
    expect(body).toBe(view.container.querySelector(stand));
    expect(body?.nextElementSibling).toBe(screen.getByTestId('composer'));
    expect(rule(fill)).toMatch(/flex: 1 1 auto;\s+min-height: 0;\s+overflow-y: auto;/);
    /* A grid that fills would otherwise stretch its rows apart. */
    expect(rule('.factory-chat__placeholders')).toMatch(/align-content: start;/);
  });

  it('keeps the history it holds through a failed read, with the time it was last current', () => {
    history({ error: true, syncedAt: Date.parse(AT), events: [started(1, { prompt: 'Fix the flake' })] });
    render(<HostedAgentChat {...props} />);
    expect(within(screen.getByRole('log')).getByText('Fix the flake')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent(/^Reconnecting… this chat as of \d{1,2}:04/);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says the Chat is not on this build when the route is missing', () => {
    history({ loaded: false, unavailable: true });
    render(<HostedAgentChat {...props} />);
    expect(screen.getByText('Chat: not on this build yet')).toBeVisible();
    expect(screen.queryByText(/No prompts yet/)).toBeNull();
  });

  it('says an empty session has no prompts yet, alone, with no divider above it', () => {
    history({ events: [{ ...envelope(1), kind: 'conversation.started', data: { opened_by: 'startup' } }] });
    render(<HostedAgentChat {...props} harness="codex_tab" />);
    expect(screen.getByText('No prompts yet. What you type in the Terminal shows here.')).toBeVisible();
    expect(screen.queryByText('New conversation')).toBeNull();
    /* A Codex tab's folder question opens an ask, so its empty line names none. */
    expect(screen.queryByText(/trust this folder/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open Terminal' })).toBeNull();
  });

  it("says, until Claude Code's first prompt, that its folder question shows in the Terminal, with Open Terminal", async () => {
    history({ events: [{ ...envelope(1), kind: 'conversation.started', data: { opened_by: 'startup' } }] });
    const view = render(<HostedAgentChat {...props} />);
    const line = view.container.querySelector('.factory-chat__empty')!;
    expect(line).toHaveTextContent('No prompts yet. What you type in the Terminal shows here. '
      + 'If Claude Code asks whether to trust this folder, the question shows in the Terminal. Open Terminal');
    await userEvent.click(within(line as HTMLElement).getByRole('button', { name: 'Open Terminal' }));
    expect(onOpenTerminal).toHaveBeenCalledOnce();
    expect(write).not.toHaveBeenCalled();
    /* A first turn ends it, even a compact one the Chat doesn't show. */
    history({ events: [started(1, { prompt: 'Summarize', command: 'compact' })] });
    view.rerender(<HostedAgentChat {...props} />);
    expect(screen.getByText('No prompts yet. What you type in the Terminal shows here.')).toBeVisible();
    expect(screen.queryByText(/trust this folder/)).toBeNull();
  });

  it.each([
    ['folder trust', 'Answer the trust prompt in its terminal'],
    ['managed settings', 'Approve your organization’s managed settings in its terminal'],
  ])('shows the Agents row’s %s line above the history, with Open Terminal, in place of the degraded line', async (_, prompt) => {
    history({ events: [] });
    render(<HostedAgentChat {...props} watchLevel="agent_list" terminalPrompt={prompt} />);
    const line = screen.getByText(prompt).closest('p')!;
    expect(line).toHaveAttribute('role', 'status');
    expect(line.closest('.factory-hosted-chat__notices')).not.toBeNull();
    expect(screen.queryByText(/chat view unavailable/)).toBeNull();
    /* The prompt line says where the question waits, so the empty line doesn't say it again. */
    expect(screen.queryByText(/trust this folder/)).toBeNull();
    await userEvent.click(within(line).getByRole('button', { name: 'Open Terminal' }));
    expect(onOpenTerminal).toHaveBeenCalledOnce();
  });

  it("offers Answer before Open Terminal while the agent waits to trust a folder the Project's question answers", async () => {
    const user = userEvent.setup();
    history({ events: [] });
    const folder = {
      kind: 'repository', target: 'res_1', name: 'mindsdb/cowork-server', folder: '/Users/me/wt/cowork-server', library: false, working: true,
      answerable: true,
    } as const;
    const prompt = 'Needs you to trust mindsdb/cowork-server and 2 more folders';
    const view = render(<HostedAgentChat {...props} watchLevel="agent_list" terminalPrompt={prompt} trustWait={{ projectId: 'p1', folder }} />);
    const line = screen.getByText(prompt).closest('p')!;
    expect(line).toHaveTextContent(`${prompt} Answer Open Terminal`);
    expect(within(line).getAllByRole('button').map(button => button.textContent)).toEqual(['Answer', 'Open Terminal']);
    await user.click(within(line).getByRole('button', { name: 'Answer whether Claude Code may work in mindsdb/cowork-server' }));
    const dialog = screen.getByRole('dialog', { name: 'Question for Build' });
    expect([dialog.dataset.project, dialog.dataset.session]).toEqual(['p1', 's1']);
    /* The question stays open after the agent stops waiting. */
    view.rerender(<HostedAgentChat {...props} trustWait={null} />);
    expect(screen.getByRole('dialog', { name: 'Question for Build' })).toBe(dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Close question' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onOpenTerminal).not.toHaveBeenCalled();
  });

  it('offers only Open Terminal on the notice when no folder takes Answer', () => {
    history({ events: [] });
    render(<HostedAgentChat {...props} watchLevel="agent_list" terminalPrompt="Needs you to trust ~/code/cowork/docs" />);
    const line = screen.getByText('Needs you to trust ~/code/cowork/docs').closest('p')!;
    expect(within(line).getAllByRole('button').map(button => button.textContent)).toEqual(['Open Terminal']);
  });

  it('sets the notice at 13.5px and its Answer and Open Terminal as shared links, each 6px past the space before it', () => {
    history({ events: [] });
    const folder = {
      kind: 'repository', target: 'res_1', name: 'mindsdb/cowork-server', folder: '/Users/me/wt/cowork-server', library: false, working: true,
      answerable: true,
    } as const;
    render(<HostedAgentChat {...props} watchLevel="agent_list" terminalPrompt="Needs you to trust mindsdb/cowork-server" trustWait={{ projectId: 'p1', folder }} />);
    const line = screen.getByText('Needs you to trust mindsdb/cowork-server').closest('p')!;
    /* Both links carry the class the notice's rule reads, inside the notice's line. */
    for (const link of within(line).getAllByRole('button')) {
      expect(link).toHaveClass('btn-link', 'factory-chat__open-terminal');
      expect(link.closest('.factory-hosted-chat__degraded')).toBe(line);
    }
    /* happy-dom does no layout, so the rule is locked as written. */
    const notice = rule('.factory-hosted-chat__degraded .factory-chat__open-terminal');
    /* A margin, since the shared link sets its own padding, and nothing of the link's look. */
    expect(notice.trim()).toBe('margin-left: 6px;');
    expect(rule('.factory-chat__open-terminal').trim()).toMatch(/^line-height: 1;\s+white-space: nowrap;$/);
    /* The notice's words sit on the board's 20px line in the body ink. */
    const words = rule('.factory-hosted-chat__degraded');
    expect(words).toMatch(/font-size: 13\.5px;/);
    expect(words).toMatch(/line-height: 20px;/);
    expect(words).toMatch(/color: var\(--ink-2\);/);
  });

  it('draws prompts as bubbles keyed by seq, Cowork lines, steps, replies and marks, in seq order', async () => {
    history({ events: [
      started(1, { prompt: 'Look at these notes', spans: [{ start: 0, end: 19, origin: 'tray_fence' }] }),
      tool(2, { tool_name: 'Bash', input: { command: 'npm test' }, output: '{"stdout": "3 passed\\n1 failed", "stderr": "", "interrupted": false}', success: false }),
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
    /* The shell's stdout, its line break kept, not the hook's JSON. */
    expect(view.container.querySelector('[data-seq="2"] .code-step__output')?.textContent).toBe('3 passed\n1 failed');
    expect(view.container.querySelector('[data-seq="3"]')).toHaveTextContent('subagent');
    /* An otel-only step shows its name and nothing to open. */
    const otel = view.container.querySelector('[data-seq="4"]')!;
    expect(otel).toHaveTextContent('Grep');
    expect(within(otel as HTMLElement).queryByRole('button')).toBeNull();

    expect(screen.getByText('Context compacted')).toBeVisible();
    const reply = screen.getByRole('article', { name: 'Build’s reply' });
    expect(within(reply).getByText('the flake').tagName).toBe('STRONG');
    expect(reply).toHaveTextContent(/Done/);
    expect(screen.getByText('Pause asked Build to write its note')).toBeVisible();
    expect(screen.queryByText('Write your resume card, then stop.')).toBeNull();
    expect(screen.getByText('A turn Cowork saw without its prompt')).toBeVisible();
    expect(screen.getByText('Another agent’s message opened this turn')).toBeVisible();
    expect(screen.getByText('Review says hi')).toBeVisible();
  });

  it("draws the start line as the agent's start, with only the user's note under it, and names it so in the rail", () => {
    const line = 'Build on work item 3f2a1c (feature). Read it with work_item_get for 3f2a1c0e-0000-4000-8000-000000000000.';
    const prompt = `${line}\nKeep the old API.`;
    history({ events: [
      started(1, { opened_by: 'start_line', prompt, spans: [
        { start: 0, end: line.length, origin: 'start_line' }, { start: line.length + 1, end: prompt.length, origin: 'typed' },
      ] }),
      ended(2, 'Planned.'),
      started(3, { opened_by: 'user', prompt: 'Run the tests', turn_index: 2 }),
    ] });
    const view = render(<HostedAgentChat {...props} />);
    const start = view.container.querySelector('[data-seq="1"]') as HTMLElement;
    expect(start).toHaveClass('factory-chat__line');
    expect(within(start).getByText('Build started')).toBeVisible();
    expect(within(start).getByText('Keep the old API.')).toBeVisible();
    expect(view.container).not.toHaveTextContent(/work_item_get|3f2a1c0e/);
    expect(view.container.querySelector('[data-seq="3"]')).toHaveClass('factory-chat__prompt');
    expect(entries().map(entry => entry.querySelector('.factory-chat-outline__line')?.textContent))
      .toEqual(['Build started', 'Run the tests']);
  });

  /* AT is Saturday 12 December 2026 at 3:04 PM, three days before the clock below. */
  it("shows a reply's day under it, with the full date and time on hover", () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-12-15T12:00:00Z'));
    try {
      history({ events: [started(1, { prompt: 'Fix the flake' }), ended(2, 'Fixed it.')] });
      render(<HostedAgentChat {...props} />);
      const time = screen.getByRole('article', { name: 'Build’s reply' }).querySelector('.factory-chat__time .factory-time');
      expect(time?.querySelector(':scope > span[aria-hidden="true"]')).toHaveTextContent(/^Sat, Dec 12$/);
      expect(time?.getAttribute('title')).toMatch(/^Saturday, December 12, 2026(?:,| at) 3:04\sPM$/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("copies a reply's Markdown source, and keeps only the last reply's Copy in view", async () => {
    vi.mocked(copyText).mockResolvedValue(true);
    history({ events: [started(1, { prompt: 'Fix the flake' }), ended(2, '**Fixed** it.'), ended(3, 'Ran `pnpm test`.'), started(4, { prompt: 'Thanks' })] });
    render(<HostedAgentChat {...props} />);
    const copies = screen.getAllByRole('button', { name: 'Copy response' });
    expect(copies.map(copy => copy.closest('article')?.getAttribute('data-seq'))).toEqual(['2', '3']);
    expect(copies.map(copy => copy.closest('.turn-actions')!.classList.contains('is-last'))).toEqual([false, true]);
    /* globals.css reveals the row on hover of the turn, and on focus inside the row. */
    for (const copy of copies) expect(copy.closest('.answer-turn')).toBe(copy.closest('article'));
    await userEvent.click(copies[0]);
    expect(copyText).toHaveBeenCalledExactlyOnceWith('**Fixed** it.');
    /* The time stays under the reply, beside the actions. */
    expect(copies[0].closest('.factory-chat__reply-foot')?.firstElementChild).toHaveClass('factory-chat__time');
  });

  it('shows a prompt as the text it is, never as Markdown or HTML', () => {
    const prompt = 'Open its sign-off with step_done(summary=<draft>), as start-work says.\n'
      + '  Keep <script>alert(1)</script> and **these stars**,\n\nand the blank line.';
    history({ events: [started(1, { prompt })] });
    const view = render(<HostedAgentChat {...props} />);
    const bubble = view.container.querySelector('[data-seq="1"] .user-turn-bubble')!;
    expect(bubble.textContent).toBe(prompt);
    expect(bubble.querySelector('script, draft, strong')).toBeNull();
  });

  it('names a search by its pattern and folder, and opens a Write onto the text it sent', async () => {
    history({ events: [
      tool(1, { tool_name: 'Grep', input: { pattern: 'upsert', path: 'src/db' }, output: 'src/db/rows.ts:12' }),
      tool(2, { tool_name: 'Write', input: { file_path: 'src/sync/retry.ts', content: 'export const tries = 3;' },
        output: '{"type": "create", "filePath": "src/sync/retry.ts", "content": "export const tries = 3;", "structuredPatch": []}' }, ['input']),
    ] });
    render(<HostedAgentChat {...props} />);
    expect(screen.getByRole('button', { name: /Grep upsert in src\/db/ })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: /Write src\/sync\/retry\.ts/ }));
    expect(screen.getByText('export const tries = 3;')).toBeVisible();
    /* Neither the input's JSON nor the response, which repeats the text. */
    expect(screen.queryByText(/"file_path"|"filePath"/)).toBeNull();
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

  it.each(['claude_code', 'codex_tab'] as const)('keeps saved %s notes without directions to missing output', harness => {
    history({ events: [
      started(1, { prompt: 'A long prompt' }, ['prompt']),
      tool(2, { input: { file_path: 'a.ts' }, output: 'lots' }, ['input', 'output']),
      ended(3, 'A long reply', ['reply']),
    ] });
    const view = render(<HostedAgentChat {...props} harness={harness} terminalMissing />);
    expect(screen.getByText('Showing the first 8 KiB of this output, redacted.')).toBeVisible();
    expect(screen.getByText('Showing the first 8,192 characters of this reply.')).toBeVisible();
    expect(screen.queryByText(/Terminal|Ctrl\+O/i)).toBeNull();
    view.rerender(<HostedAgentChat {...props} harness={harness} />);
    expect(screen.getAllByRole('button', { name: 'Open Terminal' })).toHaveLength(4);
  });

  it('omits the live trust hint for an empty saved chat and explains an unsaved Codex reply', () => {
    history({});
    const view = render(<HostedAgentChat {...props} terminalMissing />);
    expect(screen.getByText('No prompts were saved.')).toBeVisible();
    expect(screen.queryByText(/Terminal|trust this folder/i)).toBeNull();
    history({ events: [started(1, { prompt: 'Go' }), ended(2, null)] });
    view.rerender(<HostedAgentChat {...props} harness="codex_tab" terminalMissing />);
    expect(screen.getByText('This reply wasn’t saved.')).toBeVisible();
    expect(screen.queryByText(/Terminal/i)).toBeNull();
  });

  it("names no Claude Code key in a Codex tab's notes", () => {
    history({ events: [
      started(1, { prompt: 'A long prompt' }, ['prompt']),
      tool(2, { input: { file_path: 'a.ts' }, output: 'lots' }, ['input', 'output']),
      ended(3, 'A long reply', ['reply']),
    ] });
    render(<HostedAgentChat {...props} harness="codex_tab" />);
    for (const line of [
      'Showing the first 8,192 characters of this prompt. The rest is in the Terminal.',
      'Showing the start of this input. The rest is in the Terminal.',
      'Showing the first 8 KiB of this output, redacted. The full output is in the Terminal.',
      'Showing the first 8,192 characters of this reply. The rest is in the Terminal.',
    ]) expect(screen.getByText(line, { exact: false })).toBeVisible();
    expect(screen.queryByText(/Ctrl\+O/)).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Open Terminal' })).toHaveLength(4);
  });

  it.each([
    ['claude_code', 'agent_list', 'no_hooks', 'chat view unavailable: watching from Claude Code’s agent view'],
    ['codex_tab', 'telemetry', 'no_hooks', 'chat view unavailable: watching from telemetry'],
    ['codex_tab', 'none', 'sidecar_restarted', 'terminal only · chat view and cost unavailable'],
    ['claude_code', 'none', 'agent_view_disabled', 'terminal only · chat view and cost unavailable'],
  ] as const)('says above the history what a %s agent at %s watch for %s can’t show, and keeps the history', (harness, watchLevel, watchCause, line) => {
    history({ events: [started(1, { prompt: 'Still here' })] });
    render(<HostedAgentChat {...props} harness={harness} watchLevel={watchLevel} watchCause={watchCause} />);
    const degraded = screen.getByText(line);
    expect(degraded).toBeVisible();
    expect(degraded.compareDocumentPosition(within(screen.getByRole('log')).getByText('Still here')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    /* In the flow above the scroller, never inside or over it. */
    const scroller = screen.getByRole('log').closest('.chat-scroller')!;
    expect(scroller.contains(degraded)).toBe(false);
    expect(scroller.previousElementSibling).toBe(degraded.closest('.factory-hosted-chat__notices'));
  });

  it('keeps the notices at their height above the transcript, with its clipped top edge 10px under them', () => {
    const notices = rule('.factory-hosted-chat__notices');
    expect(notices).toMatch(/flex: none/);
    expect(notices).toMatch(/padding: 10px 0/);
    /* The 10px comes out of the transcript's 24px top padding, so its first item stays 24px below the notices. */
    expect(rule('.factory-hosted-chat__notices + .chat-scroller .code-timeline__inner')).toMatch(/padding-top: 14px/);
  });

  it.each([
    ['claude_code', 'full'], ['claude_code', null], ['codex_tab', 'full'], ['codex_tab', 'agent_list'], ['claude_code', 'telemetry'],
  ] as const)('shows no degraded line for a %s agent at %s watch', (harness, watchLevel) => {
    history({ events: [] });
    render(<HostedAgentChat {...props} harness={harness} watchLevel={watchLevel} />);
    expect(screen.queryByText(/chat view unavailable|chat view and cost unavailable/)).toBeNull();
  });

  /* A launch sets the row to `none` with no cause until the agent's first
     hook, so the Chat doesn't call a starting agent terminal only. */
  it.each(['claude_code', 'codex_tab'] as const)('shows no degraded line for a starting %s agent, whose watch has no cause yet', harness => {
    history({ events: [] });
    render(<HostedAgentChat {...props} harness={harness} watchLevel="none" watchCause={null} />);
    expect(screen.queryByText(/chat view unavailable|chat view and cost unavailable/)).toBeNull();
  });
});

/* An event at 15:<minute> UTC; the tests run in UTC. */
function atMinute(event: SessionEvent, minute: number): SessionEvent {
  return { ...event, at: `2026-12-12T15:${String(minute).padStart(2, '0')}:00Z` };
}

const TRAY_SPAN: TurnStartedData['spans'] = [{ start: 0, end: 33, origin: 'tray_fence' }];

/* Four prompts (seqs 1, 7, 8 and 10) among a step, replies, and the three
   turns that open without the user's prompt: Pause's wrap-up, a turn seen
   without its prompt, and mail. */
const OUTLINE_EVENTS: readonly SessionEvent[] = [
  atMinute(started(1, { prompt: 'Fix the flaky login test\nIt fails on CI only.' }), 1),
  atMinute(tool(2, { tool_name: 'Read', input: { file_path: 'src/login.ts' } }), 2),
  atMinute(ended(3, 'It races the cookie write.'), 3),
  atMinute(started(4, { opened_by: 'wrap_up', prompt: 'Write your resume card, then stop.' }), 4),
  atMinute(started(5, { opened_by: 'user', prompt: null }), 5),
  atMinute(started(6, { opened_by: 'mail', prompt: 'Review asks: does it cover CI?' }), 6),
  atMinute(started(7, { prompt: '\n  Run the tests again  \n' }), 7),
  atMinute(started(8, { prompt: 'Look at these notes from the tray', spans: TRAY_SPAN }), 8),
  atMinute(ended(9, 'All pass.'), 9),
  atMinute(started(10, { prompt: 'Write it up' }), 10),
  atMinute(ended(11, 'Written.'), 11),
];

const rail = () => screen.getByRole('navigation', { name: 'Prompts' });
const entries = () => within(rail()).getAllByRole('button');
const marked = () => entries().filter(entry => entry.getAttribute('aria-current') === 'location')
  .map(entry => entry.querySelector('.factory-chat-outline__line')?.textContent);

describe("a hosted agent's Prompts rail", () => {
  it('lists each prompt once, in seq order, with its first line and its time, and no Cowork line', () => {
    /* The same Saturday evening, so each time reads "today". */
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-12-12T18:00:00Z'));
    try {
      history({ events: OUTLINE_EVENTS });
      render(<HostedAgentChat {...props} />);
      expect(within(rail()).getByRole('heading', { name: 'Prompts' })).toBeVisible();
      expect(entries().map(entry => [
        entry.querySelector('.factory-chat-outline__line')?.textContent,
        entry.querySelector('.factory-chat-outline__time')?.textContent,
      ])).toEqual([
        ['Fix the flaky login test', expect.stringMatching(/^today, 3:01\sPM$/)],
        ['Run the tests again', expect.stringMatching(/^today, 3:07\sPM$/)],
        ['Look at these notes from the tray', expect.stringMatching(/^today, 3:08\sPM$/)],
        ['Write it up', expect.stringMatching(/^today, 3:10\sPM$/)],
      ]);
      /* The line and the time read as two words in the entry's name. */
      expect(entries()[1]).toHaveAccessibleName(/^Run the tests again today, 3:07\sPM$/);
      /* Wrap-up, prompt-less and mail turns show in the Chat, never in the rail. */
      expect(screen.getByText('Review asks: does it cover CI?')).toBeVisible();
      expect(rail()).not.toHaveTextContent(/resume card|Review asks|without its prompt|Mail/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('dates a prompt from an earlier day by its weekday, with its full date and time on hover', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-12-15T12:00:00Z'));
    try {
      history({ events: OUTLINE_EVENTS });
      render(<HostedAgentChat {...props} />);
      const time = entries()[0].querySelector('.factory-chat-outline__time');
      expect(time).toHaveTextContent(/^Sat, Dec 12$/);
      expect(time).toHaveAttribute('title', expect.stringMatching(/^Saturday, December 12, 2026(?:,| at) 3:01\sPM$/));
    } finally {
      vi.useRealTimers();
    }
  });

  it('cuts an entry’s line with an ellipsis on one line, and scrolls on its own', () => {
    const line = rule('.factory-chat-outline__line');
    expect(line).toMatch(/white-space: nowrap/);
    expect(line).toMatch(/overflow: hidden/);
    expect(line).toMatch(/text-overflow: ellipsis/);
    expect(line).toMatch(/min-width: 0/);
    expect(rule('.factory-chat-outline')).toMatch(/overflow-y: auto/);
    /* A click must leave no caret in the line, which would drop its ellipsis. */
    expect(rule('.factory-chat-outline')).toMatch(/(^|\s)user-select: none/);
  });

  it('is 260px beside a wide Chat and narrows to about a fifth of a split pane, as the Library rail does', () => {
    expect(rule('.factory-chat-outline')).toMatch(/(^|\s)width: clamp\(112px, 21%, 260px\);/);
  });

  /* The entry's two parts share one line in a wide pane. */
  it("puts a prompt's time under its line in a narrow rail, where the time would leave the line no room", () => {
    expect(rule('.factory-chat-outline')).toMatch(/container: factory-chat-outline \/ inline-size;/);
    expect(rule('.factory-chat-outline__entry')).not.toMatch(/flex-wrap/);
    const narrow = /\n@container factory-chat-outline \(max-width: 180px\) \{([\s\S]*?)\n\}/.exec(css);
    expect(narrow?.[1]).toMatch(/\.factory-chat-outline__entry \{\s+flex-wrap: wrap;/);
    expect(narrow?.[1]).toMatch(/\.factory-chat-outline__line \{\s+flex-basis: 100%;/);
    expect(narrow?.[1]).toMatch(/\.factory-chat-outline__time \{\s+flex: 0 1 auto;\s+min-width: 0;/);
    /* The same specificity as the wide rules, so it wins only by coming after them. */
    for (const part of ['entry', 'line', 'time']) expect(narrow?.index).toBeGreaterThan(css.indexOf(`\n.factory-chat-outline__${part} {`));
  });

  /* happy-dom runs no container queries, so the rules are locked as written. */
  it('hides the rail in a Chat narrower than 640px, as a split pane is, and lets the transcript take the width', () => {
    expect(rule('.factory-hosted-chat.code-page')).toMatch(/container: factory-hosted-chat \/ inline-size;/);
    const narrow = /\n@container factory-hosted-chat \(width < 640px\) \{([\s\S]*?)\n\}/.exec(css);
    expect(narrow?.[1]).toMatch(/^\s+\.factory-chat-outline \{\s+display: none;\s+\}\s*$/);
    /* The same specificity as the rail's own rule, which sets no display, so it wins by coming after it. */
    expect(rule('.factory-chat-outline')).not.toMatch(/(^|\s)display:/);
    expect(narrow?.index).toBeGreaterThan(css.indexOf('\n.factory-chat-outline {'));
    /* The transcript's column grows into the rail's room. */
    expect(rule('.factory-hosted-chat__main')).toMatch(/flex: 1 1 auto;/);
  });

  /* The view hides the rail on its own state, whatever the feed holds. */
  it.each([
    ['while its first read runs', { loaded: false }],
    ['when its first read failed', { loaded: false, error: true }],
    ['when the route is missing', { loaded: false, unavailable: true }],
  ] as const)('shows no rail %s', (_, state) => {
    history({ ...state, events: OUTLINE_EVENTS });
    render(<HostedAgentChat {...props} />);
    expect(screen.queryByRole('navigation', { name: 'Prompts' })).toBeNull();
  });

  it.each([
    ['an empty session', [{ ...envelope(1), kind: 'conversation.started', data: { opened_by: 'startup' } } as SessionEvent]],
    ['a session with no prompt', OUTLINE_EVENTS.filter(event => [2, 3, 4, 5, 6].includes(event.seq))],
  ] as const)('shows no rail for %s', (_, events) => {
    history({ events });
    render(<HostedAgentChat {...props} />);
    expect(screen.getByRole('log')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Prompts' })).toBeNull();
  });

  it('keeps the rail through a failed read with the history held', () => {
    history({ error: true, events: OUTLINE_EVENTS });
    render(<HostedAgentChat {...props} />);
    expect(screen.getByText(/^Reconnecting/)).toBeVisible();
    expect(entries()).toHaveLength(4);
  });

  /* The prompts are at 3:01 and 3:33 PM on Saturday 12 December 2026, the clock's day. */
  it("shows each prompt's day and time under its bubble, after the tray's mark for a tray prompt, with the full date and time on hover", () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-12-12T18:00:00Z'));
    try {
      history({ events: [atMinute(started(1, { prompt: 'Typed here' }), 1), atMinute(started(2, { prompt: 'From my notes', spans: TRAY_SPAN }), 33)] });
      const view = render(<HostedAgentChat {...props} />);
      const foot = (seq: number) => view.container.querySelector(`[data-seq="${seq}"] .factory-chat__prompt-foot`) as HTMLElement;
      expect(foot(1)).toHaveTextContent(/^today, 3:01\sPM$/);
      expect(foot(2)).toHaveTextContent(/^From the Library tray · today, 3:33\sPM$/);
      expect(within(foot(1)).getByText(/^today/)).toHaveAttribute('title', expect.stringMatching(/^\w+day, \w+ \d+, \d{4}(?:,| at) 3:01\sPM$/));
      expect(within(foot(2)).getByText('·')).toHaveAttribute('aria-hidden', 'true');
      /* Under the bubble, not inside it. */
      for (const seq of [1, 2]) {
        expect(foot(seq).previousElementSibling).toHaveClass('user-turn');
        expect(view.container.querySelector(`[data-seq="${seq}"] .user-turn-bubble`)).not.toHaveTextContent(/PM|Library tray/);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  describe('beside a scrolling Chat', () => {
    /* happy-dom lays nothing out. The Chat's scroller and the rail each hold
       2,000px in a 600px view with their tops at 0; each prompt is 40px tall
       at its offset in the transcript, and the rail's entries sit 400px apart,
       each less its box's scrollTop. At the end the Chat is scrolled 1,400px.
       `grown` pushes the prompts after the first down, as a step above them
       opening would. */
    const PROMPT_TOPS: Readonly<Record<number, number>> = { 1: 100, 7: 900, 8: 1300, 10: 1800 };
    let grown = 0;
    let fake: FakeScrollBox;
    beforeEach(() => {
      grown = 0;
      fake = fakeScrollBox(el => el.matches('.chat-scroller__box, .factory-chat-outline'));
      fake.height = 2000;
      fake.client = 600;
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: HTMLElement) {
        let top = 0;
        if (this.matches('.factory-chat__prompt')) {
          const seq = Number(this.dataset.seq);
          top = PROMPT_TOPS[seq] + (seq > 1 ? grown : 0) - (this.closest<HTMLElement>('.chat-scroller__box')?.scrollTop ?? 0);
        } else if (this.matches('.factory-chat-outline__entry')) {
          const nav = this.closest<HTMLElement>('.factory-chat-outline')!;
          top = [...nav.querySelectorAll('.factory-chat-outline__entry')].indexOf(this) * 400 - nav.scrollTop;
        }
        const height = this.matches('.chat-scroller__box, .factory-chat-outline') ? 600 : 40;
        return { top, bottom: top + height, left: 0, right: 0, width: 0, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
      });
    });
    afterEach(() => {
      vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockRestore();
      vi.unstubAllGlobals();
      fake.restore();
    });

    const scroller = () => screen.getByRole('log');
    const scrollChatTo = (top: number) => act(() => fake.scrollReaderTo(scroller(), top));
    /* Each ResizeObserver the Chat makes, and a way to report a resize of `target`. */
    const stubResizeObservers = () => {
      const observers: { callback: ResizeObserverCallback; targets: Element[] }[] = [];
      vi.stubGlobal('ResizeObserver', class {
        private readonly targets: Element[] = [];
        constructor(callback: ResizeObserverCallback) { observers.push({ callback, targets: this.targets }); }
        observe(target: Element) { this.targets.push(target); }
        unobserve() {}
        disconnect() { this.targets.length = 0; }
      });
      return (target: Element) => {
        for (const { callback, targets } of observers) if (targets.includes(target)) callback([], {} as ResizeObserver);
      };
    };

    it('marks the turn in view as the Chat scrolls: the prompt at or above its top, and none before the first', () => {
      history({ events: OUTLINE_EVENTS });
      render(<HostedAgentChat {...props} />);
      for (const [top, turn] of [
        [0, []],
        [100, ['Fix the flaky login test']],
        [500, ['Fix the flaky login test']],
        [900, ['Run the tests again']],
        [1100, ['Run the tests again']],
        [1300, ['Look at these notes from the tray']],
        [60, []],
      ] as const) {
        scrollChatTo(top);
        expect(marked(), `scrolled to ${top}px`).toEqual(turn);
      }
    });

    it('marks the turn in view as soon as the rail appears, with no scroll after it', () => {
      const prompts = new Set([1, 7, 8, 10]);
      history({ events: OUTLINE_EVENTS.filter(event => !prompts.has(event.seq)) });
      const view = render(<HostedAgentChat {...props} />);
      scrollChatTo(1100);
      expect(screen.queryByRole('navigation', { name: 'Prompts' })).toBeNull();
      history({ events: OUTLINE_EVENTS });
      view.rerender(<HostedAgentChat {...props} />);
      expect(marked()).toEqual(['Run the tests again']);
    });

    it('marks the turn in view again when the transcript moves without a scroll', async () => {
      const resized = stubResizeObservers();
      history({ events: OUTLINE_EVENTS });
      render(<HostedAgentChat {...props} />);
      scrollChatTo(900);
      expect(marked()).toEqual(['Run the tests again']);
      /* A step above opens, and the later prompts move 200px down. */
      grown = 200;
      await act(async () => {
        resized(scroller().firstElementChild!);
        await new Promise(resolve => requestAnimationFrame(resolve));
      });
      expect(marked()).toEqual(['Fix the flaky login test']);
    });

    it('starts its scroll spy again only when the prompts change, not on each new event', () => {
      history({ events: OUTLINE_EVENTS });
      const view = render(<HostedAgentChat {...props} />);
      const listen = vi.spyOn(scroller(), 'addEventListener');
      const spies = () => listen.mock.calls.filter(([type]) => type === 'scroll').length;
      history({ events: [...OUTLINE_EVENTS, atMinute(tool(12, { input: { command: 'npm test' } }), 12)] });
      view.rerender(<HostedAgentChat {...props} />);
      expect(spies()).toBe(0);
      history({ events: [...OUTLINE_EVENTS, atMinute(tool(12, { input: { command: 'npm test' } }), 12), atMinute(started(13, { prompt: 'Ship it' }), 13)] });
      view.rerender(<HostedAgentChat {...props} />);
      expect(spies()).toBe(1);
    });

    it('keeps a reader at the end there when its box shrinks, as when an ask opens above Chat, and leaves one who scrolled up', () => {
      const resized = stubResizeObservers();
      history({ events: OUTLINE_EVENTS });
      render(<HostedAgentChat {...props} />);
      expect(scroller().scrollTop).toBe(1400);
      /* An ask opens above Chat: the box shrinks by 140px and nothing scrolls. */
      fake.client = 460;
      act(() => resized(scroller()));
      expect(scroller().scrollTop).toBe(1540);
      scrollChatTo(900);
      /* The queue grows under the composer. */
      fake.client = 380;
      act(() => resized(scroller()));
      expect(scroller().scrollTop).toBe(900);
    });

    it('scrolls Chat so a clicked prompt sits at the top, keeps focus on the entry, and stops following the end', async () => {
      history({ events: OUTLINE_EVENTS });
      const view = render(<HostedAgentChat {...props} />);
      /* The Chat opens at its end, following it. */
      expect(scroller().scrollTop).toBe(1400);
      const entry = within(rail()).getByRole('button', { name: /^Run the tests again/ });
      await userEvent.click(entry);
      expect(scroller().scrollTop).toBe(900);
      expect(view.container.querySelector('[data-seq="7"]')!.getBoundingClientRect().top).toBe(0);
      expect(entry).toHaveAttribute('aria-current', 'location');
      expect(entry).toHaveFocus();
      expect(write).not.toHaveBeenCalled();
      /* A new event, before the scroll lands, leaves the prompt at the top. */
      history({ events: [...OUTLINE_EVENTS, atMinute(tool(12, { input: { command: 'npm test' } }), 12)] });
      view.rerender(<HostedAgentChat {...props} />);
      expect(scroller().scrollTop).toBe(900);
    });

    it('keeps a clicked prompt marked while the end of the Chat holds it below the top, until the reader scrolls', async () => {
      history({ events: OUTLINE_EVENTS });
      render(<HostedAgentChat {...props} />);
      await userEvent.click(within(rail()).getByRole('button', { name: /^Write it up/ }));
      expect(scroller().scrollTop).toBe(1400);
      expect(marked()).toEqual(['Write it up']);
      /* A later read at the same place, as after a resize, keeps it. */
      scrollChatTo(1400);
      expect(marked()).toEqual(['Write it up']);
      scrollChatTo(1300);
      expect(marked()).toEqual(['Look at these notes from the tray']);
      /* Back at the end, the turn in view is the one at its top again. */
      scrollChatTo(1400);
      expect(marked()).toEqual(['Look at these notes from the tray']);
    });

    it('scrolls the rail on its own to keep the marked entry in sight', () => {
      history({ events: OUTLINE_EVENTS });
      render(<HostedAgentChat {...props} />);
      const nav = rail();
      scrollChatTo(1400);
      expect(marked()).toEqual(['Look at these notes from the tray']);
      /* The third entry, 800px down the rail, ends 240px past its 600px view. */
      expect(nav.scrollTop).toBe(240);
      scrollChatTo(100);
      expect(marked()).toEqual(['Fix the flaky login test']);
      expect(nav.scrollTop).toBe(0);
    });
  });
});

describe("a hosted agent's Chat in runs by step", () => {
  /* The agent's report that it reached `step`, at minute `minute` of the evening. */
  const report = (seq: number, step: string, minute: number): SessionEvent => ({
    ...tool(seq, { tool_name: 'mcp__cowork__step_done', input: { agent_step: step } }),
    at: `2026-12-12T15:${String(minute).padStart(2, '0')}:00Z`,
  });
  const STEP_EVENTS = [
    started(1, { prompt: 'Build the plan' }),
    report(2, 'plan', 5),
    tool(3, { input: { command: 'npm test' } }),
    report(4, 'code', 18),
    tool(5, { tool_name: 'Edit', input: { file_path: 'src/auth/cookie.ts' } }),
  ];
  const headers = () => [...document.querySelectorAll('.factory-chat__step-head')];

  it("puts each step's items under its header, a step it left Done at the next step's start, and the current step with the agent's state", () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-12-12T18:00:00Z'));
    try {
      history({ events: STEP_EVENTS });
      render(<HostedAgentChat {...props} stepState="Needs you" />);
      expect(headers().map(header => header.textContent)).toEqual([expect.stringMatching(/^Build planDone \d{1,2}:18 [AP]M$/), 'CodeNeeds you']);
      /* The prompt before the first report shows with no header. */
      const log = screen.getByRole('log');
      expect(within(log).getByText('Build the plan').closest('.factory-chat__group')).toBeNull();
      const [plan, code] = [...log.querySelectorAll('.factory-chat__group')];
      /* Each run's report shows as its header alone. */
      expect([...plan.querySelectorAll('[data-seq]')].map(item => item.getAttribute('data-seq'))).toEqual(['3']);
      expect([...code.querySelectorAll('[data-seq]')].map(item => item.getAttribute('data-seq'))).toEqual(['5']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads a stop its skill declares Done once the user approves it, before the next report, and current until then', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-12-12T18:00:00Z'));
    try {
      history({ events: [report(1, 'plan', 5), report(2, 'ux', 18)] });
      const definitions = [{ id: 'plan', label: null, kind: 'stop' }, { id: 'ux', label: 'Design', kind: 'stop' }] as const;
      const view = render(<HostedAgentChat {...props} definitions={definitions} approvedStops={new Map()} stepState="Working" />);
      expect(headers()[1]).toHaveTextContent(/^DesignWorking$/);
      expect(headers()[1]).toHaveAttribute('data-current', 'true');
      view.rerender(<HostedAgentChat {...props} definitions={definitions} approvedStops={new Map([['ux', '2026-12-12T15:30:00Z']])} stepState="Working" />);
      expect(headers()[1]).toHaveTextContent(/^DesignDone \d{1,2}:30 [AP]M$/);
      expect(headers()[1]).not.toHaveAttribute('data-current');
      expect(headers()[1].querySelector('.factory-chat__step-check')).not.toBeNull();
      /* An approval in the attempt this session continues has no time here. */
      view.rerender(<HostedAgentChat {...props} definitions={definitions} approvedStops={new Map([['ux', null]])} stepState="Working" />);
      expect(headers()[1]).toHaveTextContent(/^DesignDone$/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads an unapproved stop its skill declares by the words given for one, and any other step by the step’s own', () => {
    history({ events: [report(1, 'plan', 5), report(2, 'ux', 18)] });
    const words = { stepState: 'Done', stopState: 'Stopped' };
    const stop = [{ id: 'ux', label: 'Design', kind: 'stop' }] as const;
    const view = render(<HostedAgentChat {...props} definitions={stop} approvedStops={new Map()} {...words} />);
    expect(headers()[1]).toHaveTextContent(/^DesignStopped$/);
    view.rerender(<HostedAgentChat {...props} definitions={[{ ...stop[0], kind: 'work' }]} approvedStops={new Map()} {...words} />);
    expect(headers()[1]).toHaveTextContent(/^DesignDone$/);
  });

  it("keeps the current step's header at the top while its run is in view, over the items under it", () => {
    history({ events: STEP_EVENTS });
    render(<HostedAgentChat {...props} />);
    expect(headers().map(header => header.getAttribute('data-current'))).toEqual([null, 'true']);
    /* Each header sits in its own run, so it sticks only while that run is in view. */
    expect(headers().every(header => header.parentElement?.classList.contains('factory-chat__group'))).toBe(true);
    const sticky = rule('.factory-chat__step-head');
    expect(sticky).toMatch(/position: sticky;\s+top: 0;\s+z-index: 1;/);
    expect(sticky).toMatch(/background: var\(--factory-chat-step-head-surface, var\(--bg\)\);/);
  });

  it('shows no Prompts rail where its page says the step headers do its job', () => {
    history({ events: STEP_EVENTS });
    render(<HostedAgentChat {...props} outlineRail={false} />);
    expect(screen.queryByRole('navigation', { name: 'Prompts' })).toBeNull();
  });
});
