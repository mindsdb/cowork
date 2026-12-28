import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const api = vi.hoisted(() => ({
  fetchSchedules: vi.fn(),
  createSchedule: vi.fn(),
  updateSchedule: vi.fn(),
  deleteSchedule: vi.fn(),
  pauseSchedule: vi.fn(),
  resumeSchedule: vi.fn(),
}));
vi.mock('../api', () => api);
const analytics = vi.hoisted(() => ({ trackScheduleCreated: vi.fn() }));
vi.mock('../lib/analytics', () => analytics);

import { useSchedules } from './useSchedules';
import { isAnswerScheduled, markAnswerScheduled } from '../lib/scheduledAnswers';

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  api.fetchSchedules.mockResolvedValue({ schedules: [], runs_index: {} });
  api.createSchedule.mockResolvedValue();
  api.updateSchedule.mockResolvedValue();
  api.deleteSchedule.mockResolvedValue();
  api.pauseSchedule.mockResolvedValue();
  api.resumeSchedule.mockResolvedValue();
});

describe('useSchedules', () => {
  it('starts empty', () => {
    const { result } = renderHook(() => useSchedules());
    expect(result.current.scheduled).toEqual([]);
  });

  it('refreshSchedules loads the list and returns it', async () => {
    api.fetchSchedules.mockResolvedValue({ schedules: [{ id: 's1' }], runs_index: { c1: 's1' } });
    const { result } = renderHook(() => useSchedules());
    let ret;
    await act(async () => { ret = await result.current.refreshSchedules(); });
    expect(ret).toEqual([{ id: 's1' }]);
    expect(result.current.scheduled).toEqual([{ id: 's1' }]);
    // The list carries no per-run map; conversations name their schedule.
    expect(result.current).not.toHaveProperty('scheduleRunsIndex');
  });

  it('refreshSchedules tolerates a response missing the arrays', async () => {
    api.fetchSchedules.mockResolvedValue({});
    const { result } = renderHook(() => useSchedules());
    await act(async () => { await result.current.refreshSchedules(); });
    expect(result.current.scheduled).toEqual([]);
  });

  it('refreshSchedules keeps the last known list when the read fails', async () => {
    api.fetchSchedules.mockResolvedValueOnce({ schedules: [{ id: 's1', running: true }], runs_index: {} });
    const { result } = renderHook(() => useSchedules());
    await act(async () => { await result.current.refreshSchedules(); });
    api.fetchSchedules.mockResolvedValueOnce(null);
    let ret;
    await act(async () => { ret = await result.current.refreshSchedules(); });
    expect(ret).toBeNull();
    expect(result.current.scheduled).toEqual([{ id: 's1', running: true }]);
  });

  it('signals a failed read even when the cached list is empty', async () => {
    api.fetchSchedules.mockResolvedValueOnce(null);
    const { result } = renderHook(() => useSchedules());
    await act(async () => { expect(await result.current.refreshSchedules()).toBeNull(); });
    expect(result.current.scheduled).toEqual([]);
  });

  it('ignores a poll that arrives after deletion, including in the fallback cache', async () => {
    const { result } = renderHook(() => useSchedules());
    let finish;
    api.fetchSchedules.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const poll = result.current.refreshSchedules();
    await act(async () => { await result.current.handleDeleteSchedule('old'); });
    await act(async () => {
      finish({ schedules: [{ id: 'old' }] });
      expect(await poll).toBeNull();
    });
    expect(result.current.scheduled).toEqual([]);
    api.fetchSchedules.mockResolvedValueOnce(null);
    await act(async () => { await result.current.refreshSchedules(); });
    expect(result.current.scheduled).toEqual([]);
  });

  it('handleCreateSchedule creates then refreshes the list', async () => {
    api.fetchSchedules.mockResolvedValue({ schedules: [{ id: 'new' }], runs_index: {} });
    const { result } = renderHook(() => useSchedules());
    await act(async () => { await result.current.handleCreateSchedule({ cron: '* * * * *' }); });
    expect(api.createSchedule).toHaveBeenCalledWith({ cron: '* * * * *' });
    expect(api.fetchSchedules).toHaveBeenCalled();
    expect(result.current.scheduled).toEqual([{ id: 'new' }]);
  });

  it('update / delete / pause / resume each delegate to the API then refresh', async () => {
    const { result } = renderHook(() => useSchedules());
    await act(async () => { await result.current.handleUpdateSchedule('s1', { enabled: false }); });
    expect(api.updateSchedule).toHaveBeenCalledWith('s1', { enabled: false });
    await act(async () => { await result.current.handleDeleteSchedule('s1'); });
    expect(api.deleteSchedule).toHaveBeenCalledWith('s1');
    await act(async () => { await result.current.handlePauseSchedule('s1'); });
    expect(api.pauseSchedule).toHaveBeenCalledWith('s1');
    await act(async () => { await result.current.handleResumeSchedule('s1'); });
    expect(api.resumeSchedule).toHaveBeenCalledWith('s1');
    // every mutation refreshes so the list reflects the server
    expect(api.fetchSchedules).toHaveBeenCalledTimes(4);
  });

  it('offers an answer its schedule again once that schedule is deleted, not when the delete fails', async () => {
    markAnswerScheduled('t1:m:a1', 's1');
    const { result } = renderHook(() => useSchedules());
    api.deleteSchedule.mockRejectedValueOnce(new Error('nope'));
    await act(async () => { await expect(result.current.handleDeleteSchedule('s1')).rejects.toThrow('nope'); });
    expect(isAnswerScheduled('t1:m:a1')).toBe(true);
    await act(async () => { await result.current.handleDeleteSchedule('s1'); });
    expect(isAnswerScheduled('t1:m:a1')).toBe(false);
  });
});

describe('useSchedules usage event', () => {
  it('counts a created schedule with where it started and its cadence, never its prompt', async () => {
    analytics.trackScheduleCreated.mockClear();
    const { result } = renderHook(() => useSchedules());
    await act(async () => {
      await result.current.handleCreateSchedule({ title: 'Morning brief', prompt: 'Summarize my inbox', cadence: 'weekdays' }, 'scheduled_page');
    });
    expect(analytics.trackScheduleCreated).toHaveBeenCalledExactlyOnceWith({ from: 'scheduled_page', cadence: 'weekdays' });
  });

  it('counts nothing when the server refuses the schedule', async () => {
    analytics.trackScheduleCreated.mockClear();
    api.createSchedule.mockRejectedValue(new Error('next run is in the past'));
    const { result } = renderHook(() => useSchedules());
    await act(async () => {
      await expect(result.current.handleCreateSchedule({ cadence: 'once' }, 'answer')).rejects.toThrow('next run is in the past');
    });
    expect(analytics.trackScheduleCreated).not.toHaveBeenCalled();
  });
});
