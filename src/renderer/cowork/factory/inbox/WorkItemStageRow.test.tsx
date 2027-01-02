import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostedAgentInfo, ResumeResult } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';
import { focusAsk } from '../asks/focusAsk';
import { FactoryAskCards, type FactoryAskCardsProps } from '../asks/FactoryAskCards';
import type { FactoryAsk, NextStagePick } from '../asks/types';
import type { WorkItemEvent } from '../../../../shared/factory-contract';
import { agent, ask, keptAsk, minutesAgo, NOW, snapshot, workItem, workItemUuid } from './inboxFixtures';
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
const pausing = agent('build', ID, { state: 'stopping', line_code: 'stopping_wrap_up', action_code: 'stop_now' });
const waiting = agent('build', ID, { group: 'needs_you', state: 'needs_you', line_code: null });
const question = ask('q1', { kind: 'question', session_id: 'build', work_item_id: ID, summary: QUESTION });
/* Build's own question with two picks, as Claude Code's hook asks it. */
const picks = ask('q3', { kind: 'question', session_id: 'build', work_item_id: ID, opened_seq: 3, harness: 'claude_code', source: 'hook',
  summary: 'AskUserQuestion', questions: [{ text: 'Retry 3 or 5 times?', multi_select: false, is_other: true, options: [
    { label: '3', description: 'As other CI tests do' }, { label: '5', description: 'Hides more flakes' }] }] });

function entryOf(row: InboxAgent, item: Partial<InboxWorkItem> = {}): InboxEntry {
  return buildEntries(snapshot({
    work_items: [workItem(12, { flow_step: 'build', agent_step: 'code', session_ids: [row.session_id], ...item })],
    sessions: [row],
  }))[0];
}

function show(props: Partial<WorkItemStageRowProps> & Pick<WorkItemStageRowProps, 'entry' | 'agent'>) {
  return render(<WorkItemStageRow events={[]} answers={ANSWERS} live {...props} />);
}

/* The row with the work item page's own cards, as the page's host draws them. */
const cards = (asks: FactoryAsk[], onAnswer: FactoryAskCardsProps['onAnswer'] = vi.fn(async () => {})) =>
  <FactoryAskCards layout="rows" asks={asks} onAnswer={onAnswer} onOpenTerminal={vi.fn()} agentName={() => 'Build'} />;
/* The Answer popover, while it is open: closed, it stays mounted but hidden. */
const answers = () => screen.queryByRole('dialog', { name: 'What Build asks' });
const answerButton = () => within(region().querySelector<HTMLElement>('.factory-stage-row__line')!).getByRole('button', { name: 'Answer' });

const region = () => screen.getByRole('region', { name: 'Stage' });
/* The row's Pause or Stop, whichever it shows. */
const stopControl = () => screen.queryByRole('button', { name: /^(Pause|Stop) / });
const stepsOf = (stage: string) => within(screen.getByRole('list', { name: stage + '’s steps' })).getAllByRole('listitem');

