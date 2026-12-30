import { describe, expect, it } from 'vitest';
import { INITIAL_WIDGET, endedTaskKey, widgetCaption, widgetLine, widgetReducer, withoutTask, type WidgetAction, type WidgetModel } from './widgetState';
import type { CallTask } from '../../shared/computer-contract';

const run = (actions: WidgetAction[], from: WidgetModel = INITIAL_WIDGET) => actions.reduce(widgetReducer, from);
const confirm = { id: 'c-1', summary: 'Send?', detail: '', countdownS: 10, at: null };

describe('the widget state machine', () => {
  it('listens while the key is held, and thinks once it is let go with words', () => {
    let s = run([{ type: 'talk_down' }]);
    expect(s.phase).toBe('listening');
    s = run([{ type: 'transcript', text: 'reply to Ana' }, { type: 'talk_up' }], s);
    expect(s).toMatchObject({ phase: 'thinking', transcript: 'reply to Ana' });
  });

  it('goes back to idle when the key is let go with nothing said', () => {
    expect(run([{ type: 'talk_down' }, { type: 'talk_up' }]).phase).toBe('idle');
  });

  it('streams the answer, works, and finishes', () => {
    const s = run([{ type: 'submit', text: 'open Safari' }, { type: 'chunk', text: 'Opening ' }, { type: 'chunk', text: 'Safari.' }]);
    expect(s).toMatchObject({ phase: 'working', answer: 'Opening Safari.' });
    expect(run([{ type: 'done' }], s).phase).toBe('done');
    expect(run([{ type: 'done' }, { type: 'settle' }], s).phase).toBe('idle');
  });

  it('follows main\'s state and preview', () => {
    let s = run([{ type: 'event', event: { kind: 'state', state: 'working', label: 'Clicking Reply…' } }]);
    expect(s).toMatchObject({ phase: 'working', label: 'Clicking Reply…' });
    s = run([{ type: 'event', event: { kind: 'preview', x: 10, y: 20, label: 'Reply' } }], s);
    expect(s.preview).toEqual({ x: 10, y: 20, label: 'Reply' });
    expect(run([{ type: 'event', event: { kind: 'cancel_preview' } }], s).preview).toBeNull();
  });

  it('waits on the confirm pill and leaves it only for its own id', () => {
    let s = run([{ type: 'event', event: { kind: 'state', state: 'working', label: '' } }, { type: 'event', event: { kind: 'confirm', confirm } }]);
    expect(s).toMatchObject({ phase: 'waiting', confirm });
    expect(run([{ type: 'event', event: { kind: 'confirm_closed', id: 'c-2' } }], s).confirm).toEqual(confirm);
    s = run([{ type: 'event', event: { kind: 'confirm_closed', id: 'c-1' } }], s);
    expect(s).toMatchObject({ phase: 'working', confirm: null });
  });

  it('ignores the talk key and the typed field while a confirm is open', () => {
    const s = run([{ type: 'event', event: { kind: 'confirm', confirm } }]);
    expect(run([{ type: 'talk_down' }], s)).toBe(s);
    expect(run([{ type: 'type_open' }], s)).toBe(s);
  });

  it('stops: clears the confirm and the preview, and counts the stop', () => {
    const s = run([{ type: 'event', event: { kind: 'confirm', confirm } }, { type: 'event', event: { kind: 'stop' } }]);
    expect(s).toMatchObject({ phase: 'stopped', confirm: null, preview: null, stops: 1 });
    expect(run([{ type: 'done' }], s).phase).toBe('stopped');
  });

  it('shows an error and settles from it', () => {
    const s = run([{ type: 'failed', message: 'nope' }]);
    expect(s).toMatchObject({ phase: 'error', error: 'nope' });
    expect(run([{ type: 'settle' }], s)).toMatchObject({ phase: 'idle', error: '' });
  });

  it('opens the typed field from the tray', () => {
    expect(run([{ type: 'event', event: { kind: 'type' } }]).typing).toBe(true);
  });
});

