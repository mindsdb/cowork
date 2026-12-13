import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FactoryStartPick, StartHarness } from '../../../../shared/factory-contract';
import { authFetch } from '../../api';
import { FactoryAskCards } from './FactoryAskCards';
import type { FactoryAsk, FactoryAskSnapshot } from './types';
import { useFactoryAsks } from './useFactoryAsks';

/* A hand-off answered on a harness other than the one its card opened on,
   from the Inbox (retainStarts, no recovery), through the real answer hook.
   The fake sidecar records the line the way cowork-server's
   start_line_for_harness does. The card swaps the line's opening words when
   the user picks another harness, so the line it sends is the line the go
   records, and both checks that compare the two hold: a held go's Retry,
   and the recovery after a lost answer response. */

const host = vi.hoisted(() => ({
  supportsHostedClaude: () => true, supportsEngine: () => false, preflight: vi.fn(async () => []),
  readMemory: async () => ({ level: 'normal', swap: '' }), readPermission: async () => null, launch: vi.fn(),
  heldSetup: async () => null, onOpened: () => () => {}, agents: async () => [],
}));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(), factoryLaunch: host,
}));
vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));
vi.mock('../../code/api', () => ({
  codingApi: { project: async () => ({ resources: [{ kind: 'repository', local_path: '/work/project' }] }), models: async () => ({ items: [] }) },
  projectResources: (project: { resources: unknown[] }) => project.resources,
}));

class Stream extends EventTarget {
  static instances: Stream[] = [];
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) { super(); Stream.instances.push(this); }
}

/* The sidecar's opening words for Answer on work item 00000012: Claude Code's and
   the engine's name its skills, and a Codex tab's name none. */
const CLAUDE = 'Answer on work item 00000012 (general). Read it with work_item_get for 00000012-0000-4000-8000-000000000012, and load your Factory skills general and '
  + 'answer-question (in Claude Code, cowork-factory:general and cowork-factory:answer-question) and follow them.';
const CODEX = 'Answer on work item 00000012 (general). Read it with work_item_get for 00000012-0000-4000-8000-000000000012.';
const HEADS: Record<StartHarness, string> = { claude_code: CLAUDE, codex_engine: CLAUDE, codex_tab: CODEX, anton: CLAUDE };
const NOTE = '\nCheck the release notes first.';
const LABELS = { claude_code: 'Claude · your sign-in', codex_tab: 'Codex · your sign-in' } as const;
/* With no Codex engine in this shell, the menu names the user's own Codex plainly. */
const MENU = { claude_code: 'Claude · your sign-in', codex_tab: 'Codex' } as const;
const setupFailed = { ok: false, refusal: { code: 'setup_failed', output: 'npm ci failed', timedOut: false } } as const;
const started = { ok: true, agent: { sessionId: 'answer-12', workItemId: '00000012-0000-4000-8000-000000000012' } } as const;

function handoff(proposed: 'claude_code' | 'codex_tab'): FactoryAsk {
  return {
    ask_id: 'gate-12', kind: 'next_agent', project_id: 'p1', session_id: 'start-12', agent_name: 'Start work', work_item_id: '00000012-0000-4000-8000-000000000012',
    summary: 'Start work is done.', opened_at: '2026-12-09T09:30:00Z', opened_seq: 41, state: 'open', grant: null, questions: [],
    secret: false, answerable_in: ['inbox', 'tab'], expires_at: null, decision: null, sent_at: null, refused_at: null,
    repeatedly_asking: false, repeatedly_asking_until: null, queue_blocked: false,
    handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
    proposal: {
      flow_agent: 'answer', harness: proposed, launch_mode: proposed === 'claude_code' ? 'own_login' : null, model: null, effort: null,
      ultracode: false, start_line: HEADS[proposed] + NOTE, start_line_heads: HEADS, proposed_by_session_id: null, proposed_by_name: null,
    },
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/* The sidecar: it records the go's line by start_line_for_harness's rule,
   loses the answer's response when `lost` says so, and reads the go back on
   /launch-opening. */
function sidecar(ask: FactoryAsk, lost: boolean) {
  const proposed = ask.proposal!.harness as StartHarness;
  const sent: { start_line: string; pick: FactoryStartPick }[] = [];
  let recorded: { start_line: string; pick: FactoryStartPick } | null = null;
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    if (options?.method === 'POST') {
      const body = JSON.parse(String(options.body)) as { start_line: string; pick: FactoryStartPick };
      sent.push(body);
      const picked = body.pick.harness ?? 'claude_code';
      const line = picked !== proposed && body.start_line.startsWith(HEADS[proposed])
        ? HEADS[picked] + body.start_line.slice(HEADS[proposed].length) : body.start_line;
      recorded = { start_line: line, pick: body.pick };
      if (lost) throw new Error('Lost reply');
      return json({ ask_id: ask.ask_id, state: 'answered' });
    }
    if (String(url).includes('/launch-opening?ask_id=')) {
      return recorded ? json({ work_item_id: '00000012-0000-4000-8000-000000000012', ask_id: ask.ask_id, opened_seq: 41, original_opening: false, state: 'approved',
        work_kind: 'general', flow_agent: 'answer', session_id: null, ...recorded }) : json({}, 404);
    }
    return json({ epoch: 7, as_of_seq: 41, open_asks: [ask] } satisfies FactoryAskSnapshot);
  });
  return sent;
}

function Inbox() {
  const { asks, answer } = useFactoryAsks('store');
  return <FactoryAskCards retainStarts asks={asks} onAnswer={answer} onOpenTerminal={vi.fn()} />;
}

async function openInbox() {
  render(<Inbox />);
  await waitFor(() => expect(Stream.instances[0]).toBeDefined());
  await act(async () => { Stream.instances[0].onopen?.(); });
}

