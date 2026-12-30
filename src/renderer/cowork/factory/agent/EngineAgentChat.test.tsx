import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { codingApi, type CodingEvent, type CodingSession } from '../../code/api';
import { useCodingSession } from '../../code/useCodingSession';
import { factoryLaunch, factoryTray } from '../../../platform/host';
import { readComposerDraft, resetComposerDrafts, writeComposerDraft } from '../../code/composerDrafts';
import { bindTrayReopenDraft, forgetTrayReopenDraftsInMemory, resetTrayReopenDrafts, trayReopenDraft } from '../library/trayReopenDrafts';
import { ask, keptAsk } from '../inbox/inboxFixtures';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import { EngineAgentChat, EngineAgentRecordsDeleted } from './EngineAgentChat';
import type { EngineAgentInfo } from '../../../../shared/factory-launch';
import { writesCode, type WorktreeAuthority } from '../../../../shared/factory-worktree';
import { beginStart, forgetStartRecords, type StartRun } from '../start/startRecord';
import { useWorktreeAuthority } from '../start/WorktreeCheck';

vi.mock('../../code/useCodingSession', async original => ({
  ...await original<typeof import('../../code/useCodingSession')>(), useCodingSession: vi.fn(),
}));

/* The composer as it is, with the picks each render of this Chat gave it. */
const { given } = vi.hoisted(() => ({ given: [] as unknown[] }));
vi.mock('../../code/CodeComposer', async original => {
  const { CodeComposer } = await original<typeof import('../../code/CodeComposer')>();
  return { CodeComposer: (props: ComponentProps<typeof CodeComposer>) => { given.push(props.picks); return <CodeComposer {...props} />; } };
});

const AUTHORIZED: WorktreeAuthority = {
  authorized: true, held_by: null, holder_session_id: null, holder_busy: false, holder_background: false, holder_state_since: null,
};

const agent: EngineAgentInfo = {
  harness: 'codex_engine', name: 'start-work-12', workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'start_work', sessionId: 'engine-12',
};
const session: CodingSession = {
  schema_version: 1, id: agent.sessionId, title: 'Trace the failure', engine_id: 'codex', engine_adapter_version: '1',
  model: 'model-one', reasoning_effort: 'low', permission_mode: 'read_only', task_mode: 'plan', status: 'completed',
  source_path: '/work/repo', workspace_path: '/work/repo', workspace_kind: 'git_worktree', source_dirty: false,
  event_count: 1, created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:01:00Z', factory_owned: true,
};
/* The Chat as the agent's page renders it, with the folder's holder the page reads once. */
function Chat(props: Omit<ComponentProps<typeof EngineAgentChat>, 'authority'>) {
  const authority = useWorktreeAuthority((props.active ?? true) && writesCode(props.agent.flowAgent) ? props.agent.sessionId : null);
  return <EngineAgentChat {...props} authority={authority} />;
}
const modelMeta = { modelEfforts: { 'model-one': { efforts: ['low', 'high'] }, 'model-two': { efforts: ['low', 'high', 'max'] } } };
function show(overrides: Partial<CodingSession> = {}, selected = agent, inbox?: Pick<FactoryInbox, 'asks' | 'answer' | 'latest'>) {
  vi.mocked(useCodingSession).mockReturnValue({
    session: { ...session, ...overrides }, events: [], latestEvents: {}, diff: [], git: null, loading: false, error: '', reviewError: '',
    refresh: vi.fn(async () => {}), refreshReview: vi.fn(async () => {}),
  });
  return render(<Chat agent={selected} inbox={inbox} modelMeta={modelMeta} />);
}
beforeEach(() => {
  vi.spyOn(codingApi, 'models').mockResolvedValue({ items: ['model-one', 'model-two'] });
  vi.spyOn(codingApi, 'updateSession').mockResolvedValue(session);
  vi.spyOn(codingApi, 'turn').mockResolvedValue(session);
  vi.spyOn(codingApi, 'steer').mockResolvedValue(session);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); resetComposerDrafts(); resetTrayReopenDrafts(); forgetStartRecords(); });

const START = 'Start work on work item 00000012 (feature). Read it with work_item_get.';
function message(seq: number, text: string): CodingEvent {
  return { schema_version: 1, seq, timestamp: '2026-12-01T10:00:00Z', type: 'user_message', title: 'You', text, phase: 'completed', data: {} };
}
function showEvents(events: CodingEvent[]) {
  vi.mocked(useCodingSession).mockReturnValue({
    session, events, latestEvents: {}, diff: [], git: null, loading: false, error: '', reviewError: '',
    refresh: vi.fn(async () => {}), refreshReview: vi.fn(async () => {}),
  });
  return render(<Chat agent={agent} modelMeta={modelMeta} />).container;
}

