import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  isDroppedStream, withoutDroppedRows, droppedError, stopReconnecting, historyEndsTurn,
  reconnectDelayMs, retryAt, waitToRetry, retryDroppedTurnsNow, isQuietReconnect, droppedTurnTakenOver,
  QUIET_RECONNECT_TRIES,
  UNFINISHED_TURN_TRIES,
  droppedRecoveryStep,
} from './droppedTurn';

describe('droppedTurn', () => {
  it('counts a lost connection as a drop, not a refused or failed turn', () => {
    expect(isDroppedStream({ code: 'stream_error' })).toBe(true);
    expect(isDroppedStream({ code: 'reconnect_error' })).toBe(true);
    expect(isDroppedStream({ code: 'interrupted' })).toBe(true);
    expect(isDroppedStream({ code: 'stalled' })).toBe(true);
    expect(isDroppedStream({ code: 'stalled', type: 'response.failed' })).toBe(false);
    expect(isDroppedStream({ code: 'stream_error', http_status: 502 })).toBe(false);
    expect(isDroppedStream({ code: 'rate_limited' })).toBe(false);
    expect(isDroppedStream(undefined)).toBe(false);
  });

  it('takes away only the rows the drop left', () => {
    const rows = [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'part', _dropped: true },
      { role: 'error', content: 'network error', _dropped: true, _reconnecting: true },
    ];
    expect(withoutDroppedRows(rows, rows[2])).toEqual([{ role: 'user', content: 'hi' }]);
    expect(droppedError({ messages: rows })?.content).toBe('network error');
    expect(droppedError({ messages: rows.slice(0, 2) })).toBeNull();
    expect(stopReconnecting(rows)[2]._reconnecting).toBe(false);
    expect(stopReconnecting(rows)[1]).toBe(rows[1]);
  });

  it("takes the latest drop's error, and only its own turn's rows go", () => {
    const rows = [
      { role: 'user', id: 'u1', content: 'first' },
      { role: 'assistant', content: 'part 1', _dropped: true, _userMessageId: 'u1' },
      { role: 'error', content: 'lost 1', _dropped: true, _userMessageId: 'u1' },
      { role: 'user', id: 'u2', content: 'second' },
      { role: 'assistant', content: 'part 2', _dropped: true, _userMessageId: 'u2' },
      { role: 'error', content: 'lost 2', _dropped: true, _userMessageId: 'u2' },
    ];
    const latest = droppedError({ messages: rows });
    expect(latest.content).toBe('lost 2');
    expect(withoutDroppedRows(rows, latest).map((m) => m.content)).toEqual(['first', 'part 1', 'lost 1', 'second']);
    // Without ids: the drop's rows after its turn's user message.
    const bare = rows.map(({ _userMessageId, ...m }) => m);
    expect(withoutDroppedRows(bare, droppedError({ messages: bare })).map((m) => m.content))
      .toEqual(['first', 'part 1', 'lost 1', 'second']);
    // An error no longer there changes nothing.
    expect(withoutDroppedRows(rows, { role: 'error' })).toBe(rows);
  });

  it('finds the end of the same turn in the history', () => {
    const history = [
      { role: 'user', id: 'u1' },
      { role: 'assistant', id: 'a1', _turnComplete: true },
      { role: 'user', id: 'u2' },
      { role: 'assistant', id: 'a2', _turnComplete: true },
    ];
    expect(historyEndsTurn(history, 'u2')).toBe(true);
    // An older turn's answer is not this one's.
    expect(historyEndsTurn(history, 'u1')).toBe(false);
    expect(historyEndsTurn(history.slice(0, 3), 'u2')).toBe(false);
    expect(historyEndsTurn([...history.slice(0, 3), { role: 'error' }], 'u2')).toBe(true);
    expect(historyEndsTurn(history, null)).toBe(false);
  });
});

describe('trying again after a drop', () => {
  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  });
  const hide = (hidden) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  };

  it('waits a few seconds at first, then at most half a minute, without end', () => {
    expect([0, 1, 2, 3, 4, 5, 50].map(reconnectDelayMs)).toEqual([2000, 4000, 8000, 15000, 30000, 30000, 30000]);
  });

  it('stamps when the next try starts on the drop\'s error only', () => {
    const rows = [{ role: 'error', _dropped: true, _reconnecting: true }, { role: 'error' }];
    expect(retryAt(rows, 123)).toEqual([{ role: 'error', _dropped: true, _reconnecting: true, _retryAt: 123 }, { role: 'error' }]);
  });

  it('counts the missed tries, and stays quiet until five have missed (ENG-6107)', () => {
    const [row] = retryAt([{ role: 'error', _dropped: true, _reconnecting: true }], 9, 4);
    expect(row).toMatchObject({ _retryAt: 9, _tries: 4 });
    expect(isQuietReconnect(row)).toBe(true);
    expect(QUIET_RECONNECT_TRIES).toBe(5);
    expect(isQuietReconnect({ ...row, _tries: 5 })).toBe(false);
    expect(isQuietReconnect({ ...row, _reconnecting: false })).toBe(false);
    expect(isQuietReconnect({ role: 'error', _reconnecting: true })).toBe(false);
  });

  it('knows when a newer question took the conversation over', () => {
    const error = { role: 'error', _dropped: true };
    expect(droppedTurnTakenOver([{ role: 'user' }, error], error)).toBe(false);
    expect(droppedTurnTakenOver([{ role: 'user' }, error, { role: 'user' }], error)).toBe(true);
  });

  it.each(['focus', 'pageshow', 'online'])('tries at once when the window gets %s', async (name) => {
    vi.useFakeTimers();
    let done = false;
    waitToRetry(30000).then(() => { done = true; });
    window.dispatchEvent(new Event(name));
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
  });

  it('tries on time, at once on Try now, and not while the app is in the background', async () => {
    vi.useFakeTimers();
    let done = false;
    waitToRetry(5000).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(4999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);

    done = false;
    waitToRetry(30000).then(() => { done = true; });
    retryDroppedTurnsNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);

    done = false;
    waitToRetry(2000).then(() => { done = true; });
    hide(true);
    await vi.advanceTimersByTimeAsync(60000);
    expect(done).toBe(false);
    hide(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
  });
});

describe('droppedRecoveryStep', () => {
  it('stops once the error is gone or a stream here reached the turn', () => {
    expect(droppedRecoveryStep({ errorShown: false, streamHere: false, busyHere: false })).toBe('done');
    expect(droppedRecoveryStep({ errorShown: true, streamHere: true, busyHere: true })).toBe('done');
  });

  it('waits for the next try while a Stop, a delete or another recovery holds the turn, never giving up with the error up', () => {
    expect(droppedRecoveryStep({ errorShown: true, streamHere: false, busyHere: true })).toBe('wait');
  });

  it('carries on otherwise', () => {
    expect(droppedRecoveryStep({ errorShown: true, streamHere: false, busyHere: false })).toBe('try');
  });

  it('gives a turn without an ending ten tries', () => {
    expect(UNFINISHED_TURN_TRIES).toBe(10);
  });
});

