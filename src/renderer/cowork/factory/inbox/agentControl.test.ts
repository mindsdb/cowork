import { describe, expect, it } from 'vitest';
import { agentButton, agentChip, agentChipKey, agentDot, offersPause, offersStop, STOP_LINES, type AgentButton, type AgentChipState } from './agentControl';
import { INACTIVE_SESSION_STATES, LINE_CODES, type LineCode } from './inboxModel';
import type { AgentWork, StageState } from './stageState';

type Row = Parameters<typeof agentChip>[0];
const row = (fields: Partial<Row>): Row => ({ state: 'working', line_code: 'working', action_code: null, records_deleted: false, ...fields });
const PAUSE: AgentButton = { kind: 'pause' };
const RESUME: AgentButton = { kind: 'resume' };
const ANSWER: AgentButton = { kind: 'answer' };
const STOP: AgentButton = { kind: 'stop', options: { interruptPending: true } };
const FORCE: AgentButton = { kind: 'stop', options: { force: true } };

/* Each row as cowork-server's session_state.py, session_wrap_up.py and
   session_stops.py write it: its state, line and action. */
const CASES: [string, Partial<Row>, AgentWork, AgentChipState, AgentButton | null][] = [
  ['works', {}, 'working', 'working', PAUSE],
  ['starts, which takes no stop', { state: 'starting', line_code: 'starting' }, 'working', 'working', null],
  ['waits outside Cowork', { state: 'waiting_outside', line_code: 'waiting_outside' }, 'working', 'working', PAUSE],
  ['is at a usage limit', { state: 'limit_reached', line_code: 'limit_reached' }, 'working', 'working', PAUSE],
  ['idles with a wakeup pending', { state: 'idle', line_code: 'idle' }, 'working', 'working', null],
  ['asks', { state: 'needs_you', line_code: 'needs_you' }, 'needs_you', 'needs_you', ANSWER],
  ['waits on a prompt in its terminal', { state: 'waiting_on_trust', line_code: 'waiting_on_trust', action_code: 'open_terminal' }, 'needs_you', 'needs_you', ANSWER],
  ['stops its turn for a pause', { state: 'stopping', line_code: 'stopping_turn', action_code: 'stop_now' }, 'working', 'pausing', STOP],
  ['writes its note', { state: 'stopping', line_code: 'stopping_wrap_up', action_code: 'stop_now' }, 'working', 'pausing', STOP],
  ['wrote its note, and its process ends', { state: 'stopping', line_code: 'stopping_wrap_up', action_code: null }, 'working', 'pausing', null],
  ['pauses once its ask closes', { state: 'needs_you', line_code: 'stop_wrap_up_waits_ask', action_code: 'stop_now' }, 'needs_you', 'needs_you', ANSWER],
  ['pauses once the limit ends, with no action of its own', { state: 'limit_reached', line_code: 'stop_wrap_up_waits_limit' }, 'working', 'pausing', STOP],
  ['pauses once its wait ends', { state: 'waiting_outside', line_code: 'stop_wrap_up_waits_outside', action_code: 'stop_now' }, 'working', 'pausing', STOP],
  ['waits for unsent text', { state: 'stopping', line_code: 'stop_wrap_up_waits_draft', action_code: 'stop_now' }, 'working', 'pausing', STOP],
  ['has the request typed, not sent', { state: 'stopping', line_code: 'stop_wrap_up_typed_not_sent', action_code: 'stop_now' }, 'working', 'pausing', STOP],
  ['did not finish its pause', { state: 'stopping', line_code: 'stop_wrap_up_unfinished', action_code: 'stop_now' }, 'working', 'pausing', STOP],
  ['is being stopped', { line_code: 'stopping_now' }, 'working', 'working', null],
  ['is a stopped coordinator whose process still ends', { state: 'stopping', line_code: 'stopping_now' }, 'working', 'working', null],
  ['stops after its tool', { line_code: 'stop_pending_ask', action_code: 'stop_now' }, 'working', 'working', STOP],
  ['stops after its limit', { state: 'limit_reached', line_code: 'stop_pending_limit' }, 'working', 'working', null],
  ['ignored Esc', { line_code: 'stop_force_offered', action_code: 'force_stop' }, 'working', 'working', FORCE],
  ['waits on Esc in its terminal', { line_code: 'stop_no_row' }, 'working', 'working', null],
  ['has a dialog open', { line_code: 'stop_dialog' }, 'working', 'working', null],
  ['has not confirmed its stop', { line_code: 'stop_unconfirmed' }, 'working', 'working', null],
  ['has not confirmed its stop in Codex', { line_code: 'stop_codex_unconfirmed' }, 'working', 'working', null],
  ['wrote its note', { state: 'stopped', line_code: 'stopped_wrote_note', action_code: 'resume' }, 'stopped', 'paused', RESUME],
  ['wrote its note, then lost its records', { state: 'stopped', line_code: 'stopped_wrote_note', action_code: 'resume', records_deleted: true }, 'stopped', 'stopped', null],
  ['wrote its note and left an ask', { state: 'stopped', line_code: 'stopped_wrote_note', action_code: 'resume' }, 'needs_you', 'needs_you', ANSWER],
  ['stopped before its note', { state: 'stopped', line_code: 'stopped_no_note', action_code: 'resume' }, 'stopped', 'stopped', RESUME],
  ['stopped', { state: 'stopped', line_code: 'stopped', action_code: 'resume' }, 'stopped', 'stopped', RESUME],
  ['was interrupted', { state: 'interrupted', line_code: 'interrupted', action_code: 'resume' }, 'stopped', 'stopped', RESUME],
  ['failed and can resume', { state: 'failed', line_code: 'failed_exit', action_code: 'resume' }, 'stopped', 'stopped', RESUME],
  ['failed for good', { state: 'failed', line_code: 'failed_exit' }, 'stopped', 'stopped', null],
  ['rests between turns', { state: 'idle', line_code: 'idle' }, 'stopped', 'stopped', null],
  ['is done', { state: 'idle', line_code: 'idle' }, 'done', 'done', null],
  ['is an idle coordinator', { state: 'idle', line_code: 'idle' }, 'idle', 'idle', null],
];

