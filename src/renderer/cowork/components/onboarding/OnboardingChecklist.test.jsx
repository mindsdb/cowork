// Dismissability contract for the sidebar checklist (ENG-1502): the card
// closes at any time without spawning chats, and a done step can't start
// duplicate chats on re-click.
// Platform contract (ENG-1778): desktopOnly steps are hidden on web, and
// the counts/completion follow the visible steps.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const hostMock = vi.hoisted(() => ({ isWeb: false }));
const toastAdd = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/host', () => ({ host: hostMock }));
vi.mock('../ui/Toast', () => ({ useToastManager: () => ({ add: toastAdd }) }));
const analytics = vi.hoisted(() => ({
  trackOnboardingRowClicked: vi.fn(),
  trackOnboardingStepCompleted: vi.fn(),
  // The real helper's label handling is tested with analytics; here it only runs the send.
  sendWithStartVia: vi.fn((via, send) => send()),
}));
vi.mock('../../lib/analytics', () => analytics);

const load = async () => {
  vi.resetModules();
  const { default: OnboardingChecklist } = await import('./OnboardingChecklist');
  return { OnboardingChecklist };
};

describe('OnboardingChecklist', () => {
  beforeEach(() => {
    localStorage.clear();
    hostMock.isWeb = false;
    toastAdd.mockClear();
    Object.values(analytics).forEach((fn) => fn.mockClear());
  });

  it('closes from the header X without starting any chat', async () => {
    const { OnboardingChecklist } = await load();
    const onStartChat = vi.fn();
    const user = userEvent.setup();
    const { container } = render(<OnboardingChecklist onStartChat={onStartChat} />);

    await user.click(screen.getByLabelText('Close checklist'));

    expect(container.innerHTML).toBe('');
    expect(onStartChat).not.toHaveBeenCalled();
    expect(localStorage.getItem('anton.onboarding.dismissed')).toBe('true');
  });

  // jsdom has no layout, so this checks the classes. With `min-h-0` on either
  // wrapper, Safari keeps the height the steps had while the sidebar was
  // narrow, and the card stays about three times too tall.
  it('keeps min-h-0 off the clipped wrappers', async () => {
    const { OnboardingChecklist } = await load();
    const { container } = render(<OnboardingChecklist onStartChat={vi.fn()} />);

    const steps = container.querySelector('#onboarding-sidebar-steps');
    const descriptions = [...container.querySelectorAll('.onboarding-step-desc')];
    expect(descriptions.length).toBeGreaterThan(0);
    for (const wrapper of [steps, ...descriptions].map((grid) => grid.firstElementChild)) {
      expect([...wrapper.classList]).toContain('overflow-hidden');
      expect([...wrapper.classList]).not.toContain('min-h-0');
    }
  });

  it('does not start a duplicate chat when a done step is clicked again', async () => {
    const { OnboardingChecklist } = await load();
    const onStartChat = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(<OnboardingChecklist onStartChat={onStartChat} />);

    const step = screen.getByText('Connect an app');
    await user.click(step);
    await user.click(step);

    expect(onStartChat).toHaveBeenCalledTimes(1);
  });

  // onStartChat answers false when the provider preflight fails — App has
  // already shown the "Connect a provider" card, so no toast on top of it.
  it('keeps a failed step incomplete and lets the user retry it', async () => {
    const { OnboardingChecklist } = await load();
    const onStartChat = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const user = userEvent.setup();
    render(<OnboardingChecklist onStartChat={onStartChat} />);

    const step = screen.getByText('Connect an app');
    await user.click(step);

    expect(screen.getByText('0/3')).toBeTruthy();
    expect(toastAdd).not.toHaveBeenCalled();

    await user.click(step);

    expect(screen.getByText('1/3')).toBeTruthy();
    expect(onStartChat).toHaveBeenCalledTimes(2);
  });

  it('toasts and keeps the step incomplete when starting the chat throws', async () => {
    const { OnboardingChecklist } = await load();
    const onStartChat = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(true);
    const user = userEvent.setup();
    render(<OnboardingChecklist onStartChat={onStartChat} />);

    const step = screen.getByText('Connect an app');
    await user.click(step);

    expect(screen.getByText('0/3')).toBeTruthy();
    expect(toastAdd).toHaveBeenCalledWith({ type: 'danger', title: 'Could not start chat. Please try again.' });

    await user.click(step);

    expect(screen.getByText('1/3')).toBeTruthy();
  });

  it('ignores a second click while the chat is still starting', async () => {
    const { OnboardingChecklist } = await load();
    let finish;
    const onStartChat = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    const user = userEvent.setup();
    render(<OnboardingChecklist onStartChat={onStartChat} />);

    const step = screen.getByText('Connect an app');
    await user.click(step);
    await user.click(step);

    expect(onStartChat).toHaveBeenCalledTimes(1);
    await act(async () => { finish(true); });
    expect(screen.getByText('1/3')).toBeTruthy();
  });

  it('shows all steps on desktop', async () => {
    const { OnboardingChecklist } = await load();
    render(<OnboardingChecklist onStartChat={vi.fn()} />);

    expect(screen.getByText('Start with your own work')).toBeTruthy();
    expect(screen.getByText('Connect an app')).toBeTruthy();
    expect(screen.getByText('Try an example')).toBeTruthy();
    // The folder step is gone on purpose: no host can deliver its promise
    // yet (ENG-1852) — restore one when ENG-384/ENG-497 ship.
    expect(screen.queryByText('Point it at a folder')).toBeNull();
    expect(screen.getByText('0/3')).toBeTruthy();
  });

  it('hides the desktopOnly steps on web and counts only the visible ones', async () => {
    hostMock.isWeb = true;
    const { OnboardingChecklist } = await load();
    render(<OnboardingChecklist onStartChat={vi.fn()} />);

    expect(screen.getByText('Start with your own work')).toBeTruthy();
    expect(screen.getByText('Try an example')).toBeTruthy();
    expect(screen.queryByText('Connect an app')).toBeNull();
    expect(screen.getByText('0/2')).toBeTruthy();
  });

  it('completes at 2/2 on web once the own-work and example steps are done', async () => {
    hostMock.isWeb = true;
    const { OnboardingChecklist } = await load();
    const { completeStep } = await import('./onboardingStore');
    render(<OnboardingChecklist onStartChat={vi.fn()} />);

    // Home completes both when a message goes out from the own-work mode
    // or an example.
    await act(async () => { completeStep('bring-your-work'); });
    expect(screen.queryByText(/got the basics/)).toBeNull();
    await act(async () => { completeStep('see-it-work'); });

    expect(screen.getByText(/got the basics/)).toBeTruthy();
  });

  it('does not complete on desktop after only the two web-visible steps', async () => {
    const { OnboardingChecklist } = await load();
    const { completeStep } = await import('./onboardingStore');
    render(<OnboardingChecklist onStartChat={vi.fn()} />);

    await act(async () => { completeStep('bring-your-work'); completeStep('see-it-work'); });

    expect(screen.queryByText(/got the basics/)).toBeNull();
    expect(screen.getByText('2/3')).toBeTruthy();
  });

  it('has no role step, which answered with a question', async () => {
    const { OnboardingChecklist } = await load();
    render(<OnboardingChecklist onStartChat={vi.fn()} />);

    expect(screen.queryByText('Customize Cowork to your role')).toBeNull();
  });

  it('opens the own-work mode from the first row without sending or completing it', async () => {
    const { OnboardingChecklist } = await load();
    const onStartChat = vi.fn().mockResolvedValue(true);
    const onOpenOwnWork = vi.fn();
    const user = userEvent.setup();
    render(<OnboardingChecklist onStartChat={onStartChat} onOpenOwnWork={onOpenOwnWork} />);

    await user.click(screen.getByText('Start with your own work'));
    await user.click(screen.getByText('Start with your own work'));

    // Not done until something goes out from Home, so the row stays usable.
    expect(onOpenOwnWork).toHaveBeenCalledTimes(2);
    expect(onStartChat).not.toHaveBeenCalled();
    expect(analytics.trackOnboardingRowClicked).toHaveBeenCalledWith('bring-your-work');
    expect(analytics.sendWithStartVia).not.toHaveBeenCalled();
    expect(analytics.trackOnboardingStepCompleted).not.toHaveBeenCalled();
    expect(screen.getByText('0/3')).toBeTruthy();
  });

  it('starts one row at a time: another row does nothing while a chat is starting', async () => {
    const { OnboardingChecklist } = await load();
    let finish;
    const onStartChat = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    const onOpenOwnWork = vi.fn();
    const onOpenExamples = vi.fn();
    const user = userEvent.setup();
    render(<OnboardingChecklist onStartChat={onStartChat} onOpenOwnWork={onOpenOwnWork} onOpenExamples={onOpenExamples} />);

    await user.click(screen.getByText('Connect an app'));
    await user.click(screen.getByText('Start with your own work'));
    await user.click(screen.getByText('Try an example'));

    expect(onOpenOwnWork).not.toHaveBeenCalled();
    expect(onOpenExamples).not.toHaveBeenCalled();
    expect(analytics.trackOnboardingRowClicked).toHaveBeenCalledTimes(1);

    await act(async () => { finish(true); });
    await user.click(screen.getByText('Start with your own work'));
    expect(onOpenOwnWork).toHaveBeenCalledTimes(1);
  });

  it('opens the examples from the example row without sending or completing it', async () => {
    const { OnboardingChecklist } = await load();
    const onStartChat = vi.fn().mockResolvedValue(true);
    const onOpenExamples = vi.fn();
    const user = userEvent.setup();
    render(<OnboardingChecklist onStartChat={onStartChat} onOpenExamples={onOpenExamples} />);

    await user.click(screen.getByText('Try an example'));
    await user.click(screen.getByText('Try an example'));

    // Not done until an example goes out, so the row stays usable.
    expect(onOpenExamples).toHaveBeenCalledTimes(2);
    expect(onStartChat).not.toHaveBeenCalled();
    expect(screen.getByText('0/3')).toBeTruthy();
  });

  it('leaves a finished example step inert', async () => {
    const { OnboardingChecklist } = await load();
    const { completeStep } = await import('./onboardingStore');
    const onOpenExamples = vi.fn();
    const user = userEvent.setup();
    render(<OnboardingChecklist onStartChat={vi.fn()} onOpenExamples={onOpenExamples} />);

    await act(async () => { completeStep('see-it-work'); });
    await user.click(screen.getByText('Try an example'));

    expect(onOpenExamples).not.toHaveBeenCalled();
  });

  it('records the click, marks the start as the checklist, and reports the step once the chat starts', async () => {
    const { OnboardingChecklist } = await load();
    const onStartChat = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(<OnboardingChecklist onStartChat={onStartChat} />);

    await user.click(screen.getByText('Connect an app'));

    expect(analytics.trackOnboardingRowClicked).toHaveBeenCalledWith('connect-app');
    // The send goes through the start label, or it is read as a composer send.
    expect(analytics.sendWithStartVia).toHaveBeenCalledWith('checklist', expect.any(Function));
    expect(onStartChat).toHaveBeenCalledTimes(1);
    expect(analytics.trackOnboardingStepCompleted).toHaveBeenCalledWith('connect-app', 'checklist');
  });

  it('records the click but not a completion when the chat does not start', async () => {
    const { OnboardingChecklist } = await load();
    const user = userEvent.setup();
    render(<OnboardingChecklist onStartChat={vi.fn().mockResolvedValue(false)} />);

    await user.click(screen.getByText('Connect an app'));

    expect(analytics.trackOnboardingRowClicked).toHaveBeenCalledWith('connect-app');
    expect(analytics.trackOnboardingStepCompleted).not.toHaveBeenCalled();
  });

  it('records the example row click, which sends nothing and completes nothing', async () => {
    const { OnboardingChecklist } = await load();
    const user = userEvent.setup();
    render(<OnboardingChecklist onStartChat={vi.fn()} onOpenExamples={vi.fn()} />);

    await user.click(screen.getByText('Try an example'));

    expect(analytics.trackOnboardingRowClicked).toHaveBeenCalledWith('see-it-work');
    expect(analytics.sendWithStartVia).not.toHaveBeenCalled();
    expect(analytics.trackOnboardingStepCompleted).not.toHaveBeenCalled();
  });

  it('records nothing for a row that is already done', async () => {
    const { OnboardingChecklist } = await load();
    const { completeStep } = await import('./onboardingStore');
    const user = userEvent.setup();
    render(<OnboardingChecklist onStartChat={vi.fn().mockResolvedValue(true)} />);
    await act(async () => { completeStep('bring-your-work'); });

    await user.click(screen.getByText('Start with your own work'));

    expect(analytics.trackOnboardingRowClicked).not.toHaveBeenCalled();
  });
});
