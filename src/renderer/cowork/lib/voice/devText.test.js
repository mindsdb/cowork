import { describe, expect, it, vi } from 'vitest';
import { devTextRow, operatorCallRow, redactTyped, sendDevText } from './devText';

describe('the call log never keeps what was typed', () => {
  it('redacts typed values at any depth, and keeps the rest', () => {
    expect(redactTyped({ goal: 'fill the form', inputs: { card: '4242' }, steps: [{ op: 'type', text: 'hunter2' }], app: 'Chrome' }))
      .toEqual({ goal: 'fill the form', inputs: '[redacted]', steps: [{ op: 'type', text: '[redacted]' }], app: 'Chrome' });
    expect(JSON.stringify(devTextRow('task_log', { act: { value: 'hunter2' } }))).not.toContain('hunter2');
  });

  it("an operator call's row: its arguments redacted, its answer short", () => {
    expect(operatorCallRow({ round: 1, name: 'operate_computer', args: { goal: 'log in', inputs: { password: 'x' } }, result: { text: 'Started.', narrated: true } }))
      .toEqual({ round: 1, name: 'operate_computer', args: { goal: 'log in', inputs: '[redacted]' }, result: 'Started.' });
    expect(operatorCallRow({ round: 0, name: 'look_at_screen', args: {}, result: { text: 'A window', image: 'data:...' } }).result).toBe('A window');
    expect(operatorCallRow({ round: 0, name: 'x', args: {}, result: 'y'.repeat(400) }).result).toHaveLength(300);
  });
});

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
