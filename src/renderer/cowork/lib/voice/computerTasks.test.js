import { describe, expect, it, vi } from 'vitest';
import { createComputerTasks, isOwnApp, itemLines, taskResult } from './computerTasks';

// The helper's table as main observes it: one "Meet" button.
const OBS = {
  frame: { seq: 1, jpeg_b64: null },
  elements: { app: 'zoom.us', table_id: 't1', items: [{ n: 1, role: 'button', name: 'Meet', value: '', enabled: true, focused: false, path: '', x: 1, y: 1 }] },
};
const call = (name, args = {}) => ({
  tool_calls: [{ id: 'x', name, arguments: args, p: 0.9 }],
  act: name === 'click' ? { frame_seq: 1, table_id: 't1', commands: [{ op: 'el_press', n: 1 }] } : null,
});

function setup(decide) {
  const nav = vi.fn(async (op) => (op === 'observe' ? { observation: OBS, window_title: 'Zoom', read_ms: 30 } : { ok: true, label: 'Meet' }));
  const tell = vi.fn(() => true);
  // "Sending, posting or calling" turned on, so a call asks.
  const askBefore = () => ({ delete: true, buy: false, send: true });
  const tasks = createComputerTasks({ nav, decide, openApp: vi.fn(), tell, endCall: vi.fn(), askBefore });
  return { tasks, nav, tell };
}

