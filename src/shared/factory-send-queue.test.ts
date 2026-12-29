import { describe, expect, expectTypeOf, it } from 'vitest';
import { SEND_RECORD_TEXT_MAX_CHARS, TRAY_NOTE_MAX_CHARS, TRAY_SEND_MAX_NOTES } from './factory-contract';
import {
  COORDINATOR_PREPARE_LINE, COORDINATOR_SUGGEST_LINE, KEEP_PLANNING_LINE, PLAN_APPROVED_LINE, SEND_QUEUE_EDIT_HOLD_MS, SIGN_OFF_LINE, SKILL_STEP_LINE, coordinatorLine,
  readKeptLine, readSendQueueAction, readSendTypeRequest,
  type CoordinatorLineBox, type QueuedItem, type SendQueueActionOutcome, type SendReturnCause, type SendTypeOutcome, type SendTypeRequest,
} from './factory-send-queue';

const SESSION = '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23';
const RECORD = `rec_${'0123456789abcdef'.repeat(2)}`;
/* An emoji is two UTF-16 code units and one code point. */
const EMOJI = '\u{1F600}';
const LONE_HIGH = '\uD83D';
const LONE_LOW = '\uDE00';

describe('readSendTypeRequest', () => {
  it('reads a text send and drops fields the window has no business sending', () => {
    expect(readSendTypeRequest({ sessionId: SESSION, box: 'dock', text: 'Check the export.', id: RECORD, sendNow: true }))
      .toEqual({ sessionId: SESSION, box: 'dock', text: 'Check the export.' });
    expect(readSendTypeRequest({ sessionId: SESSION, box: 'chat_view', text: `ok ${EMOJI}` }))
      .toEqual({ sessionId: SESSION, box: 'chat_view', text: `ok ${EMOJI}` });
  });

  /* Desktop main answers each of these with its own refusal, so the reader
     lets them through. */
  it.each([
    ['empty text', ''],
    ['a slash command', '/compact'],
    ['a shell command', '!ls'],
    ['text over the bound', 'x'.repeat(SEND_RECORD_TEXT_MAX_CHARS + 1)],
  ])('reads %s, which desktop main refuses itself', (_name, text) => {
    expect(readSendTypeRequest({ sessionId: SESSION, box: 'dock', text })).toEqual({ sessionId: SESSION, box: 'dock', text });
  });

  it.each<[string, unknown]>([
    ['no body', undefined],
    ['null', null],
    ['an array', [SESSION, 'dock', 'hi']],
    ['a string', 'hi'],
    ['no session', { box: 'dock', text: 'hi' }],
    ['an empty session', { sessionId: '', box: 'dock', text: 'hi' }],
    ['a session that is not a UUID4', { sessionId: 'build-1', box: 'dock', text: 'hi' }],
    ['an uppercase session', { sessionId: SESSION.toUpperCase(), box: 'dock', text: 'hi' }],
    ['an unknown box', { sessionId: SESSION, box: 'terminal', text: 'hi' }],
    ['no box', { sessionId: SESSION, text: 'hi' }],
    ['no text', { sessionId: SESSION, box: 'dock' }],
    ['null text', { sessionId: SESSION, box: 'dock', text: null }],
    ['text that is not a string', { sessionId: SESSION, box: 'dock', text: 42 }],
    ['a lone high surrogate', { sessionId: SESSION, box: 'dock', text: `cut ${LONE_HIGH}` }],
    ['a lone low surrogate', { sessionId: SESSION, box: 'dock', text: `${LONE_LOW} cut` }],
  ])('refuses %s', (_name, value) => {
    expect(readSendTypeRequest(value)).toBeNull();
  });
});

