// A dropped connection first reads as a calm "Getting the latest updates"
// while App's recoverDroppedTurn quietly reaches the turn (ENG-6107). Once its
// quiet tries have missed, the error counts down to the next try, and Try now
// asks for it at once (recoverDroppedTurn listens).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const hostMock = vi.hoisted(() => ({
  host: {
    isElectron: true,
    isMac: () => false,
    getApiOrigin: () => 'http://localhost:1',
    isLocalApiOrigin: () => false,
    openPath: vi.fn(),
    openExternal: vi.fn(),
  },
  getAccessToken: vi.fn(async () => null),
  isElectron: true,
  isWeb: false,
}));
vi.mock('../../platform/host', () => hostMock);

import ChatView, { secondsUntil } from './ChatView';

const task = (error) => ({
  id: 'conv-a',
  title: 'Alpha task',
  status: 'error',
  messages: [{ role: 'user', content: 'make a deck' }, { role: 'error', content: 'Load failed', code: 'stream_error', ...error }],
});

afterEach(() => vi.useRealTimers());

describe('a dropped connection\'s error', () => {
  it('reads as getting the latest updates, not an error, while the first tries run', () => {
    render(<ChatView task={task({ _dropped: true, _reconnecting: true, _retryAt: Date.now() + 2000, _tries: 4 })} />);
    expect(screen.getByText('Getting the latest updates').closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByText('Load failed')).toBeNull();
    expect(screen.queryByText('Something went wrong')).toBeNull();
  });

  it('shows the error once it stops trying, even before the quiet tries ran out', () => {
    render(<ChatView task={task({ _dropped: true, _reconnecting: false, _tries: 1 })} />);
    expect(screen.getByText('Load failed')).toBeInTheDocument();
    expect(screen.queryByText(/Getting the latest updates/)).toBeNull();
  });

  it('counts down to the next try, and Try now asks for it at once', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const asked = vi.fn();
    window.addEventListener('cowork:retry-dropped-turn', asked);
    render(<ChatView task={task({ _dropped: true, _reconnecting: true, _retryAt: 1_000_000 + 5000, _tries: 5 })} />);
    expect(screen.getByText(/Trying again in 5 seconds/)).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(2000); });
    expect(screen.getByText(/Trying again in 3 seconds/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try now' }));
    expect(asked).toHaveBeenCalledOnce();
    window.removeEventListener('cowork:retry-dropped-turn', asked);
  });

  it('says it is reconnecting while a try is under way', () => {
    render(<ChatView task={task({ _dropped: true, _reconnecting: true, _retryAt: null, _tries: 5 })} />);
    expect(screen.getByText(/Trying to reconnect/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try now' })).toBeNull();
  });

  it('rounds the wait up to whole seconds', () => {
    expect([secondsUntil(5000, 0), secondsUntil(4001, 0), secondsUntil(0, 10)]).toEqual([5, 5, 0]);
  });
});
