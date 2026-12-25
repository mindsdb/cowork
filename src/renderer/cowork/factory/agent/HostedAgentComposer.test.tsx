import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatDraftRead } from '../../../../shared/factory-chat-drafts';
import type { HostedAgentInfo } from '../../../../shared/factory-launch';
import type { FactorySendQueueBridge, ReturnedText, SendQueueSnapshot } from '../../../../shared/factory-send-queue';

const host = vi.hoisted(() => ({
  read: vi.fn<(sessionId: string) => Promise<ChatDraftRead>>(),
  write: vi.fn<(sessionId: string, text: string) => Promise<boolean>>(),
  terminalWrite: vi.fn(),
}));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(),
  factoryChatDrafts: { read: host.read, write: host.write },
  factoryLaunch: { write: host.terminalWrite, supportsHostedClaude: () => true },
}));
vi.mock('../../api', async importActual => ({ ...await importActual<typeof import('../../api')>(), authFetch: vi.fn() }));
/* The Library's store of a pasted or dropped image. */
const store = vi.hoisted(() => vi.fn());
vi.mock('../library/imageIntake', async importActual => ({
  ...await importActual<typeof import('../library/imageIntake')>(), storeProjectImage: store,
}));

import { RECORDS_DELETE_CLEANUP_FAILED } from '../../../../shared/factory-contract';
import { authFetch } from '../../api';
import { deleteRecords } from '../agents/agentsRequests';
import { agent, workItemUuid } from '../inbox/inboxFixtures';
import { createSendQueueStore, SendQueueStoreProvider } from '../queue/sendQueueStore';
import { announceRecordsDelete } from '../records/recordsDeletes';
import { CHAT_DRAFT_WRITE_DELAY_MS, resetChatDraftsForTests } from './chatDrafts';
import { HostedAgentComposer, type HostedAgentComposerProps } from './HostedAgentComposer';

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';
const OTHER = '7c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e';
const REC = 'rec_' + 'a'.repeat(32);
const HOSTED: HostedAgentInfo = {
  sessionId: SESSION, launchSeq: 2, name: 'build-12', flowAgent: 'build', workItemId: workItemUuid(12), cliVersion: '2.1.322',
  model: 'claude-opus-5-5', effort: 'high', ultracode: false, running: true, exitCode: null, permissionMode: null, cwd: '/work/project', commit: null,
};
const ROW = agent(SESSION, workItemUuid(12), {
  name: 'build-12', pick: { launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false },
});
/* The same agent on one Claude path, or as a sidecar that sends no path names it. */
const rowOn = (launchMode: 'own_login' | 'mindshub' | null) => ({ ...ROW, pick: { ...ROW.pick, launch_mode: launchMode } });
const pill = () => document.querySelector('.harness-menu-trigger');
const settle = () => act(() => new Promise<void>(resolve => { setTimeout(resolve, 0); }));
/* Longer than the write's pause, so a write that was coming has come. */
const pause = () => act(() => new Promise<void>(resolve => { setTimeout(resolve, CHAT_DRAFT_WRITE_DELAY_MS + 100); }));

/* Desktop main's send queue as a test drives it, as in CoordinatorPanel.test.tsx. */
function fakeQueue(initial: SendQueueSnapshot = { queues: [], returned: [] }) {
  let listener: ((snapshot: SendQueueSnapshot) => void) | null = null;
  const bridge = {
    type: vi.fn<FactorySendQueueBridge['type']>(),
    act: vi.fn<FactorySendQueueBridge['act']>(async () => ({ kind: 'taken' as const })),
    snapshot: vi.fn(async () => initial),
    onChanged: (next: (snapshot: SendQueueSnapshot) => void) => {
      listener = next;
      return () => { listener = null; };
    },
  };
  return {
    bridge, store: createSendQueueStore(bridge),
    push: async (snapshot: SendQueueSnapshot) => {
      act(() => { listener?.(snapshot); });
      await settle();
    },
  };
}

/* Desktop main's store, which a reload or a relaunch reads again. */
const main = new Map<string, string>();

/* The composer, whose rerender changes only the props it names. */
function renderComposer(props: Partial<HostedAgentComposerProps> = {}, queue = fakeQueue()) {
  let current: HostedAgentComposerProps = {
    sessionId: SESSION, harness: 'claude_code', agentName: 'Build', live: true, picksHeld: false, row: ROW, hosted: HOSTED, projectId: null, ...props,
  };
  const wrap = (next: HostedAgentComposerProps) => <SendQueueStoreProvider value={queue.store}><HostedAgentComposer {...next} /></SendQueueStoreProvider>;
  const view = render(wrap(current));
  return {
    ...view, queue,
    rerender: (more: Partial<HostedAgentComposerProps>) => {
      current = { ...current, ...more };
      view.rerender(wrap(current));
    },
  };
}

