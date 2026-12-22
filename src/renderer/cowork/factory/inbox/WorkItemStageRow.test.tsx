import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostedAgentInfo, ResumeResult } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';
import { focusAsk } from '../asks/focusAsk';
import { FactoryAskCards, type FactoryAskCardsProps } from '../asks/FactoryAskCards';
import type { FactoryAsk, NextStagePick } from '../asks/types';
import { agent, ask, keptAsk, minutesAgo, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, type InboxAgent, type InboxEntry, type InboxWorkItem } from './inboxModel';
import type { WorkItemPart } from '../workItems';
import { currentAgent } from './workItemControlView';
import { WorkItemStageRow, type WorkItemNotification, type WorkItemStageRowProps } from './WorkItemStageRow';

/* The hand-off step's press finds the sign-off card in the row; the test reads what it asked for. */
vi.mock('../asks/focusAsk', () => ({ focusAsk: vi.fn(() => true) }));

const ID = workItemUuid(12);
const QUESTION = 'Retry the login test 3 or 5 times in CI?';
const ANSWERS = <div data-testid="answers">The ask cards</div>;

const working = agent('build', ID, { line_code: null });
const waiting = agent('build', ID, { group: 'needs_you', state: 'needs_you', line_code: null });
const question = ask('q1', { kind: 'question', session_id: 'build', work_item_id: ID, summary: QUESTION });

function entryOf(row: InboxAgent, item: Partial<InboxWorkItem> = {}): InboxEntry {
  return buildEntries(snapshot({
    work_items: [workItem(12, { flow_step: 'build', agent_step: 'code', session_ids: [row.session_id], ...item })],
    sessions: [row],
  }))[0];
}

function show(props: Partial<WorkItemStageRowProps> & Pick<WorkItemStageRowProps, 'entry' | 'agent'>) {
  return render(<WorkItemStageRow events={[]} answers={ANSWERS} live stepsFit {...props} />);
}

const region = () => screen.getByRole('region', { name: 'Stage' });
const stepsOf = (stage: string) => within(screen.getByRole('list', { name: stage + '’s steps' })).getAllByRole('listitem');

/* Saved descriptors of the sizes a fold test stubs. */
const SIZES = ['scrollWidth', 'clientWidth'] as const;
const saved = SIZES.map(name => Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  SIZES.forEach((name, index) => {
    const original = saved[index];
    if (original) Object.defineProperty(HTMLElement.prototype, name, original);
    else Reflect.deleteProperty(HTMLElement.prototype, name);
  });
});

/* A split Build: Build's own agent, then one agent per part, each newer than Build's own. */
function splitOf(build: InboxAgent, parts: [InboxAgent, WorkItemPart['state']][]): InboxEntry {
  const rows = [build, ...parts.map(([row]) => row)];
  return buildEntries(snapshot({
    work_items: [workItem(12, {
      work_kind: 'feature', flow_step: 'build', agent_step: 'code', session_ids: rows.map(row => row.session_id),
      parts: parts.map(([row, state]) => ({
        label: row.part_label ?? '', behavior: 'Part ' + row.part_label, repository_ids: [], low_hours: 1, high_hours: 2,
        session_id: row.session_id, branch: null, ticket_ref: null, state, agent_step: null, failure: null,
      })),
    })],
    sessions: rows,
  }))[0];
}