describe('createComputerTasks', () => {
  it('call_contact starts the executor on a Zoom call goal and answers at once', async () => {
    const { tasks, nav } = setup(vi.fn().mockResolvedValueOnce(call('click', { target: 'c1' })).mockResolvedValue(call('done')));
    const said = tasks.callContact({ name: 'Sam' });
    expect(said).toMatch(/^Started on the computer in zoom.us: start a Zoom video call with Sam\./);
    const t = tasks.current();
    expect(t.get().objective).toMatchObject({ app: 'zoom.us', inputs: { contact: 'Sam' } });
    // A call waits for the person before its click.
    await vi.waitFor(() => expect(t.get().status).toBe('waiting_confirm'));
    expect(nav.mock.calls.some((c) => c[0] === 'act_body')).toBe(false);
    expect(tasks.state()).toMatchObject({ status: 'waiting_confirm', note: 'Meet Sam?' });
    // The voice model saying "confirmed" answers nothing: the question waits.
    expect(tasks.operate({ goal: 'start a Zoom video call with Sam', confirmed: true })).toMatch(/^That waits for the person's own yes or no/);
    expect(t.get().status).toBe('waiting_confirm');
    expect(nav.mock.calls.some((c) => c[0] === 'act_body')).toBe(false);
    // The person's own yes (the intent router) resumes it.
    await tasks.heard('yes, go ahead');
    await vi.waitFor(() => expect(nav).toHaveBeenCalledWith('act_body', expect.anything()));
    await vi.waitFor(() => expect(t.get().status).toBe('done'));
    expect(tasks.state()).toBeNull();
  });

  it("an operator's confirmed: true at the start skips nothing: the risky click still asks, once", async () => {
    const { tasks, nav } = setup(vi.fn().mockResolvedValueOnce(call('click', { target: 'c1' })).mockResolvedValue(call('done')));
    tasks.callContact({ name: 'Sam', confirmed: true });
    const t = tasks.current();
    await vi.waitFor(() => expect(t.get().status).toBe('waiting_confirm'));
    expect(nav.mock.calls.some((c) => c[0] === 'act_body')).toBe(false);
    t.confirm(true);
    await vi.waitFor(() => expect(t.get().status).toBe('done'));
    expect(nav.mock.calls.filter((c) => c[0] === 'confirm')).toHaveLength(1);
  });

  it('on web, a computer request ends at once with no read, decision, act or frame', async () => {
    const nav = vi.fn(async () => ({ error: 'That only works in the desktop app on a Mac.' }));
    const decide = vi.fn();
    const tasks = createComputerTasks({ nav, decide, openApp: null, tell: vi.fn(() => true), endCall: vi.fn() });
    tasks.operate({ goal: 'turn on dark mode', app: 'System Settings' });
    const t = tasks.current();
    await vi.waitFor(() => expect(t.get().status).toBe('failed'));
    expect(t.get().note).toBe('That only works in the desktop app on a Mac.');
    expect(nav.mock.calls.map((c) => c[0])).toEqual(['observe']);
    expect(decide).not.toHaveBeenCalled();
  });

  it.each([
    ['open Cowork', ''], ['go back to the app', ''], ['show me what you did', ''], ['show me', ''], ['open MindsHub', ''], ['do it', 'Cowork'],
  ])('%j (app %j) brings this app to the front through main, never a task on the helper', async (goal, app) => {
    const nav = vi.fn();
    const showApp = vi.fn(async () => 'MindsHub Cowork is in front.');
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(), endCall: vi.fn(), showApp });
    await expect(tasks.operate({ goal, app })).resolves.toBe('MindsHub Cowork is in front.');
    expect(showApp).toHaveBeenCalledTimes(1);
    expect(nav).not.toHaveBeenCalled();
    expect(tasks.current()).toBeNull();
  });

  it('knows what a person calls this app', () => {
    for (const name of ['Cowork', 'MindsHub Cowork', 'the app', 'Anton', 'Cowork.app']) expect(isOwnApp(name)).toBe(true);
    for (const name of ['Zoom', 'Notes', 'coworking space', '']) expect(isOwnApp(name)).toBe(false);
  });

  it('brings this app to the front with the result when a task ends, unless the task was to show another app', async () => {
    const showApp = vi.fn();
    const make = (decide) => createComputerTasks({ nav: vi.fn(async (op) => (op === 'observe' ? { observation: OBS, window_title: 'Zoom', read_ms: 30 } : { ok: true, label: 'Meet' })), decide, openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), showApp });
    const a = make(vi.fn(async () => call('done')));
    a.operate({ goal: 'turn on dark mode', app: 'System Settings' });
    await vi.waitFor(() => expect(showApp).toHaveBeenCalledTimes(1));
    const b = make(vi.fn(async () => call('done')));
    b.operate({ goal: 'open my Downloads folder', app: 'Finder' });
    await vi.waitFor(() => expect(b.current().get().status).toBe('done'));
    await Promise.resolve();
    expect(showApp).toHaveBeenCalledTimes(1);
    const c = make(vi.fn(async () => { throw new Error('409'); }));
    c.operate({ goal: 'open my Downloads folder', app: 'Finder' });
    await vi.waitFor(() => expect(showApp).toHaveBeenCalledTimes(2));
  });

  it('reports what a finished task did: objective, app, outcome', async () => {
    const onFinished = vi.fn();
    const tasks = createComputerTasks({ nav: vi.fn(async (op) => (op === 'observe' ? { observation: OBS, window_title: 'Zoom', read_ms: 30 } : { ok: true })), decide: vi.fn(async () => { throw new Error('409'); }), openApp: vi.fn(), tell: vi.fn(), endCall: vi.fn(), onFinished });
    expect(tasks.operate({ goal: 'start a meeting', app: 'zoom.us' })).toMatch(/^Started on the computer in zoom.us: start a meeting\./);
    await vi.waitFor(() => expect(onFinished).toHaveBeenCalled());
    const [result, id] = onFinished.mock.calls[0];
    expect(result).toMatchObject({ objective: 'start a meeting', status: 'failed', outcome: expect.stringMatching(/409/) });
    expect(result.app).toBeTruthy();
    expect(id).toBe(tasks.current().get().id);
  });

  it("the operator's hand-back of the person's answer to a stuck question goes into the task, never a new task", () => {
    const { tasks } = setup(() => new Promise(() => {}));
    tasks.operate({ goal: 'start a meeting', app: 'zoom.us' });
    const t = tasks.current();
    void t.waitForHelp('Where should I click?');
    expect(tasks.operate({ goal: 'click the orange button' })).toBe('Going on with that.');
    expect(tasks.current()).toBe(t);
    expect(t.get()).toMatchObject({ status: 'running' });
    expect(t.get().objective.text).toMatch(/The person's help: click the orange button/);
    // The same answer, handed back again a moment later: not a new task.
    expect(tasks.operate({ goal: 'the orange one' })).toMatch(/^Already going on/);
    expect(tasks.current()).toBe(t);
  });

  it("the person's stop ends the task and leaves the call", () => {
    const { tasks } = setup(() => new Promise(() => {}));
    tasks.operate({ goal: 'start a meeting', app: 'zoom.us' });
    tasks.stop();
    expect(tasks.current().get()).toMatchObject({ status: 'stopped', note: 'Stopped by the person.' });
  });

  it('the call ending stops the task', () => {
    const { tasks } = setup(() => new Promise(() => {}));
    tasks.operate({ goal: 'open contacts' });
    tasks.end();
    expect(tasks.current().get()).toMatchObject({ status: 'stopped', note: 'The call ended.' });
  });

  it('narrates through the call', async () => {
    const { tasks, tell } = setup(async () => call('done'));
    tasks.operate({ goal: 'open contacts' });
    await vi.waitFor(() => expect(tasks.current().get().status).toBe('done'));
    // The start is the operator's line; the narrator says the end.
    expect(tell.mock.calls[0][1]).toMatchObject({ source: 'task-state', priority: 4, silent: true });
    // The end goes through the call's arbiter as an answer (P2), its words ready to send.
    await vi.waitFor(() => expect(tell.mock.calls.at(-1)[1]).toMatchObject({ source: 'task-done', priority: 2 }));
    expect(tell.mock.calls.at(-1)[0]('')).toMatch(/that it is done/);
  });

  it('routes what the person says only while a task runs', async () => {
    const decide = vi.fn(async () => call('answer_question'));
    const { tasks } = setup(decide);
    expect(await tasks.heard('hello')).toEqual({ tool: null });
    expect(decide).not.toHaveBeenCalled();
  });

  it('a new request replaces the running task', () => {
    const { tasks } = setup(() => new Promise(() => {}));
    tasks.operate({ goal: 'open contacts' });
    const first = tasks.current();
    tasks.operate({ goal: 'open settings' });
    expect(first.get()).toMatchObject({ status: 'stopped', note: 'Replaced by a new request.' });
    expect(tasks.current().get().objective.text).toBe('open settings');
    expect(tasks.operate({ goal: ' ' })).toBe('Say what to do on the computer.');
  });
});

describe("a read's items", () => {
  it('go in the result and the answer card, one line each', () => {
    const items = [{ from: 'Ana Example', gist: 'Invoice overdue' }, { from: '', gist: 'No sender' }, { from: 'Bo', gist: '' }];
    expect(itemLines(items)).toBe('Ana Example: Invoice overdue\nNo sender\nBo');
    expect(itemLines(null)).toBe('');
    const state = { objective: { text: 'read' }, observation: { app: 'Slack' }, status: 'done', note: 'Two new.', steps: [], items };
    expect(taskResult(state).items).toBe(items);
    expect(taskResult({ ...state, items: undefined })).not.toHaveProperty('items');
  });
});