describe('the call in the widget', () => {
  const call = { phase: 'live' as const, micOn: true, handsFree: false, agentSpeaking: false, working: false, user: '', agent: '', userLevel: 0, agentLevel: 0, notice: '', task: null as CallTask | null, agentName: 'Anton', detail: '', pending: false };
  const send = (c: typeof call | Record<string, unknown>, from: WidgetModel = INITIAL_WIDGET) => widgetReducer(from, { type: 'event', event: { kind: 'call', call: c as typeof call } });

  it('listens while the microphone is open, works while Anton speaks or works, and is done when the call ends', () => {
    let s = send({ ...call, phase: 'starting' });
    expect(s.phase).toBe('thinking');
    s = send(call, s);
    expect(s.phase).toBe('listening');
    // What either side says is heard, never shown.
    s = send({ ...call, micOn: false, agentSpeaking: true, agent: 'Opening Mail.' }, s);
    expect(s).toMatchObject({ phase: 'working', answer: '', transcript: '' });
    expect(widgetLine(s).status).toBe('speaking');
    s = send({ ...call, phase: 'idle', micOn: false }, s);
    expect(s.phase).toBe('done');
  });

  it.each([
    [{ status: 'running', action: 'click', target: 'New Meeting', note: '' }, 'acting', { action: 'click', target: 'New Meeting' }, ''],
    [{ status: 'running', action: 'read', target: 'Zoom', note: '' }, 'thinking', { action: 'read', target: 'Zoom' }, ''],
    [{ status: 'running', action: 'plan', target: '', note: '' }, 'thinking', { action: 'plan', target: '' }, ''],
    [{ status: 'running', action: 'look', target: '', note: '' }, 'thinking', { action: 'look', target: '' }, ''],
    [{ status: 'waiting_confirm', action: '', target: '', note: 'Delete Note?' }, 'waiting', null, 'Delete Note?'],
    [{ status: 'waiting_help', action: '', target: '', note: "I can't find New Meeting." }, 'needHelp', null, "I can't find New Meeting."],
    [{ status: 'done', action: '', target: '', note: '' }, 'done', null, ''],
    [{ status: 'failed', action: '', target: '', note: 'Zoom is not open.' }, 'failed', null, 'Zoom is not open.'],
  ] as const)('shows the task: %j', (task, status, doing, detail) => {
    const s = send({ ...call, micOn: false, working: true, task });
    expect(widgetLine(s)).toEqual({ status, doing, label: '', detail });
  });

  it('shows the status without a task, and nothing when idle', () => {
    expect(widgetLine(send(call)).status).toBe('listening');
    expect(widgetLine(send({ ...call, micOn: false, working: true })).status).toBe('thinking');
    expect(widgetLine(INITIAL_WIDGET).status).toBeNull();
    expect(widgetLine(run([{ type: 'failed', message: 'nope' }]))).toMatchObject({ status: 'failed', detail: 'nope' });
  });

  it("never puts the call's words in the answer card: they are heard", () => {
    const s = send({ ...call, micOn: false, detail: 'Your screen shows Notes with a long grocery list.' });
    expect(s.answer).toBe('');
  });

  it("keys a finished task's news by what it says, and can show the call without it", () => {
    const failed = send({ ...call, task: { status: 'failed', action: '', target: '', note: "I couldn't." } });
    expect(endedTaskKey(failed)).toBe("failed|I couldn't.");
    expect(endedTaskKey(send({ ...call, task: { status: 'running', action: '', target: '', note: '' } }))).toBe('');
    expect(endedTaskKey(send(call))).toBe('');
    expect(endedTaskKey(INITIAL_WIDGET)).toBe('');
    expect(widgetLine(withoutTask(failed)).status).toBe('listening');
    expect(withoutTask(INITIAL_WIDGET)).toBe(INITIAL_WIDGET);
  });

  it('opens the typed field when the call can\'t run', () => {
    expect(send({ ...call, phase: 'unavailable' }).typing).toBe(true);
  });

  it('keeps the confirm pill waiting through call updates', () => {
    const waiting = run([{ type: 'event', event: { kind: 'confirm', confirm } }]);
    expect(send(call, waiting).phase).toBe('waiting');
  });

  it('streams a typed request main runs', () => {
    let s = run([{ type: 'submit', text: 'open Mail' }]);
    s = widgetReducer(s, { type: 'event', event: { kind: 'turn', event: { type: 'chunk', text: 'Done.' } } });
    expect(s).toMatchObject({ phase: 'working', answer: 'Done.' });
    s = widgetReducer(s, { type: 'event', event: { kind: 'turn', event: { type: 'done' } } });
    expect(s.phase).toBe('done');
    s = widgetReducer(s, { type: 'event', event: { kind: 'turn', event: { type: 'failed', message: 'nope' } } });
    expect(s).toMatchObject({ phase: 'error', error: 'nope' });
  });
});

