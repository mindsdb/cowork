import { describe, expect, it, vi } from 'vitest';
import { createComputerTasks } from './computerTasks';

const OBS = {
  source: 'app', app: 'zoom.us', window_title: 'Zoom', window_id: 1, read_ms: 30, node_count: 10,
  candidates: [{ id: 'c1', role: 'AXButton', label: 'Meet', value: '', enabled: true, focused: false, path: '' }],
};
const call = (name, args = {}) => ({ tool_calls: [{ id: 'x', name, arguments: args, p: 0.9 }] });

function setup(decide) {
  const nav = vi.fn(async (op) => (op === 'read' ? { observation: OBS } : { ok: true, label: 'Meet' }));
  const tell = vi.fn(() => true);
  // "Sending, posting or calling" turned on, so a call asks.
  const askBefore = () => ({ delete: true, buy: false, send: true });
  const tasks = createComputerTasks({ nav, decide, openApp: vi.fn(), tell, personSpeaking: () => false, endCall: vi.fn(), askBefore });
  return { tasks, nav, tell };
}

describe('createComputerTasks', () => {
  it('call_contact starts the executor on a Zoom call goal and answers at once', async () => {
    const { tasks, nav } = setup(vi.fn().mockResolvedValueOnce(call('click', { target: 'c1' })).mockResolvedValue(call('done')));
    const said = tasks.callContact({ name: 'Alejandro' });
    expect(said).toMatch(/^Started on the computer: start a Zoom video call with Alejandro\./);
    const t = tasks.current();
    expect(t.get().objective).toMatchObject({ app: 'zoom.us', inputs: { contact: 'Alejandro' } });
    // A call waits for the person before its click.
    await vi.waitFor(() => expect(t.get().status).toBe('waiting_confirm'));
    expect(nav.mock.calls.some((c) => c[0] === 'act')).toBe(false);
    expect(tasks.state()).toMatchObject({ status: 'waiting_confirm', note: 'Meet Alejandro?' });
    // The operator's confirmed call resumes it.
    expect(tasks.operate({ goal: 'start a Zoom video call with Alejandro', confirmed: true })).toBe('Confirmed: going ahead.');
    await vi.waitFor(() => expect(nav).toHaveBeenCalledWith('act', expect.objectContaining({ confirmed: true })));
    await vi.waitFor(() => expect(t.get().status).toBe('done'));
    expect(tasks.state()).toBeNull();
  });

  it("an operator's confirmed: true at the start skips nothing: the risky click still asks, once", async () => {
    const { tasks, nav } = setup(vi.fn().mockResolvedValueOnce(call('click', { target: 'c1' })).mockResolvedValue(call('done')));
    tasks.callContact({ name: 'Alejandro', confirmed: true });
    const t = tasks.current();
    await vi.waitFor(() => expect(t.get().status).toBe('waiting_confirm'));
    expect(nav.mock.calls.some((c) => c[0] === 'act')).toBe(false);
    t.confirm(true);
    await vi.waitFor(() => expect(t.get().status).toBe('done'));
    expect(nav.mock.calls.filter((c) => c[0] === 'confirm')).toHaveLength(1);
  });

  it('on web, a computer request ends at once with no read, decision, act or frame', async () => {
    const nav = vi.fn(async () => ({ error: 'That only works in the desktop app on a Mac.' }));
    const decide = vi.fn();
    const tasks = createComputerTasks({ nav, decide, openApp: null, tell: vi.fn(() => true), personSpeaking: () => false, endCall: vi.fn() });
    tasks.operate({ goal: 'turn on dark mode', app: 'System Settings' });
    const t = tasks.current();
    await vi.waitFor(() => expect(t.get().status).toBe('failed'));
    expect(t.get().note).toBe('That only works in the desktop app on a Mac.');
    expect(nav.mock.calls.map((c) => c[0])).toEqual(['read']);
    expect(decide).not.toHaveBeenCalled();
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
    expect(tell.mock.calls[0][0]).toMatch(/starting on it/);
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
