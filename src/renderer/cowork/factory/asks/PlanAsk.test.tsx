import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { PLAN_NOTE_MAX_CHARS, PLAN_RESTART_UNAVAILABLE, type FlowAgent } from '../../../../shared/factory-contract';
import { askRow, closeDetails, openDetails } from './askRowsTesting';
import { FactoryAskCards, type FactoryAskCardsProps } from './FactoryAskCards';
import { planFirstLine } from './PlanAsk';
import type { FactoryAsk, PlanAnswer, PlanPicks, PlanRestart, UntypedNote } from './types';
import { AskAnswerRefused } from './useFactoryAsks';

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
/* The asking agent's row, at the step it is at on its work item. */
const row = (flow_agent: FlowAgent, effort: string | null = 'xhigh', step: string | null = null) =>
  ({ name: flow_agent + '-2', flow_agent, pick: { effort }, step });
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

it("shows a refused approval under a plan's one line, and in the card once it opens", () => {
  const text = /^An approval for this plan came from outside this window/;
  agentPage({ ...plan, refused_at: plan.opened_at });
  expect(screen.getByText(text)).toBeVisible();
  fireEvent.keyDown(screen.getByRole('article'), { key: 'Escape' });
  const line = screen.getByRole('note');
  expect(line).toHaveTextContent(text);
  expect(line).toHaveClass('factory-ask-refused');
  expect(screen.getByRole('article')).not.toContainElement(line);
  fireEvent.click(screen.getByRole('button', { name: 'Open the plan' }));
  expect(screen.getAllByText(text)).toHaveLength(1);
  expect(screen.getByRole('article')).toContainElement(screen.getByText(text));
});

describe('the estimate on a plan ask', () => {
  const initial = '2 to 4 h of build after the go';
  const revised = '3 to 6 h of build after the go';

  it('refreshes the full and folded Claude plan and removes its line when the estimate is absent', () => {
    const view = agentPage({ ...plan, estimate_text: initial });
    expect(screen.getByText('Estimate: ' + initial)).toBeVisible();
    view.rerender(cards([{ ...plan, estimate_text: revised }], { inAgentView: true }));
    expect(screen.queryByText('Estimate: ' + initial)).toBeNull();
    fireEvent.keyDown(screen.getByRole('article'), { key: 'Escape' });
    expect(screen.getByText('Estimate: ' + revised)).toBeVisible();
    view.rerender(cards([plan], { inAgentView: true }));
    expect(screen.queryByText(/^Estimate:/)).toBeNull();
  });

  it.each(['claude_code', 'codex_tab', 'codex_engine'] as const)('shows the estimate on the %s row and in Details', async harness => {
    const card: FactoryAsk = harness === 'claude_code' ? plan : { ...plan, source: 'sidecar', harness,
      summary: 'Retry the sync job', handoff: { kind: 'plan', flow_agent: 'build', report_written: true } };
    render(cards([{ ...card, estimate_text: revised }], { layout: 'rows' }));
    const estimate = 'Estimate: ' + revised;
    const description = within(askRow(/^Plan /)).getByText(estimate);
    expect(description).toBeVisible();
    /* Hover shows it whole in the app's own hint beside it, and no native title, which macOS may draw at the window's corner. */
    expect(description).not.toHaveAttribute('title');
    await userEvent.hover(description);
    await waitFor(() => expect(screen.getAllByText(estimate).filter(hint => hint.closest('[data-side]'))).toHaveLength(1));
    await userEvent.unhover(description);
    expect((await openDetails()).getByText(estimate)).toBeVisible();
  });

  it('keeps the plan estimate when only the tab can answer, and hides it on secret and unrelated asks', () => {
    const view = agentPage({ ...plan, answerable_in: ['tab'], estimate_text: revised });
    expect(screen.getByText('Estimate: ' + revised)).toBeVisible();
    view.rerender(cards([{ ...plan, secret: true, estimate_text: revised }]));
    expect(screen.queryByText(/^Estimate:/)).toBeNull();
    view.rerender(cards([{ ...question, estimate_text: revised }]));
    expect(screen.queryByText(/^Estimate:/)).toBeNull();
  });
});