it.each([['no note', '', null], ['a note', '\nKeep the old API.', 'Keep the old API.']])(
  "opens with the agent's start, with %s, and draws a later message as the user's bubble", (_case, added, note) => {
    const chat = showEvents([message(1, START + added), message(2, 'Run the tests')]);
    const start = screen.getByText('Plan started').closest('.factory-chat__line');
    expect(start?.querySelector('.factory-chat__line-prompt')?.textContent ?? null).toBe(note);
    expect(chat).not.toHaveTextContent('work_item_get');
    expect([...chat.querySelectorAll('.user-turn-bubble')].map(bubble => bubble.textContent)).toEqual(['Run the tests']);
  });

it("draws the first message a trimmed log still holds as the user's bubble", () => {
  const chat = showEvents([message(41, 'Run the tests')]);
  expect(screen.queryByText('Plan started')).toBeNull();
  expect(chat.querySelector('.user-turn-bubble')).toHaveTextContent('Run the tests');
});

it('suspends the coding session while its agent chat is hidden and resumes it on return', () => {
  const view = show();
  view.rerender(<Chat agent={agent} active={false} />);
  expect(useCodingSession).toHaveBeenLastCalledWith(agent.sessionId, false, { includeReview: false });
  view.rerender(<Chat agent={agent} active />);
  expect(useCodingSession).toHaveBeenLastCalledWith(agent.sessionId, true, { includeReview: false });
});