describe('connecting, from the ask to a live microphone', () => {
  const call = (phase: string) => ({ phase, micOn: true, handsFree: true, agentSpeaking: false, working: false, user: '', agent: '', userLevel: 0, agentLevel: 0, notice: '', task: null, agentName: 'Anton', detail: '', pending: false }) as never;
  const run = (actions: WidgetAction[]) => actions.reduce(widgetReducer, INITIAL_WIDGET as WidgetModel);
  const callEvent = (phase: string): WidgetAction => ({ type: 'event', event: { kind: 'call', call: call(phase) } });

  it('says Connecting, never Thinking, until the call is live', () => {
    const asked = run([{ type: 'connecting' }]);
    expect(widgetLine(asked).status).toBe('connecting');
    expect(widgetLine(run([{ type: 'connecting' }, callEvent('idle')])).status).toBe('connecting');
    expect(widgetLine(run([{ type: 'connecting' }, callEvent('starting')])).status).toBe('connecting');
    expect(widgetLine(run([{ type: 'connecting' }, callEvent('starting'), callEvent('live')])).status).toBe('listening');
  });

  it('stops connecting when the call fails, ends, is unavailable, or never reports', () => {
    expect(run([{ type: 'connecting' }, callEvent('starting'), callEvent('ended')]).connecting).toBe(false);
    expect(run([{ type: 'connecting' }, callEvent('unavailable')]).connecting).toBe(false);
    const gaveUp = run([{ type: 'connecting' }, { type: 'connecting_off' }]);
    expect(gaveUp.connecting).toBe(false);
    expect(gaveUp.phase).toBe('idle');
  });
});

describe('one answer card per turn (review)', () => {
  it('each spoken or typed turn is a new turn, so the same words twice are two answers', () => {
    const first = run([{ type: 'submit', text: 'what time is it' }, { type: 'chunk', text: 'Noon.' }]);
    const second = run([{ type: 'submit', text: 'what time is it' }, { type: 'chunk', text: 'Noon.' }], first);
    expect(second.answer).toBe(first.answer);
    expect(second.turns).toBe(first.turns + 1);
    expect(run([{ type: 'talk_down' }], second).turns).toBe(second.turns + 1);
  });
});

describe('the caption: one line beside the widget (ENG-5770 owner retest)', () => {
  const fade = { status: 4000, notice: 6000 };
  const liveCall = { phase: 'live', micOn: true, handsFree: true, agentSpeaking: false, working: false, user: '', agent: '', userLevel: 0, agentLevel: 0, notice: '', task: null, agentName: 'Anton', detail: '', pending: false } as const;
  const caption = (model: WidgetModel, shown: ReturnType<typeof widgetLine>, statusText = '', legend = '', notice = '') => widgetCaption({ model, shown, statusText, legend, notice, fade });
  const line = (status: ReturnType<typeof widgetLine>['status'], detail = '') => ({ status, doing: null, label: '', detail });

  it('says what it does, else its status word, for a few seconds', () => {
    expect(caption(INITIAL_WIDGET, line('acting'), 'Acting', 'Reading Terminal')).toEqual({ text: 'Reading Terminal', status: 'acting', ms: 4000 });
    expect(caption(INITIAL_WIDGET, line('listening'), 'Listening')).toEqual({ text: 'Listening', status: 'listening', ms: 4000 });
    expect(caption(INITIAL_WIDGET, line(null))).toBeNull();
  });

  it('a failure says what failed, a finished task its news, for a notice\'s time; a question waits', () => {
    expect(caption(INITIAL_WIDGET, line('failed', "I couldn't find Notes."), "Didn't work")).toEqual({ text: "I couldn't find Notes.", status: 'failed', ms: 6000 });
    expect(caption(INITIAL_WIDGET, line('done'), 'Done')).toEqual({ text: 'Done', status: 'done', ms: 6000 });
    expect(caption(INITIAL_WIDGET, line('needHelp', 'Can you point me to it?'), 'Need your help')).toEqual({ text: 'Need your help', status: 'needHelp', ms: 0 });
  });

  it('shows nothing while the agent speaks or a confirm asks; the typed field shows its notice', () => {
    const speaking = { ...INITIAL_WIDGET, call: { ...liveCall, agentSpeaking: true } };
    expect(caption(speaking, line('acting'), 'Acting', 'Clicking Save')).toBeNull();
    const confirming = { ...INITIAL_WIDGET, confirm: { id: 'c', summary: 'Send it?', detail: '', countdownS: 10, at: null } };
    expect(caption(confirming, line('waiting'), 'Waiting for you')).toBeNull();
    const typing = { ...INITIAL_WIDGET, typing: true };
    expect(caption(typing, line(null), '', '', 'Busy, try again in a moment.')).toEqual({ text: 'Busy, try again in a moment.', status: null, ms: 6000 });
    expect(caption(typing, line('thinking'), 'Thinking')).toBeNull();
  });
});
