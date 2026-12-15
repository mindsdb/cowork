import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { currentLocale } from '../../../lib/i18n';
import { ask, minutesAgo, NOW, workItemUuid } from '../inbox/inboxFixtures';
import { clockTime } from '../inbox/inboxLabels';
import { AgentSteps } from './AgentSteps';

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';
const NONE = { waitingAsk: undefined, signedOffAt: null };
const steps = () => screen.getAllByRole('listitem');

/* The clock reads the fixtures' NOW, so a sign-off minutesAgo(4) was today. */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe("the agent page's steps", () => {
  it('shows the steps it is given, in their order, with a check on each done step and the mark on the current one', () => {
    render(<AgentSteps steps={['draft', 'ticket_draft', 'sign_off', 'create_ticket']} current="sign_off" signOff={NONE} onOpenAsk={vi.fn()} />);
    expect(steps().map(step => step.textContent)).toEqual(['Draft', 'Ticket draft', 'Your sign-off', 'Create the ticket']);
    expect(steps().map(step => step.querySelector('[data-complete]') !== null)).toEqual([true, true, false, false]);
    expect(steps()[2]).toHaveAttribute('aria-current', 'step');
  });

  it('shows the signed-off time on the Sign-off step wherever the step sits, as a done step, with the full date as its title', () => {
    const at = minutesAgo(4);
    render(<AgentSteps steps={['plan', 'code', 'sign_off']} current="sign_off" signOff={{ waitingAsk: undefined, signedOffAt: at }}
      onOpenAsk={vi.fn()} />);
    const chip = screen.getByText('Signed off today, ' + clockTime(at, currentLocale()));
    expect(chip).toHaveAttribute('data-complete');
    expect(chip).toHaveAttribute('title', new Date(at).toLocaleString(currentLocale(), { dateStyle: 'full', timeStyle: 'short' }));
    expect(chip.closest('li')).toHaveAttribute('aria-current', 'step');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('keeps the signed-off time at a later step', () => {
    const at = minutesAgo(4);
    render(<AgentSteps steps={['fix_plan', 'push_fixes', 'sign_off', 'ask_for_reviews']} current="ask_for_reviews"
      signOff={{ waitingAsk: undefined, signedOffAt: at }} onOpenAsk={vi.fn()} />);
    expect(screen.getByText('Signed off today, ' + clockTime(at, currentLocale()))).toHaveAttribute('data-complete');
    expect(steps()[3]).toHaveAttribute('aria-current', 'step');
  });

  it('makes a waiting Sign-off step a button that opens the ask and answers nothing', async () => {
    const gate = ask('gate', { kind: 'sign_off', session_id: SESSION, work_item_id: workItemUuid(12) });
    const onOpenAsk = vi.fn();
    render(<AgentSteps steps={['fix_plan', 'push_fixes', 'sign_off', 'ask_for_reviews']} current="sign_off"
      signOff={{ waitingAsk: gate, signedOffAt: null }} onOpenAsk={onOpenAsk} />);
    const button = within(steps()[2]).getByRole('button', { name: 'Sign-off, waiting on you. Open the sign-off.' });
    expect(button).toHaveTextContent('Sign-offWaiting on you');
    await userEvent.click(button);
    expect(onOpenAsk).toHaveBeenCalledExactlyOnceWith(gate);
  });

  it('shows a waiting sign-off over an older one the user signed off', () => {
    const gate = ask('gate', { kind: 'sign_off', session_id: SESSION, work_item_id: workItemUuid(12) });
    render(<AgentSteps steps={['plan', 'code', 'sign_off']} current="sign_off" signOff={{ waitingAsk: gate, signedOffAt: minutesAgo(30) }}
      onOpenAsk={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Sign-off, waiting on you. Open the sign-off.' })).toBeVisible();
    expect(screen.queryByText(/^Signed off/)).toBeNull();
  });
});
