import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const analytics = vi.hoisted(() => ({
  trackContinueShown: vi.fn(),
  trackContinueClicked: vi.fn(),
  trackContinueDismissed: vi.fn(),
}));
vi.mock('../lib/analytics', () => analytics);

import ContinueCard from './ContinueCard';
import { CONTINUE_STATE, CONTINUE_STEP } from '../lib/continueCard';
import { NEXT_STEP } from '../lib/nextSteps';

const TASK = { id: 't1', title: 'Compare three CRM tools', updatedAt: new Date(Date.now() - 26 * 3600 * 1000).toISOString() };

const setup = (card, extra = {}) => {
  const handlers = { onStep: vi.fn(), onOpen: vi.fn(), onAllTasks: vi.fn(), onDismiss: vi.fn() };
  render(<ContinueCard task={TASK} card={{ resultKind: null, artifactTitle: '', excerpt: '', ...card }} {...handlers} {...extra} />);
  return handlers;
};

describe('ContinueCard', () => {
  beforeEach(() => {
    Object.values(analytics).forEach((fn) => fn.mockClear());
  });

  it('names the task and the artifact it made, and counts the card as shown', () => {
    setup({ state: CONTINUE_STATE.ARTIFACT, artifactTitle: 'CRM comparison', step: CONTINUE_STEP.SHARE });
    expect(screen.getByText('Compare three CRM tools')).toBeTruthy();
    expect(screen.getByText('CRM comparison')).toBeTruthy();
    expect(analytics.trackContinueShown).toHaveBeenCalledWith('t1', expect.objectContaining({ state: 'artifact', step: 'share', ageDays: 1 }));
  });

  it('starts the step with one click and records it', () => {
    const { onStep } = setup({ state: CONTINUE_STATE.ANSWER, excerpt: 'Five spaces…', step: NEXT_STEP.MAKE_PAGE });
    fireEvent.click(screen.getByRole('button', { name: 'Turn it into a page' }));
    expect(onStep).toHaveBeenCalledWith(NEXT_STEP.MAKE_PAGE, []);
    expect(analytics.trackContinueClicked).toHaveBeenCalledWith('t1', { action: 'step', state: 'answer', step: 'make_page' });
  });

  it('asks for files first on a file step, then hands them over with the step', () => {
    const { onStep } = setup({ state: CONTINUE_STATE.ANSWER, step: NEXT_STEP.ANOTHER_FILE });
    fireEvent.click(screen.getByRole('button', { name: 'Do the same to another file' }));
    expect(onStep).not.toHaveBeenCalled();
    const file = new File(['a,b'], 'q4.csv', { type: 'text/csv' });
    fireEvent.change(screen.getByTestId('continue-file-input'), { target: { files: [file] } });
    expect(onStep).toHaveBeenCalledWith(NEXT_STEP.ANOTHER_FILE, [expect.objectContaining({ name: 'q4.csv' })]);
  });

  it('shows the waiting question and offers to answer it', () => {
    setup({ state: CONTINUE_STATE.QUESTION, excerpt: 'What budget per person?', step: CONTINUE_STEP.ANSWER });
    expect(screen.getByText('Waiting for your answer')).toBeTruthy();
    expect(screen.getByText('What budget per person?')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Answer' })).toBeTruthy();
  });

  it('says a task stopped or did not finish', () => {
    setup({ state: CONTINUE_STATE.FAILED, step: CONTINUE_STEP.RETRY });
    expect(screen.getByText('This task didn’t finish.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('offers only Open task when no step can run, and says why', () => {
    const { onOpen } = setup({ state: CONTINUE_STATE.ARTIFACT, artifactTitle: 'CRM comparison', step: null }, { canRun: false });
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['', 'Open task']);
    expect(screen.getByText(/free allowance is used up/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open task' }));
    expect(onOpen).toHaveBeenCalledWith('t1');
    expect(analytics.trackContinueClicked).toHaveBeenCalledWith('t1', { action: 'open', state: 'artifact', step: null });
  });

  it('links to all tasks when there are others', () => {
    const { onAllTasks } = setup({ state: CONTINUE_STATE.ANSWER, step: CONTINUE_STEP.KEEP_GOING }, { moreCount: 6 });
    fireEvent.click(screen.getByRole('button', { name: 'All tasks (7)' }));
    expect(onAllTasks).toHaveBeenCalled();
  });

  it('has no All tasks link when this is the only task', () => {
    setup({ state: CONTINUE_STATE.ANSWER, step: CONTINUE_STEP.KEEP_GOING });
    expect(screen.queryByRole('button', { name: /All tasks/ })).toBeNull();
  });

  it('can be dismissed for this task', () => {
    const { onDismiss } = setup({ state: CONTINUE_STATE.ANSWER, step: CONTINUE_STEP.KEEP_GOING });
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledWith('t1');
    expect(analytics.trackContinueDismissed).toHaveBeenCalledWith('t1', { state: 'answer', step: 'keep_going' });
  });
});