async function pickHarness(from: 'claude_code' | 'codex_tab', to: 'claude_code' | 'codex_tab') {
  await userEvent.click(await screen.findByRole('button', { name: `Agents ${LABELS[from]}` }));
  await userEvent.click(await screen.findByRole('menuitemradio', { name: MENU[to] }));
}

beforeEach(() => { Stream.instances = []; vi.stubGlobal('EventSource', Stream); });
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

describe("a hand-off's Start on a harness its card didn't open on", () => {
  it.each([
    ['claude_code', 'codex_tab'], ['codex_tab', 'claude_code'],
  ] as const)('shows and sends the line for the picked harness, proposed on %s and started on %s', async (proposed, picked) => {
    const sent = sidecar(handoff(proposed), false);
    host.launch.mockResolvedValue(started);
    await openInbox();
    const line = await screen.findByRole('textbox', { name: 'Start line' });
    expect(line).toHaveValue(HEADS[proposed] + NOTE);
    await pickHarness(proposed, picked);
    expect(line).toHaveValue(HEADS[picked] + NOTE);
    /* An edit made on one harness keeps through a switch to the other and back. */
    await userEvent.type(line, ' Then run the tests.');
    await pickHarness(picked, proposed);
    expect(line).toHaveValue(HEADS[proposed] + NOTE + ' Then run the tests.');
    await pickHarness(proposed, picked);
    expect(line).toHaveValue(HEADS[picked] + NOTE + ' Then run the tests.');
    const start = screen.getByRole('button', { name: /^Start$/ });
    await waitFor(() => expect(start).toBeEnabled());
    await userEvent.click(start);
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(sent.map(body => body.start_line)).toEqual([HEADS[picked] + NOTE + ' Then run the tests.']);
  });

  /* A line pasted with the words for the proposal's harness on another
     harness's pick is a line the sidecar would rebuild, so the card shows it
     rebuilt, and Start sends it as the go records it. */
  it("shows a pasted line with the proposal's harness's words as the go records it on the picked harness", async () => {
    const sent = sidecar(handoff('claude_code'), false);
    host.launch.mockResolvedValue(started);
    await openInbox();
    const line = await screen.findByRole('textbox', { name: 'Start line' });
    await pickHarness('claude_code', 'codex_tab');
    await userEvent.clear(line);
    await userEvent.click(line);
    await userEvent.paste(CLAUDE + ' Answer briefly.');
    expect(line).toHaveValue(CODEX + ' Answer briefly.');
    const start = screen.getByRole('button', { name: /^Start$/ });
    await waitFor(() => expect(start).toBeEnabled());
    await userEvent.click(start);
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(sent.map(body => body.start_line)).toEqual([CODEX + ' Answer briefly.']);
  });

  /* The Inbox keeps the card after a held refusal, with no recovery, and its
     Retry launches only when the go's recorded line is the line it shows. */
  it.each([
    ['claude_code', 'codex_tab'], ['codex_tab', 'claude_code'],
  ] as const)("launches a held go again from the Inbox card, proposed on %s and started on %s", async (proposed, picked) => {
    sidecar(handoff(proposed), false);
    host.launch.mockResolvedValueOnce(setupFailed).mockResolvedValueOnce(started);
    await openInbox();
    await screen.findByRole('textbox', { name: 'Start line' });
    await pickHarness(proposed, picked);
    const start = screen.getByRole('button', { name: /^Start$/ });
    await waitFor(() => expect(start).toBeEnabled());
    await userEvent.click(start);
    expect(await screen.findByText('Repository setup failed.')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(host.launch).toHaveBeenCalledTimes(2));
    expect(host.launch.mock.calls[1].slice(0, 2)).toEqual(['gate-12', 'retry']);
    expect(screen.queryByText('The launch request changed. Check the picks and click Start to try again.')).toBeNull();
  });

  /* A held refusal keeps its card's composer, whose note offers Retry; the
     retained card adds no second copy of it. */
  it.each([
    ['an unconfirmed Anton start', 'anton_start_unconfirmed', 'Cowork couldn’t confirm whether Anton started. Retry to check this same start.'],
    ['a busy branch folder', 'worktree_busy', 'Another agent is working in this branch’s folder. Start when it’s idle.'],
  ] as const)('shows one note with Retry for %s', async (_case, code, note) => {
    sidecar(handoff('claude_code'), false);
    host.launch.mockResolvedValue({ ok: false, refusal: { code } });
    await openInbox();
    await screen.findByRole('textbox', { name: 'Start line' });
    const start = screen.getByRole('button', { name: /^Start$/ });
    await waitFor(() => expect(start).toBeEnabled());
    await userEvent.click(start);
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(await screen.findByText(note)).toBeVisible();
    expect(screen.getAllByText(note)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeVisible();
  });

  /* A lost response after the sidecar committed the go: the recovery reads
     the go back and launches it once, since its line is the one sent. */
  it.each([
    ['claude_code', 'codex_tab'], ['codex_tab', 'claude_code'],
  ] as const)('launches a go whose answer response was lost, proposed on %s and started on %s', async (proposed, picked) => {
    sidecar(handoff(proposed), true);
    host.launch.mockResolvedValue(started);
    await openInbox();
    await screen.findByRole('textbox', { name: 'Start line' });
    await pickHarness(proposed, picked);
    const start = screen.getByRole('button', { name: /^Start$/ });
    await waitFor(() => expect(start).toBeEnabled());
    await userEvent.click(start);
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(host.launch.mock.calls[0][0]).toBe('gate-12');
    expect(screen.queryByText('Couldn’t start this agent. Try again.')).toBeNull();
  });
});
