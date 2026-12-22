import { describe, expect, it } from 'vitest';
import { createSpeechArbiter, P4, REPEAT_MS } from './speechArbiter';
import { createNarrator } from './narrator';
import { createTaskState } from './taskState';
import { stuckQuestion } from './stuck';

/* Every source of the computer task's speech, through the call's arbiter as
   the call wires it (useVoiceCall's speak): what is said must be the answer,
   a question to the person or a milestone, never the objective, a step, a
   plan or the task's reasoning (owner retest: "it's reading its thoughts"). */
const SECRETS = ['OBJECTIVE-WORDS', 'STEP-WORDS', 'PLAN-WORDS', 'WINDOW-WORDS'];

function call() {
  let t = 0;
  let timers = [];
  const spoken = [];
  const context = [];
  const arbiter = createSpeechArbiter({
    now: () => t,
    setTimer: (fn, ms) => { const h = { fn, at: t + ms }; timers.push(h); return h; },
    clearTimer: (h) => { timers = timers.filter((x) => x !== h); },
  });
  const advance = (ms) => {
    const end = t + ms;
    for (;;) {
      const due = timers.filter((h) => h.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers = timers.filter((h) => h !== due);
      t = due.at;
      due.fn();
    }
    t = end;
  };
  // As useVoiceCall's speak: P4 goes as context (thinking.append), anything else as instructions.
  const send = (content, item) => {
    const words = typeof content === 'function' ? content : (bridge) => (bridge ? `${content}\nStart with "${bridge}"` : content);
    arbiter.submit({ ...item, content: words, send: (text) => { (item.priority === P4 ? context : spoken).push(text); return true; } });
  };
  const narrator = createNarrator({ send, now: () => t, setTimer: (fn, ms) => { const h = { fn, at: t + ms }; timers.push(h); return h; }, clearTimer: (h) => { timers = timers.filter((x) => x !== h); } });
  return { narrator, spoken, context, advance, now: () => t };
}

function task() {
  const s = createTaskState({ text: 'OBJECTIVE-WORDS open the channel', app: 'Slack' });
  s.addStep({ action: 'click', target_label: 'STEP-WORDS', result: 'ok, nothing changed on screen', ms: 10 });
  return s;
}

describe('what the call says of a computer task', () => {
  it('is never the objective, a step, a plan or the reasoning, from any source', () => {
    const { narrator, spoken, context, advance } = call();
    const t = task();
    let before = null;
    const see = () => { const now = t.get(); narrator.observe(now, before); before = now; advance(1_000); };
    see();
    narrator.say('Let me open Slack.', t.get());
    advance(2_000);
    // Slow: "Still looking."
    t.addStep({ action: 'click', target_label: 'STEP-WORDS', result: 'ok', ms: 10 });
    see();
    advance(7_000);
    // Stuck: the question, from what the ladder knows (with a plan it must not say).
    t.update({ status: 'waiting_help', note: stuckQuestion({ app: 'Slack', tried: 'Daily Stats', plan: ['PLAN-WORDS'], objective: 'OBJECTIVE-WORDS', window: 'WINDOW-WORDS' }) });
    see();
    t.update({ status: 'running', note: '' });
    see();
    t.setObjective({ text: 'OBJECTIVE-WORDS the Personal one' });
    see();
    t.update({ status: 'waiting_confirm', note: 'Post to #general?' });
    see();
    t.update({ status: 'running', note: '' });
    see();
    t.finish('failed', 'It stopped on an error (timeout).');
    see();
    for (const end of ['blocked', 'stopped', 'done']) {
      const other = task();
      narrator.observe(other.get(), null);
      other.finish(end, end === 'done' ? 'Two new messages from Sam.' : '');
      narrator.observe(other.get(), { ...other.get(), status: 'running' });
      advance(3_000);
    }
    expect(spoken.length).toBeGreaterThan(5);
    for (const text of spoken) {
      for (const secret of SECRETS) expect(text).not.toContain(secret);
      expect(text).not.toMatch(/"steps"|earlier_steps|Computer task state/);
    }
    // The state is still there for questions about it: as context, never spoken.
    expect(context.some((c) => c.includes('OBJECTIVE-WORDS'))).toBe(true);
    expect(spoken.some((text) => text.includes("I can't get to \"Daily Stats\" in Slack. Can you point me to it?"))).toBe(true);
  });

  it('a different question within 30 s is asked: the guard is on the words, not the clock', () => {
    const { narrator, spoken, advance } = call();
    const t = task();
    narrator.observe(t.get(), null);
    const ask = (note) => {
      const before = t.get();
      t.update({ status: 'waiting_help', note });
      narrator.observe(t.get(), before);
      advance(500);
      const asked = t.get();
      t.update({ status: 'running', note: '' });
      narrator.observe(t.get(), asked);
    };
    ask('I can\'t get to "Daily Stats" in Slack. Can you point me to it?');
    advance(5_000);
    ask('I can\'t get to "Search" in Slack. Can you point me to it?');
    expect(spoken.filter((x) => x.includes('Can you point me to it?'))).toHaveLength(2);
  });

  it('asks its question once, not again within 30 s, then again after: the speech arbiter keys it by event', () => {
    const { narrator, spoken, advance } = call();
    const t = task();
    narrator.observe(t.get(), null);
    const ask = () => {
      const before = t.get();
      t.update({ status: 'waiting_help', note: "I'm stuck in Slack. Where should I go?" });
      narrator.observe(t.get(), before);
      advance(500);
      const asked = t.get();
      t.update({ status: 'running', note: '' });
      narrator.observe(t.get(), asked);
    };
    const questions = () => spoken.filter((s) => s.includes('Where should I go?')).length;
    ask();
    expect(questions()).toBe(1);
    advance(12_000);
    ask();
    expect(questions()).toBe(1);
    advance(REPEAT_MS);
    ask();
    expect(questions()).toBe(2);
  });
});
