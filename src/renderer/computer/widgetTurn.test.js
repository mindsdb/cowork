import { describe, expect, it, vi } from 'vitest';

vi.mock('../cowork/api', () => ({ streamNewSession: vi.fn(), cancelResponse: vi.fn(async () => ({})) }));

import { CONVERSATION_KEY, postComputerTurn, readConversation, widgetVoiceAvailable } from './widgetTurn';

function memoryStorage() {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) };
}

describe('the widget\'s turns', () => {
  it('posts with computer: true, keeps the conversation, and streams the answer', () => {
    const storage = memoryStorage();
    const stream = vi.fn((_text, opts) => {
      opts.onChunk('Opening', 'conv-1');
      opts.onDone('conv-1');
      return { abort: vi.fn() };
    });
    const onChunk = vi.fn();
    const onDone = vi.fn();
    postComputerTurn('open Safari', { stream, storage, onChunk, onDone });
    expect(stream).toHaveBeenCalledWith('open Safari', expect.objectContaining({ computer: true, conversationId: null }));
    expect(stream.mock.calls[0][1]).not.toHaveProperty('model');
    expect(onChunk).toHaveBeenCalledWith('Opening');
    expect(onDone).toHaveBeenCalled();
    expect(readConversation(storage)).toBe('conv-1');
    postComputerTurn('and Mail', { stream, storage });
    expect(stream.mock.calls[1][1].conversationId).toBe('conv-1');
  });

  it('reports every stream frame as activity', () => {
    const onActivity = vi.fn();
    const stream = vi.fn((_t, opts) => {
      opts.onEvent({ type: 'response.in_progress' });
      opts.onEvent({ type: 'response.output_text.delta' });
      return { abort: vi.fn() };
    });
    postComputerTurn('hi', { stream, storage: memoryStorage(), onActivity });
    expect(onActivity).toHaveBeenCalledTimes(2);
  });

  it('starts a new conversation once when the old one is gone', () => {
    const storage = memoryStorage();
    storage.setItem(CONVERSATION_KEY, 'old');
    const onError = vi.fn();
    const stream = vi.fn((_t, opts) => {
      opts.onError('gone', { code: 'conversation_not_found' });
      return { abort: vi.fn() };
    });
    postComputerTurn('hi', { stream, storage, onError });
    expect(stream).toHaveBeenCalledTimes(2);
    expect(stream.mock.calls[1][1].conversationId).toBeNull();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('aborts the stream and cancels the turn', () => {
    const storage = memoryStorage();
    storage.setItem(CONVERSATION_KEY, 'conv-9');
    const abort = vi.fn();
    const cancel = vi.fn(async () => ({}));
    const turn = postComputerTurn('hi', { stream: () => ({ abort }), cancel, storage });
    turn.abort();
    expect(abort).toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledWith('conv-9', expect.anything());
  });

  it('listens only where /computer/status says voice is available', () => {
    expect(widgetVoiceAvailable({ voice_available: true })).toBe(true);
    expect(widgetVoiceAvailable({ voice_available: false, voice_reason: 'zdr_restricted' })).toBe(false);
    expect(widgetVoiceAvailable(null)).toBe(false);
    expect(widgetVoiceAvailable({})).toBe(false);
  });
});