describe('readSendTypeRequest for a line to the coordinator', () => {
  const WORK_ITEM = '3f9a1c2e-7b4d-4e21-9a0c-5d6e7f8a9b0c';
  const TODO = '8c41d0b7-2e5a-4f93-b1c6-0d7e9a2f4b58';

  it('pins the two lines the sidecar mirrors', () => {
    expect(COORDINATOR_PREPARE_LINE).toBe('Prepare work item {short_id} for Scope');
    expect(COORDINATOR_SUGGEST_LINE).toBe('Suggest a kind of work, a model and a depth for to-do {short_id}');
  });

  /* Desktop main builds each line from the id alone, with its first eight characters. */
  it.each([
    ['coordinator_prepare', WORK_ITEM, 'Prepare work item 3f9a1c2e for Scope'],
    ['coordinator_prepare', TODO, 'Prepare work item 8c41d0b7 for Scope'],
    ['coordinator_suggest', TODO, 'Suggest a kind of work, a model and a depth for to-do 8c41d0b7'],
    ['coordinator_suggest', WORK_ITEM, 'Suggest a kind of work, a model and a depth for to-do 3f9a1c2e'],
  ] as const)('reads %s for %s as its fixed line', (box, workItemId, line) => {
    expect(readSendTypeRequest({ sessionId: SESSION, box, workItemId, askId: 'ask-1', mailBatchId: 'a'.repeat(64) }))
      .toEqual({ sessionId: SESSION, box, text: line, workItemId });
    expect(coordinatorLine(box, workItemId)).toBe(line);
  });

  /* The window names the box and the id; any text of its own refuses the
     whole request, so a title, a note or a selection never types. */
  it.each<[string, unknown]>([
    ['text of its own', { sessionId: SESSION, box: 'coordinator_prepare', workItemId: WORK_ITEM, text: 'Fix the flaky login test' }],
    ['the fixed line as its own text', { sessionId: SESSION, box: 'coordinator_suggest', workItemId: TODO,
      text: 'Suggest a kind of work, a model and a depth for to-do 8c41d0b7' }],
    ['an empty text', { sessionId: SESSION, box: 'coordinator_suggest', workItemId: TODO, text: '' }],
    ['no id', { sessionId: SESSION, box: 'coordinator_prepare' }],
    ['a short id', { sessionId: SESSION, box: 'coordinator_prepare', workItemId: '3f9a1c2e' }],
    ['an id with words after it', { sessionId: SESSION, box: 'coordinator_suggest', workItemId: `${TODO} Fix the flaky signup test` }],
    ['an uppercase id', { sessionId: SESSION, box: 'coordinator_prepare', workItemId: WORK_ITEM.toUpperCase() }],
    ['an id that is not a string', { sessionId: SESSION, box: 'coordinator_suggest', workItemId: 16 }],
  ])('refuses %s', (_name, value) => {
    expect(readSendTypeRequest(value)).toBeNull();
  });

  /* Checked by `npm run typecheck:test`; the assertions do nothing at run time. */
  it('carries a work item only on a line to the coordinator', () => {
    expectTypeOf<Extract<SendTypeRequest, { readonly box: CoordinatorLineBox }>['workItemId']>().toEqualTypeOf<string>();
    expectTypeOf<Extract<SendTypeRequest, { readonly box: CoordinatorLineBox }>['box']>().toEqualTypeOf<'coordinator_prepare' | 'coordinator_suggest'>();
    expectTypeOf<Extract<SendTypeRequest, { readonly box: CoordinatorLineBox }>>().not.toHaveProperty('askId');
    expectTypeOf<Extract<SendTypeRequest, { readonly box: 'chat_view' | 'dock' }>>().not.toHaveProperty('workItemId');
    expectTypeOf<Extract<SendTypeRequest, { readonly box: 'sign_off_delivery' }>>().not.toHaveProperty('workItemId');
  });
});

describe('readSendTypeRequest for the answer to a Codex tab writer’s plan', () => {
  it.each([['plan_approved', PLAN_APPROVED_LINE], ['keep_planning', KEEP_PLANNING_LINE]] as const)(
    'reads the plan and its line (%s) and supplies the fixed line itself', (line, text) => {
      expect(readSendTypeRequest({ sessionId: SESSION, box: 'plan_delivery', askId: 'plan-1', line, mailBatchId: 'a'.repeat(64) }))
        .toEqual({ sessionId: SESSION, box: 'plan_delivery', text, askId: 'plan-1', line });
    });

  /* A Keep planning note never types: the agent reads it in plan_review. */
  it.each<[string, unknown]>([
    ['text of its own', { sessionId: SESSION, box: 'plan_delivery', askId: 'plan-1', line: 'keep_planning', text: 'Split the migration first.' }],
    ['no plan', { sessionId: SESSION, box: 'plan_delivery', line: 'plan_approved' }],
    ['no line', { sessionId: SESSION, box: 'plan_delivery', askId: 'plan-1' }],
    ['the Sign off’s line', { sessionId: SESSION, box: 'plan_delivery', askId: 'plan-1', line: 'sign_off' }],
    ['a plan past the bound', { sessionId: SESSION, box: 'plan_delivery', askId: 'a'.repeat(257), line: 'plan_approved' }],
    ['a lone surrogate in the plan', { sessionId: SESSION, box: 'plan_delivery', askId: `plan ${LONE_HIGH}`, line: 'plan_approved' }],
  ])('refuses %s', (_name, value) => {
    expect(readSendTypeRequest(value)).toBeNull();
  });
});

