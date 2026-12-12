import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLAN_NOTE_MAX_CHARS, type FlowAgent } from '../../../../shared/factory-contract';
import { FactoryAskCards, type FactoryAskCardsProps } from './FactoryAskCards';
import { planFirstLine } from './PlanAsk';
import type { FactoryAsk } from './types';

/* A Claude Code agent's own plan and question, as its ExitPlanMode and
   AskUserQuestion hooks open them in cowork-server. happy-dom isn't a Mac,
   so the answer chord here is Ctrl+Enter. */
const plan: FactoryAsk = {
  ask_id: 'plan-1', kind: 'plan_review', source: 'hook', harness: 'claude_code', project_id: 'demo', session_id: 'build-2',
  agent_name: 'build-2', work_item_id: '12', summary: 'ExitPlanMode', opened_at: '2026-12-01T09:30:00Z', state: 'open', grant: null,
  questions: [], secret: false, answerable_in: ['inbox', 'tab'], expires_at: null, decision: null, sent_at: null, refused_at: null,
  repeatedly_asking: false, repeatedly_asking_until: null, queue_blocked: false, handoff: null,
  plan: '## Retry the sync job on network errors\n\n- Wait 1, 2 and 4 s between three tries.\n- Stop on a **4xx**.',
};
const question: FactoryAsk = {
  ...plan, ask_id: 'question-1', kind: 'question', summary: 'AskUserQuestion', plan: undefined,
  questions: [{ text: 'Back off exponentially, or retry every 30 seconds?', multi_select: false, is_other: true,
    options: [{ label: 'Exponential', description: 'Wait 1, 2 and 4 s.' }, { label: 'Every 30 s', description: null }] }],
};
const row = (flow_agent: FlowAgent, effort: string | null = 'xhigh') => ({ name: flow_agent + '-2', flow_agent, pick: { effort } });
const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => {});
const onOpenAgent = vi.fn();

function cards(asks: FactoryAsk[], props: Partial<FactoryAskCardsProps> = {}) {
  return <FactoryAskCards asks={asks} agentRow={() => row('build')} workItemTitle={() => 'Add retry to the sync job'}
    onAnswer={onAnswer} onOpenTerminal={vi.fn()} onOpenAgent={onOpenAgent} {...props} />;
}

/* The full card, as the agent's own page shows it. */
const agentPage = (ask: FactoryAsk = plan, props: Partial<FactoryAskCardsProps> = {}) =>
  render(cards([ask], { inAgentView: true, ...props }));

afterEach(() => { vi.clearAllMocks(); });

