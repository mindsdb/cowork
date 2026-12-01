import { describe, expect, it, vi } from 'vitest';
import { stopScheduleRun } from './stopScheduleRun';

function deps(runs, { fetchFails = false, cancelResult = { status: 'ok' } } = {}) {
  return {
    fetchRuns: vi.fn(async () => {
      if (fetchFails) throw new Error('offline');
      return { runs };
    }),
    cancel: vi.fn(async () => cancelResult),
    refresh: vi.fn(async () => {}),
  };
}

describe('stopScheduleRun', () => {
  it('cancels the running run’s conversation and refreshes', async () => {
    const d = deps([{ status: 'running', conversationId: 'c1' }]);
    await stopScheduleRun('s1', d);
    expect(d.fetchRuns).toHaveBeenCalledWith('s1', { limit: 5, strict: true });
    expect(d.cancel).toHaveBeenCalledWith('c1');
    expect(d.refresh).toHaveBeenCalled();
  });

  it('says so when the run has no conversation to stop yet', async () => {
    const d = deps([{ status: 'running', conversationId: null }]);
    await expect(stopScheduleRun('s1', d)).rejects.toThrow('The run is still starting');
    expect(d.cancel).not.toHaveBeenCalled();
  });

  it('waits for a claimed run to start its turn, even once it has a conversation', async () => {
    const d = deps([{ status: 'running', phase: 'claimed', conversationId: 'c1' }]);
    await expect(stopScheduleRun('s1', d)).rejects.toThrow('The run is still starting');
    expect(d.cancel).not.toHaveBeenCalled();
  });

  it('says so when the runs can’t be read', async () => {
    const d = deps([], { fetchFails: true });
    await expect(stopScheduleRun('s1', d)).rejects.toThrow('Couldn’t reach the server');
    expect(d.cancel).not.toHaveBeenCalled();
  });

  it('says so when the cancel fails', async () => {
    const d = deps([{ status: 'running', conversationId: 'c1' }], { cancelResult: { status: 'error' } });
    await expect(stopScheduleRun('s1', d)).rejects.toThrow('Couldn’t stop the run');
  });

  const executing = { id: 'r1', phase: 'executing', status: 'running', conversationId: 'c1' };

  it.each([{ status: 'gone' }, { status: 'ok', cancelled: false }])(
    'asks for a retry when cancellation misses the turn (%j) and the run is still active',
    async (cancelResult) => {
      const d = deps([executing], { cancelResult });
      await expect(stopScheduleRun('s1', d)).rejects.toThrow('Couldn’t stop the run. Try again.');
      expect(d.fetchRuns).toHaveBeenCalledTimes(2);
      expect(d.cancel).toHaveBeenCalledTimes(1);
      expect(d.refresh).toHaveBeenCalledOnce();
    },
  );

  it('accepts a missed cancellation when the original run ended and a successor started', async () => {
    const d = deps([executing], { cancelResult: { status: 'gone' } });
    d.fetchRuns.mockResolvedValueOnce({ runs: [executing] }).mockResolvedValueOnce({
      runs: [{ ...executing, id: 'r2', conversationId: 'c2' }, { ...executing, status: 'success', phase: 'finished' }],
    });
    await stopScheduleRun('s1', d);
    expect(d.fetchRuns).toHaveBeenCalledTimes(2);
    expect(d.cancel).toHaveBeenCalledExactlyOnceWith('c1');
    expect(d.refresh).toHaveBeenCalledOnce();
  });

  it('reports a missed cancellation when the original run is absent from the follow-up page', async () => {
    const d = deps([], { cancelResult: { status: 'gone' } });
    d.fetchRuns.mockResolvedValueOnce({ runs: [executing] });
    await expect(stopScheduleRun('s1', d)).rejects.toThrow('Couldn’t stop the run');
  });

  it('just refreshes when the run already ended', async () => {
    const d = deps([{ status: 'success', conversationId: 'c1' }]);
    await stopScheduleRun('s1', d);
    expect(d.cancel).not.toHaveBeenCalled();
    expect(d.refresh).toHaveBeenCalled();
  });
});