describe('readSendTypeRequest for a Sign off', () => {
  it('uses the fixed same-stage instruction for a skill stop', () => {
    const request = { sessionId: SESSION, box: 'sign_off_delivery', askId: 'step-1', line: 'skill_stop' };
    expect(readSendTypeRequest(request)).toEqual({ sessionId: SESSION, box: request.box, askId: 'step-1', text: SKILL_STEP_LINE });
    expect(readSendTypeRequest({ ...request, line: 'other' })).toBeNull();
    expect(readSendTypeRequest({ ...request, text: 'override' })).toBeNull();
  });

  it('reads the sign-off it names and supplies the fixed line itself', () => {
    expect(readSendTypeRequest({ sessionId: SESSION, box: 'sign_off_delivery', askId: 'ask-1', mailBatchId: 'a'.repeat(64) }))
      .toEqual({ sessionId: SESSION, box: 'sign_off_delivery', text: SIGN_OFF_LINE, askId: 'ask-1' });
  });

  it.each<[string, unknown]>([
    ['text of its own', { sessionId: SESSION, box: 'sign_off_delivery', askId: 'ask-1', text: SIGN_OFF_LINE }],
    ['no sign-off', { sessionId: SESSION, box: 'sign_off_delivery' }],
    ['an empty sign-off', { sessionId: SESSION, box: 'sign_off_delivery', askId: '' }],
    ['a sign-off past the bound', { sessionId: SESSION, box: 'sign_off_delivery', askId: 'a'.repeat(257) }],
    ['a sign-off that is not a string', { sessionId: SESSION, box: 'sign_off_delivery', askId: 7 }],
    ['a lone surrogate in the sign-off', { sessionId: SESSION, box: 'sign_off_delivery', askId: `ask ${LONE_HIGH}` }],
  ])('refuses %s', (_name, value) => {
    expect(readSendTypeRequest(value)).toBeNull();
  });

  /* Checked by `npm run typecheck:test`; the assertions do nothing at run time. */
  it('carries a sign-off only on the Sign off line, and a mail batch only on a mail delivery', () => {
    expectTypeOf<Extract<SendTypeRequest, { readonly box: 'sign_off_delivery' }>['askId']>().toEqualTypeOf<string>();
    expectTypeOf<Extract<SendTypeRequest, { readonly box: 'sign_off_delivery' }>>().not.toHaveProperty('mailBatchId');
    expectTypeOf<Extract<SendTypeRequest, { readonly box: 'mail_delivery' }>['mailBatchId']>().toEqualTypeOf<string>();
    expectTypeOf<Extract<SendTypeRequest, { readonly box: 'mail_delivery' }>>().not.toHaveProperty('askId');
    expectTypeOf<Extract<SendTypeRequest, { readonly box: 'chat_view' | 'dock' }>['box']>().toEqualTypeOf<'chat_view' | 'dock'>();
    expectTypeOf<Extract<SendTypeRequest, { readonly box: 'chat_view' | 'dock' }>>().not.toHaveProperty('askId');
    expectTypeOf<Extract<SendTypeRequest, { readonly box: 'chat_view' | 'dock' }>>().not.toHaveProperty('mailBatchId');
  });
});

