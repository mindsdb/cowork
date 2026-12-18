import { describe, expect, it, vi } from 'vitest';
import { EVERY_STEPS, createNarrator, onlyDoing, worthSaying } from './narrator';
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

/* The narrator hands each item to the call's arbiter: here, `send` keeps
   them; `said(i)` is the content as it would go out (no bridge). */
function setup() {
  const send = vi.fn();
  const narrator = createNarrator({ send });
  const content = (c, bridge = '') => (typeof c === 'function' ? c(bridge) : c);
  const said = () => send.mock.calls.map(([c, item]) => ({ text: content(c), item }));
  return { narrator, send, said, content };
}

describe('one speaker per event', () => {
  it("says nothing about what the person just said (a stop, a no, a new objective): GPT-Live answers it", () => {
    const { narrator, said } = setup();
    const t = createTaskState({ text: 'open contacts' });
    t.subscribe((state, before) => narrator.observe(state, before));
    t.setObjective({ text: 'and call Bo', append: true, heard: true });
    t.stop(undefined, { heard: true });
    expect(said().map((x) => x.text).filter((c) => /say this now/.test(c))).toEqual([]);
  });

  it('a stop that is not the person\'s is said', () => {
    const { narrator, said, content, send } = setup();
    const t = createTaskState({ text: 'x' });
    t.subscribe((state, before) => narrator.observe(state, before));
    t.finish('failed', 'Zoom quit.');
    const last = said().at(-1);
    expect(last.text).toMatch(/say this now: Tell the person in one short sentence that it did not work/);
    // A failure is a change of track: it cuts in at a sentence's end, with a bridge.
    expect(last.item).toMatchObject({ source: 'task-failed', priority: 1, bridge: 'update' });
    expect(content(send.mock.calls.at(-1)[0], 'Quick update:')).toMatch(/Start with "Quick update:"$/);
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
    const { narrator, send, said } = setup();
    const t = createTaskState({ text: 'open contacts' });
    narrator.observe(t.get(), null);
    expect(send).toHaveBeenCalledTimes(1);
    expect(said()[0].text).toMatch(/Computer task state.*"objective":"open contacts"/);
    // The start is the operator's to say (operate_computer's answer): one speaker.
    expect(said()[0].text).toMatch(/Don't say anything about this unless the person asks/);
    // Silent: only while nothing speaks (P4).
    expect(said()[0].item).toEqual({ source: 'task-state', priority: 4 });
    const before = t.get();
    t.update({ observation: { app: 'Finder', window: 'Home', summary: '' } });
    narrator.observe(t.get(), before);
    expect(said()[1].text).toMatch(/Don't say anything about this unless the person asks/);
  });

  it('gives each news its weight: a question or a failure is a change of track, done an answer, progress the least', () => {
    const { narrator, said } = setup();
    const t = createTaskState({ text: 'x' });
    narrator.observe(t.get(), null);
    const s = t.get();
    narrator.observe({ ...s, objective: { ...s.objective, version: 2 } }, s);
    narrator.observe({ ...s, steps: [1, 2, 3] }, { ...s, steps: [1, 2] });
    narrator.observe({ ...s, status: 'done' }, s);
    expect(said().slice(1).map((x) => [x.item.source, x.item.priority])).toEqual([['task-objective', 1], ['task-progress', 3], ['task-done', 2]]);
    expect(said()[2].item.key).toBe('progress');
  });

  it('progress goes stale once the task ends, and another task\'s news once a new one starts', () => {
    const { narrator, said } = setup();
    const t = createTaskState({ text: 'x' });
    narrator.observe(t.get(), null);
    const s = t.get();
    narrator.observe({ ...s, steps: [1, 2, 3] }, { ...s, steps: [1, 2] });
    const progress = said().at(-1).item;
    expect(progress.stale()).toBe(false);
    narrator.observe({ ...s, status: 'done', steps: [1, 2, 3] }, { ...s, steps: [1, 2, 3] });
    expect(progress.stale()).toBe(true);
    narrator.stop();
    expect(said().at(-1).item.stale()).toBe(true);
  });

  it('says the question itself, as a question, and never one already answered on the pill', () => {
    const { narrator, said } = setup();
    const t = createTaskState({ text: 'x' });
    narrator.observe(t.get(), null);
    const s = t.get();
    const waiting = { ...s, status: 'waiting_confirm', note: 'Call Sam Rivera?' };
    narrator.observe(waiting, s);
    const question = said().at(-1);
    expect(question.text).toMatch(/say this now: .*"Call Sam Rivera\?"$/);
    expect(question.item).toMatchObject({ priority: 1, question: true, said: 'Call Sam Rivera?' });
    expect(question.item.stale()).toBe(false);
    // Answered on the pill before it was said: stale, so the arbiter never says it.
    narrator.observe({ ...s, status: 'running' }, waiting);
    expect(question.item.stale()).toBe(true);
  });
});

describe('the stuck ladder on the call', () => {
  it('says a rung\'s line once, as is, and the stuck question verbatim', () => {
    const { narrator, said } = setup();
    const t = createTaskState({ text: 'x' });
    t.subscribe((state, before) => narrator.observe(state, before));
    narrator.say('Let me check the plan with Anton.', t.get());
    expect(said().at(-1).text).toMatch(/say exactly this now, once, and nothing more: "Let me check the plan with Anton\."$/);
    expect(said().at(-1).item).toMatchObject({ source: 'task-line', priority: 3, key: 'ladder', said: 'Let me check the plan with Anton.' });
    const { narrator: n2, said: s2 } = setup();
    const t2 = createTaskState({ text: 'x' });
    t2.subscribe((state, before) => n2.observe(state, before));
    void t2.waitForHelp("I'm in Zoom, but I can't find \"New Meeting\". Where should I click, or should I try something else?");
    expect(s2().at(-1).text).toMatch(/Tell the person exactly what the note says.*"I'm in Zoom, but I can't find/);
    expect(s2().at(-1).item).toMatchObject({ source: 'task-waiting_help', priority: 1, question: true });
  });
});
