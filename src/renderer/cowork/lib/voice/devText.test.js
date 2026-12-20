import { describe, expect, it, vi } from 'vitest';
import { devTextRow, sendDevText } from './devText';

describe('devTextRow', () => {
  it('keeps flat fields and puts objects in json', () => {
    expect(devTextRow('route', { said: 'stop', tool: 'stop_task', p: 0.9, local: true, none: null, skip: undefined, extra: { a: 1 }, event: 'x', t: 1 }, 5))
      .toEqual({ event: 'route', t: 5, said: 'stop', tool: 'stop_task', p: 0.9, local: true, none: null, json: '{"extra":{"a":1}}' });
  });

  it('takes no fields', () => {
    expect(devTextRow('mic', null, 1)).toEqual({ event: 'mic', t: 1 });
  });
});

describe('sendDevText', () => {
  it('sends the row as voice_text and swallows failures', async () => {
    const nav = vi.fn(async () => ({ ok: true }));
    sendDevText(nav, 'heard', { text: 'hello' });
    expect(nav).toHaveBeenCalledWith('voice_text', { row: expect.objectContaining({ event: 'heard', text: 'hello' }) });
    expect(() => sendDevText(() => { throw new Error('x'); }, 'heard', {})).not.toThrow();
    expect(() => sendDevText(async () => { throw new Error('x'); }, 'heard', {})).not.toThrow();
  });
});