describe("a split Build's stage row", () => {
  const partAgent = (label: string, fields: Partial<InboxAgent>) => agent('build-' + label, ID, { part_label: label, line_code: null, ...fields });

  it("reads Build's own agent while a part's agent is newer, with its dot, its state, the failed count and Stop", async () => {
    const stop = vi.spyOn(factoryLaunch, 'stop').mockResolvedValue(true);
    const entry = splitOf(waiting, [
      [partAgent('a', { state: 'done', group: 'ended' }), 'done'],
      [partAgent('c', { state: 'interrupted', group: 'stopped' }), 'failed'],
    ]);
    const current = currentAgent(entry);
    expect(current?.session_id).toBe('build');
    show({ entry, agent: current });
    expect(region()).toHaveTextContent('Build·Code·Needs you1 failed');
    expect(region().querySelector('.factory-dot')).toHaveAttribute('data-state', 'needs_you');
    await userEvent.click(within(region()).getByRole('button', { name: 'Stop' }));
    expect(stop).toHaveBeenCalledWith('build');
  });

  it('adds the parts done after the state while no part has failed', () => {
    const entry = splitOf(working, [
      [partAgent('a', { state: 'working', group: 'working' }), 'running'],
      [partAgent('b', { state: 'done', group: 'ended' }), 'done'],
    ]);
    show({ entry, agent: currentAgent(entry) });
    expect(region()).toHaveTextContent('Build·Code·Working1 of 2 parts done');
  });
});