describe("readSendTypeRequest for a kept card's line", () => {
  const ANSWER = { decision: 'answer', answers: [{ index: 0, values: ['Postgres'] }, { index: 1, values: [], text: `fine ${EMOJI}` }] } as const;

  it('reads the card and its decision, and carries no text, which the sidecar builds', () => {
    expect(readSendTypeRequest({ sessionId: SESSION, box: 'kept_ask', askId: 'kept-1', kept: { decision: 'ask_again', extra: 1 } }))
      .toEqual({ sessionId: SESSION, box: 'kept_ask', text: '', askId: 'kept-1', kept: { decision: 'ask_again' } });
    expect(readSendTypeRequest({ sessionId: SESSION, box: 'kept_ask', askId: 'kept-1', kept: ANSWER }))
      .toEqual({ sessionId: SESSION, box: 'kept_ask', text: '', askId: 'kept-1', kept: ANSWER });
  });

  it.each<[string, unknown]>([
    ['text of its own', { sessionId: SESSION, box: 'kept_ask', askId: 'kept-1', kept: { decision: 'ask_again' }, text: 'Ask it again.' }],
    ['no card', { sessionId: SESSION, box: 'kept_ask', kept: { decision: 'ask_again' } }],
    ['a card past the bound', { sessionId: SESSION, box: 'kept_ask', askId: 'a'.repeat(257), kept: { decision: 'ask_again' } }],
    ['no decision', { sessionId: SESSION, box: 'kept_ask', askId: 'kept-1' }],
    ['Dismiss, which goes through the answer route', { sessionId: SESSION, box: 'kept_ask', askId: 'kept-1', kept: { decision: 'dismiss' } }],
    ['an answer with no items', { sessionId: SESSION, box: 'kept_ask', askId: 'kept-1', kept: { decision: 'answer', answers: [] } }],
    ['an item with a negative index', { sessionId: SESSION, box: 'kept_ask', askId: 'kept-1',
      kept: { decision: 'answer', answers: [{ index: -1, values: ['a'] }] } }],
    ['an item whose values are not strings', { sessionId: SESSION, box: 'kept_ask', askId: 'kept-1',
      kept: { decision: 'answer', answers: [{ index: 0, values: [1] }] } }],
    ['a lone surrogate in a typed answer', { sessionId: SESSION, box: 'kept_ask', askId: 'kept-1',
      kept: { decision: 'answer', answers: [{ index: 0, values: [], text: `no ${LONE_LOW}` }] } }],
  ])('refuses %s', (_name, value) => {
    expect(readSendTypeRequest(value)).toBeNull();
  });

  it('copies only the known fields of a line', () => {
    expect(readKeptLine({ decision: 'answer', answers: [{ index: 2, values: ['x'], note: 'dropped' }], extra: true }))
      .toEqual({ decision: 'answer', answers: [{ index: 2, values: ['x'] }] });
    expect(readKeptLine(null)).toBeNull();
  });

  /* Checked by `npm run typecheck:test`; the assertions do nothing at run time. */
  it('carries the card and its line only on a kept card\'s box', () => {
    expectTypeOf<Extract<SendTypeRequest, { readonly box: 'kept_ask' }>['askId']>().toEqualTypeOf<string>();
    expectTypeOf<Extract<SendTypeRequest, { readonly box: 'sign_off_delivery' }>>().not.toHaveProperty('kept');
    expectTypeOf<Extract<SendTypeRequest, { readonly box: 'chat_view' | 'dock' }>>().not.toHaveProperty('kept');
  });
});

