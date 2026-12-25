import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KeptLine } from '../../../../shared/factory-contract';
import type { SendTypeOutcome } from '../../../../shared/factory-send-queue';
import { factoryLaunch } from '../../../platform/host';
import { FactoryAskCard, type AskCardProps } from './FactoryAskCard';
import { FactoryAskCards } from './FactoryAskCards';
import { AskCardsInFull } from './askCardsInFull';
import { openDetails, openMore, pickMore } from './askRowsTesting';
import type { FactoryAsk, KeptAsk } from './types';
import { AskAnswerRefused } from './useFactoryAsks';
import { agent, keptAsk, snapshot } from '../inbox/inboxFixtures';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';

/* Desktop main's answer to a kept card's line, as each test sets it. */
const answerKept = vi.hoisted(() => vi.fn<(sessionId: string, askId: string, kept: KeptLine) => Promise<SendTypeOutcome>>());
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(),
  answerFactoryKeptAsk: answerKept,
}));

const onAnswer = vi.fn<AskCardProps['onAnswer']>(async () => {});
const onOpenTerminal = vi.fn();
const TYPED: SendTypeOutcome = { kind: 'typed', id: `rec_${'1'.padStart(32, '0')}`, agentName: 'build-7', state: 'typed' };
const PLAN: KeptAsk['shown'] = { shows: 'plan', plan: '1. Add the CSV export\n2. Test it on an empty table', plan_truncated: true };
const DRAFT: KeptAsk['shown'] = { shows: 'draft_pr', draft_pr: { repo: 'mindsdb/cowork', head: 'jdoe/export', base: 'staging', title: 'Add the CSV export' } };
const LINEAR: KeptAsk['shown'] = { shows: 'linear_write', linear_kind: 'ticket', summary: 'Create the ticket "Export fails on empty rows"' };
const askAgainOnly: Partial<KeptAsk> = { actions: ['ask_again', 'dismiss'], answer_max_chars: null };

function card(ask: FactoryAsk, layout: 'card' | 'row' = 'card') {
  return render(<FactoryAskCard ask={ask} agent="build-7" workItem="CSV export" layout={layout} onAnswer={onAnswer} onOpenTerminal={onOpenTerminal} />);
}

afterEach(() => { answerKept.mockReset(); vi.restoreAllMocks(); vi.clearAllMocks(); });