describe("a Claude Code agent's own plan", () => {
  it('names its buttons and heading by the agent that asks, with Review asking for a fix plan', () => {
    const view = agentPage();
    expect(screen.getByRole('heading', { name: 'Approve Build’s plan?' })).toBeVisible();
    expect(screen.getByText('Effort for the build: Xhigh')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Approve plan' })).toHaveAttribute('aria-keyshortcuts', 'Control+Enter');
    expect(screen.getByRole('button', { name: 'Keep planning' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Open the agent' })).toBeNull();
    view.rerender(cards([plan], { inAgentView: true, agentRow: () => row('review', null) }));
    expect(screen.getByRole('heading', { name: 'Approve Review’s fix plan?' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Approve fix plan' })).toBeVisible();
    expect(screen.queryByText(/Effort for the build/)).toBeNull();
    view.rerender(cards([plan], { agentRow: () => row('review') }));
    expect(screen.getByRole('article', { name: 'Review’s fix plan is ready · Add retry to the sync job' })).toBeVisible();
    expect(screen.getByText('Review’s fix plan is ready')).toBeVisible();
    view.rerender(cards([plan], { agentRow: () => undefined }));
    expect(screen.getByText('A plan is ready')).toBeVisible();
  });

  it('names its agent by its kind where the view passes only its row, and says no build effort where no build follows', () => {
    render(cards([{ ...plan, work_item_id: null, agent_name: 'coordinator-7' }], { agentRow: () => row('coordinator', 'high') }));
    expect(screen.getByText('Coordinator')).toBeVisible();
    expect(screen.queryByText(/coordinator-7/)).toBeNull();
    expect(screen.queryByText(/Effort for the build/)).toBeNull();
  });

  it('renders the plan’s markdown in a region that scrolls, and the line shows its first line without marks', () => {
    agentPage();
    const region = screen.getByRole('region', { name: 'Plan' });
    expect(within(region).getByRole('heading', { name: 'Retry the sync job on network errors' })).toBeVisible();
    expect(within(region).getByText('4xx').tagName).toBe('STRONG');
    expect(planFirstLine(plan.plan!)).toBe('Retry the sync job on network errors');
    expect(planFirstLine('\n\n> - **Use** `retry()`\nmore')).toBe('Use retry()');
  });

  it('fades each edge of the plan with more of the plan past it', async () => {
    agentPage();
    const region = screen.getByRole('region', { name: 'Plan' });
    expect(region).not.toHaveClass('is-cut-end');
    Object.defineProperty(region, 'clientHeight', { configurable: true, value: 133 });
    Object.defineProperty(region, 'scrollHeight', { configurable: true, value: 281 });
    const scrollTo = (top: number) => {
      region.scrollTop = top;
      fireEvent.scroll(region);
    };

    scrollTo(0);
    expect(region).toHaveClass('is-cut-end');
    expect(region).not.toHaveClass('is-cut-start');
    scrollTo(100);
    expect(region).toHaveClass('is-cut-start', 'is-cut-end');
    scrollTo(148);
    expect(region).not.toHaveClass('is-cut-end');
    expect(region).toHaveClass('is-cut-start');
  });

  it('shows a work item’s plan as one line whose Open the plan opens the agent and whose Approve plan answers', async () => {
    render(cards([plan]));
    const line = screen.getByRole('article');
    expect(within(line).getByText(/Retry the sync job on network errors ·/)).toBeVisible();
    expect(within(line).queryByRole('textbox')).toBeNull();
    await userEvent.click(within(line).getByRole('button', { name: 'Open the plan' }));
    expect(onOpenAgent).toHaveBeenCalledExactlyOnceWith('build-2', 'demo');
    expect(onAnswer).not.toHaveBeenCalled();
    await userEvent.click(within(line).getByRole('button', { name: 'Approve plan' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('plan-1', { decision: 'plan_accepted' });
  });

  it('sends Keep planning and Approve plan with the trimmed input, and no note when the input has no words', async () => {
    agentPage();
    const input = screen.getByRole('textbox', { name: 'Add your input (optional)' });
    await userEvent.type(input, '   ');
    await userEvent.click(screen.getByRole('button', { name: 'Keep planning' }));
    expect(onAnswer).toHaveBeenLastCalledWith('plan-1', { decision: 'send_back' });
    await userEvent.type(input, ' Split the parser change out. ');
    await userEvent.click(screen.getByRole('button', { name: 'Keep planning' }));
    expect(onAnswer).toHaveBeenLastCalledWith('plan-1', { decision: 'send_back', note: 'Split the parser change out.' });
    await userEvent.click(screen.getByRole('button', { name: 'Approve plan' }));
    expect(onAnswer).toHaveBeenLastCalledWith('plan-1', { decision: 'plan_accepted', note: 'Split the parser change out.' });
  });

  it('holds both answers while the input runs past the sidecar’s bound, counting code points', () => {
    agentPage();
    const input = screen.getByRole('textbox', { name: 'Add your input (optional)' });
    fireEvent.change(input, { target: { value: '\u{1F33F}'.repeat(PLAN_NOTE_MAX_CHARS) } });
    expect(screen.getByRole('button', { name: 'Approve plan' })).toBeEnabled();
    expect(input).toHaveAttribute('aria-invalid', 'false');
    fireEvent.change(input, { target: { value: '\u{1F33F}'.repeat(PLAN_NOTE_MAX_CHARS + 1) } });
    expect(screen.getByRole('alert')).toHaveTextContent('Use 4,000 characters or fewer.');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: 'Approve plan' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Keep planning' })).toBeDisabled();
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('decides nothing on a bare Enter, approves on Ctrl+Enter from the input, and ignores the other platform’s chord', async () => {
    agentPage();
    const input = screen.getByRole('textbox', { name: 'Add your input (optional)' });
    await userEvent.type(input, 'Run the migration first.{Enter}');
    const card = screen.getByRole('article');
    fireEvent.keyDown(card, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    expect(onAnswer).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true }); });
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('plan-1', { decision: 'plan_accepted', note: 'Run the migration first.' });
  });

  it('moves between its buttons with Tab, where Enter and Space answer', async () => {
    agentPage();
    screen.getByRole('textbox', { name: 'Add your input (optional)' }).focus();
    await userEvent.tab();
    const first = document.activeElement;
    await userEvent.tab();
    const second = document.activeElement;
    expect([first, second]).toEqual(expect.arrayContaining([
      screen.getByRole('button', { name: 'Keep planning' }), screen.getByRole('button', { name: 'Approve plan' })]));
    screen.getByRole('button', { name: 'Approve plan' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(onAnswer).toHaveBeenLastCalledWith('plan-1', { decision: 'plan_accepted' });
    screen.getByRole('button', { name: 'Keep planning' }).focus();
    await userEvent.keyboard(' ');
    expect(onAnswer).toHaveBeenLastCalledWith('plan-1', { decision: 'send_back' });
    expect(screen.getByText('Tab moves between the buttons · Esc closes it without answering')).toBeVisible();
  });

  it('closes into its line on Escape without answering, and Open the plan brings the card back', async () => {
    agentPage();
    await userEvent.type(screen.getByRole('textbox', { name: 'Add your input (optional)' }), 'Keep this{Escape}');
    expect(onAnswer).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('article', { name: 'Build’s plan is ready · Add retry to the sync job' }));
    await userEvent.click(screen.getByRole('button', { name: 'Open the plan' }));
    expect(onOpenAgent).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'Add your input (optional)' })).toHaveValue('Keep this');
    expect(document.activeElement).toBe(screen.getByRole('article'));
  });

  it('points to the Terminal alone once the sidecar restarted, with no live button', () => {
    render(cards([{ ...plan, answerable_in: ['tab'] }]));
    expect(screen.getByRole('button', { name: 'Open Terminal' })).toBeVisible();
    for (const name of ['Approve plan', 'Keep planning', 'Open the plan']) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('shows the input it couldn’t type after Approve plan, and why, in every copy of the card', () => {
    const untyped: FactoryAsk = { ...plan, state: 'answered', decision: 'plan_accepted',
      untypedNote: { note: 'Run the migration first.', outcome: { kind: 'refused', refusal: 'no_agent' } } };
    render(<>{cards([untyped], { inAgentView: true })}{cards([untyped])}</>);
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(2);
    for (const alert of alerts) {
      expect(alert).toHaveTextContent('Build has your go on the plan, but Cowork didn’t type your input into its Terminal. '
        + 'Build isn’t running in a Cowork tab, so Cowork can’t type there.');
    }
    expect(screen.getAllByDisplayValue('Run the migration first.')).toHaveLength(2);
  });

  it('keeps its two copies in step: a send in flight holds both, and both line and card show it sent', () => {
    const sending = { ...plan, submitting: true };
    const view = render(<>{cards([sending], { inAgentView: true })}{cards([sending])}</>);
    expect(screen.getAllByRole('button', { name: 'Approve plan' }).map(button => (button as HTMLButtonElement).disabled))
      .toEqual([true, true]);
    view.rerender(<>{cards([{ ...plan, sent_at: plan.opened_at }], { inAgentView: true })}{cards([{ ...plan, sent_at: plan.opened_at }])}</>);
    for (const button of screen.getAllByRole('button', { name: 'Approve plan' })) expect(button).toBeDisabled();
  });
});

describe("a Claude Code agent's own question", () => {
  it('answers a single choice with one click, and never shows its prompt twice', async () => {
    render(cards([question]));
    expect(screen.getAllByText('Back off exponentially, or retry every 30 seconds?')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Exponential' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('question-1', { answers: [{ index: 0, values: ['Exponential'], text: null }] });
  });

  it('waits for Send answer on several picks, keeps Enter inside a typed answer, and sends on Ctrl+Enter', async () => {
    const two: FactoryAsk = { ...question, questions: [question.questions[0],
      { text: 'Which branches?', multi_select: true, is_other: true,
        options: [{ label: 'main', description: null }, { label: 'release', description: null }] }] };
    render(cards([two]));
    expect(screen.getByRole('heading', { name: '2 questions' })).toBeVisible();
    const [typed] = screen.getAllByRole('textbox');
    await userEvent.type(typed, 'x{Enter}');
    expect(onAnswer).not.toHaveBeenCalled();
    await userEvent.clear(typed);
    await userEvent.click(screen.getByRole('radio', { name: /Exponential/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'main' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'release' }));
    expect(onAnswer).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Send answer' })).toHaveAttribute('aria-keyshortcuts', 'Control+Enter');
    await act(async () => { fireEvent.keyDown(screen.getByRole('checkbox', { name: 'main' }), { key: 'Enter', ctrlKey: true }); });
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('question-1', { answers: [
      { index: 0, values: ['Exponential'], text: null }, { index: 1, values: ['main', 'release'], text: null }] });
  });

  it('points to the Terminal alone where the Inbox can’t answer it', () => {
    render(cards([{ ...question, answerable_in: ['tab'] }]));
    expect(screen.getByRole('button', { name: 'Open Terminal' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Exponential' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send answer' })).toBeNull();
  });
});