it('answers a Factory MCP question in its owning Chat while the coding engine has no native question', async () => {
  const question = ask('merge', { harness: 'codex_engine', session_id: agent.sessionId, work_item_id: agent.workItemId,
    kind: 'question', source: 'mcp', expiry_effect: 'no_answer', opened_seq: 10, summary: 'Which branch?',
    questions: [{ text: 'Which branch?', multi_select: false, is_other: true,
      options: [{ label: 'Left', description: null }, { label: 'Right', description: null }] }] });
  const answer = vi.fn<FactoryInbox['answer']>().mockResolvedValue(undefined);
  const native = vi.spyOn(codingApi, 'answerQuestion');
  const asks = [question, { ...question, ask_id: 'other-project', project_id: 'p2', summary: 'Other project' },
    { ...question, ask_id: 'other-session', session_id: 's2', summary: 'Other session' }];
  const view = show({ project_id: 'p1', pending_question: null }, agent, { asks, answer, latest: [] });
  expect(screen.queryByText('Other project')).toBeNull();
  expect(screen.queryByText('Other session')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Right' }));
  expect(answer).toHaveBeenCalledExactlyOnceWith('merge', { answers: [{ index: 0, values: ['Right'], text: null }] });
  expect(native).not.toHaveBeenCalled();
  view.rerender(<Chat agent={agent}
    inbox={{ asks: [{ ...question, state: 'answered' }], answer, latest: [] }} />);
  /* The answered question leaves the Chat for the agent page's History. */
  expect(screen.queryByText('Which branch?')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Right' })).toBeNull();
});

/* Plan's hand-off to Build, open in its Chat, with a cut-off question that opened before it. */
function showSignOff(events: CodingEvent[]) {
  const own = { harness: 'codex_engine' as const, session_id: agent.sessionId, work_item_id: agent.workItemId };
  const asks = [keptAsk('kept', {}, { ...own, opened_seq: 10 }), ask('sign-off', { ...own, kind: 'sign_off', source: 'sidecar', opened_seq: 20,
    summary: 'Fix the parser, not the test.', handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: true } })];
  const inbox = { asks, answer: vi.fn<FactoryInbox['answer']>(), latest: [] };
  const chat = (log: CodingEvent[]) => {
    vi.mocked(useCodingSession).mockReturnValue({
      session: { ...session, project_id: 'p1' }, events: log, latestEvents: {}, diff: [], git: null, loading: false, error: '', reviewError: '',
      refresh: vi.fn(async () => {}), refreshReview: vi.fn(async () => {}),
    });
    return <Chat agent={agent} inbox={inbox} modelMeta={modelMeta} />;
  };
  const view = render(chat(events));
  return { container: view.container, log: (next: CodingEvent[]) => view.rerender(chat(next)) };
}
const follows = (before: Element, after: Element) => Boolean(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING);

it("puts its open cards after the transcript's last item, the sign-off first, and outside the composer's dock", () => {
  const { container } = showSignOff([message(1, START), message(2, 'Run the tests')]);
  const cards = [...container.querySelectorAll('.factory-ask')];
  expect(cards).toHaveLength(2);
  expect(cards[0]).toHaveTextContent('Fix the parser, not the test.');
  expect(follows(screen.getByText('Run the tests'), cards[0])).toBe(true);
  expect(screen.getByRole('log')).toContainElement(cards[0] as HTMLElement);
  expect(container.querySelector('.code-composer-dock .factory-ask')).toBeNull();
});

it("keeps a half-typed note on the sign-off while the agent's events arrive", async () => {
  const { log } = showSignOff([message(1, START)]);
  await userEvent.click(screen.getByRole('button', { name: /send back|revise/i }));
  const note = screen.getAllByRole('textbox').find(box => !box.closest('.code-composer-dock'))!;
  await userEvent.type(note, 'Split the');
  log([message(1, START), message(2, 'One more thing')]);
  expect(screen.getByText('One more thing')).toBeInTheDocument();
  expect(note).toBeInTheDocument();
  expect(note).toHaveValue('Split the');
});

it('shows its own open kept question in its Chat and answers it there', async () => {
  const own = { harness: 'codex_engine' as const, session_id: agent.sessionId, work_item_id: agent.workItemId };
  const answer = vi.fn<FactoryInbox['answer']>().mockResolvedValue(undefined);
  show({ project_id: 'p1' }, agent, { asks: [
    keptAsk('kept', {}, { ...own, opened_seq: 20 }), keptAsk('closed', {}, { ...own, opened_seq: 21, state: 'answered' }),
    keptAsk('other', {}, { ...own, opened_seq: 22, session_id: 's2' }),
  ], answer, latest: [] });
  expect(screen.getAllByRole('heading', { name: 'Which database should the export read?' })).toHaveLength(1);
  await userEvent.click(screen.getByRole('button', { name: 'SQLite' }));
  await userEvent.click(screen.getByRole('button', { name: 'Send answer' }));
  expect(answer).toHaveBeenCalledExactlyOnceWith('kept', { decision: 'answer', answers: [{ index: 0, values: ['SQLite'] }] });
});

it("shows the questions on its own pages in its Chat and opens the finding at the item", async () => {
  const question = ask('page-question', { session_id: agent.sessionId, work_item_id: agent.workItemId, kind: 'question', opened_seq: 11,
    answerable_in: ['inbox'], summary: 'Ship both together?', questions: [{ text: 'Ship both together?', options: [], multi_select: false, is_other: true }],
    page_id: 'pg_plan', line: 9, item_key: 'q1', page_title: 'Release plan' });
  const inbox = { asks: [question, { ...question, ask_id: 'other-session', session_id: 's2', summary: 'Other session' }],
    answer: vi.fn<FactoryInbox['answer']>(), latest: [] };
  const onOpenPage = vi.fn();
  const view = show({ project_id: 'p1' }, agent, inbox);
  view.rerender(<Chat agent={agent} inbox={inbox} modelMeta={modelMeta} onOpenPage={onOpenPage} />);
  expect(screen.getByRole('heading', { name: 'Ship both together?' })).toBeVisible();
  expect(screen.queryByText('Other session')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Open the finding' }));
  expect(onOpenPage).toHaveBeenCalledExactlyOnceWith({ id: 'pg_plan', title: 'Release plan', projectId: 'p1', line: 9 });
});

it('leaves an engine question to its native card and still shows the agent’s MCP question', () => {
  const pending = { id: 'q-engine', questions: [{ id: 'parser', header: 'Parser', question: 'Which parser?',
    options: [{ label: 'peg', description: '' }, { label: 'lalr', description: '' }], isOther: false, isSecret: false }] };
  const scope = { harness: 'codex_engine' as const, session_id: agent.sessionId, work_item_id: agent.workItemId,
    kind: 'question' as const, expiry_effect: 'no_answer' as const };
  const engine = ask('engine-question', { ...scope, source: 'engine', opened_seq: 11, summary: 'Which parser?',
    questions: [{ text: 'Which parser?', multi_select: false, is_other: false,
      options: [{ label: 'peg', description: null }, { label: 'lalr', description: null }] }] });
  const mcp = ask('mcp-question', { ...scope, source: 'mcp', opened_seq: 12, summary: 'Which branch?',
    questions: [{ text: 'Which branch?', multi_select: false, is_other: true,
      options: [{ label: 'Left', description: null }, { label: 'Right', description: null }] }] });
  show({ project_id: 'p1', pending_question: pending }, agent, { asks: [engine, mcp], answer: vi.fn(async () => undefined), latest: [] });
  expect(screen.getAllByText('Which parser?')).toHaveLength(1);
  expect(screen.getAllByRole('radio', { name: 'peg' })).toHaveLength(1);
  expect(screen.getByRole('heading', { name: 'Which branch?' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Right' })).toBeVisible();
});

it('sends a follow-up using the newly selected model and effort, without offering a plan-to-build action', async () => {
  const user = userEvent.setup();
  show();
  expect(screen.getByRole('region', { name: 'Plan' })).toBeVisible();
  expect(screen.queryByRole('button', { name: /^Agents\b/ })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Build' })).toBeNull();
  fireEvent.keyDown(document.body, { key: 'Enter' });
  expect(codingApi.turn).not.toHaveBeenCalled();
  await user.click(screen.getByRole('combobox', { name: 'Model' }));
  await user.click(await screen.findByRole('option', { name: /model two/i }));
  await user.click(screen.getByRole('button', { name: 'Effort' }));
  // An existing engine session can use any effort its model advertises.
  await user.click(screen.getByRole('menuitemradio', { name: 'Max' }));
  const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });
  fireEvent.change(input, { target: { value: 'Review the failure again' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(codingApi.turn).toHaveBeenCalledWith(agent.sessionId, 'Review the failure again', []));
  expect(codingApi.updateSession).toHaveBeenCalledExactlyOnceWith(agent.sessionId, { model: 'model-two', reasoning_effort: 'max' });
  expect(vi.mocked(codingApi.updateSession).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(codingApi.turn).mock.invocationCallOrder[0]);
});

it("holds the model and the effort in the composer's toolbar, before Send, and shows a change there", async () => {
  show();
  const send = screen.getByRole('button', { name: 'Send follow-up' });
  const model = () => screen.getByRole('combobox', { name: 'Model' });
  const toolbar = send.closest('.code-composer__actions') as HTMLElement;
  for (const pick of [model(), screen.getByRole('button', { name: 'Effort' })]) {
    expect(toolbar).toContainElement(pick);
    expect(pick).toHaveClass('meta-pill');
    expect(pick.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  await userEvent.click(model());
  await userEvent.click(await screen.findByRole('option', { name: /model two/i }));
  expect(model()).toHaveTextContent(/model two/i);
  expect(toolbar).toContainElement(model());
});

it("gives the composer the same picks while the agent's events stream in, and new ones as it starts to work", () => {
  const view = show();
  const first = given.at(-1);
  expect(first).toBeTruthy();
  const stream = (overrides: Partial<CodingSession>, events: CodingEvent[]) => {
    vi.mocked(useCodingSession).mockReturnValue({
      session: { ...session, ...overrides }, events, latestEvents: {}, diff: [], git: null, loading: false, error: '', reviewError: '',
      refresh: vi.fn(async () => {}), refreshReview: vi.fn(async () => {}),
    });
    const renders = given.length;
    view.rerender(<Chat agent={agent} modelMeta={modelMeta} />);
    expect(given.length).toBeGreaterThan(renders);
  };
  stream({ event_count: 2 }, [message(2, 'One')]);
  stream({ event_count: 3, updated_at: '2026-12-01T10:02:00Z' }, [message(2, 'One'), message(3, 'Two')]);
  expect(given.at(-1)).toBe(first);
  stream({ status: 'running' }, [message(2, 'One')]);
  expect(given.at(-1)).not.toBe(first);
  expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled();
});

const NOTES = '> the intro\n\nWhy two passes?';
const FOUND = [{ note_id: 'n1', resolved_version: 4, line: 12 }];
const bindNotes = () => bindTrayReopenDraft({
  sessionId: agent.sessionId, sendId: 'ts_1', pageId: 'pg', noteCount: 1, harness: 'codex_engine', text: NOTES, notes: FOUND,
});
const REOPEN_SEND = { harness: 'codex_engine', sendId: 'ts_1', sessionId: agent.sessionId, pageId: 'pg', noteCount: 1, notes: FOUND } as const;

it("sends the notes a Proposed send's Reopen put in its composer through the reopen send route, and no turn", async () => {
  const reopenSend = vi.spyOn(factoryTray, 'reopenSend').mockResolvedValue({ kind: 'typed', sendId: 'ts_1', agentName: 'start-work-12', state: 'read' });
  bindNotes();
  show();
  const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });
  expect(input).toHaveValue(NOTES);
  expect(reopenSend).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(reopenSend).toHaveBeenCalledExactlyOnceWith(REOPEN_SEND));
  expect(codingApi.turn).not.toHaveBeenCalled();
  expect(trayReopenDraft(agent.sessionId)).toBeNull();
});

/* The window reloaded between the Reopen and the Send: the binding comes
   back from the draft store with the composer's text. */
it('sends the bound notes through the reopen send route after a reload, and no turn', async () => {
  const reopenSend = vi.spyOn(factoryTray, 'reopenSend').mockResolvedValue({ kind: 'typed', sendId: 'ts_1', agentName: 'start-work-12', state: 'read' });
  bindNotes();
  forgetTrayReopenDraftsInMemory();
  show();
  const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });
  expect(input).toHaveValue(NOTES);
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(reopenSend).toHaveBeenCalledExactlyOnceWith(REOPEN_SEND));
  expect(codingApi.turn).not.toHaveBeenCalled();
});

/* A Review, Build or Debug writer released its branch when it ended, so
   its composer is off for its own words and on for the bound notes, whose
   reopen takes the branch back. */
it.each([
  ['sends the bound notes', true],
  ['sends nothing with no notes bound', false],
] as const)('%s from an ended code writer whose branch another agent holds', async (_, bound) => {
  const reopenSend = vi.spyOn(factoryTray, 'reopenSend').mockResolvedValue({ kind: 'typed', sendId: 'ts_1', agentName: 'review-12', state: 'read' });
  vi.spyOn(factoryLaunch, 'worktreeAuthority').mockResolvedValue({
    kind: 'ok', value: { ...AUTHORIZED, authorized: false, held_by: 'review-12', holder_session_id: 'review-session' },
  });
  if (bound) bindNotes();
  else writeComposerDraft(agent.sessionId, { prompt: NOTES, attachments: [] });
  show({}, { ...agent, flowAgent: 'review' });
  expect(await screen.findByText(/Resume stops review-12/)).toBeVisible();
  const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });
  expect(input).toHaveValue(NOTES);
  if (!bound) {
    expect(screen.getByRole('button', { name: 'Send follow-up' })).toBeDisabled();
    return;
  }
  expect(screen.getByRole('button', { name: 'Send follow-up' })).toBeEnabled();
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(reopenSend).toHaveBeenCalledExactlyOnceWith(REOPEN_SEND));
  expect(codingApi.turn).not.toHaveBeenCalled();
});

