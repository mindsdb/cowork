import { describe, expect, it, vi } from 'vitest';
import { EVERY_STEPS, MIN_GAP_MS, createNarrator, onlyDoing, worthSaying } from './narrator';
import { createTaskState } from './taskState';

describe('worthSaying', () => {
  const t = createTaskState({ text: 'open contacts' });
  const s = t.get();
  it.each([
    ['a start', s, null, 'started'],
    ['a status change', { ...s, status: 'waiting_confirm' }, s, 'waiting_confirm'],
    ['a new objective', { ...s, objective: { ...s.objective, version: 2 } }, s, 'objective'],
    ['every 3rd step', { ...s, steps: [1, 2, 3] }, { ...s, steps: [1, 2] }, 'progress'],
    ['another step', { ...s, steps: [1, 2] }, { ...s, steps: [1] }, ''],
    ['an observation', { ...s, observation: { app: 'Finder' } }, s, ''],
  ])('%s', (_what, state, before, why) => {
    expect(worthSaying(state, before)).toBe(why);
  });
  it('counts steps by EVERY_STEPS', () => expect(EVERY_STEPS).toBe(3));
});

function setup({ speaking = false } = {}) {
  let now = 10_000;
  const timers = [];
  const send = vi.fn();
  const talking = { on: speaking };
  const narrator = createNarrator({
    send, personSpeaking: () => talking.on, now: () => now,
    setTimer: (fn, ms) => { timers.push({ fn, at: now + ms }); return timers.length; },
    clearTimer: () => {},
  });
  const advance = (ms) => {
    now += ms;
    timers.splice(0).filter((x) => x.at <= now).forEach((x) => x.fn());
  };
  return { narrator, send, advance, talking, timers };
}

describe('one speaker per event', () => {
  it("says nothing about what the person just said (a stop, a no, a new objective): GPT-Live answers it", () => {
    const { narrator, send } = setup();
    const t = createTaskState({ text: 'open contacts' });
    t.subscribe((state, before) => narrator.observe(state, before));
    t.setObjective({ text: 'and call Bo', append: true, heard: true });
    t.stop(undefined, { heard: true });
    expect(send.mock.calls.map(([c]) => c).filter((c) => /say this now/.test(c))).toEqual([]);
  });

  it('a stop that is not the person\'s is said', () => {
    const { narrator, send } = setup();
    const t = createTaskState({ text: 'x' });
    t.subscribe((state, before) => narrator.observe(state, before));
    t.finish('failed', 'Zoom quit.');
    expect(send.mock.calls.at(-1)[0]).toMatch(/say this now: Tell the person in one short sentence that it did not work/);
  });

  it("ignores the widget's legend changing", () => {
    const { narrator, send } = setup();
    const t = createTaskState({ text: 'x' });
    t.subscribe((state, before) => narrator.observe(state, before));
    t.update({ doing: { action: 'click', target: 'New Meeting' } });
    expect(send).not.toHaveBeenCalled();
    const s = t.get();
    expect(onlyDoing({ ...s, doing: { action: 'type', target: 'x' } }, s)).toBe(true);
    expect(onlyDoing({ ...s, doing: null, status: 'done' }, s)).toBe(false);
  });
});

describe('createNarrator', () => {
  it('says a meaningful change with the state, and keeps quiet ones current without a word', () => {
    const { narrator, send } = setup();
    const t = createTaskState({ text: 'open contacts' });
    narrator.observe(t.get(), null);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatch(/Computer task state.*"objective":"open contacts"/);
    // The start is the operator's to say (operate_computer's answer): one speaker.
    expect(send.mock.calls[0][0]).toMatch(/Don't say anything about this unless the person asks/);
    const before = t.get();
    t.update({ observation: { app: 'Finder', window: 'Home', summary: '' } });
    narrator.observe(t.get(), before);
    expect(send.mock.calls[1][0]).toMatch(/Don't say anything about this unless the person asks/);
  });

  it(`says at most one update every ${MIN_GAP_MS} ms, the latest that waited`, () => {
    const { narrator, send, advance } = setup();
    const t = createTaskState({ text: 'x' });
    narrator.observe(t.get(), null);
    const s = t.get();
    // The start is quiet (context only); the objective change is said at once.
    narrator.observe({ ...s, objective: { ...s.objective, version: 2 } }, s);
    narrator.observe({ ...s, status: 'done' }, s);
    expect(send).toHaveBeenCalledTimes(2);
    advance(MIN_GAP_MS);
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[2][0]).toMatch(/that it is done/);
  });

  it('never speaks over the person: it waits until they stop', () => {
    const { narrator, send, advance, talking } = setup({ speaking: true });
    const t = createTaskState({ text: 'x' });
    const s = t.get();
    narrator.observe({ ...s, status: 'failed' }, s);
    expect(send).not.toHaveBeenCalled();
    advance(5_000);
    expect(send).not.toHaveBeenCalled();
    talking.on = false;
    advance(600);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('a confirmation question is not replaced by a progress line', () => {
    const { narrator, send, advance } = setup();
    const t = createTaskState({ text: 'x' });
    narrator.observe(t.get(), null);
    const s = t.get();
    narrator.observe({ ...s, status: 'waiting_confirm' }, s);
    narrator.observe({ ...s, status: 'waiting_confirm', steps: [1, 2, 3] }, { ...s, status: 'waiting_confirm', steps: [1, 2] });
    advance(MIN_GAP_MS);
    expect(send.mock.calls[1][0]).toMatch(/Ask the person exactly the question in the note, once/);
  });

  it('says the question itself, once, and never one already answered on the pill', () => {
    const { narrator, send, advance } = setup();
    const t = createTaskState({ text: 'x' });
    narrator.observe(t.get(), null);
    const s = t.get();
    const waiting = { ...s, status: 'waiting_confirm', note: 'Call Alejandro Torres?' };
    narrator.observe(waiting, s);
    expect(send.mock.calls.at(-1)[0]).toMatch(/say this now: .*"Call Alejandro Torres\?"$/);
    expect(send.mock.calls.filter((c) => /Call Alejandro Torres/.test(c[0]) && /say this now/.test(c[0]))).toHaveLength(1);
    // A second question, answered on the pill before the gap passed: never said.
    const again = { ...s, status: 'waiting_confirm', note: 'Send to Bo?' };
    narrator.observe(again, { ...s, status: 'running' });
    narrator.observe({ ...s, status: 'running' }, again);
    advance(MIN_GAP_MS * 2);
    expect(send.mock.calls.some((c) => /Send to Bo/.test(c[0]) && /say this now/.test(c[0]))).toBe(false);
  });
});

describe('the stuck ladder on the call', () => {
  it('says a rung\'s line once, as is, and the stuck question verbatim', () => {
    const { narrator, send } = setup();
    const t = createTaskState({ text: 'x' });
    t.subscribe((state, before) => narrator.observe(state, before));
    narrator.say('Let me check the plan with Anton.', t.get());
    expect(send.mock.calls.at(-1)[0]).toMatch(/say exactly this now, once, and nothing more: "Let me check the plan with Anton\."$/);
    const { narrator: n2, send: s2 } = setup();
    const t2 = createTaskState({ text: 'x' });
    t2.subscribe((state, before) => n2.observe(state, before));
    void t2.waitForHelp("I'm in Zoom, but I can't find \"New Meeting\". Where should I click, or should I try something else?");
    expect(s2.mock.calls.at(-1)[0]).toMatch(/Tell the person exactly what the note says.*"I'm in Zoom, but I can't find/);
  });
});