describe("a Claude Code agent's own plan", () => {
  it('names its buttons and heading by the agent that asks, with Review asking for a fix plan at its Fix plan step', () => {
    const view = agentPage();
    expect(screen.getByRole('heading', { name: 'Approve Build’s plan?' })).toBeVisible();
    expect(screen.getByText('Effort for the build: Xhigh')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Approve build plan' })).toHaveAttribute('aria-keyshortcuts', 'Control+Enter');
    expect(screen.getByRole('button', { name: 'Keep planning' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Open the agent' })).toBeNull();
    view.rerender(cards([plan], { inAgentView: true, agentRow: () => row('review', null, 'fix_plan') }));
    expect(screen.getByRole('heading', { name: 'Approve Review’s fix plan?' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Approve fix plan' })).toBeVisible();
    expect(screen.queryByText(/Effort for the build/)).toBeNull();
    fireEvent.keyDown(screen.getByRole('article'), { key: 'Escape' });
    expect(screen.getByRole('article', { name: 'Review’s fix plan is ready · Add retry to the sync job' })).toBeVisible();
    expect(screen.getByText('Review’s fix plan is ready')).toBeVisible();
    view.rerender(cards([plan], { inAgentView: true, agentRow: () => undefined }));
    expect(screen.getByText('A plan is ready')).toBeVisible();
  });

  it('reads as a plan, not a fix plan, when Review plans at another step or its step is unknown', () => {
    const view = agentPage(plan, { agentRow: () => row('review', null, 'verify') });
    expect(screen.getByRole('heading', { name: 'Approve Review’s plan?' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Approve plan' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Approve fix plan' })).toBeNull();
    view.rerender(cards([plan], { inAgentView: true, agentRow: () => row('review') }));
    fireEvent.keyDown(screen.getByRole('article'), { key: 'Escape' });
    expect(screen.getByText('Review’s plan is ready')).toBeVisible();
  });

  it('names its agent by its kind where the view passes only its row, and says no build effort where no build follows', () => {
    render(cards([{ ...plan, work_item_id: null, agent_name: 'coordinator-7' }], { agentRow: () => row('coordinator', 'high') }));
    expect(screen.getByText('Coordinator')).toBeVisible();
    expect(screen.queryByText(/coordinator-7/)).toBeNull();
    expect(screen.queryByText(/Effort for the build/)).toBeNull();
  });

  it('renders the plan’s markdown in a region that scrolls, and the line shows its first line without marks', () => {
    agentPage();
    const region = screen.getByRole('region', { name: 'Plan approval' });
    expect(within(region).getByRole('heading', { name: 'Retry the sync job on network errors' })).toBeVisible();
    expect(within(region).getByText('4xx').tagName).toBe('STRONG');
    expect(planFirstLine(plan.plan!)).toBe('Retry the sync job on network errors');
    expect(planFirstLine('\n\n> - **Use** `retry()`\nmore')).toBe('Use retry()');
  });

  it('keeps question keys and diagram source visible on an approval', () => {
    agentPage({ ...plan, plan: '## Needs your word\n\n- [q1] Keep the table?\n\n```mermaid\nflowchart LR\n%% Keep the backup\nA --> B\n```' });
    const region = screen.getByRole('region', { name: 'Plan approval' });
    expect(region).toHaveTextContent('[q1] Keep the table?');
    expect(region.querySelector('code')).toHaveTextContent('%% Keep the backup');
    expect(region.querySelector('[data-line="5"]')).toBeInTheDocument();
  });

  /* The user approves the plan as written, so the card shows what the row's
     Details shows: a comment and a placeholder in angle brackets as their
     text, each on its own source line. */
  it("shows the plan's comments and placeholders as written, as the row's Details does", async () => {
    const written = { ...plan, plan: '## Retry\n\n<!-- Delete the old table first. -->\n\nRename <old> to <new>.\n\nPay $a$ now.' };
    agentPage(written);
    const region = screen.getByRole('region', { name: 'Plan approval' });
    expect(region).toHaveTextContent('<!-- Delete the old table first. -->');
    expect(region).toHaveTextContent('Rename <old> to <new>.');
    expect(region).toHaveTextContent('Pay $a$ now.');
    expect(region.querySelector('.katex')).toBeNull();
    expect([...region.querySelectorAll('[data-line]')].map(block => [block.getAttribute('data-line'), block.textContent]))
      .toEqual([['1', 'Retry'], ['3', '<!-- Delete the old table first. -->'], ['5', 'Rename <old> to <new>.'], ['7', 'Pay $a$ now.']]);
    cleanup();
    render(cards([written], { layout: 'rows', inAgentView: true }));
    const details = await openDetails('Plan approval Build’s plan is ready');
    expect(details.getByText('<!-- Delete the old table first. -->')).toBeVisible();
    expect(details.getByText('Rename <old> to <new>.')).toBeVisible();
  });

  it('takes the first line with words outside code blocks and past rules, without task boxes or link syntax', () => {
    expect(planFirstLine('```ts\nconst retries = 3;\n```\nRetry three times')).toBe('Retry three times');
    expect(planFirstLine('~~~\nnotes\n~~~\n\n## Plan')).toBe('Plan');
    expect(planFirstLine('---\n***\n\n- [ ] add the test\n- [x] done')).toBe('add the test');
    expect(planFirstLine('1. See [the sync job](https://example.com/sync) first')).toBe('See the sync job first');
    expect(planFirstLine('```\nonly code\n```')).toBe('');
  });

  it('fades each edge of the plan with more of the plan past it', async () => {
    agentPage();
    const region = screen.getByRole('region', { name: 'Plan approval' });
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

  it('is a tab stop while it scrolls, and takes none once the plan fits', () => {
    agentPage();
    const region = screen.getByRole('region', { name: 'Plan approval' });
    expect(region).not.toHaveAttribute('tabindex');
    Object.defineProperty(region, 'clientHeight', { configurable: true, value: 133 });
    Object.defineProperty(region, 'scrollHeight', { configurable: true, value: 281 });
    const scrollTo = (top: number) => {
      region.scrollTop = top;
      fireEvent.scroll(region);
    };

    scrollTo(0);
    expect(region).toHaveAttribute('tabindex', '0');
    scrollTo(148);
    expect(region).toHaveAttribute('tabindex', '0');
    Object.defineProperty(region, 'scrollHeight', { configurable: true, value: 133 });
    scrollTo(0);
    expect(region).not.toHaveAttribute('tabindex');
  });

  it('sends Keep planning and Approve build plan with the trimmed input, and no note when the input has no words', async () => {
    agentPage();
    const input = screen.getByRole('textbox', { name: 'Add your input (optional)' });
    await userEvent.type(input, '   ');
    await userEvent.click(screen.getByRole('button', { name: 'Keep planning' }));
    expect(onAnswer).toHaveBeenLastCalledWith('plan-1', { decision: 'send_back' });
    await userEvent.type(input, ' Split the parser change out. ');
    await userEvent.click(screen.getByRole('button', { name: 'Keep planning' }));
    expect(onAnswer).toHaveBeenLastCalledWith('plan-1', { decision: 'send_back', note: 'Split the parser change out.' });
    await userEvent.click(screen.getByRole('button', { name: 'Approve build plan' }));
    expect(onAnswer).toHaveBeenLastCalledWith('plan-1', { decision: 'plan_accepted', note: 'Split the parser change out.' });
  });

  it('holds both answers while the input runs past the sidecar’s bound, counting code points', () => {
    agentPage();
    const input = screen.getByRole('textbox', { name: 'Add your input (optional)' });
    fireEvent.change(input, { target: { value: '\u{1F33F}'.repeat(PLAN_NOTE_MAX_CHARS) } });
    expect(screen.getByRole('button', { name: 'Approve build plan' })).toBeEnabled();
    expect(input).toHaveAttribute('aria-invalid', 'false');
    fireEvent.change(input, { target: { value: '\u{1F33F}'.repeat(PLAN_NOTE_MAX_CHARS + 1) } });
    expect(screen.getByRole('alert')).toHaveTextContent('Use 4,000 characters or fewer.');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: 'Approve build plan' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Keep planning' })).toBeDisabled();
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('bounds the input as the answer sends it, trimmed', async () => {
    agentPage();
    const input = screen.getByRole('textbox', { name: 'Add your input (optional)' });
    const words = '\u{1F33F}'.repeat(PLAN_NOTE_MAX_CHARS);
    fireEvent.change(input, { target: { value: '  ' + words + '\n' } });
    expect(input).toHaveAttribute('aria-invalid', 'false');
    expect(screen.queryByRole('alert')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Approve build plan' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('plan-1', { decision: 'plan_accepted', note: words });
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
      screen.getByRole('button', { name: 'Keep planning' }), screen.getByRole('button', { name: 'Approve build plan' })]));
    screen.getByRole('button', { name: 'Approve build plan' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(onAnswer).toHaveBeenLastCalledWith('plan-1', { decision: 'plan_accepted' });
    screen.getByRole('button', { name: 'Keep planning' }).focus();
    await userEvent.keyboard(' ');
    expect(onAnswer).toHaveBeenLastCalledWith('plan-1', { decision: 'send_back' });
    expect(screen.getByText('Tab moves between the buttons · Esc closes it without answering')).toBeVisible();
  });

  it('folds into its line from the summary button too, which then holds the focus', async () => {
    agentPage();
    await userEvent.click(screen.getByRole('button', { name: 'Build · Add retry to the sync job' }));
    expect(onAnswer).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('article', { name: 'Build’s plan is ready · Add retry to the sync job' }));
    expect(screen.getByRole('button', { name: 'Open the plan' })).toBeVisible();
  });

  it('says on its line that an input waits, or why Approve build plan is off once the input runs past its bound', async () => {
    agentPage();
    const input = screen.getByRole('textbox', { name: 'Add your input (optional)' });
    await userEvent.type(input, 'Keep the old route{Escape}');
    const line = screen.getByRole('article', { name: 'Build’s plan is ready · Add retry to the sync job' });
    expect(within(line).getByText('With your input')).toBeVisible();
    await userEvent.click(within(line).getByRole('button', { name: 'Open the plan' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Add your input (optional)' }),
      { target: { value: 'x'.repeat(PLAN_NOTE_MAX_CHARS + 1) } });
    fireEvent.keyDown(screen.getByRole('article'), { key: 'Escape' });
    const over = screen.getByRole('article', { name: 'Build’s plan is ready · Add retry to the sync job' });
    expect(within(over).getByText('Use 4,000 characters or fewer.')).toBeVisible();
    expect(within(over).getByRole('button', { name: 'Approve build plan' })).toBeDisabled();
  });

  it('says why its answers are off while an earlier ask holds the plan, in the card and on its line, where Approve build plan reads it', () => {
    const EARLIER = 'Answer Build’s earlier ask first.';
    agentPage({ ...plan, queue_blocked: true });
    expect(screen.getByText(EARLIER)).toBeVisible();
    for (const name of ['Approve build plan', 'Keep planning']) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
      expect(screen.getByRole('button', { name })).toHaveAccessibleDescription(EARLIER);
    }
    fireEvent.keyDown(screen.getByRole('article'), { key: 'Escape' });
    const line = screen.getByRole('article', { name: 'Build’s plan is ready · Add retry to the sync job' });
    expect(within(line).getByText(EARLIER)).toBeVisible();
    expect(within(line).getByRole('button', { name: 'Approve build plan' })).toBeDisabled();
    expect(within(line).getByRole('button', { name: 'Approve build plan' })).toHaveAccessibleDescription(EARLIER);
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
    for (const name of ['Approve build plan', 'Keep planning', 'Open the plan']) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(within(screen.getByRole('region', { name: 'Plan approval' })).getByText('Wait 1, 2 and 4 s between three tries.')).toBeVisible();
  });

  it.each([
    ['its own plan', plan],
    ['a hand-off\u2019s plan', { ...plan, source: 'sidecar' as const, handoff: { kind: 'plan' as const, flow_agent: 'build' as const, report_written: true } }],
  ])('shows no text of a secret plan on the card of %s', (_label, ask) => {
    render(cards([{ ...ask, secret: true, summary: 'A secret plan' }]));
    expect(screen.getByRole('button', { name: 'Open Terminal' })).toBeVisible();
    expect(screen.queryByText(/between three tries/)).toBeNull();
  });

  it('shows no plan on the card once it is answered', () => {
    render(cards([{ ...plan, state: 'answered', decision: 'plan_accepted' }]));
    expect(screen.getByRole('article')).toBeVisible();
    expect(screen.queryByText(/between three tries/)).toBeNull();
  });

  it('shows a hand-off\u2019s plan on its card once only the Terminal answers it, without asking to approve it', () => {
    render(cards([{ ...plan, source: 'sidecar', answerable_in: ['tab'], handoff: { kind: 'plan', flow_agent: 'build', report_written: true } }]));
    expect(screen.getByText(/between three tries/)).toBeVisible();
    expect(screen.queryByText(/^Approve/)).toBeNull();
  });

  it.each([['one line', 'Retry the sync job.'], ['several lines', 'Retry the sync job.\n\nWait 1, 2 and 4 s between three tries.']])(
    'shows a terminal-only hand-off’s summary of %s once when it carries no plan', (_length, summary) => {
      render(cards([{ ...plan, source: 'sidecar', plan: undefined, summary, answerable_in: ['tab'],
        handoff: { kind: 'plan', flow_agent: 'build', report_written: true } }]));
      const words = screen.getByRole('article').textContent!;
      expect(words.split('Retry the sync job.')).toHaveLength(2);
      for (const part of summary.split('\n\n')) expect(words).toContain(part);
    });

  it('shows the input it couldn’t type after Approve build plan, and why, in every copy of the card', () => {
    const untyped: FactoryAsk = { ...plan, state: 'answered', decision: 'plan_accepted',
      untypedNote: { note: 'Run the migration first.', outcome: { kind: 'refused', refusal: 'no_agent' } } };
    render(<>{cards([untyped], { inAgentView: true })}{cards([untyped])}</>);
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(2);
    for (const alert of alerts) {
      expect(alert).toHaveTextContent('Build has your approval of the plan, but Cowork didn’t type your input into its Terminal. '
        + 'Build isn’t running in a Cowork tab. Type your input in its Terminal once it runs again.');
    }
    expect(screen.getAllByRole('textbox', { name: 'Your input' }).map(box => (box as HTMLTextAreaElement).value))
      .toEqual(['Run the migration first.', 'Run the migration first.']);
  });

  it.each<[string, UntypedNote['outcome'], string]>([
    ['a refusal', { kind: 'refused', refusal: 'command' },
      'Build has your approval of the plan, but Cowork didn’t type your input into its Terminal. '
      + 'Cowork doesn’t type a line that starts with / or !. Type your input in Build’s Terminal yourself.'],
    ['a failure', { kind: 'failed', failure: 'unavailable' },
      'Build has your approval of the plan, but Cowork didn’t type your input into its Terminal. '
      + 'Cowork couldn’t reach Build’s Terminal. Type your input there yourself.'],
    ['words the queue gave back when the agent ended', { kind: 'returned', cause: 'agent_ended' },
      'Build has your approval of the plan, but Cowork didn’t type your input into its Terminal. '
      + 'Build ended before Cowork typed your input. If you resume it, type your input in its Terminal yourself.'],
    ['words the queue gave back after a restart', { kind: 'returned', cause: 'restarted' },
      'Cowork restarted before it typed your input. Type it in Build’s Terminal yourself.'],
    ['words the user removed from the queue', { kind: 'returned', cause: 'removed_by_user' },
      'You removed your input from Build’s queue. To send it, type it in its Terminal yourself.'],
    ['an Approve build plan the Terminal answered first', { kind: 'answer_refused', refusal: 'moved_on' },
      'Build’s plan was answered in its Terminal first, so Cowork didn’t type your input. Type it there yourself.'],
    ['an Approve build plan that failed', { kind: 'answer_failed' },
      'Cowork couldn’t confirm that Build has your approval of the plan, so it didn’t type your input. '
      + 'Once Build has your approval, type your input in its Terminal yourself.'],
  ])('tells the user to type the input in the Terminal after %s', (_name, outcome, words) => {
    render(cards([{ ...plan, state: 'answered', decision: 'plan_accepted', untypedNote: { note: 'Run the migration first.', outcome } }],
      { inAgentView: true }));
    expect(screen.getByRole('alert')).toHaveTextContent(words);
    if (outcome.kind === 'answer_refused' || outcome.kind === 'answer_failed') {
      expect(screen.getByRole('alert')).not.toHaveTextContent('has your approval of the plan, but');
    }
  });

  it('keeps the alert in view once the folded plan’s ask closes', async () => {
    const view = render(cards([plan], { inAgentView: true, agentRow: () => row('coordinator') }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Add your input (optional)' }), '/compact, then build{Escape}');
    expect(screen.getByRole('button', { name: 'Open the plan' })).toBeVisible();
    view.rerender(cards([{ ...plan, state: 'answered', decision: 'plan_accepted',
      untypedNote: { note: '/compact, then build', outcome: { kind: 'refused', refusal: 'command' } } }],
    { inAgentView: true, agentRow: () => row('coordinator') }));
    expect(screen.getByRole('alert')).toHaveTextContent('Cowork doesn’t type a line that starts with / or !.');
    expect(screen.getByRole('textbox', { name: 'Your input' })).toHaveValue('/compact, then build');
  });

  it('keeps its two copies in step: a send in flight holds both, and both show it sent', () => {
    const sending = { ...plan, submitting: true };
    const view = render(<>{cards([sending], { inAgentView: true })}{cards([sending])}</>);
    expect(screen.getAllByRole('button', { name: 'Approve build plan' }).map(button => (button as HTMLButtonElement).disabled))
      .toEqual([true, true]);
    view.rerender(<>{cards([{ ...plan, sent_at: plan.opened_at }], { inAgentView: true })}{cards([{ ...plan, sent_at: plan.opened_at }])}</>);
    for (const button of screen.getAllByRole('button', { name: 'Approve build plan' })) expect(button).toBeDisabled();
  });
});

/* The rows the agent page and the work item page show open asks as. */
const rows = (asks: FactoryAsk[], props: Partial<FactoryAskCardsProps> = {}) => cards(asks, { layout: 'rows', ...props });
const rowButtons = (group: HTMLElement) => within(group).getAllByRole('button').map(button => button.textContent);

describe("a Claude Code agent's own plan as its row", () => {
  it('reads what is ready, with Approve build plan and Details, and never the tool’s name', async () => {
    render(rows([plan], { inAgentView: true }));
    const group = askRow('Plan approval Build’s plan is ready');
    expect(group).not.toHaveTextContent('ExitPlanMode');
    expect(group.querySelector('[data-kind="plan_review"]')).not.toBeNull();
    expect(rowButtons(group)).toEqual(['Approve build planCtrl↵', 'Details']);
    expect(within(group).getByRole('button', { name: /Approve build plan/ })).toHaveAttribute('aria-keyshortcuts', 'Control+Enter');
    expect(screen.queryByRole('button', { name: 'Keep planning' })).toBeNull();
    await userEvent.click(within(group).getByRole('button', { name: /Approve build plan/ }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('plan-1', { decision: 'plan_accepted' });
  });

  it('reads as Review’s fix plan at its Fix plan step, with Approve fix plan', () => {
    render(rows([plan], { agentRow: () => row('review', 'high', 'fix_plan') }));
    const group = askRow('Plan approval Review’s fix plan is ready');
    expect(rowButtons(group)).toEqual(['Approve fix planCtrl↵', 'Details']);
  });

  it('holds the plan, its effort, the input, Keep planning and Approve build plan in Details', async () => {
    render(rows([plan], { inAgentView: true }));
    const details = await openDetails('Plan approval Build’s plan is ready');
    expect(details.getByRole('heading', { name: 'Retry the sync job on network errors' })).toBeVisible();
    expect(details.getByText('Effort for the build: Xhigh')).toBeVisible();
    expect(details.getByRole('textbox', { name: 'Add your input (optional)' })).toBeVisible();
    const foot = screen.getByRole('dialog').querySelector<HTMLElement>('.factory-ask-details__actions')!;
    expect(within(foot).getAllByRole('button').map(button => button.textContent)).toEqual(['Keep planning', 'Approve build plan']);
    await userEvent.click(within(foot).getByRole('button', { name: 'Keep planning' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('plan-1', { decision: 'send_back' });
  });

  it('offers Open the agent in Details off the agent page', async () => {
    render(rows([plan]));
    await openDetails('Plan approval Build’s plan is ready');
    const foot = screen.getByRole('dialog').querySelector<HTMLElement>('.factory-ask-details__actions')!;
    expect(within(foot).getAllByRole('button').map(button => button.textContent)).toEqual(['Open the agent', 'Keep planning', 'Approve build plan']);
    await userEvent.click(within(foot).getByRole('button', { name: 'Open the agent' }));
    expect(onOpenAgent).toHaveBeenCalledExactlyOnceWith('build-2', 'demo');
  });

  it('keeps the input typed in Details once Details closes, says so on the row, and sends it with the row’s Approve build plan', async () => {
    render(rows([plan], { inAgentView: true }));
    const details = await openDetails('Plan approval Build’s plan is ready');
    await userEvent.type(details.getByRole('textbox', { name: 'Add your input (optional)' }), 'Run the migration first.');
    await closeDetails();
    const group = askRow('Plan approval Build’s plan is ready');
    expect(within(group).getByText('With your input')).toBeVisible();
    const again = await openDetails('Plan approval Build’s plan is ready');
    expect(again.getByRole('textbox', { name: 'Add your input (optional)' })).toHaveValue('Run the migration first.');
    await closeDetails();
    await userEvent.click(within(askRow('Plan approval Build’s plan is ready')).getByRole('button', { name: /Approve build plan/ }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('plan-1', { decision: 'plan_accepted', note: 'Run the migration first.' });
  });

  it('says why Approve build plan is off in place of the input’s line while an earlier ask holds the plan', async () => {
    const EARLIER = 'Answer Build’s earlier ask first.';
    const view = render(rows([plan], { inAgentView: true }));
    const details = await openDetails('Plan approval Build’s plan is ready');
    await userEvent.type(details.getByRole('textbox', { name: 'Add your input (optional)' }), 'Run the migration first.');
    await closeDetails();
    view.rerender(rows([{ ...plan, queue_blocked: true }], { inAgentView: true }));
    const group = askRow('Plan approval Build’s plan is ready');
    expect(within(group).getByText(EARLIER)).toBeVisible();
    expect(within(group).queryByText('With your input')).toBeNull();
    expect(within(group).getByRole('button', { name: /Approve build plan/ })).toBeDisabled();
    expect(within(group).getByRole('button', { name: /Approve build plan/ })).toHaveAccessibleDescription(EARLIER);
    const queuedDetails = await openDetails('Plan approval Build’s plan is ready');
    expect(queuedDetails.getByText(EARLIER)).toBeVisible();
    const foot = screen.getByRole('dialog').querySelector<HTMLElement>('.factory-ask-details__actions')!;
    for (const name of ['Keep planning', 'Approve build plan']) {
      expect(within(foot).getByRole('button', { name })).toBeDisabled();
      expect(within(foot).getByRole('button', { name })).toHaveAccessibleDescription(EARLIER);
    }
    await closeDetails();
    view.rerender(rows([plan], { inAgentView: true }));
    expect(within(askRow('Plan approval Build’s plan is ready')).getByText('With your input')).toBeVisible();
    expect(within(askRow('Plan approval Build’s plan is ready')).queryByText(EARLIER)).toBeNull();
  });

  it('shares the input between two copies, as the work item page draws its asks in Overview and again in Activity', async () => {
    render(<><div data-testid="overview">{rows([plan])}</div><div data-testid="activity">{rows([plan])}</div></>);
    const overview = within(screen.getByTestId('overview'));
    const activity = within(screen.getByTestId('activity'));
    await userEvent.click(overview.getByRole('button', { name: 'Details Plan approval Build’s plan is ready' }));
    const details = within(await screen.findByRole('dialog'));
    await userEvent.type(details.getByRole('textbox', { name: 'Add your input (optional)' }), 'Run the migration first.');
    await closeDetails();
    expect(overview.getByText('With your input')).toBeVisible();
    expect(activity.getByText('With your input')).toBeVisible();
    await act(async () => { await userEvent.click(activity.getByRole('button', { name: /Approve build plan/ })); });
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('plan-1', { decision: 'plan_accepted', note: 'Run the migration first.' });
  });

  it('drops the input once no copy of the plan is mounted, as a card’s own state would', async () => {
    const view = render(rows([plan]));
    const details = await openDetails('Plan approval Build’s plan is ready');
    await userEvent.type(details.getByRole('textbox', { name: 'Add your input (optional)' }), 'Run the migration first.');
    await closeDetails();
    view.unmount();
    render(rows([plan]));
    expect(within(askRow('Plan approval Build’s plan is ready')).queryByText('With your input')).toBeNull();
    const again = await openDetails('Plan approval Build’s plan is ready');
    expect(again.getByRole('textbox', { name: 'Add your input (optional)' })).toHaveValue('');
  });

  it('says on the row why Approve build plan is off once the input runs past its bound', async () => {
    render(rows([plan], { inAgentView: true }));
    const details = await openDetails('Plan approval Build’s plan is ready');
    fireEvent.change(details.getByRole('textbox', { name: 'Add your input (optional)' }),
      { target: { value: 'x'.repeat(PLAN_NOTE_MAX_CHARS + 1) } });
    await closeDetails();
    const group = askRow('Plan approval Build’s plan is ready');
    expect(within(group).getByText('Use 4,000 characters or fewer.')).toBeVisible();
    expect(within(group).getByRole('button', { name: /Approve build plan/ })).toBeDisabled();
    await act(async () => { fireEvent.keyDown(group, { key: 'Enter', ctrlKey: true }); });
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('approves on Ctrl+Enter off macOS, from the row and from Details, and decides nothing on a bare Enter or the other chord', async () => {
    const view = render(rows([plan], { inAgentView: true }));
    const group = askRow('Plan approval Build’s plan is ready');
    fireEvent.keyDown(group, { key: 'Enter' });
    fireEvent.keyDown(group, { key: 'Enter', metaKey: true });
    expect(onAnswer).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(group, { key: 'Enter', ctrlKey: true }); });
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('plan-1', { decision: 'plan_accepted' });
    view.unmount();
    onAnswer.mockClear();
    render(rows([plan], { inAgentView: true }));
    const details = await openDetails('Plan approval Build’s plan is ready');
    const input = details.getByRole('textbox', { name: 'Add your input (optional)' });
    await userEvent.type(input, 'Split the parser change out.{Enter}');
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    expect(onAnswer).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true }); });
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('plan-1', { decision: 'plan_accepted', note: 'Split the parser change out.' });
  });

  it('shows the input that didn’t type under the row while the ask still waits', () => {
    render(rows([{ ...plan, sent_at: plan.opened_at,
      untypedNote: { note: 'Run the migration first.', outcome: { kind: 'refused', refusal: 'no_agent' } } }], { inAgentView: true }));
    expect(screen.getByRole('alert')).toHaveTextContent('Build isn’t running in a Cowork tab.');
    expect(screen.getByRole('textbox', { name: 'Your input' })).toHaveValue('Run the migration first.');
  });

  it('shows a failed Approve build plan’s input only once the plan stops waiting, since the open plan still holds it', () => {
    const failed = { ...plan, untypedNote: { note: 'Run the migration first.', outcome: { kind: 'answer_failed' } } } satisfies FactoryAsk;
    const view = render(rows([failed], { inAgentView: true }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Your input' })).toBeNull();
    view.rerender(rows([{ ...failed, state: 'withdrawn' }], { inAgentView: true }));
    expect(screen.getByRole('alert')).toHaveTextContent('Cowork couldn’t confirm that Build has your approval of the plan');
    expect(screen.getByRole('textbox', { name: 'Your input' })).toHaveValue('Run the migration first.');
  });

  it('puts a failed Approve build plan’s input back in the field of a copy that mounts after the last one went', async () => {
    render(rows([{ ...plan, untypedNote: { note: 'Run the migration first.', outcome: { kind: 'answer_failed' } } }], { inAgentView: true }));
    const details = await openDetails('Plan approval Build’s plan is ready');
    expect(details.getByRole('textbox', { name: 'Add your input (optional)' })).toHaveValue('Run the migration first.');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('points to the Terminal alone once the sidecar restarted, off the agent page', () => {
    render(rows([{ ...plan, answerable_in: ['tab'] }]));
    expect(rowButtons(askRow('Plan approval Build’s plan is ready'))).toEqual(['Open Terminal', 'Details']);
  });

  it('still shows the plan in Details once only the Terminal answers it, with nothing to answer it there', async () => {
    render(rows([{ ...plan, answerable_in: ['tab'] }]));
    const details = await openDetails('Plan approval Build’s plan is ready');
    expect(details.getByRole('heading', { name: 'Retry the sync job on network errors' })).toBeVisible();
    expect(details.getByText('Wait 1, 2 and 4 s between three tries.')).toBeVisible();
    for (const name of [/^Approve/, 'Keep planning']) expect(details.queryByRole('button', { name })).toBeNull();
    expect(details.queryByRole('textbox')).toBeNull();
  });

  it('shows no text of a secret plan in Details', async () => {
    render(rows([{ ...plan, secret: true }]));
    const details = await openDetails('Plan approval Build’s plan is ready');
    expect(details.queryByText(/Retry the sync job on network errors/)).toBeNull();
    expect(details.queryByText(/between three tries/)).toBeNull();
  });

  it('shows a plan its hand-off carries in Details once only the Terminal answers it, and no Approve', async () => {
    render(rows([{ ...plan, source: 'sidecar', harness: 'codex_tab', answerable_in: ['tab'], summary: 'A summary',
      handoff: { kind: 'plan', flow_agent: 'build', report_written: true } }]));
    const details = await openDetails();
    expect(details.getByText('Wait 1, 2 and 4 s between three tries.')).toBeVisible();
    expect(details.queryByRole('button', { name: /^Approve/ })).toBeNull();
  });
});

describe("a Claude Code agent's own question as its row", () => {
  it('offers a single choice among a few as one-click buttons on the row, named by the question, not the tool', async () => {
    render(rows([question], { inAgentView: true }));
    const group = askRow('Question Back off exponentially, or retry every 30 seconds?');
    expect(group).not.toHaveTextContent('AskUserQuestion');
    expect(rowButtons(group)).toEqual(['Exponential', 'Every 30 s', 'Details']);
    await userEvent.click(within(group).getByRole('button', { name: 'Exponential' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('question-1', { answers: [{ index: 0, values: ['Exponential'], text: null }] });
  });

  it('keeps a typed answer in Details beside the row’s choices', async () => {
    render(rows([question], { inAgentView: true }));
    const details = await openDetails('Question Back off exponentially, or retry every 30 seconds?');
    await userEvent.type(details.getByRole('textbox', { name: 'Your answer' }), 'Every minute');
    await userEvent.click(details.getByRole('button', { name: 'Send answer' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('question-1', { answers: [{ index: 0, values: [], text: 'Every minute' }] });
  });

  it('opens Details from the row’s Answer for several questions or picks, where Send answer sends them', async () => {
    const two: FactoryAsk = { ...question, questions: [question.questions[0],
      { text: 'Which branches?', multi_select: true, is_other: true,
        options: [{ label: 'main', description: null }, { label: 'release', description: null }] }] };
    render(rows([two], { inAgentView: true }));
    const group = askRow('Question 2 questions');
    expect(rowButtons(group)).toEqual(['Answer', 'Details']);
    await userEvent.click(within(group).getByRole('button', { name: 'Answer' }));
    const details = within(await screen.findByRole('dialog'));
    await userEvent.click(details.getByRole('radio', { name: /Exponential/ }));
    await userEvent.click(details.getByRole('checkbox', { name: 'main' }));
    expect(onAnswer).not.toHaveBeenCalled();
    await userEvent.click(details.getByRole('button', { name: 'Send answer' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('question-1', { answers: [
      { index: 0, values: ['Exponential'], text: null }, { index: 1, values: ['main'], text: null }] });
  });

  it('opens Details from the row’s Answer for one multi-select question, or one with more than four choices', async () => {
    const multi: FactoryAsk = { ...question, questions: [{ ...question.questions[0], multi_select: true }] };
    const view = render(rows([multi], { inAgentView: true }));
    expect(rowButtons(askRow(/^Question Back off/))).toEqual(['Answer', 'Details']);
    const five: FactoryAsk = { ...question, questions: [{ ...question.questions[0],
      options: ['1 s', '2 s', '4 s', '8 s', '16 s'].map(label => ({ label, description: null })) }] };
    view.rerender(rows([five], { inAgentView: true }));
    expect(rowButtons(askRow(/^Question Back off/))).toEqual(['Answer', 'Details']);
  });

  it('points a queued question’s choices and Answer at the note that names the earlier ask', () => {
    const EARLIER = 'Answer Build’s earlier ask first.';
    const queued: FactoryAsk = { ...question, queue_blocked: true };
    const view = render(rows([queued], { inAgentView: true }));
    const group = askRow(/^Question Back off/);
    expect(within(group).getByText(EARLIER)).toBeVisible();
    for (const name of ['Exponential', 'Every 30 s']) {
      expect(within(group).getByRole('button', { name })).toBeDisabled();
      expect(within(group).getByRole('button', { name })).toHaveAccessibleDescription(EARLIER);
    }
    const multi: FactoryAsk = { ...queued, questions: [{ ...question.questions[0], multi_select: true }] };
    view.rerender(rows([multi], { inAgentView: true }));
    expect(within(askRow(/^Question Back off/)).getByRole('button', { name: 'Answer' })).toHaveAccessibleDescription(EARLIER);
    /* Once the question is free, a choice reads its own description again. */
    view.rerender(rows([question], { inAgentView: true }));
    expect(within(askRow(/^Question Back off/)).getByRole('button', { name: 'Exponential' })).toHaveAccessibleDescription('Wait 1, 2 and 4 s.');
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

/* Build runs at Xhigh with Ultracode on, and its plan suggests High with
   Ultracode off, as plan_picks carries them. */
const RUNS: Pick<PlanPicks, 'running_effort' | 'running_ultracode'> = { running_effort: 'xhigh', running_ultracode: true };
const suggestsHigh = { ...plan, plan_picks: { ...RUNS, suggested_effort: 'high', suggested_ultracode: false } } satisfies FactoryAsk;
const suggestsSame = { ...plan, plan_picks: { ...RUNS, suggested_effort: 'xhigh', suggested_ultracode: true } } satisfies FactoryAsk;
const RESTART_HIGH = 'Build runs at Xhigh with Ultracode on. Approve restarts it at High with Ultracode off, in the same conversation.';
const HINT_HIGH = 'Build’s plan suggests High with Ultracode off.';
const effortPill = () => screen.getByRole('button', { name: 'Effort for the build' });
const ultracodeSwitch = () => screen.getByRole('switch', { name: 'Ultracode for the build' });
const useSuggestion = () => screen.getByRole('button', { name: 'Use the suggestion' });
const noSuggestion = () => {
  expect(screen.queryByRole('button', { name: 'Use the suggestion' })).toBeNull();
  expect(screen.queryByText(/plan suggests/)).toBeNull();
};

async function pickEffort(level: string) {
  await userEvent.click(effortPill());
  await userEvent.click(await screen.findByRole('menuitemradio', { name: level }));
}

describe("the plan's Effort and Ultracode rows", () => {
  it("open on what the agent runs at, with the plan's suggestion under them, and an untouched Approve sends no restart", async () => {
    agentPage(suggestsHigh);
    expect(effortPill()).toHaveTextContent(/^Xhigh$/);
    expect(effortPill()).toHaveAccessibleDescription('Selected: Xhigh');
    expect(ultracodeSwitch()).toBeChecked();
    expect(screen.getByText('On')).toBeVisible();
    expect(screen.queryByText('Suggested')).toBeNull();
    expect(screen.getByText(HINT_HIGH)).toBeVisible();
    expect(useSuggestion()).toHaveClass('factory-ask__link');
    expect(screen.queryByText(/Approve restarts/)).toBeNull();
    /* The rows take the place of the one line. */
    expect(screen.queryByText(/^Effort for the build:/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Approve build plan' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(plan.ask_id, { decision: 'plan_accepted' });
  });

  it('move to the suggestion on Use the suggestion, each with its Suggested tag, and say Approve restarts the agent, which Approve then sends', async () => {
    agentPage(suggestsHigh);
    await userEvent.click(useSuggestion());
    expect(effortPill()).toHaveTextContent(/^HighSuggested$/);
    expect(within(effortPill()).getByText('Suggested')).toHaveClass('factory-start__suggested');
    expect(effortPill()).toHaveAccessibleDescription('Selected: High · Suggested');
    expect(ultracodeSwitch()).not.toBeChecked();
    expect(ultracodeSwitch()).toHaveAccessibleDescription('Suggested');
    expect(screen.getByText('Off')).toBeVisible();
    expect(screen.getAllByText('Suggested')).toHaveLength(2);
    expect(screen.getByText(RESTART_HIGH)).toBeVisible();
    noSuggestion();
    await userEvent.click(screen.getByRole('button', { name: 'Approve build plan' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(plan.ask_id, { decision: 'plan_accepted', restart: { effort: 'high', ultracode: false } });
  });

  it('offers the suggestion again once a row moves off it, beside the restart line', async () => {
    agentPage(suggestsHigh);
    await userEvent.click(useSuggestion());
    await pickEffort('Medium');
    expect(screen.getByText('Build runs at Xhigh with Ultracode on. Approve restarts it at Medium with Ultracode off, in the same conversation.'))
      .toBeVisible();
    expect(screen.getByText(HINT_HIGH)).toBeVisible();
    await userEvent.click(useSuggestion());
    expect(effortPill()).toHaveTextContent(/^HighSuggested$/);
    expect(screen.getByText(RESTART_HIGH)).toBeVisible();
  });

  /* The hint names only what the plan suggested, never what the agent runs
     at in a row the plan left open, and Use the suggestion moves only that
     row. */
  it("names only the effort where the plan names only the effort, and Use the suggestion keeps Ultracode as it is", async () => {
    agentPage({ ...plan, plan_picks: { ...RUNS, suggested_effort: 'high', suggested_ultracode: null } });
    expect(screen.getByText('Build’s plan suggests High.')).toBeVisible();
    expect(screen.queryByText(/Ultracode o(n|ff)\./)).toBeNull();
    await userEvent.click(useSuggestion());
    expect(effortPill()).toHaveTextContent(/^HighSuggested$/);
    expect(ultracodeSwitch()).toBeChecked();
    expect(ultracodeSwitch()).not.toHaveAccessibleDescription('Suggested');
    noSuggestion();
    await userEvent.click(screen.getByRole('button', { name: 'Approve build plan' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(plan.ask_id, { decision: 'plan_accepted', restart: { effort: 'high', ultracode: true } });
  });

  it("names only Ultracode where the plan names only Ultracode, and Use the suggestion keeps the effort as it is", async () => {
    agentPage({ ...plan, plan_picks: { ...RUNS, suggested_effort: null, suggested_ultracode: false } });
    expect(screen.getByText('Build’s plan suggests Ultracode off.')).toBeVisible();
    await pickEffort('Medium');
    expect(screen.getByText('Build’s plan suggests Ultracode off.')).toBeVisible();
    await userEvent.click(useSuggestion());
    expect(effortPill()).toHaveTextContent(/^Medium$/);
    expect(ultracodeSwitch()).not.toBeChecked();
    expect(ultracodeSwitch()).toHaveAccessibleDescription('Suggested');
    await userEvent.click(screen.getByRole('button', { name: 'Approve build plan' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(plan.ask_id, { decision: 'plan_accepted', restart: { effort: 'medium', ultracode: false } });
  });

  it('keeps Use the suggestion off while an earlier ask holds the plan, as the rows are', () => {
    agentPage({ ...suggestsHigh, queue_blocked: true });
    expect(useSuggestion()).toBeDisabled();
    expect(effortPill()).toBeDisabled();
  });

  /* Debug's plan and Review's Fix plan carry plan_picks as Build's does: the
     card shows the same two rows, under each agent's own heading and Approve
     button, and sends them as the restart. */
  const FIXERS = [
    ["Debug's plan", row('debug'), 'Approve Debug’s plan?', 'Debug'],
    ["Review's Fix plan", row('review', 'xhigh', 'fix_plan'), 'Approve Review’s fix plan?', 'Review'],
  ] as const;
  it.each(FIXERS)('shows the rows on %s, on what it runs at under its own Approve button, which sends no restart untouched', async (_plan, agent, heading, name) => {
    agentPage(suggestsHigh, { agentRow: () => agent });
    expect(screen.getByRole('heading', { name: heading })).toBeVisible();
    expect(effortPill()).toHaveTextContent(/^Xhigh$/);
    expect(ultracodeSwitch()).toBeChecked();
    expect(screen.getByText(`${name}’s plan suggests High with Ultracode off.`)).toBeVisible();
    expect(screen.queryByText(/Approve restarts/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve build plan' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Keep planning' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Approve fix plan' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(plan.ask_id, { decision: 'plan_accepted' });
  });

  it.each(FIXERS)('sends the suggestion as the restart on %s once Use the suggestion moves the rows', async (_plan, agent, _heading, name) => {
    agentPage(suggestsHigh, { agentRow: () => agent });
    await userEvent.click(useSuggestion());
    expect(effortPill()).toHaveTextContent(/^HighSuggested$/);
    expect(ultracodeSwitch()).toHaveAccessibleDescription('Suggested');
    expect(screen.getByText(`${name} runs at Xhigh with Ultracode on. Approve restarts it at High with Ultracode off, in the same conversation.`))
      .toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Approve fix plan' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(plan.ask_id, { decision: 'plan_accepted', restart: { effort: 'high', ultracode: false } });
  });

  it.each(FIXERS)('shows no rows on %s that carries no plan_picks, and Approve sends no restart', async (_plan, agent) => {
    agentPage(plan, { agentRow: () => agent });
    expect(screen.queryByRole('button', { name: 'Effort for the build' })).toBeNull();
    expect(screen.queryByRole('switch', { name: 'Ultracode for the build' })).toBeNull();
    noSuggestion();
    await userEvent.click(screen.getByRole('button', { name: 'Approve fix plan' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(plan.ask_id, { decision: 'plan_accepted' });
  });

  /* The sidecar sends no suggestion while the plan names none, and while
     "Suggest each agent's picks" is off. */
  it('opens on what the agent runs at where the plan suggests nothing, with no tag, no suggestion and no restart line', async () => {
    agentPage({ ...plan, plan_picks: { ...RUNS, suggested_effort: null, suggested_ultracode: null } });
    expect(effortPill()).toHaveTextContent(/^Xhigh$/);
    expect(ultracodeSwitch()).toBeChecked();
    expect(screen.queryByText('Suggested')).toBeNull();
    noSuggestion();
    expect(screen.queryByText(/Approve restarts/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Approve build plan' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(plan.ask_id, { decision: 'plan_accepted' });
  });

  it('moves the tag off the effort a pick changes and shows the restart line, and both come back with the suggestion', async () => {
    agentPage(suggestsSame);
    expect(screen.getAllByText('Suggested')).toHaveLength(2);
    /* A suggestion equal to what the agent runs at offers nothing to use. */
    noSuggestion();
    expect(screen.queryByText(/Approve restarts/)).toBeNull();
    await pickEffort('Medium');
    expect(effortPill()).toHaveTextContent(/^Medium$/);
    expect(effortPill()).toHaveAccessibleDescription('Selected: Medium');
    expect(ultracodeSwitch()).toHaveAccessibleDescription('Suggested');
    expect(screen.getByText('Build runs at Xhigh with Ultracode on. Approve restarts it at Medium with Ultracode on, in the same conversation.'))
      .toBeVisible();
    noSuggestion();
    await pickEffort('Xhigh');
    expect(screen.getAllByText('Suggested')).toHaveLength(2);
    expect(screen.queryByText(/Approve restarts/)).toBeNull();
  });

  it('offers the levels the agent’s model takes, with the one it runs at and the one the plan suggests', async () => {
    agentPage(suggestsHigh, {
      agentRow: () => ({ ...row('build'), pick: { model: 'claude-sonnet-5-5', effort: 'xhigh' } }),
      modelMeta: { modelEfforts: { 'claude-sonnet-5-5': { efforts: ['low', 'medium', 'high'] } } },
    });
    await userEvent.click(effortPill());
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitemradio').map(item => item.textContent)).toEqual(['Low', 'Medium', 'High', 'Xhigh']);
    expect(within(menu).getByRole('menuitemradio', { name: 'Xhigh' })).toHaveAttribute('aria-checked', 'true');
  });

  it('sends no restart with Approve while both rows hold what the agent runs at', async () => {
    agentPage(suggestsSame);
    await userEvent.click(screen.getByRole('button', { name: 'Approve build plan' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(plan.ask_id, { decision: 'plan_accepted' });
  });

  it('sends the rows as the restart once either differs, and Keep planning sends none', async () => {
    const view = agentPage(suggestsHigh);
    await userEvent.click(useSuggestion());
    await userEvent.click(screen.getByRole('button', { name: 'Keep planning' }));
    expect(onAnswer).toHaveBeenLastCalledWith(plan.ask_id, { decision: 'send_back' });
    await userEvent.click(screen.getByRole('button', { name: 'Approve build plan' }));
    expect(onAnswer).toHaveBeenLastCalledWith(plan.ask_id, { decision: 'plan_accepted', restart: { effort: 'high', ultracode: false } });
    view.unmount();
    agentPage(suggestsSame);
    await userEvent.click(ultracodeSwitch());
    expect(screen.queryByText('Suggested', { selector: '.factory-ask__plan-control > *' })).toBeNull();
    expect(screen.getByText('Build runs at Xhigh with Ultracode on. Approve restarts it at Xhigh with Ultracode off, in the same conversation.'))
      .toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Approve build plan' }));
    expect(onAnswer).toHaveBeenLastCalledWith(plan.ask_id, { decision: 'plan_accepted', restart: { effort: 'xhigh', ultracode: false } });
  });

  it('shares the rows between two copies, so Approve on one sends what the other shows', async () => {
    render(<><div data-testid="overview">{cards([suggestsSame], { inAgentView: true })}</div>
      <div data-testid="activity">{cards([suggestsSame], { inAgentView: true })}</div></>);
    const overview = within(screen.getByTestId('overview'));
    const activity = within(screen.getByTestId('activity'));
    await userEvent.click(overview.getByRole('button', { name: 'Effort for the build' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Low' }));
    expect(activity.getByRole('button', { name: 'Effort for the build' })).toHaveTextContent(/^Low$/);
    await userEvent.click(activity.getByRole('button', { name: 'Approve build plan' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(plan.ask_id, { decision: 'plan_accepted', restart: { effort: 'low', ultracode: true } });
  });

  it('follows Use the suggestion in a second copy, so Approve on it sends the suggestion', async () => {
    render(<><div data-testid="overview">{cards([suggestsHigh], { inAgentView: true })}</div>
      <div data-testid="activity">{cards([suggestsHigh], { inAgentView: true })}</div></>);
    const overview = within(screen.getByTestId('overview'));
    const activity = within(screen.getByTestId('activity'));
    expect(activity.getByText(HINT_HIGH)).toBeVisible();
    await userEvent.click(overview.getByRole('button', { name: 'Use the suggestion' }));
    expect(activity.getByRole('button', { name: 'Effort for the build' })).toHaveTextContent(/^HighSuggested$/);
    expect(activity.getByRole('switch', { name: 'Ultracode for the build' })).not.toBeChecked();
    expect(activity.getByText(RESTART_HIGH)).toBeVisible();
    expect(activity.queryByRole('button', { name: 'Use the suggestion' })).toBeNull();
    await userEvent.click(activity.getByRole('button', { name: 'Approve build plan' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(plan.ask_id, { decision: 'plan_accepted', restart: { effort: 'high', ultracode: false } });
  });

  it('says nothing of a restart on an untouched row, and says what Approve restarts once Details uses the suggestion', async () => {
    render(rows([suggestsHigh], { inAgentView: true }));
    const group = askRow('Plan approval Build’s plan is ready');
    expect(within(group).queryByText(/Approve restarts/)).toBeNull();
    const details = await openDetails('Plan approval Build’s plan is ready');
    await userEvent.click(details.getByRole('button', { name: 'Use the suggestion' }));
    await closeDetails();
    const note = within(group).getByText('Approve restarts Build at High, Ultracode off');
    expect(note).toHaveAttribute('title', RESTART_HIGH);
    await userEvent.click(within(group).getByRole('button', { name: /Approve build plan/ }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(plan.ask_id, { decision: 'plan_accepted', restart: { effort: 'high', ultracode: false } });
  });

  it('sends no restart with the row’s Approve while the rows are untouched', async () => {
    render(rows([suggestsHigh], { inAgentView: true }));
    await userEvent.click(within(askRow('Plan approval Build’s plan is ready')).getByRole('button', { name: /Approve build plan/ }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(plan.ask_id, { decision: 'plan_accepted' });
  });

  it('keeps the card as it was where the ask carries no plan_picks: one effort line, no rows', () => {
    agentPage();
    expect(screen.getByText('Effort for the build: Xhigh')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Effort for the build' })).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByText(/Approve restarts/)).toBeNull();
    noSuggestion();
  });

  it('names Approve by the plan its agent’s step makes, with its chord beside it on the card', () => {
    const view = agentPage(suggestsHigh, { agentRow: () => row('debug', 'high', 'plan_fix') });
    expect(screen.getByRole('button', { name: 'Approve fix plan' })).toBeVisible();
    view.rerender(cards([suggestsHigh], { inAgentView: true, agentRow: () => row('build', 'high', 'plan') }));
    const approve = screen.getByRole('button', { name: 'Approve build plan' });
    expect(approve).toHaveTextContent(/^Approve build planCtrl↵$/);
    expect(within(approve).getByText('Ctrl↵')).toHaveAttribute('aria-hidden', 'true');
    /* The folded line keeps its button bare. */
    fireEvent.keyDown(screen.getByRole('article'), { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Approve build plan' })).toHaveTextContent(/^Approve build plan$/);
  });

  it('keeps Ultracode off while the effort row holds no level, since Ultracode goes with one', () => {
    agentPage({ ...plan, plan_picks: { running_effort: null, running_ultracode: false, suggested_effort: null, suggested_ultracode: null } });
    expect(effortPill()).toHaveTextContent(/^Default effort$/);
    expect(ultracodeSwitch()).toHaveAttribute('aria-disabled', 'true');
  });
});

/* A Plan ask the sidecar opened for a Codex · MindsHub Build's plan. */
const codexPlan: FactoryAsk = {
  ...plan, ask_id: 'codex-plan-1', source: 'sidecar', harness: 'codex_engine', summary: 'Patch the retry loop.', plan: 'Patch the retry loop.',
  parts: [], opened_seq: 31, answerable_in: ['inbox'], handoff: { kind: 'plan', flow_agent: 'build', report_written: false },
};

describe("a Codex writer's plan", () => {
  it('says the build’s effort as one read-only line, with no rows, and names its harness on its line', async () => {
    render(cards([codexPlan], { inAgentView: true, agentRow: () => ({ ...row('build', 'high'), pick: { model: 'gpt-sol-6-1', effort: 'high' } }) }));
    expect(screen.getByText('Effort for the build: High')).toBeVisible();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Effort for the build' })).toBeNull();
    noSuggestion();
    expect(screen.getByRole('button', { name: 'Build · Add retry to the sync job · Codex · MindsHub', expanded: true })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Approve build plan' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('codex-plan-1', { decision: 'approve_review_edits', opened_seq: 31 });
  });

  /* Keep planning's note stays in plan_review, which the agent reads at the
     line Cowork types (`plan_line` in cowork-server). */
  it('offers Keep planning with its note on a Codex tab writer’s plan, and only there', async () => {
    const tabPlan: FactoryAsk = { ...codexPlan, harness: 'codex_tab' };
    const view = render(cards([tabPlan], { agentRow: () => row('build', 'high') }));
    expect(screen.queryByRole('textbox')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Keep planning' }));
    const note = screen.getByRole('textbox', { name: 'What should the plan change?' });
    expect(note).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Keep planning' })).toBeDisabled();
    fireEvent.change(note, { target: { value: 'Split the migration first.' } });
    await userEvent.click(screen.getByRole('button', { name: 'Keep planning' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('codex-plan-1', { decision: 'send_back', opened_seq: 31, note: 'Split the migration first.' });
    view.rerender(cards([{ ...codexPlan, ask_id: 'codex-plan-2' }], { agentRow: () => row('build', 'high') }));
    expect(screen.queryByRole('button', { name: 'Keep planning' })).toBeNull();
  });

  it('says no effort once the plan is answered, and names Codex on the user’s sign-in by its path', () => {
    const debugPlan: FactoryAsk = { ...codexPlan, harness: 'codex_tab', handoff: { kind: 'plan', flow_agent: 'debug', report_written: false } };
    const view = render(cards([debugPlan], { agentRow: () => row('debug', 'medium') }));
    expect(screen.getByText('Effort for the build: Medium')).toBeVisible();
    expect(screen.getByRole('button', { name: /· Codex · your sign-in$/ })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Approve fix plan' })).toBeVisible();
    view.rerender(cards([{ ...debugPlan, state: 'answered', decision: 'approve_review_edits' }],
      { agentRow: () => row('debug', 'medium') }));
    expect(screen.queryByText(/Effort for the build/)).toBeNull();
  });
});

describe('the marks and lines Auto and suggested picks add', () => {
  it("says the picks couldn't be applied when the sidecar can't hold the agent for them, and offers no send again", async () => {
    onAnswer.mockRejectedValueOnce(new AskAnswerRefused(409, null, null, PLAN_RESTART_UNAVAILABLE));
    agentPage();
    await userEvent.click(screen.getByRole('button', { name: 'Approve build plan' }));
    expect(await screen.findByText('Couldn’t apply the picks for the build, so the plan isn’t approved. Try again.')).toBeVisible();
    expect(screen.queryByText('Cowork could not send your answer.')).toBeNull();
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(plan.ask_id, { decision: 'plan_accepted' });
  });

  it("types Approve plan's restart as the picks it saves", () => {
    expectTypeOf<PlanAnswer['restart']>().toEqualTypeOf<PlanRestart | undefined>();
  });

  it('marks the option the agent suggests, and only that one, keeping each option named by its label', () => {
    const suggested = { ...question, questions: [{ ...question.questions[0], suggested: 'Every 30 s' }] };
    agentPage(suggested);
    const marked = screen.getByRole('button', { name: 'Every 30 s' });
    expect(within(marked).getByText('Suggested')).toHaveClass('factory-start__suggested');
    expect(marked).toHaveAccessibleDescription('Suggested');
    const other = screen.getByRole('button', { name: 'Exponential' });
    expect(within(other).queryByText('Suggested')).toBeNull();
    expect(other).toHaveAccessibleDescription('Wait 1, 2 and 4 s.');
  });

  it('marks a suggested radio option in a set of questions too', () => {
    const second = { text: 'Log each retry?', multi_select: false, is_other: false, options: [{ label: 'Yes', description: null }, { label: 'No', description: null }] };
    const set = { ...question, questions: [{ ...question.questions[0], suggested: 'Exponential' }, second] };
    agentPage(set);
    expect(screen.getByRole('radio', { name: 'Exponential' })).toHaveAccessibleDescription('Suggested Wait 1, 2 and 4 s.');
    expect(screen.getByRole('radio', { name: 'Yes' })).not.toHaveAccessibleDescription('Suggested');
    expect(screen.getAllByText('Suggested')).toHaveLength(1);
  });

  it('marks no option when the question suggests none', () => {
    agentPage(question);
    expect(screen.queryByText('Suggested')).toBeNull();
  });

  it('says Answered by Auto on an ask Auto answered, and Answered on one the user did', () => {
    const answered = { ...question, state: 'answered', decision: 'Every 30 s', answered_at: '2026-12-01T09:31:00Z' } as const;
    const view = agentPage({ ...answered, answered_in: 'auto' });
    expect(screen.getByText(/· Answered by Auto$/)).toBeVisible();
    view.unmount();
    agentPage({ ...answered, answered_in: 'inbox' });
    expect(screen.queryByText(/Answered by Auto/)).toBeNull();
    expect(screen.getByText(/· Answered$/)).toBeVisible();
  });
});