const box = () => screen.getByPlaceholderText<HTMLTextAreaElement>('Message Build');
const send = () => screen.getByRole('button', { name: 'Send' });
const effort = () => screen.getByRole('button', { name: 'Effort' });
const ready = () => waitFor(() => expect(box()).toBeEnabled());
const lines = () => [...document.querySelectorAll('.factory-hosted-chat__foot')].map(line => line.textContent).filter(Boolean);

function returned(more: Partial<ReturnedText> = {}): ReturnedText {
  return {
    id: REC, sessionId: SESSION, agentName: 'build-12', box: 'chat_view', text: 'also log the wait', cause: 'removed_by_user',
    returnedAt: '2026-12-12T10:05:00Z', ...more,
  };
}

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  resetChatDraftsForTests();
  main.clear();
  host.read.mockReset();
  host.read.mockImplementation(async sessionId => ({ kind: 'read', text: main.get(sessionId) ?? '' }));
  host.write.mockReset();
  host.write.mockImplementation(async (sessionId, text) => {
    if (text) main.set(sessionId, text);
    else main.delete(sessionId);
    return true;
  });
  host.terminalWrite.mockReset();
  vi.mocked(authFetch).mockReset();
});

afterEach(() => {
  /* The Chat never types into the terminal itself. */
  expect(host.terminalWrite).not.toHaveBeenCalled();
});

