import { describe, expect, it, vi } from 'vitest';
import { stopEverything, voiceWorkPending } from './stopKeys';

const tasks = (pending) => ({ pending: () => pending, stop: vi.fn() });

describe('Esc twice stops everything voice runs (the owner\'s "double ESC doesn\'t work")', () => {
  it('counts as pending: a plan or step, Anton\'s desktop do (tasks), a widget voice changes or makes, call work', () => {
    expect(voiceWorkPending({})).toBe(false);
    expect(voiceWorkPending({ tasks: tasks(false), generating: new Map(), updating: new Set(), callWork: { all: () => [] } })).toBe(false);
    expect(voiceWorkPending({ tasks: tasks(true) })).toBe(true);
    expect(voiceWorkPending({ generating: new Map([['t1', new Set()]]) })).toBe(true);
    expect(voiceWorkPending({ updating: new Set(['t2']) })).toBe(true);
    expect(voiceWorkPending({ callWork: { all: () => [{ taskId: 't3' }] } })).toBe(true);
  });
  it('a live idle call (between steps): the call ends, and the log says so', () => {
    const log = vi.fn();
    const endCall = vi.fn();
    const t = tasks(false);
    expect(stopEverything({ tasks: t, callRunning: true, endCall, log })).toEqual(['call']);
    expect(t.stop).toHaveBeenCalled();
    expect(endCall).toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith('stop_key', { press: 2, fired: true, stopped: 'call' });
    expect(log).toHaveBeenCalledWith('stopped', { reason: 'escape', what: 'call' });
  });
  it('during Anton\'s desktop do or a plan, with the call over: the work stops', () => {
    const t = tasks(true);
    expect(stopEverything({ tasks: t, callRunning: false })).toEqual(['plan']);
    expect(t.stop).toHaveBeenCalledWith('Stopped by Esc twice.');
  });
  it('during a widget generation or change: it fails with the reason, so the old widget stays', () => {
    const failWidget = vi.fn();
    expect(stopEverything({ tasks: tasks(false), widgetGoals: ['t1', 't1', 't2'], failWidget })).toEqual(['widgets:2']);
    expect(failWidget.mock.calls).toEqual([['t1', 'Stopped by Esc twice.'], ['t2', 'Stopped by Esc twice.']]);
  });
});