describe('readSendQueueAction', () => {
  it.each(['send_now', 'send_anyway', 'edit_begin', 'edit_end', 'remove'] as const)('reads %s on a tray send or a text send, and drops other fields', (action) => {
    expect(readSendQueueAction({ action, id: 'ts_1', text: 'ignored' })).toEqual({ action, id: 'ts_1' });
    expect(readSendQueueAction({ action, id: RECORD })).toEqual({ action, id: RECORD });
  });

  it.each(['send_now', 'send_anyway', 'edit_begin', 'edit_end', 'remove'] as const)('refuses %s with no id, an empty id or an id that is not a string', (action) => {
    expect(readSendQueueAction({ action })).toBeNull();
    expect(readSendQueueAction({ action, id: '' })).toBeNull();
    expect(readSendQueueAction({ action, id: 7 })).toBeNull();
  });

  it('reads take_returned only for a send record id', () => {
    expect(readSendQueueAction({ action: 'take_returned', id: RECORD, box: 'dock' })).toEqual({ action: 'take_returned', id: RECORD });
    expect(readSendQueueAction({ action: 'take_returned', id: 'ts_1' })).toBeNull();
  });

  it('reads resolve_record only for a send record id', () => {
    expect(readSendQueueAction({ action: 'resolve_record', id: RECORD, text: 'again' })).toEqual({ action: 'resolve_record', id: RECORD });
    expect(readSendQueueAction({ action: 'resolve_record', id: 'ts_1' })).toBeNull();
    expect(readSendQueueAction({ action: 'resolve_record' })).toBeNull();
  });

  it('reads retry_record only for a send record id with the session that sent it', () => {
    expect(readSendQueueAction({ action: 'retry_record', id: RECORD, sessionId: 's-1', text: 'again' }))
      .toEqual({ action: 'retry_record', id: RECORD, sessionId: 's-1' });
    expect(readSendQueueAction({ action: 'retry_record', id: RECORD })).toBeNull();
    expect(readSendQueueAction({ action: 'retry_record', id: RECORD, sessionId: '' })).toBeNull();
    expect(readSendQueueAction({ action: 'retry_record', id: 'ts_1', sessionId: 's-1' })).toBeNull();
  });

  it.each([
    ['a tray send id', 'ts_1'],
    ['uppercase hex', `rec_${'0123456789ABCDEF'.repeat(2)}`],
    ['31 hex digits', `rec_${'0123456789abcdef'.repeat(2).slice(1)}`],
    ['33 hex digits', `${RECORD}0`],
    ['another prefix', `req_${'0123456789abcdef'.repeat(2)}`],
    ['a trailing newline', `${RECORD}\n`],
  ])('refuses edit_text and take_returned on %s', (_name, id) => {
    expect(readSendQueueAction({ action: 'edit_text', id, text: 'new words' })).toBeNull();
    expect(readSendQueueAction({ action: 'take_returned', id })).toBeNull();
  });

  it('reads edit_text with any well-formed text, so desktop main answers an empty or overlong one itself', () => {
    expect(readSendQueueAction({ action: 'edit_text', id: RECORD, text: 'new words', notes: [] }))
      .toEqual({ action: 'edit_text', id: RECORD, text: 'new words' });
    expect(readSendQueueAction({ action: 'edit_text', id: RECORD, text: '' })).toEqual({ action: 'edit_text', id: RECORD, text: '' });
    const long = 'x'.repeat(SEND_RECORD_TEXT_MAX_CHARS + 1);
    expect(readSendQueueAction({ action: 'edit_text', id: RECORD, text: long })).toEqual({ action: 'edit_text', id: RECORD, text: long });
  });

  it.each<[string, unknown]>([
    ['no text', undefined],
    ['null text', null],
    ['text that is not a string', ['new words']],
    ['a lone surrogate', `new ${LONE_HIGH}`],
  ])('refuses edit_text with %s', (_name, text) => {
    expect(readSendQueueAction({ action: 'edit_text', id: RECORD, text })).toBeNull();
  });

  it("reads edit_notes with each note's new words or null for a highlight, and drops other fields", () => {
    expect(readSendQueueAction({
      action: 'edit_notes', id: 'ts_1', text: 'ignored',
      notes: [{ noteId: 'tn_1', note: 'Is this cached?', quote: 'ignored' }, { noteId: 'tn_2', note: null }],
    })).toEqual({ action: 'edit_notes', id: 'ts_1', notes: [{ noteId: 'tn_1', note: 'Is this cached?' }, { noteId: 'tn_2', note: null }] });
  });

  /* TRAY_NOTE_MAX_CHARS counts code points, as the sidecar's model does, so
     a note of emoji at the bound reads although it holds twice as many
     UTF-16 code units. */
  it('bounds each note by code points', () => {
    const atBound = EMOJI.repeat(TRAY_NOTE_MAX_CHARS);
    expect(readSendQueueAction({ action: 'edit_notes', id: 'ts_1', notes: [{ noteId: 'tn_1', note: atBound }] }))
      .toEqual({ action: 'edit_notes', id: 'ts_1', notes: [{ noteId: 'tn_1', note: atBound }] });
    expect(readSendQueueAction({ action: 'edit_notes', id: 'ts_1', notes: [{ noteId: 'tn_1', note: `${atBound}x` }] })).toBeNull();
  });

  it('reads as many notes as a send carries, and no more', () => {
    const notes = (count: number) => Array.from({ length: count }, (_, index) => ({ noteId: `tn_${index}`, note: null }));
    expect(readSendQueueAction({ action: 'edit_notes', id: 'ts_1', notes: notes(TRAY_SEND_MAX_NOTES) }))
      .toEqual({ action: 'edit_notes', id: 'ts_1', notes: notes(TRAY_SEND_MAX_NOTES) });
    expect(readSendQueueAction({ action: 'edit_notes', id: 'ts_1', notes: notes(TRAY_SEND_MAX_NOTES + 1) })).toBeNull();
  });

  it.each<[string, unknown]>([
    ['no id', { action: 'edit_notes', notes: [{ noteId: 'tn_1', note: 'hi' }] }],
    ['an empty id', { action: 'edit_notes', id: '', notes: [{ noteId: 'tn_1', note: 'hi' }] }],
    ['no notes', { action: 'edit_notes', id: 'ts_1' }],
    ['notes that are not a list', { action: 'edit_notes', id: 'ts_1', notes: { tn_1: 'hi' } }],
    ['an empty list', { action: 'edit_notes', id: 'ts_1', notes: [] }],
    ['a note that is not an object', { action: 'edit_notes', id: 'ts_1', notes: ['hi'] }],
    ['a note with no id', { action: 'edit_notes', id: 'ts_1', notes: [{ note: 'hi' }] }],
    ['a note with an empty id', { action: 'edit_notes', id: 'ts_1', notes: [{ noteId: '', note: 'hi' }] }],
    ['a note with no words field', { action: 'edit_notes', id: 'ts_1', notes: [{ noteId: 'tn_1' }] }],
    ['words that are not a string', { action: 'edit_notes', id: 'ts_1', notes: [{ noteId: 'tn_1', note: 3 }] }],
    ['words with a lone surrogate', { action: 'edit_notes', id: 'ts_1', notes: [{ noteId: 'tn_1', note: `a${LONE_LOW}` }] }],
    ['one bad note among good ones', { action: 'edit_notes', id: 'ts_1', notes: [{ noteId: 'tn_1', note: 'hi' }, { noteId: 'tn_2' }] }],
  ])('refuses edit_notes with %s', (_name, value) => {
    expect(readSendQueueAction(value)).toBeNull();
  });

  it.each<[string, unknown]>([
    ['no body', undefined],
    ['null', null],
    ['an array', ['remove', RECORD]],
    ['no action', { id: RECORD }],
    ['an unknown action', { action: 'resolve', id: RECORD }],
    ['an action that is not a string', { action: 1, id: RECORD }],
  ])('refuses %s', (_name, value) => {
    expect(readSendQueueAction(value)).toBeNull();
  });
});

