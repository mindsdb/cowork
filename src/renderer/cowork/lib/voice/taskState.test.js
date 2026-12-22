import { describe, expect, it, vi } from 'vitest';
import { COMPACT_STEPS, HELP_GAVE_UP, MAX_INPUTS, compactState, createTaskState, describeTask, inputName, taskInputs } from './taskState';

const make = () => createTaskState({ text: 'start a Zoom call with Ana', inputs: { contact: 'Ana' }, app: 'zoom.us', now: () => 5 });

describe('createTaskState', () => {
  it('starts running at version 1 and tells listeners the old and new state', () => {
    const t = make();
    const heard = vi.fn();
    t.subscribe(heard);
    expect(t.get()).toMatchObject({ status: 'running', objective: { text: 'start a Zoom call with Ana', version: 1, inputs: { contact: 'Ana' }, app: 'zoom.us' } });
    const before = t.get();
    t.addStep({ action: 'click', target_label: 'Contacts', result: 'ok' });
    expect(heard).toHaveBeenCalledWith(t.get(), before);
    expect(t.get().steps).toEqual([{ n: 1, action: 'click', target_label: 'Contacts', result: 'ok' }]);
  });

  it('appends to or replaces the objective as a new version', () => {
    const t = make();
    t.setObjective({ text: 'with video off', append: true });
    expect(t.get().objective).toMatchObject({ text: 'start a Zoom call with Ana with video off', version: 2 });
    t.setObjective({ text: 'start a Zoom call with Bo', inputs: { contact: 'Bo' } });
    expect(t.get().objective).toMatchObject({ text: 'start a Zoom call with Bo', version: 3, inputs: { contact: 'Bo' } });
  });

  it('waits for a confirmation, and resolves with the answer', async () => {
    const t = make();
    const waiting = t.waitForConfirm('click "Meet"');
    expect(t.get()).toMatchObject({ status: 'waiting_confirm', note: 'click "Meet"' });
    expect(t.confirm(true)).toBe(true);
    await expect(waiting).resolves.toBe(true);
    expect(t.get().status).toBe('running');
    expect(t.confirm(true)).toBe(false);
  });

  it('a stop ends a wait with no, aborts, and only once', async () => {
    const t = make();
    const waiting = t.waitForConfirm('x');
    expect(t.stop()).toBe(true);
    await expect(waiting).resolves.toBe(false);
    expect(t.signal.aborted).toBe(true);
    expect(t.stop()).toBe(false);
    expect(t.finish('done').status).toBe('stopped');
  });
});

describe('input names (the server takes letters, digits, _ or -)', () => {
  it('cleans every name the way parseInputs always did, and keeps text values only', () => {
    expect(inputName(' log.file ')).toBe('log_file');
    expect(inputName('x'.repeat(50))).toHaveLength(40);
    expect(taskInputs({ 'terminal session': 'x', 'log.file': 'y', n: 3, list: ['a'], blank: ' ' })).toEqual({ terminal_session: 'x', log_file: 'y', n: '3' });
    expect(taskInputs({ 'a b': '1', a_b: '2' })).toEqual({ a_b: '2' });
    expect(Object.keys(taskInputs(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i}`, 'v']))))).toHaveLength(MAX_INPUTS);
  });

  it('holds wherever inputs enter: a new task, a rewrite, an answer to a question', () => {
    const t = createTaskState({ text: 'tail the log', inputs: { 'terminal session': 'x' } });
    t.setObjective({ inputs: { 'log.file': 'y' } });
    expect(Object.keys(t.get().objective.inputs)).toEqual(['terminal_session', 'log_file']);
    t.waitForHelp('Which folder?', { wants: 'the folder', setTimer: () => 0, clearTimer: () => {} });
    t.answerHelp('Downloads');
    expect(t.get().objective.inputs.the_folder).toBe('Downloads');
    expect(compactState(t.get()).inputs.every((n) => /^[\w-]{1,40}$/.test(n))).toBe(true);
  });
});

describe('compactState', () => {
  it('keeps the latest steps whole and counts the rest; input names only', () => {
    const t = make();
    for (let i = 0; i < COMPACT_STEPS + 3; i += 1) t.addStep({ action: 'scroll', target_label: 'List', result: 'ok' });
    const c = compactState(t.get());
    expect(c.steps).toHaveLength(COMPACT_STEPS);
    expect(c.steps[0]).toBe('4. scroll "List": ok');
    expect(c.earlier_steps).toBe('3 earlier steps');
    expect(c.inputs).toEqual(['contact']);
    expect(JSON.stringify(c)).not.toMatch(/"Ana"/);
  });
});

describe('describeTask', () => {
  it('says the task in a line', () => {
    const t = make();
    t.update({ observation: { app: 'zoom.us', window: 'Zoom', summary: '' } });
    t.addStep({ action: 'click', target_label: 'Contacts', result: 'ok' });
    expect(describeTask(t.get())).toBe('Computer task "start a Zoom call with Ana" in zoom.us: running, 1 steps. Last step: click "Contacts" (ok).');
  });
});

describe('waiting for help', () => {
  it("stops after a minute with no answer, saying how to go on; an answer in time goes on", async () => {
    let fire;
    const t = createTaskState({ text: 'x' });
    const waiting = t.waitForHelp('Where now?', { setTimer: (fn) => { fire = fn; return 1; }, clearTimer: () => {} });
    fire();
    expect(await waiting).toBe(false);
    expect(t.get()).toMatchObject({ status: 'stopped', note: HELP_GAVE_UP });
    const t2 = createTaskState({ text: 'x' });
    const cleared = vi.fn();
    const answered = t2.waitForHelp('Where now?', { setTimer: () => 7, clearTimer: cleared });
    t2.setObjective({ text: '(The person\'s help: the blue one)', append: true });
    expect(await answered).toBe(true);
    expect(cleared).toHaveBeenCalledWith(7);
  });
});