describe("a hosted agent's Chat composer", () => {
  it('sends through the send queue with chat_view alone, empties the box, and says the agent has it', async () => {
    const { queue } = renderComposer();
    queue.bridge.type.mockResolvedValue({ kind: 'typed', id: REC, agentName: 'build-12', state: 'typed' });
    await ready();
    await userEvent.type(box(), 'Run the billing tests');
    await userEvent.click(send());
    await settle();
    expect(queue.bridge.type).toHaveBeenCalledExactlyOnceWith({ sessionId: SESSION, box: 'chat_view', text: 'Run the billing tests' });
    expect(box()).toHaveValue('');
    expect(lines()).toEqual(['Typed into Build']);
    expect(host.terminalWrite).not.toHaveBeenCalled();
  });

  it('keeps a refused send’s text in the box, with its line', async () => {
    const { queue } = renderComposer();
    queue.bridge.type.mockResolvedValue({ kind: 'refused', refusal: 'command' });
    await ready();
    await userEvent.type(box(), '/compact');
    await userEvent.click(send());
    await settle();
    expect(box()).toHaveValue('/compact');
    expect(lines()).toEqual(['Cowork doesn’t type a command. Type it in Build’s Terminal.']);
  });

  it('turns Send off for an agent that ended for good', async () => {
    const { queue } = renderComposer({ live: false });
    await ready();
    await userEvent.type(box(), 'too late');
    expect(send()).toBeDisabled();
    expect(queue.bridge.type).not.toHaveBeenCalled();
  });

  it('puts words the queue returned to this Chat after the draft, once, with their line, and leaves other boxes’ words', async () => {
    const { queue } = renderComposer();
    await ready();
    await userEvent.type(box(), 'Draft');
    const back = returned({ cause: 'restarted' });
    const others = [returned({ id: 'rec_' + 'b'.repeat(32), sessionId: OTHER }), returned({ id: 'rec_' + 'c'.repeat(32), box: 'dock' })];
    await queue.push({ queues: [], returned: [back, ...others] });
    expect(box()).toHaveValue('Draft\nalso log the wait');
    expect(lines()).toEqual(['Cowork restarted before this was sent.']);
    expect(queue.bridge.act).toHaveBeenCalledExactlyOnceWith({ action: 'take_returned', id: REC });
    await queue.push({ queues: [], returned: [back, ...others] });
    expect(box()).toHaveValue('Draft\nalso log the wait');
    expect(queue.bridge.act).toHaveBeenCalledOnce();
  });

  /* A quit while a send typed leaves its words both in main's saved text
     and in the restart return: they show once. */
  it('takes words that came back which the kept text already holds, and adds them only once', async () => {
    main.set(SESSION, 'also log the wait');
    const { queue } = renderComposer();
    await waitFor(() => expect(box()).toHaveValue('also log the wait'));
    await queue.push({ queues: [], returned: [returned({ cause: 'restarted' })] });
    expect(box()).toHaveValue('also log the wait');
    expect(queue.bridge.act).toHaveBeenCalledExactlyOnceWith({ action: 'take_returned', id: REC });
    expect(lines()).toEqual(['Cowork restarted before this was sent.']);
  });

  it('waits for the kept text before it adds returned words, so the read doesn’t put them out', async () => {
    let answerRead!: (read: ChatDraftRead) => void;
    host.read.mockImplementation(() => new Promise(resolve => { answerRead = resolve; }));
    const { queue } = renderComposer({}, fakeQueue({ queues: [], returned: [returned({ cause: 'restarted' })] }));
    await settle();
    expect(queue.bridge.act).not.toHaveBeenCalled();
    await act(async () => { answerRead({ kind: 'read', text: 'Saved words' }); });
    await waitFor(() => expect(box()).toHaveValue('Saved words\nalso log the wait'));
    expect(queue.bridge.act).toHaveBeenCalledExactlyOnceWith({ action: 'take_returned', id: REC });
  });

  it('lists what waits for the agent under the composer', async () => {
    const queued = {
      queues: [{ sessionId: SESSION, agentName: 'build-12', items: [{
        kind: 'text' as const, id: REC, sessionId: SESSION, agentName: 'build-12', box: 'chat_view' as const, text: 'also log the wait',
        reason: 'needs_you' as const, queuedAt: '2026-12-12T10:00:00Z',
      }] }],
      returned: [],
    };
    renderComposer({}, fakeQueue(queued));
    const list = await screen.findByRole('region', { name: 'Queued for Build:' });
    expect(within(list).getByText('also log the wait')).toBeVisible();
    expect(box().compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("a hosted agent's picks in its Chat", () => {
  it('saves a pick to the agent’s picks route, and says it takes it from its next turn until its process runs on it', async () => {
    let answerSave!: (response: Response) => void;
    vi.mocked(authFetch).mockImplementation(() => new Promise(resolve => { answerSave = resolve; }));
    const { rerender } = renderComposer();
    await ready();
    expect(effort()).toHaveTextContent(/^High$/);
    await userEvent.click(effort());
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Max' }));
    /* The picks wait while the save runs. */
    expect(effort()).toBeDisabled();
    await act(async () => { answerSave(answer(200, { model: 'claude-opus-5-5', effort: 'max', ultracode: false })); });
    await settle();
    expect(effort()).toBeEnabled();
    const [url, init] = vi.mocked(authFetch).mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(new RegExp(`/factory/sessions/${SESSION}/picks$`));
    expect(init.method).toBe('PUT');
    expect(JSON.parse(String(init.body))).toEqual({ model: 'claude-opus-5-5', effort: 'max', ultracode: false });
    expect(effort()).toHaveTextContent(/^Max$/);
    expect(lines()).toEqual(['Build takes this from its next turn.']);
    const max = { ...ROW.pick, effort: 'max' };
    rerender({ row: { ...ROW, pick: max, runs_on: ROW.pick } });
    expect(lines()).toEqual(['Build takes this from its next turn.']);
    rerender({ row: { ...ROW, pick: max }, hosted: { ...HOSTED, launchSeq: 3 } });
    expect(lines()).toEqual([]);
  });

  it('says a stopped agent takes a pick at its next resume', async () => {
    vi.mocked(authFetch).mockResolvedValue(answer(200, { model: 'claude-opus-5-5', effort: 'max', ultracode: false }));
    renderComposer({ hosted: { ...HOSTED, running: false } });
    await ready();
    await userEvent.click(effort());
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Max' }));
    await settle();
    expect(lines()).toEqual(['Build takes this at its next resume.']);
  });

  it('saves Ultracode from its switch with the effort, and the pill reads “Xhigh” beside the switch', async () => {
    vi.mocked(authFetch).mockResolvedValue(answer(200, { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true }));
    renderComposer({ row: { ...ROW, pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: false } } });
    await ready();
    await userEvent.click(screen.getByRole('switch', { name: 'Ultracode' }));
    await settle();
    expect(JSON.parse(String(vi.mocked(authFetch).mock.calls[0][1]!.body))).toEqual({ model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true });
    expect(effort()).toHaveTextContent(/^Xhigh$/);
    expect(screen.getByRole('switch', { name: 'Ultracode' })).toHaveAttribute('aria-checked', 'true');
  });

  /* A null effort is Default effort, so the next resume passes no --effort,
     which is all a model that takes no level runs at. */
  it('picks Default effort when the user switches from Opus at High to Haiku, which takes no level, and sends a null effort', async () => {
    vi.mocked(authFetch).mockResolvedValue(answer(200, { model: 'claude-haiku-5-5', effort: null, ultracode: false }));
    const models = [{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }, { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' }];
    renderComposer({ models });
    await ready();
    expect(effort()).toHaveTextContent(/^High$/);
    await userEvent.click(screen.getByRole('combobox', { name: 'Model' }));
    await userEvent.click(screen.getByRole('option', { name: 'Haiku 5.5' }));
    await settle();
    expect(vi.mocked(authFetch)).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(vi.mocked(authFetch).mock.calls[0][1]!.body))).toEqual({ model: 'claude-haiku-5-5', effort: null, ultracode: false });
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Haiku 5.5');
    expect(effort()).toHaveAccessibleDescription('Selected: Default effort');
    await userEvent.click(effort());
    expect(screen.getAllByRole('menuitemradio').map(item => [item.textContent, item.getAttribute('aria-checked')]))
      .toEqual([['Default effort', 'true']]);
    expect(lines()).toEqual(['Build takes this from its next turn.']);
  });

  /* Desktop main passes Ultracode only beside --effort, so Ultracode with
     Default effort never reaches the agent. */
  it.each([
    ['picks Default effort while Ultracode is on', { effort: 'xhigh', ultracode: true }, 'Default effort', /^Xhigh$/],
    ['turns Ultracode on under Default effort', { effort: null, ultracode: false }, 'Ultracode', /^Effort$/],
  ])('asks for an effort, and sends nothing, when the user %s', async (_name, held, item, shown) => {
    renderComposer({ row: { ...ROW, pick: { model: 'claude-opus-5-5', ...held } } });
    await ready();
    if (item === 'Ultracode') await userEvent.click(screen.getByRole('switch', { name: 'Ultracode' }));
    else {
      await userEvent.click(effort());
      await userEvent.click(screen.getByRole('menuitemradio', { name: item }));
    }
    await settle();
    expect(authFetch).not.toHaveBeenCalled();
    expect(effort()).toHaveTextContent(shown);
    expect(lines()).toEqual(['Pick an effort to use Ultracode.']);
    expect(screen.getByRole('switch', { name: 'Ultracode' })).toHaveAttribute('aria-checked', String(held.ultracode));
    expect(effort()).toBeEnabled();
  });

  /* Only a failure a later try can get past says to try again. */
  it.each([
    ['422 effort_required', answer(422, { detail: 'effort_required' }), 'Pick an effort to use Ultracode.'],
    ['404', answer(404, { detail: 'session_not_found' }), 'Couldn’t save Build’s picks: Cowork can’t find this agent in this account.'],
    ['standard 422', answer(422, { detail: [{ type: 'literal_error', loc: ['body', 'effort'] }] }),
      'Couldn’t save Build’s picks: Claude Code doesn’t take this model or effort.'],
  ])('puts the picks back and says why, with no “Try again”, when the sidecar answers %s', async (_name, response, line) => {
    vi.mocked(authFetch).mockResolvedValueOnce(response);
    renderComposer();
    await ready();
    await userEvent.click(effort());
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Max' }));
    await settle();
    expect(effort()).toHaveTextContent(/^High$/);
    expect(lines()).toEqual([line]);
  });

  /* The row first moves to the saved pick. Then a /effort typed in the
     Terminal clears it, and the sidecar moves the row to the Stop's level
     with Ultracode off. */
  it('shows the agent’s own picks again once its row names others, and no longer says it takes the saved ones', async () => {
    vi.mocked(authFetch).mockResolvedValue(answer(200, { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true }));
    const { rerender } = renderComposer({ row: { ...ROW, pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: false } } });
    await ready();
    await userEvent.click(screen.getByRole('switch', { name: 'Ultracode' }));
    await settle();
    expect(lines()).toEqual(['Build takes this from its next turn.']);
    const runs_on = { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: false };
    rerender({ row: { ...ROW, pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true }, runs_on } });
    expect(effort()).toHaveTextContent(/^Xhigh$/);
    expect(screen.getByRole('switch', { name: 'Ultracode' })).toHaveAttribute('aria-checked', 'true');
    expect(lines()).toEqual(['Build takes this from its next turn.']);
    rerender({ row: { ...ROW, pick: { model: 'claude-opus-5-5', effort: 'low', ultracode: false } } });
    expect(effort()).toHaveTextContent(/^Low$/);
    expect(lines()).toEqual([]);
  });

  it('puts the picks back and says so when the save fails or the sidecar answers picks_locked, and leaves them on to try again', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(answer(500, { detail: 'boom' }));
    renderComposer();
    await ready();
    await userEvent.click(effort());
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Max' }));
    await settle();
    expect(effort()).toHaveTextContent(/^High$/);
    expect(lines()).toEqual(['Couldn’t save Build’s picks. Try again.']);
    expect(effort()).toBeEnabled();

    vi.mocked(authFetch).mockResolvedValueOnce(answer(409, { detail: 'picks_locked' }));
    await userEvent.click(effort());
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Low' }));
    await settle();
    expect(effort()).toHaveTextContent(/^High$/);
    expect(lines()).toEqual(['Cowork can’t change Build’s model or effort.']);
    expect(effort()).toBeEnabled();
  });

  it('locks a Codex tab’s picks, under its own pill', async () => {
    const { container } = renderComposer({ harness: 'codex_tab' });
    await ready();
    expect(container.querySelector('.harness-menu-trigger')).toHaveTextContent('Codex · your sign-in');
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled();
    expect(effort()).toBeDisabled();
    expect(lines()).toEqual(['Cowork can’t change Build’s model or effort.']);
  });

  it.each([
    ['its row', { row: rowOn('mindshub') }, 'Claude · MindsHub'],
    ['its row', { row: rowOn('own_login') }, 'Claude · your sign-in'],
    ['its row over its launch', { row: rowOn('mindshub'), hosted: { ...HOSTED, launchMode: 'own_login' } }, 'Claude · MindsHub'],
    ['its launch, before its row loads', { row: undefined, hosted: { ...HOSTED, launchMode: 'mindshub' } }, 'Claude · MindsHub'],
    ['its launch, before its row loads', { row: undefined, hosted: { ...HOSTED, launchMode: 'own_login' } }, 'Claude · your sign-in'],
    ['its launch, where its row names no path', { row: rowOn(null), hosted: { ...HOSTED, launchMode: 'mindshub' } }, 'Claude · MindsHub'],
  ] as const)('names the Claude path a Claude Code agent runs on, from %s', async (_source, props, name) => {
    renderComposer(props);
    await ready();
    expect(pill()).toHaveTextContent(name);
    expect(screen.getByTitle(name)).toBeVisible();
  });

  it('names Claude alone where neither the row nor the launch names a path, and never guesses one', async () => {
    renderComposer({ row: rowOn(null), hosted: HOSTED });
    await ready();
    expect(pill()?.textContent?.trim()).toBe('Agents Claude');
  });

  it('follows the agent onto the other Claude path when a relaunch moves its row, and keeps a saved pick’s path', async () => {
    vi.mocked(authFetch).mockResolvedValue(answer(200, { model: 'claude-opus-5-5', effort: 'medium', ultracode: false }));
    const { rerender } = renderComposer({ row: rowOn('mindshub') });
    await ready();
    await userEvent.click(effort());
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Medium' }));
    await waitFor(() => expect(effort()).toHaveTextContent(/^Medium$/));
    expect(pill()).toHaveTextContent('Claude · MindsHub');
    rerender({ row: rowOn('own_login') });
    expect(pill()).toHaveTextContent('Claude · your sign-in');
  });

  it.each([['claude_code', 'Claude · your sign-in'], ['codex_tab', 'Codex · your sign-in']] as const)(
    'reads each of a %s agent’s picks whole on hover, for a narrow composer that cuts them', async (harness, name) => {
      renderComposer({ harness });
      await ready();
      expect(screen.getByTitle(name)).toHaveTextContent(name);
      const model = screen.getByRole('combobox', { name: 'Model' });
      expect(model.title).not.toBe('');
      expect(model).toHaveTextContent(model.title);
      expect(within(effort()).getByTitle('High')).toBeVisible();
    });

  /* happy-dom does no layout, so the rules are locked as written. */
  it('wraps the picks in a narrow composer, then shortens them with an ellipsis, and never Send', () => {
    const css = (path: string) => readFileSync(resolve(process.cwd(), 'src/renderer/cowork', path), 'utf8');
    const chat = css('factory/agent/hosted-chat.css');
    expect(chat).toMatch(/\n\.factory-hosted-chat__composer \{[^}]*grid-template-columns: minmax\(0, 1fr\);/);
    expect(chat).toMatch(/\n\.factory-hosted-chat__composer \.composer-toolbar > :has\(> \.harness-menu-trigger\) \{\s+flex-wrap: wrap;\s+\}/);
    expect(chat).toMatch(/\n\.factory-hosted-chat__composer \.meta-pill,\n\.factory-hosted-chat__composer button\[role="combobox"\] \{\s+min-width: 0;\s+white-space: nowrap;\s+\}/);
    expect(chat).toMatch(/\n\.factory-hosted-chat__composer \.meta-pill > span:not\(\.sr-only\) \{\s+overflow: hidden;\s+text-overflow: ellipsis;\s+\}/);
    const app = css('styles/globals.css');
    expect(app).toMatch(/\n\.composer-toolbar \.meta-pill > \* \{ min-width: 0; \}/);
    expect(app).toMatch(/\n\.send-slot \{[^}]*flex-shrink: 0;/);
  });

  it('locks the coordinator’s picks while it runs, and the picks of an agent that ended for good', async () => {
    const { rerender } = renderComposer({ picksHeld: true });
    await ready();
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled();
    expect(effort()).toBeDisabled();
    expect(lines()).toEqual(['Build keeps its model and effort while it runs.']);
    expect(document.querySelector('.factory-hosted-chat__foot.text-ink-3')).toHaveTextContent('Build keeps its model and effort while it runs.');
    rerender({ picksHeld: false });
    expect(effort()).toBeEnabled();
    expect(lines()).toEqual([]);
    rerender({ live: false });
    expect(effort()).toBeDisabled();
    expect(lines()).toEqual([]);
    expect(authFetch).not.toHaveBeenCalled();
  });
});

describe("a hosted agent's unsent Chat text", () => {
  it('shows the text desktop main kept, and writes what the user types once they pause, and at once as the page hides', async () => {
    main.set(SESSION, 'Saved words');
    renderComposer();
    await waitFor(() => expect(box()).toHaveValue('Saved words'));
    expect(host.read).toHaveBeenCalledExactlyOnceWith(SESSION);
    await userEvent.type(box(), ' and more');
    expect(host.write).not.toHaveBeenCalled();
    await pause();
    expect(host.write).toHaveBeenCalledExactlyOnceWith(SESSION, 'Saved words and more');
    await userEvent.type(box(), '!');
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(host.write).toHaveBeenLastCalledWith(SESSION, 'Saved words and more!');
  });

  it('brings the text back after a reload, from desktop main', async () => {
    const view = renderComposer();
    await ready();
    await userEvent.type(box(), 'Check the export');
    await pause();
    view.unmount();
    resetChatDraftsForTests();
    renderComposer();
    await waitFor(() => expect(box()).toHaveValue('Check the export'));
  });

  it('keeps the box off until the read answers', async () => {
    let answerRead!: (read: ChatDraftRead) => void;
    host.read.mockImplementation(() => new Promise(resolve => { answerRead = resolve; }));
    renderComposer();
    expect(box()).toBeDisabled();
    await act(async () => { answerRead({ kind: 'read', text: 'kept' }); });
    await ready();
    expect(box()).toHaveValue('kept');
  });

  it.each([
    ['answers failed', async () => ({ kind: 'failed' }) as const],
    ['rejects', async () => { throw new Error('no handler'); }],
  ])('writes nothing over the file after a read that %s, and says so', async (_name, read) => {
    host.read.mockImplementation(read);
    renderComposer();
    await ready();
    expect(lines()).toEqual(['Couldn’t load your unsent text for Build. Cowork won’t keep what you type here after a restart.']);
    await userEvent.type(box(), 'typed anyway');
    await pause();
    expect(host.write).not.toHaveBeenCalled();
  });

  it('reads again at the next mount after a failed read while the box is empty, and keeps it unread while it holds words', async () => {
    host.read.mockResolvedValueOnce({ kind: 'failed' });
    main.set(SESSION, 'kept by main');
    const first = renderComposer();
    await ready();
    expect(box()).toHaveValue('');
    first.unmount();
    renderComposer().unmount();
    await settle();
    expect(host.read).toHaveBeenCalledTimes(2);
    /* The second read answered, so a third mount reads nothing. */
    renderComposer().unmount();
    await settle();
    expect(host.read).toHaveBeenCalledTimes(2);
    const third = renderComposer();
    await waitFor(() => expect(box()).toHaveValue('kept by main'));
    third.unmount();

    resetChatDraftsForTests();
    host.read.mockClear();
    host.read.mockResolvedValueOnce({ kind: 'failed' });
    const view = renderComposer({ sessionId: OTHER });
    await ready();
    await userEvent.type(box(), 'typed after the failure');
    view.unmount();
    renderComposer({ sessionId: OTHER });
    await ready();
    expect(host.read).toHaveBeenCalledOnce();
    expect(box()).toHaveValue('typed after the failure');
  });

  it('keeps a box whose read failed unread through a records delete', async () => {
    host.read.mockResolvedValueOnce({ kind: 'failed' });
    renderComposer();
    await ready();
    act(() => { announceRecordsDelete({ kind: 'all', committed: true }); });
    await userEvent.type(box(), 'after the delete');
    await pause();
    expect(host.write).not.toHaveBeenCalled();
  });

  it('leaves the box empty when a records delete lands while the read runs', async () => {
    let answerRead!: (read: ChatDraftRead) => void;
    host.read.mockImplementation(() => new Promise(resolve => { answerRead = resolve; }));
    renderComposer();
    act(() => { announceRecordsDelete({ kind: 'agent', sessionId: SESSION, committed: true }); });
    await act(async () => { answerRead({ kind: 'read', text: 'deleted words' }); });
    await ready();
    expect(box()).toHaveValue('');
  });

  it.each([
    ['this agent’s records delete', { kind: 'agent', sessionId: SESSION, committed: true } as const],
    ['Delete all', { kind: 'all', committed: true } as const],
  ])('empties the box at %s, and cancels the write on its way', async (_name, scope) => {
    renderComposer();
    await ready();
    await userEvent.type(box(), 'private words');
    act(() => { announceRecordsDelete(scope); });
    await waitFor(() => expect(box()).toHaveValue(''));
    await pause();
    expect(host.write).not.toHaveBeenCalled();
  });

  /* Desktop main drops the text only once the delete committed, so a box
     that emptied on a refusal would write over the text main still holds. */
  it.each([
    ['this agent’s records delete answers 409', async () => {
      vi.mocked(authFetch).mockResolvedValueOnce(answer(409, { detail: 'agent_running' }));
      expect(await deleteRecords(SESSION)).toEqual({ ok: false, reason: 'agent_running' });
    }],
    ['this agent’s records delete times out', async () => {
      vi.mocked(authFetch).mockRejectedValueOnce(new DOMException('The operation timed out.', 'TimeoutError'));
      expect(await deleteRecords(SESSION)).toEqual({ ok: false, reason: 'failed' });
    }],
    ['Delete all is refused', async () => { announceRecordsDelete({ kind: 'all', committed: false }); }],
  ])('keeps the box’s words and writes them when %s', async (_name, refuse) => {
    renderComposer();
    await ready();
    await userEvent.type(box(), 'private words');
    await act(refuse);
    await pause();
    expect(box()).toHaveValue('private words');
    expect(host.write).toHaveBeenCalledExactlyOnceWith(SESSION, 'private words');
    expect(main.get(SESSION)).toBe('private words');
  });

  it('empties the box when this agent’s records delete commits, its cleanup failed or not', async () => {
    renderComposer();
    await ready();
    await userEvent.type(box(), 'private words');
    vi.mocked(authFetch).mockResolvedValueOnce(answer(500, { detail: RECORDS_DELETE_CLEANUP_FAILED }));
    await act(async () => { await deleteRecords(SESSION); });
    await waitFor(() => expect(box()).toHaveValue(''));
    await pause();
    expect(host.write).not.toHaveBeenCalled();
  });

  it('keeps the box at another agent’s records delete', async () => {
    renderComposer();
    await ready();
    await userEvent.type(box(), 'mine');
    act(() => { announceRecordsDelete({ kind: 'agent', sessionId: OTHER, committed: true }); });
    await pause();
    expect(box()).toHaveValue('mine');
    expect(host.write).toHaveBeenCalledExactlyOnceWith(SESSION, 'mine');
  });

  it('reads and writes nothing for an agent that ended for good, and drops the write on its way at the end', async () => {
    const { rerender } = renderComposer();
    await ready();
    await userEvent.type(box(), 'before the end');
    rerender({ live: false });
    await pause();
    expect(box()).toHaveValue('before the end');
    expect(host.write).not.toHaveBeenCalled();
    await userEvent.type(box(), ' and after');
    await pause();
    expect(host.write).not.toHaveBeenCalled();
    act(() => { announceRecordsDelete({ kind: 'all', committed: true }); });
    await userEvent.type(box(), 'after the delete');
    await pause();
    expect(host.write).not.toHaveBeenCalled();

    resetChatDraftsForTests();
    host.read.mockClear();
    rerender({ sessionId: OTHER, live: false });
    await ready();
    expect(host.read).not.toHaveBeenCalled();
  });

  it('reads the kept text again when an agent counted as ended turns out to run', async () => {
    main.set(SESSION, 'kept by main');
    const { rerender } = renderComposer({ live: false });
    await ready();
    expect(host.read).not.toHaveBeenCalled();
    rerender({ live: true });
    await waitFor(() => expect(box()).toHaveValue('kept by main'));
    await userEvent.type(box(), '!');
    await pause();
    expect(host.write).toHaveBeenCalledExactlyOnceWith(SESSION, 'kept by main!');
  });
});

describe("an image pasted or dropped into a hosted agent's Chat box", () => {
  const PROJECT = '75ede942-5d41-457a-83bb-ac8ca2a5ec20';
  const STORED = "/Users/me/.cowork/library/p1/images/it's 0b6c.png";

  function image(name = 'shot.png', type = 'image/png', size = 2048): File {
    const file = new File([new Uint8Array(8)], name, { type });
    Object.defineProperty(file, 'size', { value: size });
    return file;
  }

  /* A paste's clipboard or a drop's transfer as Chromium fills it. */
  function transfer(files: readonly File[], strings: Record<string, string> = {}) {
    const items = [
      ...files.map(file => ({ kind: 'file', type: file.type, getAsFile: () => file, getAsString: () => {} })),
      ...Object.keys(strings).map(type => ({ kind: 'string', type, getAsFile: () => null, getAsString: () => {} })),
    ];
    return { files, items, types: [...(files.length > 0 ? ['Files'] : []), ...Object.keys(strings)], getData: (type: string) => strings[type] ?? '' };
  }

  /* A store that answers when the test says. */
  function heldStore() {
    let answer!: (result: unknown) => void;
    store.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    return (absolutePath = STORED) => act(async () => { answer({ ok: true, link: '../images/0b6c.png', absolutePath }); });
  }

  beforeEach(() => { store.mockReset(); });

  it('saves a pasted image, holds Send while it saves, and adds its quoted path to the text', async () => {
    const answer = heldStore();
    renderComposer({ projectId: PROJECT });
    await ready();
    await userEvent.type(box(), 'look at this');
    const shot = image();
    let taken = false;
    await act(async () => { taken = !fireEvent.paste(box(), { clipboardData: transfer([shot]) }); });
    expect(taken).toBe(true);
    expect(store).toHaveBeenCalledWith(PROJECT, shot);
    expect(lines()).toContain('Saving image…');
    expect(send()).toBeDisabled();
    await answer();
    await waitFor(() => expect(box().value).toBe("look at this\n'/Users/me/.cowork/library/p1/images/it'\\''s 0b6c.png' "));
    expect(lines()).not.toContain('Saving image…');
    expect(send()).toBeEnabled();
  });

  it('saves a dropped image the same way, and refuses a dropped PDF beside it', async () => {
    const answer = heldStore();
    renderComposer({ projectId: PROJECT });
    await ready();
    await act(async () => { fireEvent.drop(box(), { dataTransfer: transfer([image(), new File(['%PDF'], 'a.pdf', { type: 'application/pdf' })]) }); });
    await answer('/lib/images/0b6c.png');
    await waitFor(() => expect(box().value).toBe("'/lib/images/0b6c.png' "));
    expect(lines()).toContain('Only PNG, JPEG, GIF and WebP images can be added.');
  });

  it('leaves a paste of text to the box, and refuses an image over the limit without saving it', async () => {
    renderComposer({ projectId: PROJECT });
    await ready();
    expect(fireEvent.paste(box(), { clipboardData: transfer([], { 'text/plain': 'hello' }) })).toBe(true);
    act(() => { fireEvent.paste(box(), { clipboardData: transfer([image('huge.png', 'image/png', 200 * 1024 * 1024)]) }); });
    expect(store).not.toHaveBeenCalled();
    expect(lines().some(line => line.startsWith('That image is 200 MB.'))).toBe(true);
  });

  it('refuses a stored path with a control character, and adds nothing', async () => {
    const answer = heldStore();
    renderComposer({ projectId: PROJECT });
    await ready();
    await act(async () => { fireEvent.paste(box(), { clipboardData: transfer([image()]) }); });
    await answer('/lib/al\x1b[201~pha/images/0b6c.png');
    await waitFor(() => expect(lines()).toContain('The image was saved, but its folder’s path holds a character that can’t be typed, so it wasn’t added.'));
    expect(box().value).toBe('');
  });

  it('takes no image before the page knows its project, or once the agent ended for good', async () => {
    const view = renderComposer({ projectId: null });
    await ready();
    expect(fireEvent.paste(box(), { clipboardData: transfer([image()]) })).toBe(true);
    view.rerender({ projectId: PROJECT, live: false });
    expect(fireEvent.paste(box(), { clipboardData: transfer([image()]) })).toBe(true);
    expect(store).not.toHaveBeenCalled();
  });
});