describe('kept requests after a Codex tab failed to return', () => {
  const stopped = agent('b1', null, { harness: 'codex_tab', state: 'stopped', group: 'stopped', line_code: 'not_back', action_code: 'resume', launch_seq: 7 });
  function withAgent(ask: FactoryAsk, session = stopped, layout: 'card' | 'row' = 'card') {
    return <InboxSnapshotProvider value={snapshot({ sessions: [session] })}>
      <FactoryAskCard ask={ask} agent="build-7" layout={layout} onAnswer={onAnswer} onOpenTerminal={onOpenTerminal} />
    </InboxSnapshotProvider>;
  }

  it('keeps a refused answer through Resume and navigation, waiting for the user to send it again', async () => {
    const ask = keptAsk('missing-tab', {}, { harness: 'codex_tab', storeEpoch: 1 });
    answerKept.mockResolvedValueOnce({ kind: 'refused', refusal: 'no_agent' }).mockResolvedValueOnce(TYPED);
    const read = vi.spyOn(factoryLaunch, 'previewStoppedAgent').mockResolvedValue({
      revision: 'one', coordinator: null,
      agent: { session_id: 'b1', project_id: 'p1', work_item_id: null, flow_agent: 'build', name: 'build-7',
        harness: 'codex_tab', state: 'stopped', stopped_at: '2026-12-16T19:30:00Z', launch_seq: 7, turn_seq: 3,
        hook_ready: false, harness_session_id: 'thread', pid: null, launch_mode: null, conversation_empty: false, input: 'continue', note: null },
    });
    const resume = vi.spyOn(factoryLaunch, 'continueStoppedAgent').mockResolvedValue({ ok: true });
    const { unmount } = render(withAgent(ask));
    await userEvent.type(screen.getByRole('textbox', { name: 'Your answer' }), 'MySQL');
    await userEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    expect(screen.getByRole('alert')).toHaveTextContent('build-7 isn’t running');
    expect(screen.queryByRole('button', { name: 'Send answer' })).toBeNull();
    await userEvent.type(screen.getByRole('textbox', { name: 'Your answer' }), ' 8');
    await userEvent.click(screen.getByRole('button', { name: 'Resume build-7' }));
    expect(read).toHaveBeenCalledExactlyOnceWith('b1');
    expect(resume).not.toHaveBeenCalled();
    const note = await screen.findByRole('dialog');
    await userEvent.click(within(note).getByRole('button', { name: 'Resume' }));
    expect(resume).toHaveBeenCalledExactlyOnceWith('b1', 'one', [], true);
    unmount();

    render(withAgent(ask, agent('b1', null, { harness: 'codex_tab', state: 'idle', line_code: 'idle', launch_seq: 9 })));
    expect(screen.getByRole('textbox', { name: 'Your answer' })).toHaveValue('MySQL 8');
    expect(answerKept).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    expect(answerKept).toHaveBeenLastCalledWith('b1', 'missing-tab', { decision: 'answer', answers: [{ index: 0, values: [], text: 'MySQL 8' }] });
  });

  it('offers Resume on a refused Ask again row only while records allow it, without approving an old plan', async () => {
    const ask = keptAsk('missing-plan', { shown: PLAN, original_kind: 'plan_review', ...askAgainOnly }, { harness: 'codex_tab' });
    answerKept.mockResolvedValueOnce({ kind: 'refused', refusal: 'no_agent' });
    const { rerender } = render(withAgent(ask, stopped, 'row'));
    await userEvent.click(screen.getByRole('button', { name: 'Ask again' }));
    expect(answerKept).toHaveBeenCalledExactlyOnceWith('b1', 'missing-plan', { decision: 'ask_again' });
    expect(screen.getByRole('button', { name: 'Resume build-7' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /Retry|Approve|Send answer/ })).toBeNull();
    rerender(withAgent(ask, { ...stopped, records_deleted: true, action_code: null }, 'row'));
    expect(screen.queryByRole('button', { name: 'Resume build-7' })).toBeNull();
    const details = await openDetails();
    await userEvent.click(details.getByRole('button', { name: 'Dismiss' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('missing-plan', { decision: 'dismiss' });
  });

  it('still queues a line for a stopped tab that desktop main can resume', async () => {
    answerKept.mockResolvedValueOnce({ kind: 'queued', id: TYPED.id, agentName: 'build-7', reason: 'stopped' });
    render(withAgent(keptAsk('queued-tab', askAgainOnly, { harness: 'codex_tab' })));
    await userEvent.click(screen.getByRole('button', { name: 'Ask again' }));
    expect(answerKept).toHaveBeenCalledExactlyOnceWith('b1', 'queued-tab', { decision: 'ask_again' });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resume build-7' })).toBeNull();
  });
});

describe('a kept card', () => {
  it("shows a cut-off plan as a plan that may be cut, says what cut it, and offers Ask again and Dismiss, never Approve", async () => {
    card(keptAsk('kept-plan', { shown: PLAN, original_kind: 'plan_review', ...askAgainOnly }));
    const article = screen.getByRole('article');
    expect(article).toHaveClass('factory-ask--plan');
    expect(within(article).getByRole('heading', { name: 'The plan’s approval was cut off' })).toBeVisible();
    expect(screen.getByText('The agent restarted before you answered, so it stopped waiting.')).toBeVisible();
    expect(article.querySelector('.factory-ask__plan')).toHaveTextContent('Add the CSV export');
    expect(screen.getByText('This copy of the plan may be cut. Ask again to see all of it.')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull();
    answerKept.mockResolvedValue(TYPED);
    await userEvent.click(screen.getByRole('button', { name: 'Ask again' }));
    expect(answerKept).toHaveBeenCalledExactlyOnceWith('b1', 'kept-plan', { decision: 'ask_again' });
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it.each([
    ['quit', 'Cowork stopped the agent before you answered, so the agent stopped waiting.'],
    ['timeout', 'The agent stopped waiting before you answered.'],
  ] as const)('names a %s as what cut it', (cut, words) => {
    card(keptAsk('kept-1', { cut }));
    expect(screen.getByText(words)).toBeVisible();
  });

  it("shows a cut-off draft PR request's branch, base and repository as code, with no PR title, and asks for it again", async () => {
    card(keptAsk('kept-pr', { shown: DRAFT, original_kind: 'reaches_people', cut: 'quit', ...askAgainOnly }));
    const article = screen.getByRole('article');
    expect(article).toHaveClass('factory-ask--draft-pr');
    expect(within(article).getByRole('heading', { name: 'The draft PR request was cut off' })).toBeVisible();
    expect(screen.queryByText('Add the CSV export')).toBeNull();
    const head = screen.getByText((_, node) => node?.tagName === 'P' && node.textContent === 'jdoe/export into staging on mindsdb/cowork');
    expect([...head.querySelectorAll('code')].map(code => code.textContent)).toEqual(['jdoe/export', 'staging', 'mindsdb/cowork']);
    expect(head).not.toHaveClass('factory-ask__quiet');
    expect(screen.getByText(/Nothing reaches GitHub until you allow it/)).toBeVisible();
    answerKept.mockResolvedValue(TYPED);
    await userEvent.click(screen.getByRole('button', { name: 'Ask again' }));
    expect(answerKept).toHaveBeenCalledExactlyOnceWith('b1', 'kept-pr', { decision: 'ask_again' });
  });

  it.each([
    [PLAN, 'plan'], [DRAFT, 'draft PR'], [LINEAR, 'Linear request'],
  ] as const)('starts its line with an amber clock and what was cut off: %#', (shown, what) => {
    card(keptAsk('kept-line', { shown, ...askAgainOnly }));
    const line = screen.getByText(`Cut-off request · ${what} · build-7 · CSV export`);
    expect(line).toHaveClass('factory-ask__line', 'factory-ask__kept-line');
    expect(line.firstElementChild).toHaveClass('factory-ask__kept-clock');
    expect(line.firstElementChild).toHaveAttribute('aria-hidden', 'true');
  });

  it('names one question or several in its line', () => {
    const question = { text: 'Postgres or SQLite?', multi_select: false, is_other: true, options: [] };
    const { unmount } = card(keptAsk('kept-one', { shown: { shows: 'questions', questions: [question] } }));
    expect(screen.getByText('Cut-off request · question · build-7 · CSV export')).toBeVisible();
    unmount();
    card(keptAsk('kept-two', { shown: { shows: 'questions', questions: [question, { ...question, text: 'Which table?' }] } }));
    expect(screen.getByText('Cut-off request · questions · build-7 · CSV export')).toBeVisible();
  });

  it("leaves the agent and the work item out of its line in the stage row's popover, which names them", () => {
    const ask = keptAsk('kept-popover', { shown: PLAN, ...askAgainOnly });
    render(<AskCardsInFull.Provider value={ask}>
      <FactoryAskCard ask={ask} agent="build-7" workItem="CSV export" layout="card" onAnswer={onAnswer} onOpenTerminal={onOpenTerminal} />
    </AskCardsInFull.Provider>);
    expect(screen.getByText('Cut-off request · plan')).toHaveClass('factory-ask__kept-line');
  });

  it("reads the cut's reason in the warning's color, in the card and in a row's Details", async () => {
    const { unmount } = card(keptAsk('kept-pr', { shown: DRAFT, cut: 'timeout', ...askAgainOnly }));
    expect(screen.getByText('The agent stopped waiting before you answered.')).toHaveClass('factory-ask__kept-cut');
    unmount();
    card(keptAsk('kept-pr', { shown: DRAFT, cut: 'timeout', ...askAgainOnly }), 'row');
    const details = await openDetails(/Cut-off request/);
    expect(details.getByText('The agent stopped waiting before you answered.')).toHaveClass('factory-ask__kept-cut');
    expect(details.queryByText('Add the CSV export')).toBeNull();
    expect([...details.getByText((_, node) => node?.tagName === 'P' && node.textContent === 'jdoe/export into staging on mindsdb/cowork')
      .querySelectorAll('code')].map(code => code.textContent)).toEqual(['jdoe/export', 'staging', 'mindsdb/cowork']);
  });

  it("shows a cut-off Linear request's summary", () => {
    card(keptAsk('kept-linear', { shown: LINEAR, original_kind: 'reaches_people', cut: 'timeout', ...askAgainOnly }));
    expect(screen.getByRole('article')).toHaveClass('factory-ask--linear');
    expect(screen.getByRole('heading', { name: 'The Linear request was cut off' })).toBeVisible();
    expect(screen.getByText('Create the ticket "Export fails on empty rows"')).toBeVisible();
  });

  it('answers a cut-off question with the picked option, or the typed text with the room left', async () => {
    answerKept.mockResolvedValue(TYPED);
    card(keptAsk('kept-q'));
    expect(screen.getByRole('heading', { name: 'Which database should the export read?' })).toBeVisible();
    const send = screen.getByRole('button', { name: 'Send answer' });
    expect(send).toBeDisabled();
    expect(screen.getByText('40 characters left')).toBeVisible();
    /* A single-choice question draws the live card's option buttons, and a
       pick stays marked until Send answer. */
    const sqlite = screen.getByRole('button', { name: 'SQLite' });
    expect(sqlite.closest('.factory-ask__choices')).not.toBeNull();
    await userEvent.click(sqlite);
    expect(sqlite).toHaveAttribute('aria-pressed', 'true');
    expect(answerKept).not.toHaveBeenCalled();
    expect(send).toBeEnabled();
    await userEvent.click(send);
    expect(answerKept).toHaveBeenLastCalledWith('b1', 'kept-q', { decision: 'answer', answers: [{ index: 0, values: ['SQLite'] }] });

    await userEvent.type(screen.getByRole('textbox', { name: 'Your answer' }), 'MySQL');
    expect(screen.getByText('35 characters left')).toBeVisible();
    await userEvent.click(send);
    expect(answerKept).toHaveBeenLastCalledWith('b1', 'kept-q', { decision: 'answer', answers: [{ index: 0, values: [], text: 'MySQL' }] });
  });

  it('draws a multi-select question as checkboxes, and puts the room left right under the answer', async () => {
    const question = {
      text: 'Which databases should the export read?', multi_select: true, is_other: true,
      options: [{ label: 'Postgres', description: null }, { label: 'SQLite', description: 'The local cache' }],
    };
    card(keptAsk('kept-multi', { shown: { shows: 'questions', questions: [question] } }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Postgres' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'SQLite' }));
    expect(screen.queryByRole('button', { name: 'Postgres' })).toBeNull();
    const answer = screen.getByRole('textbox', { name: 'Your answer' });
    const room = screen.getByText('40 characters left');
    expect(answer.compareDocumentPosition(room) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const offer = screen.getByText(/^Send answer gives the agent your answer as a message/);
    expect(room.compareDocumentPosition(offer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('outlines Dismiss when it is the second button', () => {
    card(keptAsk('kept-plan-outline', { shown: { shows: 'plan', plan: '1. Read the logs.', plan_truncated: false }, original_kind: 'plan_review', ...askAgainOnly }));
    expect(screen.getByRole('button', { name: 'Dismiss' })).toHaveClass('btn', 'default');
  });

  it('holds Send answer off while the typed text runs past the bound, and says by how much', () => {
    card(keptAsk('kept-q', { answer_max_chars: 3 }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Your answer' }), { target: { value: 'MySQL' } });
    expect(screen.getByRole('alert')).toHaveTextContent('2 characters too many');
    expect(screen.getByRole('button', { name: 'Send answer' })).toBeDisabled();
  });

  it('asks a question again, and offers only Ask again when an answer may already have reached the agent', async () => {
    answerKept.mockResolvedValue(TYPED);
    const { unmount } = card(keptAsk('kept-q'));
    await userEvent.click(screen.getByRole('button', { name: 'Ask again' }));
    expect(answerKept).toHaveBeenCalledExactlyOnceWith('b1', 'kept-q', { decision: 'ask_again' });
    unmount();

    card(keptAsk('kept-q', { ...askAgainOnly, answer_may_have_reached: true }));
    expect(screen.getByText('You answered before the cut, and your answer may have reached the agent.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Send answer' })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'SQLite' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Ask again' })).toBeEnabled();
  });

  it('closes through the answer route with Dismiss alone', async () => {
    card(keptAsk('kept-q'));
    await pickMore('Dismiss');
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('kept-q', { decision: 'dismiss' });
    expect(answerKept).not.toHaveBeenCalled();
  });

  it('says in the ⋯ menu that Dismiss waits while another answer goes out', async () => {
    answerKept.mockReturnValue(new Promise(() => {}));
    card(keptAsk('kept-q'));
    await userEvent.click(screen.getByRole('button', { name: 'Ask again' }));
    const item = (await openMore()).getByRole('menuitem', { name: /^Dismiss/ });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveTextContent('DismissWaits for the last action to finish.');
  });

  it('reads Sent while its line waits, says why, and still offers Dismiss', () => {
    card(keptAsk('kept-q', { send_hold: 'needs_you' }, { sent_at: '2026-12-16T19:30:00Z' }));
    expect(screen.getByText('Cut-off request · question · build-7 · CSV export · Sent')).toBeVisible();
    expect(screen.getByText('Waits for your answer in build-7.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Ask again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send answer' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeEnabled();
  });

  it('says why a click was refused, with no Retry, and clears it once the card moves on', async () => {
    answerKept.mockResolvedValue({ kind: 'refused', refusal: 'not_due' });
    const ask = keptAsk('kept-q', askAgainOnly);
    const { rerender } = card(ask, 'row');
    await userEvent.click(screen.getByRole('button', { name: 'Ask again' }));
    expect(await screen.findByRole('group', { name: 'Error This was already sent, or it closed.' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    rerender(<FactoryAskCard ask={{ ...ask, sent_at: '2026-12-16T19:30:00Z' }} agent="build-7" layout="row" onAnswer={onAnswer} onOpenTerminal={onOpenTerminal} />);
    expect(screen.queryByText('This was already sent, or it closed.')).toBeNull();
    expect(screen.getByRole('group', { name: 'Cut-off request Which database should the export read?' })).toHaveTextContent('Sent');
  });

  it("offers Retry on a row when desktop main's queue was out of reach, which sends the same line again", async () => {
    answerKept.mockResolvedValueOnce({ kind: 'failed', failure: 'unavailable' }).mockResolvedValueOnce(TYPED);
    const onErrorChange = vi.fn();
    render(<FactoryAskCard ask={keptAsk('kept-q', askAgainOnly)} agent="build-7" layout="row" onAnswer={onAnswer} onOpenTerminal={onOpenTerminal}
      onErrorChange={onErrorChange} />);
    await userEvent.click(screen.getByRole('button', { name: 'Ask again' }));
    expect(await screen.findByRole('group', { name: 'Error Cowork couldn’t reach build-7’s queue. Try again in a moment.' })).toBeVisible();
    expect(onErrorChange).toHaveBeenLastCalledWith(true);
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(answerKept).toHaveBeenCalledTimes(2);
    expect(answerKept).toHaveBeenLastCalledWith('b1', 'kept-q', { decision: 'ask_again' });
    expect(onErrorChange).toHaveBeenLastCalledWith(false);
  });

  it('offers no Retry for a Dismiss the answer route refused', async () => {
    onAnswer.mockRejectedValueOnce(new AskAnswerRefused(409, null));
    card(keptAsk('kept-q', askAgainOnly), 'row');
    await openDetails();
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await userEvent.keyboard('{Escape}');
    expect(await screen.findByRole('group', { name: /Error Cowork could not send your answer/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  describe('of a Codex engine agent', () => {
    const engine = keptAsk('kept-q', {}, { harness: 'codex_engine' });

    it('sends its answer and its Ask again through the answer route', async () => {
      card(engine);
      await userEvent.click(screen.getByRole('button', { name: 'SQLite' }));
      await userEvent.click(screen.getByRole('button', { name: 'Send answer' }));
      expect(onAnswer).toHaveBeenLastCalledWith('kept-q', { decision: 'answer', answers: [{ index: 0, values: ['SQLite'] }] });
      await userEvent.click(screen.getByRole('button', { name: 'Ask again' }));
      expect(onAnswer).toHaveBeenLastCalledWith('kept-q', { decision: 'ask_again' });
      expect(onAnswer).toHaveBeenCalledTimes(2);
      expect(answerKept).not.toHaveBeenCalled();
    });

    it.each([
      ['agent_stopped', 'This agent is paused or stopped. Send it a message in its Chat to resume it, then try again.'],
      ['folder_moved', 'Another agent has this agent’s folder. Open this agent’s Chat to take the folder back, then try again.'],
      ['queue_full', 'This agent’s message queue is full. Try again once it has room.'],
      ['line_not_sent', 'Cowork could not send your answer.'],
    ])('says why the sidecar sent nothing (%s), keeps the answer, and Retry sends it again', async (reason, words) => {
      onAnswer.mockRejectedValueOnce(new AskAnswerRefused(409, null, null, reason));
      card(engine, 'row');
      await userEvent.click(screen.getByRole('button', { name: 'Answer' }));
      const details = within(await screen.findByRole('dialog'));
      await userEvent.click(details.getByRole('button', { name: 'Postgres' }));
      await userEvent.click(details.getByRole('button', { name: 'Send answer' }));
      expect(await details.findByRole('alert')).toHaveTextContent(words);
      expect(details.getByRole('button', { name: 'Postgres' })).toHaveAttribute('aria-pressed', 'true');
      await userEvent.keyboard('{Escape}');
      await userEvent.click(await screen.findByRole('button', { name: 'Retry' }));
      expect(onAnswer).toHaveBeenCalledTimes(2);
      expect(onAnswer).toHaveBeenLastCalledWith('kept-q', { decision: 'answer', answers: [{ index: 0, values: ['Postgres'] }] });
    });

    it('offers no Retry once the card closed elsewhere, and one when the sidecar was out of reach', async () => {
      onAnswer.mockRejectedValueOnce(new AskAnswerRefused(409, null));
      const { unmount } = card(engine, 'row');
      await userEvent.click(screen.getByRole('button', { name: 'Ask again' }));
      expect(await screen.findByRole('group', { name: /Error Cowork could not send your answer/ })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      unmount();
      onAnswer.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      card(engine, 'row');
      await userEvent.click(screen.getByRole('button', { name: 'Ask again' }));
      expect(await screen.findByRole('button', { name: 'Retry' })).toBeVisible();
    });
  });

  it("draws a row with its original's icon, and Answer opens Details, where the question and Send answer wait", async () => {
    answerKept.mockResolvedValue(TYPED);
    card(keptAsk('kept-q'), 'row');
    const row = screen.getByRole('group', { name: 'Cut-off request Which database should the export read?' });
    expect(row.querySelector('.factory-ask-row__icon')).toHaveAttribute('data-kind', 'question');
    expect(within(row).getByRole('button', { name: 'Ask again' })).toBeVisible();
    await userEvent.click(within(row).getByRole('button', { name: 'Answer' }));
    const details = within(await screen.findByRole('dialog'));
    await userEvent.click(details.getByRole('button', { name: 'Postgres' }));
    await userEvent.click(details.getByRole('button', { name: 'Send answer' }));
    expect(answerKept).toHaveBeenCalledExactlyOnceWith('b1', 'kept-q', { decision: 'answer', answers: [{ index: 0, values: ['Postgres'] }] });
  });

  it("draws a stream preview that carries no copy as its summary, with no buttons", () => {
    const preview = keptAsk('kept-q', {}, { kept: undefined });
    const { unmount } = card(preview);
    expect(screen.getByRole('heading', { name: 'Which database should the export read?' })).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
    unmount();
    card(preview, 'row');
    expect(screen.getByRole('group', { name: 'Cut-off request Which database should the export read?' })).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('reads how it closed in its line, and draws in History as any closed ask does', () => {
    const dismissed = keptAsk('kept-q', askAgainOnly, { state: 'withdrawn', withdrawal_reason: 'Dismissed' });
    const { unmount } = card(dismissed);
    expect(screen.getByText('Cut-off request · question · build-7 · CSV export · Dismissed')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
    unmount();
    render(<FactoryAskCard ask={keptAsk('kept-q', askAgainOnly, { state: 'answered', decision: 'ask_again', closed_at: '2026-12-16T19:40:00Z' })}
      agent="build-7" layout="history" onAnswer={onAnswer} onOpenTerminal={onOpenTerminal} />);
    expect(screen.getByText('Asked again')).toHaveClass('factory-answer__chip--held');
    expect(screen.getByText('Cut-off request')).toBeVisible();
  });

  it('draws as a card in a list of cards', () => {
    act(() => {
      render(<FactoryAskCards asks={[keptAsk('kept-q')]} layout="cards" workItemTitle={() => 'CSV export'} onAnswer={onAnswer} onOpenTerminal={onOpenTerminal} />);
    });
    expect(screen.getByRole('heading', { name: 'Which database should the export read?' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Send answer' })).toBeDisabled();
  });
});
