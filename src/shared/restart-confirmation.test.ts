import { describe, expect, it } from 'vitest';
import { needsRestartConfirmation, restartConfirmationCopy } from './restart-confirmation';

describe('needsRestartConfirmation', () => {
  it('recognises the confirmation report and nothing else', () => {
    expect(needsRestartConfirmation({ confirm: true, runningTasks: 2 })).toBe(true);
    expect(needsRestartConfirmation({ confirm: true, runningTasks: null })).toBe(true);
    expect(needsRestartConfirmation({ confirm: true, runningTasks: 0, terminalJobs: 1 })).toBe(true);
    // The legacy contract: a boolean from main, or from a shell older than this.
    expect(needsRestartConfirmation(true)).toBe(false);
    expect(needsRestartConfirmation(false)).toBe(false);
    expect(needsRestartConfirmation(undefined)).toBe(false);
    expect(needsRestartConfirmation({ confirm: false })).toBe(false);
  });
});

describe('restartConfirmationCopy', () => {
  const TASKS_BODY = 'Restarting stops the tasks mid-answer. You can restart later from Settings or the update banner.';
  const ONE_TERMINAL = 'A terminal tab is running a command. Restarting stops it.';

  it('names the count, in the singular for one task', () => {
    expect(restartConfirmationCopy({ runningTasks: 2 }).title).toBe('Stop 2 running tasks and restart?');
    expect(restartConfirmationCopy({ runningTasks: 1 }).title).toBe('Stop 1 running task and restart?');
    expect(restartConfirmationCopy({ runningTasks: 2 }).body).toEqual([TASKS_BODY]);
  });

  it('says so when the count is unknown instead of guessing', () => {
    const copy = restartConfirmationCopy({ runningTasks: null });
    expect(copy.title).toBe('Restart now?');
    expect(copy.body).toHaveLength(1);
    expect(copy.body[0]).toMatch(/cannot tell/);
  });

  it('asks about terminal tabs alone when no task runs, in the singular for one', () => {
    expect(restartConfirmationCopy({ runningTasks: 0, terminalJobs: 1 })).toMatchObject({
      title: 'Restart now?',
      body: [ONE_TERMINAL],
    });
    expect(restartConfirmationCopy({ runningTasks: 0, terminalJobs: 3 }).body).toEqual([
      '3 terminal tabs are running a command. Restarting stops them.',
    ]);
  });

  it('puts the terminal tabs before a known task count, so the advice to restart later comes last', () => {
    expect(restartConfirmationCopy({ runningTasks: 2, terminalJobs: 1 })).toMatchObject({
      title: 'Stop 2 running tasks and restart?',
      body: [ONE_TERMINAL, TASKS_BODY],
    });
  });

  it('adds the terminal tabs after an unknown task count', () => {
    const unknown = restartConfirmationCopy({ runningTasks: null, terminalJobs: 1 });
    expect(unknown.title).toBe('Restart now?');
    expect(unknown.body).toHaveLength(2);
    expect(unknown.body[0]).toMatch(/cannot tell/);
    expect(unknown.body[1]).toBe(ONE_TERMINAL);
  });

  it('names no terminal tab for a report without the count, as an older shell sends', () => {
    expect(restartConfirmationCopy({ runningTasks: 2 }).body).toEqual([TASKS_BODY]);
    expect(restartConfirmationCopy({ runningTasks: 2, terminalJobs: 0 }).body).toEqual([TASKS_BODY]);
  });

  it('always offers Restart anyway and Cancel', () => {
    for (const runningTasks of [0, 1, 5, null]) {
      for (const terminalJobs of [undefined, 0, 2]) {
        const copy = restartConfirmationCopy({ runningTasks, terminalJobs });
        expect(copy.confirmLabel).toBe('Restart anyway');
        expect(copy.cancelLabel).toBe('Cancel');
      }
    }
  });
});