/* Checked by `npm run typecheck:test`; the assertions do nothing at run time. */
describe('the outcomes the window words', () => {
  it('names each cause of returned text, and each failure of a text send or an action', () => {
    expectTypeOf<SendReturnCause>().toEqualTypeOf<'removed_by_user' | 'restarted' | 'switched_accounts' | 'agent_ended' | 'not_delivered'>();
    expectTypeOf<Extract<SendTypeOutcome, { kind: 'failed' }>['failure']>().toEqualTypeOf<'not_main_frame' | 'unavailable' | 'not_delivered'>();
    expectTypeOf<Extract<SendQueueActionOutcome, { kind: 'failed' }>['failure']>().toEqualTypeOf<'not_main_frame' | 'unavailable'>();
  });

  it('marks an item a release types now, of either kind', () => {
    expectTypeOf<QueuedItem['typing']>().toEqualTypeOf<boolean | undefined>();
  });

  it('answers an Edit box opening or closing with edit_held, and holds the checks ten minutes at most', () => {
    expectTypeOf<Extract<SendQueueActionOutcome, { kind: 'edit_held' }>>().toEqualTypeOf<{ readonly kind: 'edit_held' }>();
    expect(SEND_QUEUE_EDIT_HOLD_MS).toBe(600_000);
  });
});
