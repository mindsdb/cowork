import { describe, expect, it, vi } from 'vitest';
import { createAntonTrayQueue } from './antonTrayChat';

vi.mock('../../api', () => ({ authFetch: vi.fn(), fetchSessionResult: vi.fn(), streamMessage: vi.fn() }));

const item = {
  conversationId: 'factory-chat', projectId: 'project', sendId: 'ts_1', agentName: 'Review',
  attemptId: 'first', text: 'Notes on the findings',
};

function setup(overrides = {}) {
  let resume;
  const dependencies = {
    ready: vi.fn(async () => true),
    readTask: vi.fn(async id => ({ status: 'ok', task: { id, projectId: 'project', harness: 'anton', model: 'model' } })),
    wait: vi.fn(() => new Promise(resolve => { resume = resolve; })),
    submit: vi.fn((id, _message, callbacks) => {
      callbacks.onEvent({ type: 'response.created', conversation_id: id });
      callbacks.onDone(id);
    }),
    ...overrides,
  };
  const writeReceipt = vi.fn(async () => {});
  const enqueue = createAntonTrayQueue(dependencies);
  return { ...dependencies, resume: () => resume(), writeReceipt, send: (input = item) => enqueue(input, writeReceipt) };
}

describe('notes sent to the private Factory conversation', () => {
  it('starts an idle chat using its own conversation, project and model', async () => {
    const chat = setup();
    expect(await chat.send()).toMatchObject({ kind: 'typed', state: 'typed' });
    expect(chat.submit).toHaveBeenCalledWith('factory-chat', item.text, expect.objectContaining({ harness: 'anton', model: 'model', projectId: 'project' }));
    expect(chat.writeReceipt.mock.calls).toEqual([[{ attemptId: 'first', sessionId: 'factory-chat', sendId: 'ts_1', result: 'written' }]]);
  });

  it('keeps two sends in order behind an active turn, and checks ownership before each new turn', async () => {
    const chat = setup();
    chat.ready.mockResolvedValueOnce(false);
    expect(await chat.send()).toMatchObject({ state: 'next_step' });
    expect(await chat.send({ ...item, sendId: 'ts_2', text: 'Second note' })).toMatchObject({ state: 'next_step' });
    expect(chat.submit).not.toHaveBeenCalled();
    chat.resume();
    await vi.waitFor(() => expect(chat.writeReceipt).toHaveBeenCalledTimes(2));
    expect(chat.submit.mock.calls.map(([, message]) => message)).toEqual([item.text, 'Second note']);
    expect(chat.ready).toHaveBeenCalledTimes(3);
  });

  it('uses the model and effort chosen while its notes waited', async () => {
    const chat = setup();
    chat.ready.mockResolvedValueOnce(false);
    await chat.send();
    expect(chat.readTask).not.toHaveBeenCalled();
    chat.readTask.mockResolvedValue({ status: 'ok', task: {
      id: item.conversationId, projectId: item.projectId, harness: 'anton', model: 'new-model', reasoningEffort: 'high',
    } });
    chat.resume();
    await vi.waitFor(() => expect(chat.submit).toHaveBeenCalledWith(item.conversationId, item.text,
      expect.objectContaining({ model: 'new-model', reasoningEffort: 'high', trayAttemptId: item.attemptId })));
  });

  it('leaves an open question with the user even when its chat is idle', async () => {
    const chat = setup();
    chat.ready.mockResolvedValueOnce(false);
    expect(await chat.send()).toMatchObject({ state: 'next_step' });
    expect(chat.submit).not.toHaveBeenCalled();
    chat.resume();
    await vi.waitFor(() => expect(chat.writeReceipt).toHaveBeenCalledOnce());
    expect(chat.submit).toHaveBeenCalledOnce();
  });

  it('shares one pending admission and receipt when two callers receive the same handoff', async () => {
    const chat = setup();
    chat.ready.mockResolvedValueOnce(false);
    const first = chat.send();
    const second = chat.send({ ...item });
    expect(second).toBe(first);
    expect(await second).toMatchObject({ state: 'next_step' });
    chat.resume();
    await vi.waitFor(() => expect(chat.writeReceipt).toHaveBeenCalledOnce());
    expect(chat.writeReceipt).toHaveBeenCalledWith(expect.objectContaining({ attemptId: item.attemptId, result: 'written' }));
    expect(chat.submit).toHaveBeenCalledTimes(1);
  });

  it('drops the superseded copy when the user retries a waiting send', async () => {
    const chat = setup();
    chat.ready.mockResolvedValueOnce(false);
    await chat.send();
    await chat.send({ ...item, attemptId: 'second' });
    chat.resume();
    await vi.waitFor(() => expect(chat.writeReceipt).toHaveBeenCalledTimes(2));
    expect(chat.submit).toHaveBeenCalledTimes(1);
    expect(chat.writeReceipt.mock.calls.map(([r]) => [r.attemptId, r.result])).toEqual([['first', 'not_delivered'], ['second', 'written']]);
  });

  it.each(['changed project', 'transferred send'])('cannot submit a %s', async reason => {
    const chat = setup();
    if (reason === 'changed project') chat.readTask.mockResolvedValue({ status: 'ok', task: { id: 'factory-chat', projectId: 'other', harness: 'anton' } });
    else chat.ready.mockRejectedValue(new Error('Tray send changed'));
    expect(await chat.send()).toEqual({ kind: 'failed', failure: 'unavailable' });
    expect(chat.submit).not.toHaveBeenCalled();
    expect(chat.writeReceipt).toHaveBeenCalledWith(expect.objectContaining({ result: 'not_delivered' }));
  });

  it('rechecks a turn that opened between the idle check and submit', async () => {
    const chat = setup();
    chat.submit.mockImplementationOnce((_id, _msg, cb) => cb.onError('busy', { code: 'turn_in_progress' }));
    expect(await chat.send()).toMatchObject({ state: 'next_step' });
    expect(chat.writeReceipt).not.toHaveBeenCalled();
    chat.resume();
    await vi.waitFor(() => expect(chat.writeReceipt).toHaveBeenCalledOnce());
    expect(chat.writeReceipt).toHaveBeenCalledWith(expect.objectContaining({ result: 'written' }));
  });
});