it('drops the notes from the composer and says where they went when the sidecar returned the send to the tray', async () => {
  vi.spyOn(factoryTray, 'reopenSend').mockResolvedValue({
    kind: 'returned', sendId: 'ts_1', agentName: 'start-work-12', reason: 'stale_passage', staleNoteIds: ['n1'],
  });
  bindNotes();
  show();
  const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(await screen.findByRole('alert')).toHaveTextContent('Plan didn’t get your notes. They’re back in the tray on their page.');
  await waitFor(() => expect(input).toHaveValue(''));
  expect(readComposerDraft(agent.sessionId)?.prompt ?? '').toBe('');
  expect(trayReopenDraft(agent.sessionId)).toBeNull();
  expect(codingApi.turn).not.toHaveBeenCalled();
});

it('makes edited notes a normal draft, which sends as a turn', async () => {
  const reopenSend = vi.spyOn(factoryTray, 'reopenSend');
  bindNotes();
  show();
  const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });
  fireEvent.change(input, { target: { value: `${NOTES} Keep one.` } });
  await waitFor(() => expect(trayReopenDraft(agent.sessionId)).toBeNull());
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(codingApi.turn).toHaveBeenCalledWith(agent.sessionId, `${NOTES} Keep one.`, []));
  expect(reopenSend).not.toHaveBeenCalled();
});