/* Saved descriptors of the sizes a fold test stubs. */
const SIZES = ['scrollWidth', 'clientWidth'] as const;
const saved = SIZES.map(name => Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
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

describe('steps declared by the launched skill', () => {
  const definitions = [
    { id: 'draft', label: null, kind: 'work' }, { id: 'ux', label: 'Design', kind: 'stop' },
    { id: 'sign_off', label: null, kind: 'stop' },
  ] as const;
  const plan = agent('plan-1', ID, {
    flow_agent: 'start_work', name: 'Plan', group: 'needs_you', state: 'needs_you', stage_steps: definitions,
  });
  const item = { flow_step: 'start_work', agent_step: 'ux' } as const;

  it('continues the declared stop on its own opening and leaves the stage Sign-off ahead', async () => {
    const stop = ask('step-1', { kind: 'skill_stop', skill_step_id: 'ux', session_id: plan.session_id, work_item_id: ID,
      source: 'sidecar', summary: 'Approve the proposed parser change?', opened_seq: 9, answerable_in: ['inbox'] });
    const onAnswer = vi.fn(async () => {});
    show({ entry: { ...entryOf(plan, item), asks: [stop] }, agent: plan, answers: cards([stop], onAnswer) });
    expect(region().querySelector('.factory-stage-row__words')).toHaveTextContent('Plan·Design·Needs you');
    expect(stepsOf('Plan').map(step => step.textContent)).toEqual(['Research', 'DesignNeeds you', 'Sign-off']);
    await userEvent.click(within(region()).getByRole('button', { name: 'Answer' }));
    const popup = within(await screen.findByRole('dialog', { name: 'What Plan asks' }));
    expect(popup.getByText('Approve the proposed parser change?')).toBeVisible();
    await userEvent.click(popup.getByRole('button', { name: 'Continue' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('step-1', { decision: 'continue_step', opened_seq: 9 });
  });

  const common = { session_id: plan.session_id, work_item_id: ID, harness: null, source: 'sidecar' };
  const events: WorkItemEvent[] = [
    { ...common, seq: 9, kind: 'ask.opened', at: minutesAgo(2), data: { kind: 'skill_stop', ask_id: 'step-1', skill_step_id: 'ux' } },
    { ...common, seq: 10, kind: 'ask.answered', at: minutesAgo(1), data: { ask_id: 'step-1', decision: 'continue_step' } },
  ];
  const open = ask('step-1', { kind: 'skill_stop', skill_step_id: 'ux', opened_seq: 9, session_id: plan.session_id, work_item_id: ID });
  const receipt = { ...open, state: 'answered', decision: 'continue_step' } as const;

  it.each(['history', 'receipt'] as const)('shows Plan working with Design done from %s until the next report names a step', async source => {
    const running = { ...plan, state: 'working', group: 'working' } as const;
    const row = source === 'receipt' ? plan : running;
    const entry = entryOf(row, item);
    show({ entry: source === 'receipt' ? { ...entry, asks: [open] } : entry, agent: row,
      events: source === 'history' ? events : [], windowSkillStops: source === 'receipt' ? [receipt] : [] });
    expect(region().querySelector('.factory-stage-row__words')).toHaveTextContent(/^Plan·Working$/);
    expect(region().querySelector('.factory-dot')).toHaveAttribute('data-state', 'working');
    await userEvent.click(within(region()).getByRole('button', { name: 'Plan’s steps' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Plan’s steps' }));
    expect(dialog.getAllByRole('listitem').map(row => row.textContent)).toEqual(['ResearchDone', 'DesignDone', 'Sign-off']);
    expect(dialog.getAllByRole('listitem').every(row => !row.hasAttribute('aria-current'))).toBe(true);
  });

  it.each(['history', 'receipt'] as const)('reads the stage Stopped and the stop done after a %s confirmation its agent never took up', async source => {
    const row = { ...plan, state: 'idle', group: 'idle' } as const;
    const entry = entryOf(row, item);
    show({ entry, agent: row, events: source === 'history' ? events : [], windowSkillStops: source === 'receipt' ? [receipt] : [] });
    expect(region().querySelector('.factory-stage-row__words')).toHaveTextContent(/^Plan·Stopped$/);
    expect(stepsOf('Plan').at(-1)).toHaveTextContent('Sign-off');
    expect(stepsOf('Plan').every(step => !step.hasAttribute('aria-current'))).toBe(true);
    await userEvent.click(within(region()).getByRole('button', { name: '2 steps done' }));
    const done = within(await screen.findByRole('dialog', { name: 'Plan’s steps' })).getAllByRole('listitem');
    expect(done.map(step => step.querySelector('.factory-stage-row__fold-name')?.textContent)).toEqual(['Research', 'Design']);
  });

  it('leaves the current work unnamed after the user approved the stop, before the history loads', () => {
    const running = { ...plan, state: 'working', group: 'working', approved_stops: ['ux'] } as const;
    show({ entry: entryOf(running, item), agent: running });
    expect(region().querySelector('.factory-stage-row__words')).toHaveTextContent(/^Plan·Working$/);
    expect(within(region()).getByRole('button', { name: 'Plan’s steps' })).toBeVisible();
  });

  it('names the stop of an agent that works there again while nobody approved it', () => {
    const running = { ...plan, state: 'working', group: 'working', approved_stops: [] } as const;
    show({ entry: entryOf(running, item), agent: running });
    expect(region().querySelector('.factory-stage-row__words')).toHaveTextContent(/^Plan·Design·Working$/);
  });

  it('opens the ordered list from the current step of a working stage', async () => {
    const running = { ...plan, state: 'working', group: 'working',
      stage_steps: definitions.map(step => step.id === 'ux' ? { ...step, kind: 'work' as const } : step) } as const;
    show({ entry: entryOf(running, item), agent: running });
    expect(region().querySelector('.factory-stage-row__words')).toHaveTextContent('Plan·Design·Working');
    /* The name starts with the words the button shows, so a voice command that says them presses it. */
    await userEvent.click(within(region()).getByRole('button', { name: 'Design, Plan’s steps' }));
    const list = within(await screen.findByRole('dialog', { name: 'Plan’s steps' })).getAllByRole('listitem');
    expect(list.map(row => row.textContent)).toEqual(['ResearchDone', 'DesignWorking', 'Sign-off']);
  });

  it('reads the current step Pausing in the list while the agent pauses', async () => {
    const stops = { ...plan, state: 'stopping', group: 'working', line_code: 'stopping_turn', action_code: 'stop_now',
      stage_steps: definitions.map(step => step.id === 'ux' ? { ...step, kind: 'work' as const } : step) } as const;
    show({ entry: entryOf(stops, item), agent: stops });
    expect(region().querySelector('.factory-stage-row__words')).toHaveTextContent('Plan·Design·PausingStopping its turn');
    await userEvent.click(within(region()).getByRole('button', { name: 'Design, Plan’s steps' }));
    const list = within(await screen.findByRole('dialog', { name: 'Plan’s steps' })).getAllByRole('listitem');
    expect(list.map(row => row.textContent)).toEqual(['ResearchDone', 'DesignPausing', 'Sign-off']);
  });

  it('reads a stop the user never approved Stopped in a closed work item, beside the stage’s Done', () => {
    const over = { ...plan, state: 'done', group: 'ended' } as const;
    show({ entry: entryOf(over, { ...item, state: 'done' }), agent: over });
    expect(region().querySelector('.factory-stage-row__words')).toHaveTextContent(/^Plan·Done/);
    expect(stepsOf('Plan').map(step => step.textContent)).toEqual(['Research', 'DesignStopped', 'Sign-off']);
  });

  describe('more steps than the row has room for', () => {
    const many = [...definitions.slice(0, 2), ...Array.from({ length: 9 }, (_, index) =>
      ({ id: 'more-' + index, label: 'More ' + index, kind: 'work' as const })), definitions[2]];
    /* The width of every chip against the width of the row. */
    const widths = (list: number, room: number) => Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true, get(this: HTMLElement) { return this.tagName === 'OL' ? list : room; } });

    it.each([
      ['waits', {}, 'DesignNeeds you'],
      ['is stopped', { state: 'stopped', group: 'stopped' }, 'DesignStopped'],
    ] as const)('opens every step, Sign-off included, from a button after the line while the agent %s', async (_, fields, current) => {
      widths(1400, 600);
      const row = { ...plan, stage_steps: many, ...fields };
      const stop = ask('step-1', { kind: 'skill_stop', skill_step_id: 'ux', session_id: plan.session_id, work_item_id: ID, opened_seq: 9 });
      show({ entry: { ...entryOf(row, item), asks: row.group === 'needs_you' ? [stop] : [] }, agent: row });
      const button = within(region()).getByRole('button', { name: '12 steps, Plan’s steps' });
      /* The room clips what it holds, so the button sits outside it. */
      expect(button.closest('.factory-stage-row__steps-room')).toBeNull();
      await userEvent.click(button);
      const list = within(await screen.findByRole('dialog', { name: 'Plan’s steps' })).getAllByRole('listitem');
      expect(list).toHaveLength(12);
      expect(list[1]).toHaveTextContent(current);
      expect(list.at(-1)).toHaveTextContent('Sign-off');
    });

    it('draws no button while the line fits, or for a stage whose skill declares no step', () => {
      const named = { name: /^\d+ steps, / };
      widths(600, 600);
      const row = { ...plan, stage_steps: many };
      show({ entry: entryOf(row, item), agent: row });
      expect(within(region()).queryByRole('button', named)).toBeNull();
      cleanup();
      widths(1400, 600);
      show({ entry: { ...entryOf(waiting), asks: [question] }, agent: waiting });
      expect(within(region()).queryByRole('button', named)).toBeNull();
    });
  });

  it('draws the focus ring of a step button inside its edge, where the boxes that clip the row can’t cut it', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/cowork/factory/inbox/work-item-stage-row.css'), 'utf8');
    const ring = /button\.factory-stage-row__step:focus-visible \{([^}]*)\}/.exec(css)?.[1];
    expect(ring).toMatch(/outline: 2px solid/);
    expect(ring).toMatch(/outline-offset: -2px;/);
  });
});

describe('the stage row before the first agent’s Start', () => {
  it.each([
    ['its own kind', { work_kind: 'debug' as const }, 'Plan'],
    ['the kind the coordinator suggests', { work_kind: null, suggestion: { work_kind: 'pr_review' as const, model: null, depth: null, reason: 'It reviews a pull request.',
      coordinator_name: 'coord-general', stored_at: minutesAgo(5) } }, 'PR review'],
  ])('names the agent of %s on a to-do', (_label, item, name) => {
    const [entry] = buildEntries(snapshot({ work_items: [workItem(12, { item_type: 'todo', state: 'draft', ...item })] }));
    show({ entry, agent: undefined });
    expect(region()).toHaveTextContent(name + '·Needs you');
  });

  it('says the agent is starting while its launch runs', () => {
    const [entry] = buildEntries(snapshot({ work_items: [workItem(12, { state: 'draft', work_kind: 'debug' })] }));
    show({ entry, agent: undefined, starting: 'start_work' });
    expect(region()).toHaveTextContent('Plan·Working');
    expect(region().querySelector('.factory-dot')).toHaveAttribute('data-state', 'working');
  });
});

describe("a split Build's stage row", () => {
  const partAgent = (label: string, fields: Partial<InboxAgent>) => agent('build-' + label, ID, { part_label: label, line_code: null, ...fields });

  it("reads Build's own agent while a part's agent is newer, with its dot, its state, the failed count and Pause", async () => {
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
    await userEvent.click(within(region()).getByRole('button', { name: 'Pause Build' }));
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

  it('shows only the stage, the step and Working while the stage works, with Pause, which pauses the agent', async () => {
    const stop = vi.spyOn(factoryLaunch, 'stop').mockResolvedValue(true);
    show({ entry: entryOf(working), agent: working });
    expect(region()).toHaveTextContent('Build·Code·Working');
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByRole('button', { name: /Answer/ })).toBeNull();
    expect(within(region()).getAllByRole('button').map(button => button.textContent)).toEqual(['Pause']);
    await userEvent.click(screen.getByRole('button', { name: 'Pause Build' }));
    expect(stop).toHaveBeenCalledWith('build');
    /* The agent's own state shows what the request did, so its answer is for a screen reader alone. */
    expect(screen.getByText('Pause requested')).toHaveClass('sr-only');
  });

  it('keeps Pause, and the Stop in its place, off until the Inbox stream is live', () => {
    const view = show({ entry: entryOf(working), agent: working, live: false });
    expect(screen.getByRole('button', { name: 'Pause Build' })).toHaveAttribute('aria-disabled', 'true');
    view.unmount();
    show({ entry: entryOf(pausing), agent: pausing, live: false });
    expect(screen.getByRole('button', { name: 'Stop Build' })).toHaveAttribute('aria-disabled', 'true');
  });

  it.each([
    ['stop_no_row', 'Press Esc in its terminal to stop it'],
    ['stop_dialog', 'Close the dialog in its terminal to stop it'],
    ['stop_unconfirmed', 'The agent hasn’t confirmed the stop.'],
  ] as const)("says why a Stop couldn't end the turn, with Stop beside it, for %s", async (line_code, words) => {
    const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    const left = { ...working, line_code } as InboxAgent;
    const view = show({ entry: entryOf(left), agent: left });
    expect(within(region()).getByText(words)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Stop Build' }));
    expect(stopNow).toHaveBeenCalledExactlyOnceWith('build', false, true);
    view.unmount();
    const idle = { ...left, group: 'idle', state: 'idle' } as InboxAgent;
    show({ entry: entryOf(idle), agent: idle });
    expect(screen.queryByRole('button', { name: 'Stop Build' })).toBeNull();
  });

  const words = () => region().querySelector('.factory-stage-row__words');
  const why = () => region().querySelector('.factory-stage-row__why');
  const mark = () => region().querySelector('.factory-dot')?.getAttribute('data-state');

  /* As WI-Pausing-StopsTurn, WI-Pausing-Note and WI-Pause-NotFinished draw it. */
  it.each([
    ['stopping_turn', null, 'Stopping its turn'],
    ['stopping_wrap_up', null, 'Writing its note'],
    ['stop_wrap_up_unfinished', 'turn_running', 'Pause not finished: its turn is still running'],
    ['stop_wrap_up_unfinished', 'note_running', 'Pause not finished: still writing its note'],
  ] as const)('reads Pausing with its mark and what the pause does at %s (cause: %s), and no steps', (line_code, cause, line) => {
    const row: InboxAgent = { ...pausing, line_code, line_args: { ...pausing.line_args, cause } };
    show({ entry: entryOf(row), agent: row });
    expect(words()).toHaveTextContent(`Build·Code·Pausing${line}`);
    expect(mark()).toBe('pausing');
    expect(region()).toHaveAttribute('data-state', 'pausing');
    /* A narrow split cuts the line, so its hover holds it whole. */
    expect(why()).toHaveAttribute('title', line);
    expect(screen.queryByRole('list')).toBeNull();
  });

  /* As WI-Paused draws it. */
  it('reads Paused once the agent wrote its note, on the line and on its step, with Resume', () => {
    const paused = agent('build', ID, { group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note', action_code: 'resume' });
    show({ entry: entryOf(paused), agent: paused });
    expect(words()).toHaveTextContent('Build·Code·PausedWrote its note');
    expect(mark()).toBe('paused');
    expect(stepsOf('Build')[1]).toHaveTextContent('CodePaused');
    expect(stepsOf('Build')[1].querySelector('.factory-dot')).toHaveAttribute('data-state', 'paused');
    expect(screen.getByRole('button', { name: 'Resume Build' })).toBeEnabled();
  });

  it('reads Pausing over the steps for an agent that waits outside its turn, whose step keeps its name alone', () => {
    const row = agent('build', ID, { group: 'idle', state: 'waiting_outside', line_code: 'stop_wrap_up_waits_outside' });
    show({ entry: entryOf(row), agent: row });
    expect(words()).toHaveTextContent('Build·Code·PausingWrites its note and pauses when its wait ends');
    expect(stepsOf('Build')[1]).toHaveTextContent(/^Code$/);
  });

  it('keeps Done for a signed-off stage whose agent paused, with no line of the pause', () => {
    const paused = agent('build', ID, { group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note', action_code: 'resume' });
    show({ entry: entryOf(paused, { done_stage_session: 'build' }), agent: paused });
    expect(region()).toHaveAttribute('data-state', 'done');
    expect(words()).not.toHaveTextContent('Paused');
    expect(why()).toBeNull();
  });

  it('keeps a working stage with a Stop under way on Working, with no line of a pause', () => {
    const stopping = { ...working, line_code: 'stopping_now' } as InboxAgent;
    show({ entry: entryOf(stopping), agent: stopping });
    expect(words()).toHaveTextContent(/^Build·Code·Working$/);
  });

  it("puts Stop in Pause's place while the agent pauses, which ends it at once", async () => {
    const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(false);
    show({ entry: entryOf(pausing), agent: pausing });
    expect(within(region()).getAllByRole('button').map(button => button.textContent)).toEqual(['Stop']);
    await userEvent.click(screen.getByRole('button', { name: 'Stop Build' }));
    expect(stopNow).toHaveBeenCalledExactlyOnceWith('build', false, true);
    expect(await screen.findByRole('alert')).toHaveTextContent('Cowork couldn’t request a stop. Try again.');
  });

  it.each([
    ['works on', pausing, []],
    ['asks', { ...waiting, line_code: 'stop_wrap_up_waits_ask' } as InboxAgent, [question]],
  ] as const)("sends nothing for a press on the Stop that just took Pause's place, while the agent %s", async (_case, next, asks) => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(10_000);
    const stop = vi.spyOn(factoryLaunch, 'stop').mockResolvedValue(true);
    const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    const view = show({ entry: entryOf(working), agent: working });
    const button = screen.getByRole('button', { name: 'Pause Build' });
    fireEvent.click(button);
    expect(await screen.findByText('Pause requested')).toBeInTheDocument();
    view.rerender(<WorkItemStageRow entry={{ ...entryOf(next), asks: [...asks] }} agent={next} events={[]} answers={ANSWERS} live />);
    /* One button, which keeps the focus. */
    expect(screen.getByRole('button', { name: 'Stop Build' })).toBe(button);
    clock.mockReturnValue(10_900);
    fireEvent.click(button);
    expect(stopNow).not.toHaveBeenCalled();
    clock.mockReturnValue(11_000);
    fireEvent.click(button);
    expect(stopNow).toHaveBeenCalledExactlyOnceWith('build', false, true);
    expect(stop).toHaveBeenCalledOnce();
    expect(await screen.findByText('Stop requested')).toBeInTheDocument();
  });

  it('shows Stop beside Answer while a pause waits for the answer, and neither Pause nor Stop for an idle agent that asks', () => {
    const waits = { ...waiting, line_code: 'stop_wrap_up_waits_ask' } as InboxAgent;
    const view = show({ entry: { ...entryOf(waits), asks: [question] }, agent: waits });
    expect(answerButton()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop Build' })).toBeEnabled();
    view.unmount();
    const idle = agent('build', ID, { group: 'needs_you', state: 'idle', line_code: null });
    show({ entry: { ...entryOf(idle), asks: [question] }, agent: idle });
    expect(answerButton()).toBeInTheDocument();
    expect(stopControl()).toBeNull();
  });

  it('shows no button while a Stop is under way, until its line offers one', async () => {
    const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    const stopping = { ...working, line_code: 'stopping_now' } as InboxAgent;
    const view = show({ entry: entryOf(stopping), agent: stopping });
    expect(stopControl()).toBeNull();
    view.unmount();
    const stuck = { ...working, line_code: 'stop_force_offered', action_code: 'force_stop' } as InboxAgent;
    show({ entry: entryOf(stuck), agent: stuck });
    await userEvent.click(screen.getByRole('button', { name: 'Stop Build' }));
    expect(stopNow).toHaveBeenCalledExactlyOnceWith('build', true, false);
  });

  it('keeps Pause, then Stop, for an agent that waits outside its turn, and shows neither for one at rest', () => {
    const outside = agent('build', ID, { group: 'idle', state: 'waiting_outside', line_code: 'waiting_outside' });
    const pausingOutside = { ...outside, line_code: 'stop_wrap_up_waits_outside' } as InboxAgent;
    const idle = agent('build', ID, { group: 'idle', state: 'idle', line_code: null });
    const stopped = agent('build', ID, { group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note', action_code: 'resume' });
    for (const [row, label] of [[outside, 'Pause Build'], [pausingOutside, 'Stop Build'], [idle, null], [stopped, null]] as const) {
      const view = show({ entry: entryOf(row), agent: row });
      expect(stopControl()?.getAttribute('aria-label') ?? null, row.line_code ?? row.state ?? '').toBe(label);
      view.unmount();
    }
  });

  it("asks the agent's question with Answer, which opens that ask's card alone in a popover, and Pause, over the steps", async () => {
    show({ entry: { ...entryOf(waiting), asks: [question] }, agent: waiting, answers: cards([question]) });
    expect(region()).toHaveTextContent('Build asks:' + QUESTION);
    expect(screen.getByRole('button', { name: 'Pause Build' })).toBeInTheDocument();
    expect(stepsOf('Build').map(step => step.textContent)).toEqual(['Build plan', 'CodeNeeds you', 'Sign-off']);
    /* The popup stays mounted while closed, so a typed answer survives a close. */
    expect(answers()).toBeNull();
    expect(answerButton()).not.toHaveAttribute('data-popup-open');
    await userEvent.click(answerButton());
    const popup = await screen.findByRole('dialog', { name: 'What Build asks' });
    expect(within(popup).getAllByRole('article')).toHaveLength(1);
    expect(region()).not.toContainElement(popup);
    expect(answerButton()).toHaveAttribute('data-popup-open');
  });

  /* WI-A3-Overview: with Build's question, Build's plan, Build's permission
     and Plan's ended card all open, the popover holds the question alone,
     and the rest show under the row. */
  it("holds only the row's question in the popover, in the stage's look, and shows the other open asks under the row", async () => {
    const plan = ask('plan', { kind: 'plan_review', session_id: 'build', work_item_id: ID, opened_seq: 1, summary: 'Approve Build’s plan?' });
    const permission = ask('perm', { session_id: 'build', work_item_id: ID, opened_seq: 2, summary: 'Run make deploy?' });
    const ended = ask('ended', { kind: 'next_agent', session_id: 'plan', work_item_id: ID, opened_seq: 4, agent_name: 'Plan', summary: '',
      handoff: { kind: 'ended', flow_agent: 'start_work', report_written: false } });
    const asks = [plan, permission, picks, ended];
    const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => {});
    show({ entry: { ...entryOf(waiting), asks }, agent: waiting, answers: cards(asks, onAnswer) });
    expect(region()).toHaveTextContent('Build asks:Retry 3 or 5 times?');
    const under = region().querySelector<HTMLElement>('.factory-stage-row__cards')!;
    expect(under).toHaveTextContent('Run make deploy?');
    expect(under).not.toHaveTextContent('Retry 3 or 5 times?');
    await userEvent.click(answerButton());
    const popup = within(await screen.findByRole('dialog', { name: 'What Build asks' }));
    expect(popup.getAllByRole('article')).toHaveLength(1);
    expect(popup.getByText(/^Build asks/)).toBeVisible();
    expect(popup.queryByRole('button', { name: 'Send answer' })).toBeNull();
    expect(popup.getByRole('textbox', { name: 'Your answer' })).toHaveAttribute('placeholder', 'Type something');
    await userEvent.click(popup.getByRole('button', { name: /^3/ }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('q3', { answers: [{ index: 0, values: ['3'], text: null }] });
  });

  /* WI-A6-Chat: on the Chat tab the same card sits at the chat's end, and
     the popover takes it back while it is open. */
  it("puts the asked card at the chat's end while the Chat tab shows and the popover is closed", async () => {
    const chat = document.createElement('div');
    document.body.appendChild(chat);
    const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => {});
    const entry = { ...entryOf(waiting), asks: [picks] };
    const view = show({ entry, agent: waiting, answers: cards([picks], onAnswer), chatSlot: chat });
    await waitFor(() => expect(within(chat).getByRole('article')).toBeVisible());
    expect(within(chat).getByText(/^Build asks/)).toBeInTheDocument();
    await userEvent.click(answerButton());
    const popup = await screen.findByRole('dialog', { name: 'What Build asks' });
    await waitFor(() => expect(within(popup).getByRole('article')).toBeInTheDocument());
    expect(within(chat).queryByRole('article')).toBeNull();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(within(chat).getByRole('article')).toBeInTheDocument());
    view.rerender(<WorkItemStageRow entry={entry} agent={waiting} events={[]} answers={cards([picks], onAnswer)} live chatSlot={null} />);
    await waitFor(() => expect(within(chat).queryByRole('article')).toBeNull());
    view.rerender(<WorkItemStageRow entry={entry} agent={waiting} events={[]} answers={cards([picks], onAnswer)} live chatSlot={chat} />);
    await userEvent.click(await within(chat).findByRole('button', { name: /^5/ }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('q3', { answers: [{ index: 0, values: ['5'], text: null }] });
    chat.remove();
  });

  /* A notification the host matched to an open ask opens the answers,
     once: a close keeps them closed until the next notification. */
  it("opens the answers on the question a notification names, once per notification", async () => {
    const entry = { ...entryOf(waiting), asks: [question] };
    const notification = { kind: 'work-item', workItemId: ID, askId: question.ask_id } as WorkItemNotification;
    const view = show({ entry, agent: waiting, notification });
    expect(await screen.findByRole('dialog', { name: 'What Build asks' })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => expect(answers()).toBeNull());
    view.rerender(<WorkItemStageRow entry={entry} agent={waiting} events={[]} answers={ANSWERS} live notification={notification} />);
    expect(answers()).toBeNull();
    view.rerender(<WorkItemStageRow entry={entry} agent={waiting} events={[]} answers={ANSWERS} live notification={{ ...notification }} />);
    expect(await screen.findByRole('dialog', { name: 'What Build asks' })).toBeVisible();
  });

  /* Start or End on a stage that still owes its stop's approval goes to that stop's card. */
  it("opens the answers on the ask a page control goes to, once per request", async () => {
    const entry = { ...entryOf(waiting), asks: [question] };
    const answerRequest = { askId: question.ask_id };
    const row = (request: { askId: string } | null) => <WorkItemStageRow entry={entry} agent={waiting} events={[]} answers={ANSWERS} live answerRequest={request} />;
    const view = render(row({ askId: 'another-ask' }));
    expect(answers()).toBeNull();
    view.rerender(row(answerRequest));
    expect(await screen.findByRole('dialog', { name: 'What Build asks' })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => expect(answers()).toBeNull());
    view.rerender(row(answerRequest));
    expect(answers()).toBeNull();
    view.rerender(row({ ...answerRequest }));
    expect(await screen.findByRole('dialog', { name: 'What Build asks' })).toBeVisible();
  });

  it("leaves the answers closed for a notification that names another ask, whose card stays under the row", async () => {
    const plan = ask('plan', { kind: 'plan_review', session_id: 'build', work_item_id: ID, opened_seq: 1, summary: 'Approve Build’s plan?' });
    const notification = { kind: 'work-item', workItemId: ID, askId: plan.ask_id } as WorkItemNotification;
    show({ entry: { ...entryOf(waiting), asks: [plan, picks] }, agent: waiting, answers: cards([plan, picks]), notification });
    expect(region()).toHaveTextContent('Build asks:Retry 3 or 5 times?');
    await waitFor(() => expect(region().querySelector('.factory-stage-row__cards')).not.toBeEmptyDOMElement());
    expect(answers()).toBeNull();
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
    const row = (entry: InboxEntry) => <WorkItemStageRow entry={entry} agent={working} events={[]} answers={ANSWERS} live notification={notification} />;
    const view = show({ entry: quiet, agent: working, notification });
    expect(screen.queryByRole('button', { name: 'Answer' })).toBeNull();
    view.rerender(row(asking));
    expect(await screen.findByRole('dialog', { name: 'What Build asks' })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => expect(answers()).toBeNull());
    view.rerender(row(asking));
    expect(answers()).toBeNull();
  });

  /* The popover is the ask's: a new ask opens closed. */
  it('closes the answers when the agent asks a new question in place of the one they were open on', async () => {
    const next = ask('q2', { kind: 'question', session_id: 'build', work_item_id: ID, summary: 'Keep the old fixture?' });
    const view = show({ entry: { ...entryOf(waiting), asks: [question] }, agent: waiting });
    await userEvent.click(screen.getByRole('button', { name: 'Answer' }));
    expect(await screen.findByRole('dialog', { name: 'What Build asks' })).toBeVisible();
    view.rerender(<WorkItemStageRow entry={{ ...entryOf(waiting), asks: [{ ...question, state: 'answered' }, next] }} agent={waiting}
      events={[]} answers={ANSWERS} live />);
    expect(region()).toHaveTextContent('Build asks:Keep the old fixture?');
    await vi.waitFor(() => expect(answers()).toBeNull());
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
    expect(await screen.findByRole('dialog', { name: 'What Build asks' })).toBeInTheDocument();
  });

  describe('the stage refusal and repeated ask', () => {
    const openTerminal = vi.fn();
    const answer = vi.fn(async () => {});
    const stage = (asks: FactoryAsk[]) => <WorkItemStageRow entry={{ ...entryOf(waiting), asks }} agent={waiting} live events={[]}
      answers={<FactoryAskCards layout="rows" asks={asks} onAnswer={answer} onOpenTerminal={openTerminal} />} />;

    it('shows the refused plan once below the steps, including while Answer is open', async () => {
      const plan = ask('plan', { kind: 'plan_review', session_id: 'build', work_item_id: ID, opened_seq: 1, summary: 'Test the retry.' });
      const refused = { ...plan, refused_at: '2026-12-08T13:11:00Z' };
      const words = 'An approval for this plan came from outside this window. Cowork refused it, and the plan still needs you.';
      const next = ask('another', { session_id: 'build', opened_seq: 2, work_item_id: ID, refused_at: refused.refused_at });
      /* The stage's own line, under its steps; another ask's row under the row has its own. */
      const stageLine = () => region().querySelector<HTMLElement>(':scope > .factory-ask-refused');
      const view = render(stage([plan]));
      expect(stageLine()).toBeNull();
      view.rerender(stage([refused, next]));
      const line = stageLine()!;
      expect(line).toHaveAttribute('role', 'note');
      expect(line).toHaveClass('factory-ask-refused');
      expect(line).toHaveTextContent(words);
      expect(line.querySelector('svg')).toBeInTheDocument();
      expect(screen.getByRole('list', { name: 'Build’s steps' }).compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      await userEvent.click(answerButton());
      expect(screen.getAllByText(words)).toHaveLength(1);
      expect(within(await screen.findByRole('dialog')).getByRole('article')).toHaveTextContent('Test the retry.');
      /* Another ask of Build's shows under the row, with its own refusal. */
      expect(within(region().querySelector<HTMLElement>('.factory-stage-row__cards')!)
        .getByText('An answer came from outside this window. Cowork refused it.')).toBeVisible();
      view.rerender(stage([{ ...refused, sent_at: refused.refused_at }]));
      expect(stageLine()).toBeNull();
      view.rerender(stage([{ ...refused, state: 'withdrawn' }]));
      expect(stageLine()).toBeNull();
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

    it("shows the repeated permission in a row, with Terminal in Details, and keeps another agent's ask under the row", async () => {
      const permission = ask('one', { session_id: 'build', work_item_id: ID, harness: 'claude_code', source: 'hook',
        opened_seq: 1, answerable_in: ['tab'], repeatedly_asking: true,
        grant: { type: 'command', command: 'pnpm test', arguments: [], paths: [], hosts: [], choices: [], patch: null, program: null, withheld: null } });
      const later = { ...permission, ask_id: 'two', opened_seq: 2, queue_blocked: true, queue_blocked_by: permission.ask_id };
      const ordinary = ask('elsewhere', { kind: 'question', session_id: 'review', work_item_id: ID, opened_seq: 3, summary: 'Review the report?' });
      render(stage([permission, later, ordinary]));
      expect(region().querySelector('.factory-stage-row__cards')).toHaveTextContent('Review the report?');
      await userEvent.click(answerButton());
      const popup = within(await screen.findByRole('dialog', { name: 'What Build asks' }));
      expect(popup.getByRole('heading', { name: 'Build is asking repeatedly' })).toBeVisible();
      expect(popup.queryByRole('article')).toBeNull();
      expect(popup.queryByText('Review the report?')).toBeNull();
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

    /* A proposed Linear write or draft PR that represents the asked
       agent's repeated group stays a full card under the row, its proposal
       in view: the stage takes only the group's other asks, so neither the
       Chat's end nor the popover shows the write as a row. */
    it("keeps a repeated agent's proposed write a full card under the row, out of the Chat's end and the popover", async () => {
      const chat = document.createElement('div');
      document.body.appendChild(chat);
      const repeated = { session_id: 'build', work_item_id: ID, repeatedly_asking: true } as const;
      const asked = ask('q1', { ...repeated, kind: 'question', summary: QUESTION, opened_seq: 2 });
      const write = ask('parts', { ...repeated, kind: 'reaches_people', source: 'sidecar', grant: null, answerable_in: ['inbox'],
        summary: 'Create the sub-issues', opened_seq: 1, linear_write: { kind: 'sub_issues', team: 'ENG', priority: 2, parent: 'ENG-12',
          parts: [{ label: 'a', title: 'Retry the fetch', description: 'At most three times.' }] } });
      render(<WorkItemStageRow entry={{ ...entryOf(waiting), asks: [asked, write] }} agent={waiting} live events={[]} chatSlot={chat}
        answers={<FactoryAskCards layout="rows" asks={[asked, write]} onAnswer={answer} onOpenTerminal={openTerminal} />} />);
      const under = within(region().querySelector<HTMLElement>('.factory-stage-row__cards')!);
      expect(under.getByText(/Retry the fetch/)).toBeVisible();
      expect(within(chat).queryByText('Create the sub-issues')).toBeNull();
      await userEvent.click(answerButton());
      const popup = within(await screen.findByRole('dialog', { name: 'What Build asks' }));
      await waitFor(() => expect(popup.getByText(QUESTION)).toBeInTheDocument());
      expect(popup.queryByText('Create the sub-issues')).toBeNull();
      expect(under.getByText(/Retry the fetch/)).toBeVisible();
      expect(answer).not.toHaveBeenCalled();
      chat.remove();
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
    const stage = (asks: FactoryAsk[]) => <WorkItemStageRow entry={{ ...entryOf(waiting), asks }} agent={waiting} live events={[]}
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
      expect(within(cards[0]).getByText('The agent stopped waiting before you answered.')).toHaveClass('factory-ask__kept-cut');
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
    expect(stopControl()).toBeNull();
    expect(stepsOf('Build')[1]).toHaveTextContent('CodeStopped');
    expect(stepsOf('Build')[1].querySelector('.factory-dot')).toHaveAttribute('data-state', 'stopped');
    expect(stepsOf('Build')[1]).toHaveAttribute('aria-current', 'step');
  });

  it("reads a Send back's waiting redo as Sent back, with no action: the redo's row holds Start", () => {
    const stopped = agent('build', ID, { group: 'stopped', state: 'stopped', action_code: 'resume', line_code: null });
    const redo = ask('r1', { kind: 'next_agent', session_id: 'build', work_item_id: ID,
      handoff: { kind: 'next', flow_agent: 'build', report_written: true, sent_back: 'waits' } });
    show({ entry: { ...entryOf(stopped), asks: [redo] }, agent: stopped });
    expect(region()).toHaveAttribute('data-mode', 'sent_back');
    expect(region()).toHaveTextContent('Build·Code·Sent back');
    expect(within(region()).queryByRole('button', { name: 'Resume Build' })).toBeNull();
    expect(stepsOf('Build')[1]).toHaveTextContent('CodeSent back');
  });

  it("reads Review's row as Stopped, with no action, while the redo of Build's work it sent back waits on Start", () => {
    const review = agent('review', ID, { flow_agent: 'review', group: 'stopped', state: 'stopped', action_code: 'resume', line_code: null });
    const redo = ask('r1', { kind: 'next_agent', session_id: 'review', work_item_id: ID,
      proposal: { harness: 'claude_code', effort: 'high', flow_agent: 'build', launch_mode: 'own_login', model: null, ultracode: false,
        start_line: 'Build it again.', proposed_by_session_id: null, proposed_by_name: null },
      handoff: { kind: 'next', flow_agent: 'review', report_written: true, sent_back: 'waits' } });
    const [entry] = buildEntries(snapshot({ open_asks: [redo], sessions: [agent('build', ID, { group: 'ended', state: 'done' }), review],
      work_items: [workItem(12, { flow_step: 'review', agent_step: null, session_ids: ['build', 'review'] })] }));
    show({ entry, agent: entry.agents.find(row => row.session_id === 'review') });
    expect(region()).toHaveAttribute('data-mode', 'sent_back');
    expect(region()).toHaveTextContent(/^Review·(?:.+·)?Stopped/);
    expect(within(region()).queryByRole('button', { name: 'Resume Review' })).toBeNull();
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
    expect(stepsOf('Build').map(step => step.textContent)).toEqual(['2 steps', 'Sign-off']);
    expect(screen.getByRole('button', { name: /^Sign-off needs you/ })).toBeInTheDocument();
    const answers = within(region()).getByTestId('answers');
    const list = screen.getByRole('list', { name: 'Build’s steps' });
    expect(list.compareDocumentPosition(answers) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(answers.closest('.factory-stage-row__line')).toBeNull();
    expect(stopControl()).toBeNull();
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

  describe('the done steps', () => {
    const debug = agent('debug', ID, { flow_agent: 'debug', name: 'Debug', group: 'idle', state: 'idle', line_code: null });
    const signOff = ask('s1', { kind: 'sign_off', session_id: 'debug', work_item_id: ID });
    const entry = () => ({
      ...entryOf(debug, { work_kind: 'debug', flow_step: 'debug', agent_step: 'sign_off' }), asks: [signOff],
    });

    /* A step report: the work item's step moves on from `old`. */
    const moved = (seq: number, old: string, next: string, at: string): WorkItemEvent => ({
      seq, kind: 'work_item.changed', at, session_id: null, work_item_id: ID, harness: null, source: 'test', data: { agent_step: { old, new: next } } });
    const launched: WorkItemEvent = { seq: 1, kind: 'session.launching', at: minutesAgo(60), session_id: 'debug', work_item_id: ID, harness: null, source: 'test', data: {} };
    const times = [minutesAgo(50), minutesAgo(40), minutesAgo(30), minutesAgo(20)];
    const events = [launched, moved(2, 'reproduce', 'find_cause', times[0]), moved(3, 'find_cause', 'plan_fix', times[1]),
      moved(4, 'plan_fix', 'fix', times[2]), moved(5, 'fix', 'sign_off', times[3])];

    it('folds two or more done steps into one chip with the last one\'s time, whatever the width, and lists each with its time', async () => {
      /* The fixtures' clock, so the steps finished today. */
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(NOW);
      show({ entry: entry(), agent: debug, events });
      const chips = stepsOf('Debug');
      expect(chips).toHaveLength(2);
      expect(chips[0].textContent).toMatch(/^4 stepsDone \S/);
      expect(chips[0].querySelector('.factory-stage-row__done-at')).toHaveAttribute('title');
      await userEvent.click(screen.getByRole('button', { name: '4 steps done' }));
      const list = (await screen.findByText('Reproduce')).closest('ul')!;
      /* Today's times read as the clock alone, as the board's "10:18 AM". */
      expect(within(list).getAllByRole('listitem').map(item => item.querySelector('.factory-stage-row__done-at')?.textContent))
        .toEqual(times.map(at => expect.stringMatching(new RegExp('^' + new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) + '$'))));
    });

    it("shows one done step as its own chip, with Done and the time its agent moved on", () => {
      const asking = { ...entryOf(waiting), asks: [question] };
      show({ entry: asking, agent: waiting, events: [{ ...launched, session_id: 'build' }, moved(2, 'plan', 'code', times[0])] });
      const [plan] = stepsOf('Build');
      expect(plan.textContent).toMatch(/^Build planDone \S/);
    });
  });

  /* WI-A2-Stopped: a stopped stage's Resume is the primary with its ⌘↵ hint. */
  it('draws Resume as the primary with ⌘↵, and ⌘↵ in the row presses it', async () => {
    const exited = agent('build', ID, { group: 'idle', state: 'idle', line_code: null });
    const tab = { sessionId: 'build', running: false, exitCode: 137, resumable: true } as HostedAgentInfo;
    vi.spyOn(factoryLaunch, 'agents').mockResolvedValue([tab]);
    const resumeAgent = vi.spyOn(factoryLaunch, 'resumeAgent').mockResolvedValue({ ok: true } as ResumeResult);
    show({ entry: entryOf(exited), agent: exited });
    const resume = await screen.findByRole('button', { name: 'Resume' });
    expect(resume).toHaveClass('primary');
    expect(resume).toHaveTextContent('Resume⌘↵');
    expect(resume).toHaveAttribute('aria-keyshortcuts', 'Meta+Enter');
    fireEvent.keyDown(stepsOf('Build')[0], { key: 'Enter', metaKey: true });
    await vi.waitFor(() => expect(resumeAgent).toHaveBeenCalledExactlyOnceWith('build'));
  });

  /* WI-Linear-a5-Rerun: a stage whose agent ended without a hand-off reads
     Stopped, says why, and ends its line with the ended card's Run again. */
  describe('a stage that ended without a hand-off', () => {
    const review = agent('review', ID, { flow_agent: 'review', name: 'Review', group: 'ended', state: 'done', line_code: null });
    const ended = ask('e1', { kind: 'next_agent', session_id: 'review', work_item_id: ID, opened_seq: 9, agent_name: 'Review', summary: '',
      handoff: { kind: 'ended', flow_agent: 'review', report_written: false } });

    it('reads Stopped with why, marks its step stopped, and offers Run again ⌘↵ once, at the line\'s end', async () => {
      const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => {});
      show({ entry: { ...entryOf(review, { flow_step: 'review', agent_step: 'fix_plan' }), asks: [ended] }, agent: review,
        answers: cards([ended], onAnswer) });
      expect(region()).toHaveTextContent('Review·Fix plan·StoppedReview ended without a hand-off.');
      expect(stepsOf('Review')[0]).toHaveTextContent('Fix planStopped');
      const end = region().querySelector<HTMLElement>('.factory-stage-row__line .factory-stage-row__end')!;
      const rerun = await within(end).findByRole('button', { name: 'Run again' });
      expect(rerun).toHaveClass('primary');
      expect(rerun).toHaveTextContent('Run again⌘↵');
      expect(screen.getAllByRole('button', { name: /^Run again/ })).toHaveLength(1);
      fireEvent.keyDown(stepsOf('Review')[0], { key: 'Enter', metaKey: true });
      await vi.waitFor(() => expect(onAnswer).toHaveBeenCalledTimes(1));
      expect(onAnswer).toHaveBeenCalledWith('e1', expect.objectContaining({ decision: 'rerun', opened_seq: 9 }));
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

    it('ends the line with Send back to Build, the picks and Start review, with no Details, and draws no row for it', async () => {
      line([signOff(true)]);
      await waitFor(() => expect(end()).not.toBeEmptyDOMElement());
      expect(within(end()).getAllByRole('button').map(button => button.textContent))
        .toEqual(['Send back to Build', 'Claude · Opus 5.5 · High', 'Start review⌘↵']);
      expect(within(end()).getByRole('button', { name: 'Start review' })).toHaveClass('primary');
      expect(within(end()).getByRole('group', { name: 'Sign-off Build is done: the fix and its test.' })).toHaveAttribute('data-factory-ask', 's1');
      expect(stepsOf('Build').map(step => step.textContent)).toEqual(['2 steps', 'Sign-off']);
      expect(screen.queryByRole('button', { name: /^Details/ })).toBeNull();
      expect(screen.queryByRole('region', { name: /needs? you/ })).toBeNull();
      expect(region().querySelector('.factory-ask-row, .factory-stage-row__handoff')).toBeNull();
    });

    /* What the start its button leads to waits on has no room beside the
       steps, so the row gives it a place under the whole line. */
    it('gives a place under the line, beside no step, for what the next agent’s start waits on, and none without a then', async () => {
      const { unmount } = line([signOff(true)]);
      await waitFor(() => expect(end()).not.toBeEmptyDOMElement());
      const under = region().querySelector<HTMLElement>('.factory-stage-row__under')!;
      expect(under.previousElementSibling).toHaveClass('factory-stage-row__line');
      expect(under.closest('.factory-stage-row__line')).toBeNull();
      unmount();
      line([signOff(false)]);
      expect(region().querySelector('.factory-stage-row__under')).toBeNull();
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
      view.rerender(<WorkItemStageRow events={[]} live {...props} cardsSlot={slot} />);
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

    it("opens Send back to Build's note under it from the line, and sends Build back with the note", async () => {
      const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => {});
      line([signOff(true)], onAnswer);
      await waitFor(() => expect(end()).not.toBeEmptyDOMElement());
      await userEvent.click(within(end()).getByRole('button', { name: 'Send back to Build' }));
      const popover = await screen.findByRole('dialog', { name: 'Note for Build’s new run' });
      const note = within(popover).getByRole('textbox', { name: 'Note for Build’s new run' });
      await waitFor(() => expect(note).toHaveFocus());
      expect(note).toHaveAttribute('placeholder', 'What should Build change?');
      const send = within(popover).getByRole('button', { name: 'Run Build again' });
      expect(send).toBeDisabled();
      expect(within(end()).getByRole('button', { name: 'Start review' })).toHaveClass('primary');
      await userEvent.type(note, 'Cover the empty export.');
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Note for Build’s new run' })).toBeNull());
      await userEvent.click(within(end()).getByRole('button', { name: 'Send back to Build' }));
      const kept = await screen.findByRole('textbox', { name: 'Note for Build’s new run' });
      expect(kept).toHaveValue('Cover the empty export.');
      await userEvent.click(within(screen.getByRole('dialog', { name: 'Note for Build’s new run' })).getByRole('button', { name: 'Run Build again' }));
      expect(onAnswer).toHaveBeenCalledExactlyOnceWith('s1', { decision: 'send_back', opened_seq: 7, note: 'Cover the empty export.' });
    });
  });
});
