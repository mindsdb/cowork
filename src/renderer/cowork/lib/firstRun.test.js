import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import { FIRST_TASK_KEY, isFirstRun, useFirstRun } from './firstRun';

const memory = (seed = {}) => {
  const data = { ...seed };
  return { getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = String(v); }, data };
};

describe('isFirstRun (ENG-5349)', () => {
  it('is a loaded, empty task list on a device that never saw a first task', () => {
    expect(isFirstRun({ tasks: [], tasksStatus: 'ready' })).toBe(true);
  });
  it('is not while the list loads or after it failed, so nothing flickers', () => {
    expect(isFirstRun({ tasks: [], tasksStatus: 'loading' })).toBe(false);
    expect(isFirstRun({ tasks: [], tasksStatus: 'failed' })).toBe(false);
  });
  it('is not once there is a task, or once one was seen here', () => {
    expect(isFirstRun({ tasks: [{ id: 't1' }], tasksStatus: 'ready' })).toBe(false);
    expect(isFirstRun({ tasks: [], tasksStatus: 'ready', started: true })).toBe(false);
  });
});

describe('useFirstRun', () => {
  it('ends with the first task and stays ended after every task is deleted', () => {
    const storage = memory();
    const { result, rerender } = renderHook((props) => useFirstRun(props, storage), {
      initialProps: { tasks: [], tasksStatus: 'ready' },
    });
    expect(result.current).toBe(true);

    rerender({ tasks: [{ id: 't1' }], tasksStatus: 'ready' });
    expect(result.current).toBe(false);
    expect(storage.data[FIRST_TASK_KEY]).toBe('1');

    rerender({ tasks: [], tasksStatus: 'ready' });
    expect(result.current).toBe(false);
  });

  it('remembers a first task from an earlier visit on this device', () => {
    const { result } = renderHook(() => useFirstRun({ tasks: [], tasksStatus: 'ready' }, memory({ [FIRST_TASK_KEY]: '1' })));
    expect(result.current).toBe(false);
  });
});