it('makes the notes a normal draft once a file joins them, which sends as a turn with the file', async () => {
  const reopenSend = vi.spyOn(factoryTray, 'reopenSend');
  const file = { name: 'a.txt', path: '/a.txt', kind: 'mention' as const };
  bindNotes();
  writeComposerDraft(agent.sessionId, { prompt: NOTES, attachments: [file] });
  show();
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Follow-up instruction' }), { key: 'Enter' });
  await waitFor(() => expect(codingApi.turn).toHaveBeenCalledWith(agent.sessionId, NOTES, [file]));
  expect(reopenSend).not.toHaveBeenCalled();
  expect(trayReopenDraft(agent.sessionId)).toBeNull();
});

it("keeps the bound notes in the composer, and says so, when the reopen send didn't go", async () => {
  vi.spyOn(factoryTray, 'reopenSend').mockResolvedValue({ kind: 'failed', failure: 'unavailable' });
  bindNotes();
  show();
  const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t reopen Plan. Try again in a moment.');
  await waitFor(() => expect(input).toHaveValue(NOTES));
  expect(trayReopenDraft(agent.sessionId)).not.toBeNull();
  expect(codingApi.turn).not.toHaveBeenCalled();
});

it('steers the running Factory agent from its Chat', async () => {
  const user = userEvent.setup();
  show({ status: 'running' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Follow-up instruction' }), { target: { value: 'Inspect the tests' } });
  await user.click(screen.getByRole('combobox', { name: 'Instruction delivery' }));
  await user.click(screen.getByRole('option', { name: 'Steer' }));
  await user.click(screen.getByRole('button', { name: 'Steer current turn' }));
  await waitFor(() => expect(codingApi.steer).toHaveBeenCalledExactlyOnceWith(agent.sessionId, 'Inspect the tests', []));
  expect(codingApi.updateSession).not.toHaveBeenCalled();
  expect(codingApi.turn).not.toHaveBeenCalled();
});
it('shows a stop refusal in Chat and leaves the running agent visible', async () => {
  vi.spyOn(codingApi, 'cancel').mockRejectedValue(new Error('Stop refused'));
  show({ status: 'running' });
  fireEvent.click(screen.getByRole('button', { name: 'Stop coding agent' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Stop refused');
  expect(screen.getByRole('textbox', { name: 'Follow-up instruction' })).toBeVisible();
});

/* Code's 409 for an agent whose records were deleted, as its routes send it:
   the server's own text, and the code in X-MindsHub-Error-Code. */
function codeAnswers409(code: string | null, detail: string) {
  const answer = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ detail }), {
    status: 409, headers: code ? { 'X-MindsHub-Error-Code': code } : {},
  }));
  vi.stubGlobal('fetch', answer);
  return answer;
}

/* A follow-up sent as a new turn to an idle agent, or as a steer or a queued
   instruction to a running one. Code refuses each for an agent whose records
   were deleted (refuse_deleted_engine_thread in cowork-server's
   records_delete.py, which CodingService._submit_turn, steer and queue_turn
   call). */
async function sendFollowUp(delivery: 'turn' | 'steer' | 'queue') {
  vi.spyOn(codingApi, delivery).mockRestore();
  show({ status: delivery === 'turn' ? 'completed' : 'running' });
  const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });
  fireEvent.change(input, { target: { value: 'Recheck the failure' } });
  if (delivery === 'steer') {
    const user = userEvent.setup();
    await user.click(screen.getByRole('combobox', { name: 'Instruction delivery' }));
    await user.click(screen.getByRole('option', { name: 'Steer' }));
  }
  fireEvent.keyDown(input, { key: 'Enter' });
}