describe('the stage row', () => {
  it('draws no stage for a work item with no agent yet, and still shows the host\'s cards', () => {
    show({ entry: entryOf(working), agent: undefined });
    expect(screen.queryByRole('region', { name: 'Stage' })).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByTestId('answers')).toBeVisible();
  });

  it('shows the host\'s cards under a working stage, where no Answer holds them', () => {
    show({ entry: entryOf(working), agent: working });
    expect(screen.getByTestId('answers')).toBeVisible();
  });

  it('shows only the stage, the step and Working while the stage works, with Stop, which stops the agent', async () => {
    const stop = vi.spyOn(factoryLaunch, 'stop').mockResolvedValue(true);
    show({ entry: entryOf(working), agent: working });
    expect(region()).toHaveTextContent('Build·Code·Working');
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByRole('button', { name: /Answer/ })).toBeNull();
    expect(within(region()).getAllByRole('button').map(button => button.textContent)).toEqual(['Stop']);
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(stop).toHaveBeenCalledWith('build');
  });

  it('keeps Stop off until the Inbox stream is live', () => {
    show({ entry: entryOf(working), agent: working, live: false });
    expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled();
  });

  it("asks the agent's question with Answer, which opens the answers in a popover, and Stop, over the steps", async () => {
    show({ entry: { ...entryOf(waiting), asks: [question] }, agent: waiting });
    expect(region()).toHaveTextContent('Build asks:' + QUESTION);
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(stepsOf('Build').map(step => step.textContent)).toEqual(['Build plan', 'CodeNeeds you', 'Sign-off']);
    /* The popup stays mounted while closed, so a typed answer survives a close. */
    expect(screen.queryByTestId('answers')).not.toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Answer' }));
    const popup = await screen.findByTestId('answers');
    expect(popup).toBeVisible();
    expect(region()).not.toContainElement(popup);
  });

  /* A notification the host matched to an open ask opens the answers,
     once: a close keeps them closed until the next notification. */
  it("opens the answers on the question a notification names, once per notification", async () => {
    const entry = { ...entryOf(waiting), asks: [question] };
    const notification = { kind: 'work-item', workItemId: ID, askId: question.ask_id } as WorkItemNotification;
    const view = show({ entry, agent: waiting, notification });
    expect(await screen.findByTestId('answers')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => expect(screen.getByTestId('answers')).not.toBeVisible());
    view.rerender(<WorkItemStageRow entry={entry} agent={waiting} events={[]} answers={ANSWERS} live stepsFit notification={notification} />);
    expect(screen.getByTestId('answers')).not.toBeVisible();
    view.rerender(<WorkItemStageRow entry={entry} agent={waiting} events={[]} answers={ANSWERS} live stepsFit notification={{ ...notification }} />);
    expect(await screen.findByTestId('answers')).toBeVisible();
  });

  it("leaves the answers closed for a notification while the row asks nothing", () => {
    const notification = { kind: 'work-item', workItemId: ID, askId: 'q1' } as WorkItemNotification;
    show({ entry: entryOf(working), agent: working, notification });
    expect(screen.queryByRole('button', { name: 'Answer' })).toBeNull();
  });

  /* The notification came before the row asked: the answers open once the
     agent's question arrives, and a close keeps them closed for the same
     notification. */
  it("opens the answers once the row asks, for a notification that came while it worked, and only once", async () => {
    const notification = { kind: 'work-item', workItemId: ID, askId: question.ask_id } as WorkItemNotification;
    const quiet = entryOf(working);
    const asking = { ...quiet, asks: [question] };
    const row = (entry: InboxEntry) => <WorkItemStageRow entry={entry} agent={working} events={[]} answers={ANSWERS} live stepsFit notification={notification} />;
    const view = show({ entry: quiet, agent: working, notification });
    expect(screen.queryByRole('button', { name: 'Answer' })).toBeNull();
    view.rerender(row(asking));
    expect(await screen.findByTestId('answers')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => expect(screen.getByTestId('answers')).not.toBeVisible());
    view.rerender(row(asking));
    expect(screen.getByTestId('answers')).not.toBeVisible();
  });

  /* The popover is the ask's: a new ask opens closed. */
  it('closes the answers when the agent asks a new question in place of the one they were open on', async () => {
    const next = ask('q2', { kind: 'question', session_id: 'build', work_item_id: ID, summary: 'Keep the old fixture?' });
    const view = show({ entry: { ...entryOf(waiting), asks: [question] }, agent: waiting });
    await userEvent.click(screen.getByRole('button', { name: 'Answer' }));
    expect(await screen.findByTestId('answers')).toBeVisible();
    view.rerender(<WorkItemStageRow entry={{ ...entryOf(waiting), asks: [{ ...question, state: 'answered' }, next] }} agent={waiting}
      events={[]} answers={ANSWERS} live stepsFit />);
    expect(region()).toHaveTextContent('Build asks:Keep the old fixture?');
    await vi.waitFor(() => expect(screen.getByTestId('answers')).not.toBeVisible());
  });

  /* An ask whose session id names the agent but whose project is another
     one belongs to another agent, as the cards the row holds read it. */
  it("asks no question that another project's agent of the same session id asked", () => {
    const elsewhere = ask('q2', { kind: 'question', session_id: 'build', work_item_id: ID, summary: 'Another project', project_id: 'p2' });
    show({ entry: { ...entryOf(waiting), asks: [elsewhere] }, agent: waiting });
    expect(region()).not.toHaveTextContent('Another project');
    expect(screen.queryByRole('button', { name: 'Answer' })).toBeNull();
  });

  it('opens the same answers from the step that needs you', async () => {
    show({ entry: { ...entryOf(waiting), asks: [question] }, agent: waiting });
    await userEvent.click(screen.getByRole('button', { name: /^Code needs you/ }));
    expect(await screen.findByTestId('answers')).toBeInTheDocument();
  });

  describe('the stage refusal and repeated ask', () => {
    const openTerminal = vi.fn();
    const answer = vi.fn(async () => {});
    const stage = (asks: FactoryAsk[]) => <WorkItemStageRow entry={{ ...entryOf(waiting), asks }} agent={waiting} live stepsFit events={[]}
      answers={<FactoryAskCards layout="rows" asks={asks} onAnswer={answer} onOpenTerminal={openTerminal} />} />;

    it('shows the refused plan once below the steps, including while Answer is open', async () => {
      const plan = ask('plan', { kind: 'plan_review', session_id: 'build', work_item_id: ID, opened_seq: 1, summary: 'Test the retry.' });
      const refused = { ...plan, refused_at: '2026-12-08T13:11:00Z' };
      const words = 'An approval for this plan came from outside this window. Cowork refused it, and the plan still waits for you.';
      const next = ask('another', { session_id: 'build', opened_seq: 2, work_item_id: ID, refused_at: refused.refused_at });
      const view = render(stage([plan]));
      expect(within(region()).queryByRole('note')).toBeNull();
      view.rerender(stage([refused, next]));
      const line = within(region()).getByRole('note');
      expect(line).toHaveClass('factory-ask-refused');
      expect(line).toHaveTextContent(words);
      expect(line.querySelector('svg')).toBeInTheDocument();
      expect(screen.getByRole('list', { name: 'Build’s steps' }).compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      await userEvent.click(screen.getByRole('button', { name: 'Answer' }));
      expect(screen.getAllByText(words)).toHaveLength(1);
      expect(within(await screen.findByRole('dialog')).getByText('An answer came from outside this window. Cowork refused it.')).toBeVisible();
      view.rerender(stage([{ ...refused, sent_at: refused.refused_at }]));
      expect(within(region()).queryByRole('note')).toBeNull();
      view.rerender(stage([{ ...refused, state: 'withdrawn' }]));
      expect(within(region()).queryByRole('note')).toBeNull();
    });

    it('keeps one accessible refusal as Details opens and closes on a repeated plan', async () => {
      const plan = ask('plan', { kind: 'plan_review', source: 'hook', harness: 'claude_code', session_id: 'build',
        work_item_id: ID, opened_seq: 1, repeatedly_asking: true, refused_at: '2026-12-08T13:11:00Z',
        plan: 'Review the retry behavior.', summary: 'Approve the retry plan?' });
      render(stage([plan]));
      const stageNote = within(region()).getByRole('note');
      expect(stageNote).toHaveTextContent('Cowork refused it');
      await userEvent.click(screen.getByRole('button', { name: 'Answer' }));
      const popup = await screen.findByRole('dialog', { name: 'What Build asks' });
      expect(screen.getByRole('note')).toBe(stageNote);
      await userEvent.click(within(popup).getByRole('button', { name: /^Details / }));
      const details = await screen.findByRole('dialog', { name: /Plan approval/i });
      const modalNote = within(details).getByRole('note');
      expect(modalNote).toHaveTextContent(stageNote.textContent!);
      expect(screen.getByRole('note')).toBe(modalNote);
      await userEvent.click(within(details).getByRole('button', { name: 'Close' }));
      await waitFor(() => expect(screen.getByRole('note')).toBe(stageNote));
    });

    it('shows the repeated permission in a row, with Terminal in Details, and keeps a separate ordinary ask in full', async () => {
      const permission = ask('one', { session_id: 'build', work_item_id: ID, harness: 'claude_code', source: 'hook',
        opened_seq: 1, answerable_in: ['tab'], repeatedly_asking: true,
        grant: { type: 'command', command: 'pnpm test', arguments: [], paths: [], hosts: [], choices: [], patch: null, program: null, withheld: null } });
      const later = { ...permission, ask_id: 'two', opened_seq: 2, queue_blocked: true, queue_blocked_by: permission.ask_id };
      const ordinary = ask('elsewhere', { kind: 'question', session_id: 'review', work_item_id: ID, opened_seq: 3, summary: 'Review the report?' });
      render(stage([permission, later, ordinary]));
      await userEvent.click(screen.getByRole('button', { name: 'Answer' }));
      const popup = within(await screen.findByRole('dialog', { name: 'What Build asks' }));
      expect(popup.getByRole('heading', { name: 'Build is asking repeatedly' })).toBeVisible();
      expect(popup.getAllByRole('article')).toHaveLength(1);
      expect(popup.getByRole('article')).toHaveTextContent('Review the report?');
      const row = popup.getByRole('group', { name: /Permission Run pnpm test/ });
      expect(row.querySelector('svg[data-kind="permission"]')).toBeInTheDocument();
      expect(within(row).getByText('Answer this in the Terminal tab')).toBeVisible();
      expect(within(row).queryByRole('button', { name: 'Open Terminal' })).toBeNull();
      const details = within(row).getByRole('button', { name: /^Details / });
      details.focus();
      await userEvent.keyboard('{Enter}');
      const terminal = await screen.findByRole('button', { name: 'Open Terminal' });
      await userEvent.click(terminal);
      expect(openTerminal).toHaveBeenCalledWith('build', 'p1');
      expect(answer).not.toHaveBeenCalled();
    });
  });

  describe('cut-off requests', () => {
    const answer = vi.fn(async () => {});
    const on = { session_id: 'build', work_item_id: ID };
    const plan = keptAsk('k-plan', { shown: { shows: 'plan', plan: '1. Wrap the call in withRetry.', plan_truncated: true }, original_kind: 'plan_review',
      cut: 'restart', actions: ['ask_again', 'dismiss'], answer_max_chars: null }, { ...on, opened_at: minutesAgo(9) });
    const asked = keptAsk('k-question', { cut: 'quit' }, { ...on, opened_at: minutesAgo(6) });
    const draft = keptAsk('k-draft', {
      shown: { shows: 'draft_pr', draft_pr: { repo: 'mindsdb/cowork', head: 'feat/add-retry-sync-job', base: 'staging', title: 'Retry the sync job' } },
      original_kind: 'reaches_people', cut: 'timeout', actions: ['ask_again', 'dismiss'], answer_max_chars: null,
    }, { ...on, opened_at: minutesAgo(3) });
    const stage = (asks: FactoryAsk[]) => <WorkItemStageRow entry={{ ...entryOf(waiting), asks }} agent={waiting} live stepsFit events={[]}
      answers={<FactoryAskCards layout="rows" asks={asks} onAnswer={answer} onOpenTerminal={vi.fn()} />} />;

    it('asks with their count, and Answer opens them under the count in full, newest first, unfolded', async () => {
      render(stage([plan, asked, draft]));
      expect(region()).toHaveTextContent('Build asks:3 requests were cut off');
      expect(stepsOf('Build').map(step => step.textContent)).toEqual(['Build plan', 'CodeNeeds you', 'Sign-off']);
      await userEvent.click(screen.getByRole('button', { name: 'Answer' }));
      const popup = within(await screen.findByRole('dialog', { name: 'What Build asks' }));
      const head = popup.getByText('3 requests were cut off');
      expect(head).toHaveClass('factory-stage-row__cut-count');
      expect(head.parentElement).toHaveTextContent('3 requests were cut off·newest first');
      const cards = popup.getAllByRole('article');
      expect(cards.map(card => within(card).getByRole('heading').textContent))
        .toEqual(['The draft PR request was cut off', 'Which database should the export read?', 'The plan’s approval was cut off']);
      expect(head.compareDocumentPosition(cards[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(cards.map(card => card.querySelector('.factory-ask__kept-line')?.textContent))
        .toEqual(['Cut-off request · draft PR', 'Cut-off request · question', 'Cut-off request · plan']);
      expect(within(cards[2]).getByText('This copy of the plan may be cut. Ask again to see all of it.')).toBeVisible();
      expect(within(cards[1]).getByRole('textbox', { name: 'Your answer' })).toBeVisible();
      expect(within(cards[1]).getByRole('button', { name: 'Send answer' })).toBeVisible();
      expect(within(cards[0]).getByText('The agent stopped waiting after ten minutes.')).toHaveClass('factory-ask__kept-cut');
    });

    it("reads a lone one by its card's heading, with no count over the card", async () => {
      render(stage([plan]));
      expect(region()).toHaveTextContent('Build asks:The plan’s approval was cut off');
      await userEvent.click(screen.getByRole('button', { name: 'Answer' }));
      const popup = within(await screen.findByRole('dialog', { name: 'What Build asks' }));
      expect(popup.getAllByRole('article')).toHaveLength(1);
      expect(popup.queryByText(/requests? (was|were) cut off/)).toBeNull();
    });
  });

  it('offers Resume on a stopped stage, over its steps', () => {
    const stopped = agent('build', ID, { group: 'stopped', state: 'stopped', action_code: 'resume', line_code: null });
    show({ entry: entryOf(stopped), agent: stopped });
    expect(region()).toHaveTextContent('Build·Code·Stopped');
    expect(screen.getByRole('button', { name: 'Resume Build' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(stepsOf('Build')[1]).toHaveTextContent('CodeStopped');
    expect(stepsOf('Build')[1]).toHaveAttribute('aria-current', 'step');
  });

  /* A tab whose process exited without Cowork asking, on a row the note
     Resume doesn't cover, relaunches from the row, as from its own page. */
  it("offers the agent page's Resume after an exit Cowork did not ask for, and names a refused relaunch", async () => {
    const exited = agent('build', ID, { group: 'idle', state: 'idle', line_code: null });
    const tab: HostedAgentInfo = { sessionId: 'build', name: 'build-12', flowAgent: 'build', workItemId: ID, cliVersion: '2.1.322',
      model: 'claude-opus-5-5', effort: 'xhigh', ultracode: false, permissionMode: 'plan', cwd: '/Users/me/.cowork/worktrees/wt_1',
      commit: 'abc1234', running: false, exitCode: 137, resumable: true };
    vi.spyOn(factoryLaunch, 'agents').mockResolvedValue([tab]);
    const resumeAgent = vi.spyOn(factoryLaunch, 'resumeAgent').mockResolvedValue({ ok: false, reason: 'session_not_found' } satisfies ResumeResult);
    show({ entry: entryOf(exited), agent: exited });
    await userEvent.click(await screen.findByRole('button', { name: 'Resume' }));
    expect(resumeAgent).toHaveBeenCalledWith('build');
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t resume this agent.');
  });

  it('offers no Resume after an exit Cowork asked for', async () => {
    const ended = agent('build', ID, { group: 'idle', state: 'idle', line_code: null });
    const tab = { sessionId: 'build', running: false, exitCode: 0, resumable: false } as HostedAgentInfo;
    const agents = vi.spyOn(factoryLaunch, 'agents').mockResolvedValue([tab]);
    show({ entry: entryOf(ended), agent: ended });
    await vi.waitFor(() => expect(agents).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: /Resume/ })).toBeNull();
  });

  it('shows the hand-off line at a waiting sign-off: the done steps and the waiting step, with the answers under the line', () => {
    const idle = agent('build', ID, { group: 'idle', state: 'idle', line_code: null });
    const signOff = ask('s1', { kind: 'sign_off', session_id: 'build', work_item_id: ID });
    show({ entry: { ...entryOf(idle, { agent_step: 'sign_off' }), asks: [signOff] }, agent: idle });
    expect(stepsOf('Build').map(step => step.textContent)).toEqual(['Build plan', 'Code', 'Sign-off']);
    expect(screen.getByRole('button', { name: /^Sign-off needs you/ })).toBeInTheDocument();
    const answers = within(region()).getByTestId('answers');
    const list = screen.getByRole('list', { name: 'Build’s steps' });
    expect(list.compareDocumentPosition(answers) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(answers.closest('.factory-stage-row__line')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  it("focuses the sign-off's card in the row from the waiting Sign-off step", async () => {
    vi.mocked(focusAsk).mockClear();
    const idle = agent('build', ID, { group: 'idle', state: 'idle', line_code: null });
    const signOff = ask('s1', { kind: 'sign_off', session_id: 'build', work_item_id: ID });
    show({ entry: { ...entryOf(idle, { agent_step: 'sign_off' }), asks: [signOff] }, agent: idle });
    expect(focusAsk).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: /^Sign-off needs you/ }));
    expect(focusAsk).toHaveBeenCalledExactlyOnceWith(region(), signOff, 0);
  });

  describe('a hand-off whose steps do not fit', () => {
    const debug = agent('debug', ID, { flow_agent: 'debug', name: 'Debug', group: 'idle', state: 'idle', line_code: null });
    const signOff = ask('s1', { kind: 'sign_off', session_id: 'debug', work_item_id: ID });
    const entry = () => ({
      ...entryOf(debug, { work_kind: 'debug', flow_step: 'debug', agent_step: 'sign_off' }), asks: [signOff],
    });

    it('folds the done steps into one chip that opens their list', async () => {
      show({ entry: entry(), agent: debug, stepsFit: false });
      expect(stepsOf('Debug').map(step => step.textContent)).toEqual(['4 steps', 'Sign-off']);
      await userEvent.click(screen.getByRole('button', { name: '4 steps done' }));
      const list = await screen.findByText('Reproduce');
      expect(list.closest('ul')).toHaveTextContent('ReproduceFind the causeFix planFix');
    });

    it('draws every step while they fit', () => {
      show({ entry: entry(), agent: debug, stepsFit: true });
      expect(stepsOf('Debug')).toHaveLength(5);
    });

    it('measures its room when no fit is given, and folds when the line is wider than it', () => {
      class ObserveAtOnce {
        readonly callback: () => void;
        constructor(callback: () => void) { this.callback = callback; }
        observe() { this.callback(); }
        unobserve() {}
        disconnect() {}
      }
      vi.stubGlobal('ResizeObserver', ObserveAtOnce);
      Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable: true, get: () => 900 });
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 400 });
      render(<WorkItemStageRow entry={entry()} agent={debug} events={[]} answers={ANSWERS} live />);
      expect(stepsOf('Debug').map(step => step.textContent)).toEqual(['4 steps', 'Sign-off']);
    });
  });

  /* WI-A5-HandOff: a sign-off that says what it leads to ends the line with
     its buttons, from the host's cards, and draws no row under the line. */
  describe('a sign-off that says what it leads to', () => {
    const NEXT_PICK: NextStagePick = { harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false };
    const idle = agent('build', ID, { group: 'idle', state: 'idle', line_code: null });
    const signOff = (then: boolean): FactoryAsk => ask('s1', {
      kind: 'sign_off', session_id: 'build', work_item_id: ID, opened_seq: 7, agent_name: 'Build', summary: 'Build is done: the fix and its test.',
      handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true,
        then: then ? { next_agent: 'review', goes_on: null, send_back_to: 'build', next_pick: NEXT_PICK } : null },
    });
    /* The row with the work item page's own cards, as the page's host draws them. */
    const line = (asks: FactoryAsk[], onAnswer: FactoryAskCardsProps['onAnswer'] = vi.fn(async () => {})) => show({
      entry: { ...entryOf(idle, { agent_step: 'sign_off' }), asks }, agent: idle,
      answers: <FactoryAskCards layout="rows" asks={asks} onAnswer={onAnswer} onOpenTerminal={vi.fn()} />,
    });
    const end = () => region().querySelector<HTMLElement>('.factory-stage-row__line .factory-stage-row__end')!;

    it('ends the line with Revise build, the picks and Start review, with no Details, and draws no row for it', async () => {
      line([signOff(true)]);
      await waitFor(() => expect(end()).not.toBeEmptyDOMElement());
      expect(within(end()).getAllByRole('button').map(button => button.textContent))
        .toEqual(['Revise build', 'Claude · Opus 5.5 · High', 'Start review⌘↵']);
      expect(within(end()).getByRole('button', { name: 'Start review' })).toHaveClass('primary');
      expect(within(end()).getByRole('group', { name: 'Sign-off Build is done: the fix and its test.' })).toHaveAttribute('data-factory-ask', 's1');
      expect(stepsOf('Build').map(step => step.textContent)).toEqual(['Build plan', 'Code', 'Sign-off']);
      expect(screen.queryByRole('button', { name: /^Details/ })).toBeNull();
      expect(screen.queryByRole('region', { name: /needs? you/ })).toBeNull();
      expect(region().querySelector('.factory-ask-row, .factory-stage-row__handoff')).toBeNull();
    });

    it('keeps the row under the line for a sign-off with no then, and no buttons at the line\'s end', () => {
      line([signOff(false)]);
      expect(end()).toBeNull();
      const rows = within(region()).getByRole('region', { name: '1 needs you' });
      expect(rows.closest('.factory-stage-row__handoff')).not.toBeNull();
      expect(within(rows).getByRole('button', { name: /^Details/ })).toBeInTheDocument();
      expect(within(rows).getByRole('button', { name: 'Sign off' })).toHaveClass('primary');
      expect(screen.getByRole('button', { name: 'Sign-off needs you. Go to the sign-off.' })).toBeInTheDocument();
    });

    /* The work item page gives a slot at the top of its left pane, the strip,
       where the row draws in place of under its line; it goes to its row
       there. Until the slot mounts the row draws nowhere, so it mounts once. */
    it("draws the sign-off's row in the page's strip, once it mounts, and goes to it there", async () => {
      vi.mocked(focusAsk).mockClear();
      const slot = document.body.appendChild(document.createElement('div'));
      const asks = [signOff(false)];
      const props = { entry: { ...entryOf(idle, { agent_step: 'sign_off' }), asks }, agent: idle,
        answers: <FactoryAskCards layout="rows" asks={asks} onAnswer={vi.fn(async () => {})} onOpenTerminal={vi.fn()} /> };
      const view = show({ ...props, cardsSlot: null });
      expect(screen.queryByRole('region', { name: '1 needs you' })).toBeNull();
      view.rerender(<WorkItemStageRow events={[]} live stepsFit {...props} cardsSlot={slot} />);
      const rows = within(slot).getByRole('region', { name: '1 needs you' });
      expect(region().contains(rows)).toBe(false);
      expect(rows.closest('.factory-stage-row__handoff')).not.toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Sign-off needs you. Go to the sign-off.' }));
      expect(focusAsk).toHaveBeenCalledWith(slot, asks[0], 0);
      view.unmount();
      slot.remove();
    });

    it("opens the sign-off's Details from the Sign-off step, whose primary keeps its name", async () => {
      vi.mocked(focusAsk).mockClear();
      line([signOff(true)]);
      await waitFor(() => expect(end()).not.toBeEmptyDOMElement());
      await userEvent.click(screen.getByRole('button', { name: 'Sign-off needs you. Open the sign-off’s details.' }));
      const details = await screen.findByRole('dialog');
      expect(within(details).getByRole('button', { name: 'Start review' })).toHaveClass('primary');
      expect(details).toHaveTextContent('Build is done: the fix and its test.');
      expect(focusAsk).not.toHaveBeenCalled();
    });

    it("opens Revise build's note under it from the line, and sends Build back with the note", async () => {
      const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => {});
      line([signOff(true)], onAnswer);
      await waitFor(() => expect(end()).not.toBeEmptyDOMElement());
      await userEvent.click(within(end()).getByRole('button', { name: 'Revise build' }));
      const popover = await screen.findByRole('dialog', { name: 'Note for Build' });
      const note = within(popover).getByRole('textbox', { name: 'Note for Build' });
      await waitFor(() => expect(note).toHaveFocus());
      expect(note).toHaveAttribute('placeholder', 'What should Build change?');
      const send = within(popover).getByRole('button', { name: 'Revise build' });
      expect(send).toBeDisabled();
      expect(within(end()).getByRole('button', { name: 'Start review' })).toHaveClass('primary');
      await userEvent.type(note, 'Cover the empty export.');
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Note for Build' })).toBeNull());
      await userEvent.click(within(end()).getByRole('button', { name: 'Revise build' }));
      const kept = await screen.findByRole('textbox', { name: 'Note for Build' });
      expect(kept).toHaveValue('Cover the empty export.');
      await userEvent.click(within(screen.getByRole('dialog', { name: 'Note for Build' })).getByRole('button', { name: 'Revise build' }));
      expect(onAnswer).toHaveBeenCalledExactlyOnceWith('s1', { decision: 'send_back', opened_seq: 7, note: 'Cover the empty export.' });
    });
  });
});