describe('the chip and the one button of an agent', () => {
  it.each(CASES)('that %s', (_what, fields, work, chip, button) => {
    expect(agentChip(row(fields), work)).toBe(chip);
    expect(agentButton(row(fields), work)).toEqual(button);
  });

  it('covers every line of a pause or a Stop that has not finished', () => {
    const covered = new Set(CASES.map(([, fields]) => fields.line_code));
    expect([...STOP_LINES].filter(line => !covered.has(line))).toEqual([]);
    expect(LINE_CODES.filter(line => line.startsWith('stop') && !STOP_LINES.has(line)).sort())
      .toEqual(['stopped', 'stopped_no_note', 'stopped_then_peer_message', 'stopped_then_sent', 'stopped_wrote_note']);
  });

  it('never reads Pausing or Paused for a Stop, whatever state the Stop left the row in', () => {
    const stops: LineCode[] = ['stopping_now', 'stop_pending_ask', 'stop_pending_limit', 'stop_force_offered', 'stop_unconfirmed', 'stopped', 'stopped_no_note'];
    for (const line_code of stops) for (const state of ['working', 'limit_reached', 'stopped'] as const) {
      expect(['pausing', 'paused'], line_code).not.toContain(agentChip(row({ state, line_code }), 'stopped'));
    }
  });

  /* A stage's word: Needs you, then Pausing, then Done, then Paused, then the rest. */
  it.each<[StageState, string, string]>([
    ['needs_you', 'needs_you', 'needs_you'], ['working', 'pausing', 'working'], ['done', 'pausing', 'done'], ['stopped', 'pausing', 'paused'],
  ])('reads a stage that is %s as %s while its agent pauses, and as %s once it did', (stage, during, after) => {
    expect(agentChip(row({ state: 'stopping', line_code: 'stopping_turn' }), stage)).toBe(during);
    expect(agentChip(row({ state: 'stopped', line_code: 'stopped_wrote_note' }), stage)).toBe(after);
  });

  it("keeps a stage's own words, and words Pausing and Paused as an agent's chip does", () => {
    expect([agentChipKey('sent_back'), agentChipKey('pausing'), agentChipKey('paused')])
      .toEqual(['workStates.sent_back', 'agentStates.pausing', 'agentStates.paused']);
  });

  it('draws the pause mark for Pausing and Paused, and the red dot for a failed agent', () => {
    expect([agentDot('pausing'), agentDot('paused'), agentDot('stopped'), agentDot('stopped', { state: 'failed' })])
      .toEqual(['pausing', 'paused', 'stopped', 'failed']);
  });
});

describe('the Pause and Stop a menu offers', () => {
  const offers = (fields: Partial<Row>) => [offersPause(row(fields)), offersStop(row(fields))];

  it('holds both for an agent that runs or waits in a turn', () => {
    for (const state of ['working', 'needs_you', 'limit_reached', 'waiting_outside'] as const) {
      expect(offers({ state, line_code: state === 'working' ? 'working' : null }), state).toEqual([true, true]);
    }
  });

  it('holds Stop alone for an idle agent, which has no turn to end, and for one that pauses', () => {
    expect(offers({ state: 'idle', line_code: 'idle' })).toEqual([false, true]);
    expect(offers({ state: 'stopping', line_code: 'stopping_wrap_up', action_code: 'stop_now' })).toEqual([false, true]);
    expect(offers({ state: 'stopping', line_code: 'stopping_wrap_up', action_code: null })).toEqual([false, false]);
    expect(offers({ state: 'waiting_outside', line_code: 'stop_wrap_up_waits_outside' })).toEqual([false, true]);
  });

  it('holds neither while a Stop is under way, or once the agent runs no more', () => {
    expect(offers({ line_code: 'stopping_now' })).toEqual([false, false]);
    for (const state of [...INACTIVE_SESSION_STATES, 'starting'] as const) expect(offers({ state, line_code: null }), state).toEqual([false, false]);
  });
});