it.each([['turn', 'turns'], ['steer', 'steer'], ['queue', 'queue']] as const)(
  "says the %s failed because the agent's records were deleted, and to start a new agent",
  async (delivery, route) => {
    const answer = codeAnswers409('records_deleted', "This agent's records were deleted, so it can't continue. Start a new agent.");
    await sendFollowUp(delivery);
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Plan’s records were deleted, so it can’t continue\. Start a new agent\.$/);
    const sent = answer.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url]) => String(url));
    expect(sent).toEqual([expect.stringMatching(new RegExp(`/api/v1/coding/sessions/${agent.sessionId}/${route}$`))]);
    expect(screen.getByRole('textbox', { name: 'Follow-up instruction' })).toHaveValue('Recheck the failure');
  },
);

it("shows Code's own text for a 409 that names another reason, or none", async () => {
  codeAnswers409(null, 'This agent is still using its branch’s worktree.');
  await sendFollowUp('turn');
  expect(await screen.findByRole('alert')).toHaveTextContent(/^This agent is still using its branch’s worktree\.$/);
});
it.each(['start_work', 'answer', 'pr_review'] as const)('shows a Read only %s agent its permission and offers no change', flowAgent => {
  show({ task_mode: 'build' }, { ...agent, flowAgent });
  expect(screen.getByRole('combobox', { name: 'Coding permissions' })).toBeDisabled();
});
it('lets a writer the person paused in Read only switch back', async () => {
  const user = userEvent.setup();
  vi.spyOn(factoryLaunch, 'worktreeAuthority').mockResolvedValue({ kind: 'ok', value: AUTHORIZED });
  show({ permission_mode: 'read_only' }, { ...agent, flowAgent: 'build' });
  await user.click(screen.getByRole('combobox', { name: 'Coding permissions' }));
  await user.click(screen.getByRole('option', { name: 'Ask for approval' }));
  await waitFor(() => expect(codingApi.updateSession).toHaveBeenCalledWith(agent.sessionId, { permission_mode: 'supervised' }));
});
/* The plan's approval keeps a permission picked while the agent plans, so the
   pick goes to the sidecar alone, with no other setting beside it. */
