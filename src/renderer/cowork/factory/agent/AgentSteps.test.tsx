import { render, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { currentLocale } from '../../../lib/i18n';
import type { FactoryAsk } from '../asks/types';
import { agent, ask, minutesAgo, NOW, snapshot, workItemUuid } from '../inbox/inboxFixtures';
import { clockTime } from '../inbox/inboxLabels';
import { useWorkItemHistory } from '../inbox/useWorkItemHistory';
import { AgentSteps, useAgentSignOff } from './AgentSteps';

vi.mock('../inbox/useWorkItemHistory', () => ({ useWorkItemHistory: vi.fn() }));

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';
const NONE = { waitingAsk: undefined, signedOffAt: null };
const steps = () => screen.getAllByRole('listitem');
const done = () => steps().map(step => step.querySelector('[data-complete]') !== null);
/* The chip's words for a sign-off today. */
const signedLabel = (at: string) => 'Signed off today, ' + clockTime(at, currentLocale());

/* The fixtures' clock, so a sign-off minutes ago is from today. */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

/* The clock reads the fixtures' NOW, so a sign-off minutesAgo(4) was today. */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

it('counts a stop approved in the attempt the agent continues, until the agent asks for it again', () => {
  vi.mocked(useWorkItemHistory).mockReturnValue({ events: [], loaded: true, sends: [], comments: [], failed: false, commentsFailure: null, retry: vi.fn() });
  const item = { id: workItemUuid(12), project_id: 'p1' };
  const load = { loading: false, failed: false, stale: false, live: true, syncedAt: null, retry: vi.fn(),
    snapshot: snapshot({ sessions: [agent(SESSION, item.id, { approved_stops: ['ux'] })] }) };
  const again = ask('design-2', { kind: 'skill_stop', skill_step_id: 'ux', session_id: SESSION, work_item_id: item.id, opened_seq: 9, storeEpoch: 1 });
  const hook = renderHook(({ asks }) => useAgentSignOff({ sessionId: SESSION, item, load, asks }), { initialProps: { asks: [] as FactoryAsk[] } });
  expect([...hook.result.current.approvedStops!.keys()]).toEqual(['ux']);
  hook.rerender({ asks: [again] });
  expect(hook.result.current.approvedStops!.size).toBe(0);
  expect(hook.result.current.waitingStep).toBe(again);
});

describe("the agent page's steps", () => {
  it('shows the steps it is given, in their order, with a check on each done step and the mark on the current one', () => {
    render(<AgentSteps steps={['draft', 'ticket_draft', 'sign_off', 'create_ticket']} current="sign_off" signOff={NONE} onOpenAsk={vi.fn()} />);
    expect(steps().map(step => step.textContent)).toEqual(['Draft', 'Ticket draft', 'Sign-off', 'Create the ticket']);
    expect(done()).toEqual([true, true, false, false]);
    expect(steps()[2]).toHaveAttribute('aria-current', 'step');
  });

  it('shows the signed-off time on the Sign-off step wherever the step sits, as a done step, with the full date as its title', () => {
    const at = minutesAgo(4);
    render(<AgentSteps steps={['plan', 'code', 'sign_off']} current="sign_off" signOff={{ waitingAsk: undefined, signedOffAt: at }}
      onOpenAsk={vi.fn()} />);
    const chip = screen.getByText(signedLabel(at));
    expect(chip).toHaveAttribute('data-complete');
    expect(chip).toHaveAttribute('title', new Date(at).toLocaleString(currentLocale(), { dateStyle: 'full', timeStyle: 'short' }));
    expect(chip.closest('li')).toHaveAttribute('aria-current', 'step');
    expect(screen.queryByRole('button')).toBeNull();
  });

  /* The work item page's row words the same answer the same way. */
  it('words a sign-off from an earlier day by its day, never as a time that reads as today', () => {
    const at = minutesAgo(3 * 24 * 60);
    render(<AgentSteps steps={['plan', 'code', 'sign_off']} current="sign_off" signOff={{ waitingAsk: undefined, signedOffAt: at }}
      onOpenAsk={vi.fn()} />);
    const day = new Date(at).toLocaleDateString(currentLocale(), { weekday: 'short', month: 'short', day: 'numeric' });
    expect(screen.getByText('Signed off ' + day))
      .toHaveAttribute('title', new Date(at).toLocaleString(currentLocale(), { dateStyle: 'full', timeStyle: 'short' }));
  });

  it('keeps the signed-off time at a later step', () => {
    const at = minutesAgo(4);
    render(<AgentSteps steps={['fix_plan', 'push_fixes', 'sign_off', 'ask_for_reviews']} current="ask_for_reviews"
      signOff={{ waitingAsk: undefined, signedOffAt: at }} onOpenAsk={vi.fn()} />);
    expect(screen.getByText(signedLabel(at))).toHaveAttribute('data-complete');
    expect(steps()[3]).toHaveAttribute('aria-current', 'step');
  });

  /* As once the work item moved on to the agent after it. */
  it('draws the steps before a signed-off Sign-off step as done while the page marks no step', () => {
    render(<AgentSteps steps={['fix_plan', 'push_fixes', 'sign_off', 'ask_for_reviews']} current={null}
      signOff={{ waitingAsk: undefined, signedOffAt: minutesAgo(4) }} onOpenAsk={vi.fn()} />);
    expect(done()).toEqual([true, true, true, false]);
    expect(screen.queryByRole('listitem', { current: 'step' })).toBeNull();
  });

  /* As when the agent reports an earlier step after the user signed it off. */
  it('keeps the current step and the steps after it open when the agent is back before a signed-off Sign-off step', () => {
    render(<AgentSteps steps={['picks', 'fix_plan', 'push_fixes', 'sign_off', 'ask_for_reviews']} current="fix_plan"
      signOff={{ waitingAsk: undefined, signedOffAt: minutesAgo(4) }} onOpenAsk={vi.fn()} />);
    expect(done()).toEqual([true, false, false, true, false]);
    expect(steps()[1]).toHaveAttribute('aria-current', 'step');
    expect(steps()[1].querySelector('[data-complete]')).toBeNull();
  });

  it('shows the skill label and completes its stop as soon as the person answers', async () => {
    const definitions = [{ id: 'ux', label: 'Design', kind: 'stop' }, { id: 'sign_off', label: null, kind: 'stop' }] as const;
    const gate = ask('design', { kind: 'skill_stop', skill_step_id: 'ux', session_id: SESSION });
    const props = { steps: ['ux', 'sign_off'], definitions, current: 'ux', onOpenAsk: vi.fn() };
    const view = render(<AgentSteps {...props} signOff={{ ...NONE, waitingStep: gate }} />);
    const button = within(steps()[0]).getByRole('button');
    expect(button).toHaveTextContent('DesignNeeds you');
    await userEvent.click(button);
    expect(props.onOpenAsk).toHaveBeenCalledExactlyOnceWith(gate);
    view.rerender(<AgentSteps {...props} signOff={{ ...NONE, approvedStops: new Map([['ux', minutesAgo(2)]]) }} />);
    expect(done()).toEqual([true, false]);
    expect(steps()[0]).not.toHaveAttribute('aria-current');
  });

  it('makes a waiting Sign-off step a button that opens the ask and answers nothing', async () => {
    const gate = ask('gate', { kind: 'sign_off', session_id: SESSION, work_item_id: workItemUuid(12) });
    const onOpenAsk = vi.fn();
    render(<AgentSteps steps={['fix_plan', 'push_fixes', 'sign_off', 'ask_for_reviews']} current="sign_off"
      signOff={{ waitingAsk: gate, signedOffAt: null }} onOpenAsk={onOpenAsk} />);
    const button = within(steps()[2]).getByRole('button', { name: 'Sign-off needs you. Open the sign-off.' });
    expect(button).toHaveTextContent('Sign-offNeeds you');
    await userEvent.click(button);
    expect(onOpenAsk).toHaveBeenCalledExactlyOnceWith(gate);
  });

  it('shows a waiting sign-off over an older one the user signed off, with the steps before it not done', () => {
    const gate = ask('gate', { kind: 'sign_off', session_id: SESSION, work_item_id: workItemUuid(12) });
    render(<AgentSteps steps={['plan', 'code', 'sign_off']} current={null} signOff={{ waitingAsk: gate, signedOffAt: minutesAgo(30) }}
      onOpenAsk={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Sign-off needs you. Open the sign-off.' })).toBeVisible();
    expect(screen.queryByText(/^Signed off/)).toBeNull();
    expect(done()).toEqual([false, false, false]);
  });
});
