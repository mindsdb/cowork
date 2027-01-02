import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PauseStopButton, STOP_SETTLES_MS, type PauseStopButtonProps } from './PauseStopButton';
import { factoryLaunch } from '../../platform/host';
import { useStopRequests, type StopRequests } from './useStopNow';

const PAUSE: PauseStopButtonProps['button'] = { kind: 'pause' };
const STOP: PauseStopButtonProps['button'] = { kind: 'stop', options: { interruptPending: true } };

function requestsOf(state: StopRequests['state'] = 'ready', verb: StopRequests['verb'] = 'pause') {
  return { state, verb, pause: vi.fn(async () => {}), stop: vi.fn(async () => {}) } satisfies StopRequests;
}

const buttonOf = (button: PauseStopButtonProps['button'], requests: StopRequests, props: Partial<PauseStopButtonProps> = {}) =>
  <PauseStopButton button={button} name="Build" requests={requests} {...props} />;

beforeEach(() => { vi.useFakeTimers({ toFake: ['performance'] }); });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

describe('PauseStopButton', () => {
  it("names the agent, says what the press does, and Pause asks for the agent's note", () => {
    const requests = requestsOf();
    render(buttonOf(PAUSE, requests));
    const button = screen.getByRole('button', { name: 'Pause Build' });
    expect(button).toHaveTextContent(/^Pause$/);
    expect(button).toHaveAccessibleDescription('Stops its turn, writes a note on where it is, then pauses. You can resume it any time.');
    fireEvent.click(button);
    expect(requests.pause).toHaveBeenCalledOnce();
    expect(requests.stop).not.toHaveBeenCalled();
  });

  it.each([
    ['one that interrupts a waiting Stop', { interruptPending: true }],
    ['one with Ctrl+C', { force: true }],
  ])('sends the options of its Stop at once where it never showed Pause: %s', (_case, options) => {
    const requests = requestsOf();
    render(buttonOf({ kind: 'stop', options }, requests));
    const button = screen.getByRole('button', { name: 'Stop Build' });
    expect(button).toHaveTextContent(/^Stop$/);
    expect(button).toHaveAccessibleDescription('Ends it at once, without a note.');
    fireEvent.click(button);
    expect(requests.stop).toHaveBeenCalledExactlyOnceWith(options);
    expect(requests.pause).not.toHaveBeenCalled();
  });

  it("stays one button that keeps the focus, and ignores presses for a second after Stop takes Pause's place", () => {
    const requests = requestsOf();
    const view = render(buttonOf(PAUSE, requests));
    const button = screen.getByRole('button', { name: 'Pause Build' });
    button.focus();
    wait(5000);
    view.rerender(buttonOf(STOP, requests));
    expect(screen.getByRole('button', { name: 'Stop Build' })).toBe(button);
    expect(button).toHaveFocus();
    fireEvent.click(button);
    wait(STOP_SETTLES_MS - 1);
    /* A redraw meanwhile starts no new second. */
    view.rerender(buttonOf({ ...STOP }, requests));
    fireEvent.click(button);
    expect(requests.stop).not.toHaveBeenCalled();
    wait(1);
    fireEvent.click(button);
    expect(requests.stop).toHaveBeenCalledExactlyOnceWith({ interruptPending: true });
    expect(requests.pause).not.toHaveBeenCalled();
  });

  it('takes the first press of Enter or Space and none of the repeats while the key is held', () => {
    render(buttonOf(PAUSE, requestsOf()));
    const button = screen.getByRole('button', { name: 'Pause Build' });
    /* fireEvent answers false once the handler prevented the browser's own press. */
    for (const key of ['Enter', ' ']) {
      expect(fireEvent.keyDown(button, { key, repeat: true }), key).toBe(false);
    }
    expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(button, { key: 'Tab', repeat: true })).toBe(true);
  });

  /* Desktop main answers a Pause once the agent's turn stopped, and the row reads Pausing before that. */
  it("stops the agent while the Pause's own request is still on its way, and is off while the Stop's is", () => {
    const view = render(buttonOf(STOP, requestsOf('sending', 'pause')));
    const button = screen.getByRole('button', { name: 'Stop Build' });
    expect(button).not.toHaveAttribute('aria-disabled', 'true');
    view.rerender(buttonOf(STOP, requestsOf('sending', 'stop')));
    expect(button).toHaveAttribute('aria-disabled', 'true');
  });

  /* A row can offer Pause again before its Stop's request ends. */
  it("is off as Pause while the Stop's request is still on its way, and sends nothing", () => {
    const requests = requestsOf('sending', 'stop');
    render(buttonOf(PAUSE, requests));
    const button = screen.getByRole('button', { name: 'Pause Build' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button);
    expect(requests.pause).not.toHaveBeenCalled();
  });

  it("keeps the Stop's own state when the Pause's request ends after it began", async () => {
    let endPause!: (accepted: boolean) => void;
    let endStop!: (accepted: boolean) => void;
    vi.spyOn(factoryLaunch, 'stop').mockReturnValue(new Promise(done => { endPause = done; }));
    vi.spyOn(factoryLaunch, 'stopNow').mockReturnValue(new Promise(done => { endStop = done; }));
    const { result } = renderHook(() => useStopRequests('build'));
    act(() => { void result.current.pause(); });
    act(() => { void result.current.stop(); });
    await act(async () => { endPause(false); });
    expect([result.current.state, result.current.verb]).toEqual(['sending', 'stop']);
    await act(async () => { endStop(true); });
    expect([result.current.state, result.current.verb]).toEqual(['accepted', 'stop']);
  });

  it('is off while its request is on its way, and while its caller turns it off, and keeps the focus', () => {
    const view = render(buttonOf(PAUSE, requestsOf()));
    const button = screen.getByRole('button', { name: 'Pause Build' });
    button.focus();
    for (const [state, disabled] of [['sending', false], ['ready', true]] as const) {
      const requests = requestsOf(state);
      view.rerender(buttonOf(PAUSE, requests, { disabled }));
      /* The browser takes the focus from a button with the native attribute. */
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).not.toHaveAttribute('disabled');
      expect(button).toHaveFocus();
      fireEvent.click(button);
      expect(requests.pause).not.toHaveBeenCalled();
    }
    view.rerender(buttonOf(PAUSE, requestsOf('accepted')));
    expect(button).not.toHaveAttribute('aria-disabled', 'true');
  });
});