it.each([
  ['between its turns', 'completed'],
  ['while a turn runs', 'running'],
] as const)('sends only the permission the person picks for a writer that plans, %s', async (_when, status) => {
  const user = userEvent.setup();
  vi.spyOn(factoryLaunch, 'worktreeAuthority').mockResolvedValue({ kind: 'ok', value: AUTHORIZED });
  show({ task_mode: 'plan', permission_mode: 'supervised', status }, { ...agent, flowAgent: 'build' });
  expect(screen.getByText('When building:')).toBeVisible();
  await user.click(screen.getByRole('combobox', { name: 'Coding permissions' }));
  await user.click(screen.getByRole('option', { name: 'Full access' }));
  await waitFor(() => expect(codingApi.updateSession).toHaveBeenCalledExactlyOnceWith(agent.sessionId, { permission_mode: 'full_access' }));
  expect(codingApi.turn).not.toHaveBeenCalled();
});
it('keeps the saved permission after the sidecar refuses a change', async () => {
  const user = userEvent.setup();
  vi.mocked(codingApi.updateSession).mockRejectedValueOnce(new Error('Permission refused'));
  vi.spyOn(factoryLaunch, 'worktreeAuthority').mockResolvedValue({ kind: 'ok', value: AUTHORIZED });
  show({ permission_mode: 'supervised' }, { ...agent, flowAgent: 'build' });
  await user.click(screen.getByRole('combobox', { name: 'Coding permissions' }));
  await user.click(screen.getByRole('option', { name: 'Full access' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Permission refused');
  expect(codingApi.updateSession).toHaveBeenCalledWith(agent.sessionId, { permission_mode: 'full_access' });
});
it.each([
  ['another agent holds its folder', { kind: 'ok', value: { ...AUTHORIZED, authorized: false, held_by: 'review-12', holder_session_id: 'review-session' } }, 'Resume stops review-12'],
  ['Cowork cannot answer', { kind: 'unreachable' }, 'Reconnecting to Cowork'],
] as const)('turns the composer off while %s', async (_, call, notice) => {
  vi.spyOn(factoryLaunch, 'worktreeAuthority').mockResolvedValue(call);
  show({}, { ...agent, flowAgent: 'build' });
  expect(await screen.findByText(new RegExp(notice))).toBeVisible();
  fireEvent.change(screen.getByRole('textbox', { name: 'Follow-up instruction' }), { target: { value: 'Inspect the tests' } });
  expect(screen.getByRole('button', { name: 'Send follow-up' })).toBeDisabled();
});

it('offers a retry when history is available but the requested session still cannot load', async () => {
  const refresh = vi.fn(async () => {});
  vi.mocked(useCodingSession).mockReturnValue({
    session: null, events: [], latestEvents: {}, diff: [], git: null, loading: false, error: '', reviewError: '',
    refresh, refreshReview: vi.fn(async () => {}),
  });
  render(<Chat agent={agent} />);
  expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t open this agent.');
  /* Cowork's alert and small button, on the page's 22px margin. */
  expect(screen.getByRole('alert')).toHaveClass('mx-[22px]', 'bg-danger-bg');
  expect(screen.getByRole('button', { name: 'Try again' })).toHaveClass('btn', 'sm');
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(refresh).toHaveBeenCalledOnce();
});

it.each([false, undefined])('exposes no composer for a session whose Factory ownership is %s', factory_owned => {
  show({ factory_owned });
  expect(screen.queryByRole('textbox', { name: 'Follow-up instruction' })).toBeNull();
  expect(screen.getByRole('alert')).toBeVisible();
  expect(screen.getByRole('alert')).toHaveClass('mx-[22px]', 'bg-danger-bg');
});

const queued = [{ id: 'q1', prompt: 'Recheck this change', created_at: '2026-12-01T10:01:00Z' }];

it('queues a running agent’s follow-up and refreshes its saved instructions', async () => {
  vi.spyOn(codingApi, 'queue').mockResolvedValue(session);
  show({ status: 'running' });
  const detail = vi.mocked(useCodingSession).mock.results.at(-1)!.value;
  const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });
  fireEvent.change(input, { target: { value: queued[0].prompt } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(codingApi.queue).toHaveBeenCalledExactlyOnceWith(agent.sessionId, queued[0].prompt, []));
  expect(detail.refresh).toHaveBeenCalledOnce();
  expect(codingApi.steer).not.toHaveBeenCalled();
});

it('shows queued work and can steer with it or remove it', async () => {
  vi.spyOn(codingApi, 'removeQueued').mockResolvedValue(session);
  vi.spyOn(codingApi, 'steerQueued').mockResolvedValue(session);
  show({ queued_instructions: queued, status: 'running' });
  expect(screen.getByText('Recheck this change')).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Steer with queued instruction 1' }));
  expect(codingApi.steerQueued).toHaveBeenCalledExactlyOnceWith(agent.sessionId, 'q1');
  await userEvent.click(screen.getByRole('button', { name: 'Remove queued instruction 1' }));
  expect(codingApi.removeQueued).toHaveBeenCalledExactlyOnceWith(agent.sessionId, 'q1');
});

it.each([true, false])('resumes a persisted queue only for the owned agent (owned=%s)', async factory_owned => {
  const run = vi.spyOn(codingApi, 'runQueued').mockResolvedValue(session);
  const view = show({ queued_instructions: queued, status: 'interrupted', factory_owned });
  view.rerender(<Chat agent={agent} modelMeta={modelMeta} />);
  if (factory_owned) await waitFor(() => expect(run).toHaveBeenCalledExactlyOnceWith(agent.sessionId, 'q1'));
  else expect(run).not.toHaveBeenCalled();
});

it('answers the hand-off from the Factory chat without sending a turn into the same engine', async () => {
  const row = ask('gate', { session_id: agent.sessionId, work_item_id: agent.workItemId, kind: 'sign_off', opened_seq: 16,
    handoff: { kind: 'sign_off', flow_agent: 'review', report_written: true } });
  const answer = vi.fn<FactoryInbox['answer']>().mockResolvedValue(undefined);
  show({ project_id: 'p1' }, agent, { asks: [row], latest: [], answer });
  await userEvent.click(screen.getByRole('button', { name: 'Sign off' }));
  expect(answer).toHaveBeenCalledExactlyOnceWith('gate', { decision: 'sign_off', opened_seq: 16 });
  expect(codingApi.turn).not.toHaveBeenCalled();
});

it("keeps the next agent's card between the close and the reopen that a change of repositories makes", () => {
  const next = ask('next', { session_id: agent.sessionId, work_item_id: agent.workItemId, kind: 'next_agent', opened_seq: 12, summary: 'Plan is done.',
    handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
    proposal: { flow_agent: 'answer', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false, start_line: 'Answer it.',
      proposed_by_session_id: null, proposed_by_name: null } });
  const closed = (reason: string) => ({ ...next, state: 'withdrawn' as const, withdrawal_reason: reason });
  show({ project_id: 'p1' }, agent, { asks: [closed('repositories_changed')], latest: [], answer: vi.fn() });
  expect(document.querySelector('[data-factory-ask="next"]')).not.toBeNull();
  cleanup();
  show({ project_id: 'p1' }, agent, { asks: [closed('work_item_closed')], latest: [], answer: vi.fn() });
  expect(document.querySelector('[data-factory-ask="next"]')).toBeNull();
});

it("keeps the sign-off first and the next agent's card in its place while that agent's start runs, ends and opens again", () => {
  const own = { session_id: agent.sessionId, work_item_id: agent.workItemId };
  const proposal = { flow_agent: 'answer' as const, harness: 'claude_code' as const, launch_mode: 'own_login' as const, model: null, effort: null,
    ultracode: false, start_line: 'Answer it.', proposed_by_session_id: null, proposed_by_name: null };
  const next = ask('next', { ...own, kind: 'next_agent', opened_seq: 12, summary: 'Plan is done.',
    handoff: { kind: 'next', flow_agent: 'start_work', report_written: true }, proposal });
  const others = [keptAsk('kept', {}, { ...own, harness: 'codex_engine', opened_seq: 15 }), ask('sign-off', { ...own, kind: 'sign_off', source: 'sidecar',
    opened_seq: 20, handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: true } })];
  const chat = (shown: typeof next) => <Chat agent={agent} modelMeta={modelMeta} inbox={{ asks: [shown, ...others], answer: vi.fn(), latest: [] }} />;
  const order = () => [...document.querySelectorAll('article[data-factory-ask]')].map(card => card.getAttribute('data-factory-ask'));
  const view = show({ project_id: 'p1' }, agent, { asks: [next, ...others], answer: vi.fn(), latest: [] });
  const inPlace = ['sign-off', 'next', 'kept'];
  expect(order()).toEqual(inPlace);
  let run: StartRun | null = null;
  act(() => { run = beginStart({ ask_id: 'next', opened_seq: 12, store_epoch: next.storeEpoch, work_item_id: agent.workItemId, agent: 'answer',
    pick: proposal, own_pick: false }); });
  expect(order()).toEqual(inPlace);
  act(() => { run!.held({ by: 'read_failed' }); });
  expect(order()).toEqual(inPlace);
  view.rerender(chat({ ...next, state: 'withdrawn', withdrawal_reason: 'repositories_changed' }));
  expect(order()).toEqual(inPlace);
  view.rerender(chat({ ...next, opened_seq: 30, launch_failure_reason: 'repositories_changed' }));
  expect(order()).toEqual(['sign-off', 'kept', 'next']);
});

it('approves its Codex · MindsHub plan from its own Chat, which offers no Open the agent', async () => {
  vi.spyOn(factoryLaunch, 'worktreeAuthority').mockResolvedValue({ kind: 'ok', value: AUTHORIZED });
  const plan = ask('plan', { session_id: agent.sessionId, work_item_id: agent.workItemId, kind: 'plan_review', opened_seq: 17,
    harness: 'codex_engine', source: 'sidecar', answerable_in: ['inbox'], summary: 'Patch the retry loop', plan: 'Patch the retry loop',
    parts: [], handoff: { kind: 'plan', flow_agent: 'build', report_written: false } });
  const answer = vi.fn<FactoryInbox['answer']>().mockResolvedValue(undefined);
  show({ project_id: 'p1' }, { ...agent, flowAgent: 'build' }, { asks: [plan], latest: [], answer });
  expect(screen.getByRole('heading', { name: 'Approve Build’s plan?' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Open the agent' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Approve build plan' }));
  expect(answer).toHaveBeenCalledExactlyOnceWith('plan', { decision: 'approve_review_edits', opened_seq: 17 });
});

it("says the agent's records were deleted in place of its chat, and reads nothing from Code mode", () => {
  vi.mocked(useCodingSession).mockClear();
  render(<EngineAgentRecordsDeleted />);
  expect(screen.getByRole('status')).toHaveTextContent('Records deleted · its findings and PRs stay');
  /* The chat's Code task went with the records, so the Chat reads nothing
     from Code mode and offers nothing to send. */
  expect(useCodingSession).not.toHaveBeenCalled();
  expect(screen.queryByRole('textbox')).toBeNull();
});
