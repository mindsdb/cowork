import { describe, expect, it, vi } from 'vitest';
import { INTENT_TOOLS, parseInputs, routeIntent } from './intent';
import { createTaskState } from './taskState';

const call = (name, args = {}, p = 0.95) => ({ tool_calls: [{ id: 'x', name, arguments: args, p }], model: 'jev', ms: 200 });
const task = () => createTaskState({ text: 'start a Zoom call with Ana', inputs: { contact: 'Ana' }, app: 'zoom.us' });

describe('INTENT_TOOLS', () => {
  it('are the server intent tools, without none (the router adds it)', () => {
    expect(INTENT_TOOLS.map((t) => t.function.name)).toEqual([
      'answer_question', 'append_to_objective', 'update_objective', 'new_objective', 'stop_task', 'confirm', 'end_call',
    ]);
  });
});

describe('parseInputs', () => {
  it('reads name=value pairs', () => {
    expect(parseInputs('contact=Bo Li; date = Friday ;bad; =x')).toEqual({ contact: 'Bo Li', date: 'Friday' });
    expect(parseInputs('')).toEqual({});
  });
});

describe('routeIntent', () => {
  it('routes nothing without a running task', async () => {
    const decide = vi.fn();
    const t = task();
    t.finish('done');
    expect(await routeIntent({ utterance: 'stop', task: t }, { decide })).toEqual({ tool: null });
    expect(decide).not.toHaveBeenCalled();
  });

  it('sends the utterance, the few before it and the task, compact', async () => {
    const decide = vi.fn(async () => call('answer_question'));
    const t = task();
    expect(await routeIntent({ utterance: 'how is it going?', recent: ['a', 'b', 'c', 'd', 'e'], task: t }, { decide })).toMatchObject({ tool: 'answer_question' });
    const { state, purpose, tools } = decide.mock.calls[0][0];
    expect(purpose).toBe('intent');
    expect(tools).toBe(INTENT_TOOLS);
    expect(state.utterance).toBe('how is it going?');
    expect(state.recent_utterances).toEqual(['b', 'c', 'd', 'e']);
    expect(JSON.parse(state.task)).toMatchObject({ objective: 'start a Zoom call with Ana', status: 'running', inputs: ['contact'] });
    expect(t.get().objective.version).toBe(1);
  });

  it('appends to the objective with no model', async () => {
    const t = task();
    await routeIntent({ utterance: 'with video off', task: t }, { decide: async () => call('append_to_objective', { text: 'with video off' }) });
    expect(t.get().objective).toMatchObject({ text: 'start a Zoom call with Ana with video off', version: 2 });
  });

  it('rewrites the objective in parallel, and applies it when it comes back', async () => {
    const t = task();
    let finish;
    const decide = vi.fn()
      .mockResolvedValueOnce(call('update_objective'))
      .mockReturnValueOnce(new Promise((r) => { finish = r; }));
    const routed = await routeIntent({ utterance: 'actually call Bo instead', task: t }, { decide });
    expect(routed.tool).toBe('update_objective');
    // Not applied yet: the executor keeps going meanwhile.
    expect(t.get().objective.version).toBe(1);
    expect(decide.mock.calls[1][0]).toMatchObject({ threshold: 0, purpose: 'objective_rewrite', state: { objective: 'start a Zoom call with Ana', utterance: 'actually call Bo instead' } });
    finish(call('set_objective', { text: 'start a Zoom call with Bo', inputs: 'contact=Bo' }));
    await expect(routed.rewritten).resolves.toBe(true);
    expect(t.get().objective).toMatchObject({ text: 'start a Zoom call with Bo', version: 2, inputs: { contact: 'Bo' } });
  });

  it('stops, confirms and ends the call', async () => {
    const t = task();
    const waiting = t.waitForConfirm('click "Meet"');
    await routeIntent({ utterance: 'yes go ahead', task: t }, { decide: async () => call('confirm', { yes: true }) });
    await expect(waiting).resolves.toBe(true);
    const endCall = vi.fn();
    await routeIntent({ utterance: 'bye', task: t }, { decide: async () => call('end_call'), endCall });
    expect(endCall).toHaveBeenCalled();
    await routeIntent({ utterance: 'stop that', task: t }, { decide: async () => call('stop_task') });
    expect(t.get().status).toBe('stopped');
  });

  it('leaves it to the operator when nothing cleared the threshold or the call failed', async () => {
    const t = task();
    expect(await routeIntent({ utterance: 'hmm', task: t }, { decide: async () => ({ tool_calls: [], fast_path: true }) })).toEqual({ tool: null });
    expect(await routeIntent({ utterance: 'hmm', task: t }, { decide: async () => { throw new Error('409'); } })).toEqual({ tool: null });
    expect(t.get()).toMatchObject({ status: 'running', objective: { version: 1 } });
  });
});
