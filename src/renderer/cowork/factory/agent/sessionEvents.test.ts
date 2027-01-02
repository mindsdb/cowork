import { describe, expect, it, vi } from 'vitest';
import { SESSION_EVENTS_PATH, TURN_OPENERS } from '../../../../shared/factory-contract';
import { MalformedBody } from '../health/parseHelpers';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));
import { parseSessionEvent, parseSessionEventsPage, readSessionFrame, sessionEventsRoute, tookHeldGo } from './sessionEvents';

const base = { seq: 7, at: '2026-12-12T15:00:00Z', session_id: 's1', harness: 'claude_code', source: 'hook', prompt_id: null };

describe("a plan's held go", () => {
  const turn = (seq: number, opened_by: string) => parseSessionEvent({ ...base, seq, kind: 'turn.started', data: { turn_index: 1, opened_by, prompt: 'Hi' } });

  it("goes with a turn that started after the launch, unless another session's message opened it", () => {
    expect(TURN_OPENERS.filter(opener => !tookHeldGo([turn(44, opener)], 41))).toEqual(['peer_message']);
    expect(tookHeldGo([turn(44, 'peer_message'), turn(50, 'user')], 41)).toBe(true);
  });

  it('stays past a turn of an earlier launch and an event that starts no turn', () => {
    const ended = parseSessionEvent({ ...base, seq: 45, kind: 'turn.ended', data: { turn_index: 1, reason: 'stop' } });
    expect(tookHeldGo([turn(30, 'user'), turn(41, 'user'), ended], 41)).toBe(false);
    expect(tookHeldGo([], 41)).toBe(false);
  });
});

describe("the Chat's events route and bodies", () => {
  it("builds the contract's path under BASE, with the id as one segment and the seq it reads after", () => {
    expect(sessionEventsRoute('s 1/2', 40)).toBe('/factory/sessions/s%201%2F2/events?after=40');
    expect('/api/v1' + sessionEventsRoute('s1', 0).split('?')[0]).toBe(SESSION_EVENTS_PATH.replace('{session_id}', 's1'));
  });

  it('reads a flag or a command the sidecar left out as false or none, and a row with no cut marks as none cut', () => {
    expect(parseSessionEvent({ ...base, kind: 'turn.started', data: { turn_index: 1, opened_by: 'user', prompt: 'Hi' } })).toEqual({
      ...base, partial_fields: [], kind: 'turn.started', data: { turn_index: 1, opened_by: 'user', prompt: 'Hi', spans: [], command: null },
    });
    expect(parseSessionEvent({ ...base, kind: 'tool.used', data: { tool_name: 'Bash', success: true } })).toMatchObject({
      data: { tool_use_id: null, turn_index: null, input: null, output: null, from_agent: false, measurement_source: null },
    });
    expect(parseSessionEvent({ ...base, kind: 'turn.ended', partial_fields: null, data: { turn_index: 1, reason: 'stop' } })).toMatchObject({
      partial_fields: [], data: { reply: null, historical: false, phantom: false, restored: false },
    });
  });

  it('keeps the turn the sidecar placed a step in', () => {
    expect(parseSessionEvent({ ...base, source: 'otel', kind: 'tool.used', data: { tool_name: 'Bash', success: true, turn_index: 3 } }))
      .toMatchObject({ data: { tool_use_id: null, turn_index: 3 } });
  });

  it.each([
    ['an opener it doesn’t know', { kind: 'turn.started', data: { turn_index: 1, opened_by: 'robot', prompt: null } }],
    ['a span origin it doesn’t know', { kind: 'turn.started', data: { turn_index: 1, opened_by: 'user', prompt: 'x', spans: [{ start: 0, end: 1, origin: 'voice' }] } }],
    ['spans that aren’t a list', { kind: 'turn.started', data: { turn_index: 1, opened_by: 'user', prompt: 'x', spans: {} } }],
    ['a command other than compact', { kind: 'turn.started', data: { turn_index: 1, opened_by: 'user', prompt: 'x', command: 'clear' } }],
    ['a step with no success', { kind: 'tool.used', data: { tool_name: 'Bash' } }],
    ['a measurement source it doesn’t know', { kind: 'tool.used', data: { tool_name: 'Bash', success: true, measurement_source: 'screen' } }],
    ['a step’s negative turn', { kind: 'tool.used', data: { tool_name: 'Bash', success: true, turn_index: -1 } }],
    ['a flag that isn’t a boolean', { kind: 'turn.ended', data: { turn_index: 1, reason: 'stop', phantom: 'yes' } }],
    ['a cut field it doesn’t know', { kind: 'compacted', partial_fields: ['title'], data: { trigger: 'auto' } }],
    ['a kind outside the chat kinds', { kind: 'ask.opened', data: {} }],
    ['a negative seq', { seq: -1, kind: 'compacted', data: { trigger: 'auto' } }],
    ['no session', { session_id: null, kind: 'compacted', data: { trigger: 'auto' } }],
  ])('refuses %s', (_name, fields) => {
    expect(() => parseSessionEvent({ ...base, ...fields })).toThrow(MalformedBody);
  });

  it('refuses a page that says more follow with no item to read on from', () => {
    expect(() => parseSessionEventsPage({ items: [], as_of_seq: 3, epoch: 1, more: true })).toThrow(MalformedBody);
    expect(parseSessionEventsPage({ items: [], as_of_seq: 3, epoch: 1, more: false })).toEqual({ items: [], as_of_seq: 3, epoch: 1, more: false });
  });

  it("reads a frame of this session's chat as its event, any other frame as its seq, and a frame it can't read as malformed", () => {
    const own = { ...base, kind: 'compacted', data: { trigger: 'auto' } };
    expect(readSessionFrame(JSON.stringify(own), 's1')).toEqual({ kind: 'event', event: { ...own, partial_fields: [] } });
    expect(readSessionFrame(JSON.stringify({ ...own, session_id: 's2' }), 's1')).toEqual({ kind: 'other', seq: 7, own: false });
    expect(readSessionFrame(JSON.stringify({ ...own, kind: 'ask.opened' }), 's1')).toEqual({ kind: 'other', seq: 7, own: true });
    expect(readSessionFrame(JSON.stringify({ seq: 'x', kind: 'stream.cursor' }), 's1')).toEqual({ kind: 'other', seq: null, own: false });
    expect(readSessionFrame(JSON.stringify({ ...own, data: {} }), 's1')).toEqual({ kind: 'malformed' });
    expect(readSessionFrame('[1]', 's1')).toEqual({ kind: 'malformed' });
    expect(readSessionFrame('not json', 's1')).toEqual({ kind: 'malformed' });
  });
});
