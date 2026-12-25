import { describe, expect, it, vi } from 'vitest';
import { ACK_MS, AUDIO_END_MS, MID_SENTENCE_MS, END_MS_TRUST_MS, EXPIRE_MS, GAP_MS, P1, P2, P3, P4, QUESTION_HOLD_MS, REPEAT_MS, REPLY_WAIT_MS, SAY_NOTHING, START_WAIT_MS, asksAgain, createSpeechArbiter, plainly, isAck, likeness } from './speechArbiter';

/* A fake timeline: a clock, timers that run as it moves, and what was sent when. */
/* A clock whose timers run when flushed (audio that went quiet ends its response after AUDIO_END_MS). */
function flushable() {
  let timers = [];
  return {
    setTimer: (fn) => { const h = { fn }; timers.push(h); return h; },
    clearTimer: (h) => { timers = timers.filter((x) => x !== h); },
    flush: () => { const due = timers; timers = []; due.forEach((h) => h.fn()); },
  };
}

function timeline() {
  let t = 0;
  let timers = [];
  const sent = [];
  const log = [];
  const unsaid = [];
  const recalled = [];
  const arbiter = createSpeechArbiter({
    now: () => t,
    setTimer: (fn, ms) => { const h = { fn, at: t + ms }; timers.push(h); return h; },
    clearTimer: (h) => { timers = timers.filter((x) => x !== h); },
    log: (e) => log.push(e),
    onUnsaid: (i) => unsaid.push(i.source),
    recall: (line) => { recalled.push(line); return true; },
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
  const item = (source, priority, extra = {}) => ({
    source, priority, content: (bridge) => `${bridge ? `${bridge} ` : ''}${source}`, send: (c) => { sent.push({ at: t, content: c }); return true; }, ...extra,
  });
  /* The agent speaks `text` for `ms`: transcript, audio on, audio off. */
  const speak = (text, ms) => {
    arbiter.agentAudio(true);
    arbiter.agentDelta(text);
    advance(ms);
    arbiter.agentAudio(false);
  };
  const later = (ms, fn) => { timers.push({ fn, at: t + ms }); };
  return { recalled, arbiter, sent, log, unsaid, advance, item, speak, later, now: () => t };
}

describe('the speech arbiter', () => {
  it('the watchdog lets go of a line sent that never started (the owner\'s 05:24 call)', () => {
    const { arbiter, sent, log, item } = timeline();
    arbiter.submit(item('delegation-result', P2, { retry: false }));
    expect(sent).toHaveLength(1);
    expect(arbiter.stuck()).toBe(true);
    expect(arbiter.busy()).toBe(true);
    arbiter.unstick();
    expect(arbiter.stuck()).toBe(false);
    expect(arbiter.busy()).toBe(false);
    expect(log.some((e) => e.event === 'speech_drop' && e.why === 'unstuck')).toBe(true);
    // Something playing is never let go.
    arbiter.agentAudio(true);
    arbiter.agentDelta('Hello there.');
    arbiter.unstick();
    expect(arbiter.busy()).toBe(true);
  });

  it('logs what each item is: its key, its words and what it sends (dev, the voice test harness)', () => {
    const { arbiter, log, item } = timeline();
    arbiter.submit(item('task-done', P1, { key: 't1:done', said: 'Filled the form.' }));
    expect(log).toContainEqual(expect.objectContaining({ event: 'speech_submit', source: 'task-done', key: 't1:done', said: 'Filled the form.', text: 'task-done', question: false, silent: false }));
    expect(log).toContainEqual(expect.objectContaining({ event: 'speech_start', source: 'task-done', key: 't1:done', text: 'task-done' }));
    arbiter.submit(item('progress', P3));
    arbiter.submit(item('progress', P3));
    expect(log).toContainEqual(expect.objectContaining({ event: 'speech_drop', why: 'coalesced', key: 'progress', text: null }));
  });

  it('says an item at once when nothing plays, and waits for the end plus the gap otherwise', () => {
    const { arbiter, sent, advance, item, speak } = timeline();
    arbiter.submit(item('answer', P2));
    expect(sent.map((s) => s.content)).toEqual(['answer']);
    arbiter.agentAudio(true);
    arbiter.agentDelta('Here is the answer');
    arbiter.submit(item('progress', P3));
    advance(2000);
    expect(sent).toHaveLength(1);
    arbiter.agentAudio(false);
    advance(GAP_MS - 100);
    expect(sent).toHaveLength(1);
    advance(5000);
    expect(sent.map((s) => s.content)).toEqual(['answer', 'progress']);
    speak('Three steps done.', 500);
  });

  it('an update arriving mid-answer waits for the answer to finish', () => {
    const { arbiter, sent, advance, item } = timeline();
    arbiter.agentAudio(true);
    arbiter.agentDelta('The meeting is at three');
    arbiter.submit(item('narrator', P3));
    advance(3000);
    expect(sent).toEqual([]);
    arbiter.agentAudio(false);
    advance(PROGRESS_SETTLE);
    expect(sent.map((s) => s.content)).toEqual(['narrator']);
  });

  it('a track change mid-answer cuts at the sentence end, with a bridge', () => {
    const { arbiter, sent, log, advance, item } = timeline();
    arbiter.agentAudio(true);
    arbiter.agentDelta('Opening Notes now and');
    arbiter.submit(item('task failed', P1, { bridge: 'update' }));
    advance(300);
    expect(sent).toEqual([]);
    arbiter.agentDelta(' typing your note.');
    advance(150);
    expect(sent.map((s) => s.content)).toEqual(['Quick update: task failed']);
    expect(log).toContainEqual(expect.objectContaining({ event: 'speech_cut', source: 'gpt-live', by: 'task failed', why: 'sentence end' }));
  });

  it('a track change never cuts mid-sentence: with no sentence end it waits for the end of what plays', () => {
    const { arbiter, sent, advance, item } = timeline();
    arbiter.agentAudio(true);
    arbiter.agentDelta('and then I will keep going and going');
    arbiter.submit(item('stop', P1, { bridge: 'change' }));
    advance(5000);
    expect(sent).toEqual([]);
    arbiter.agentAudio(false);
    // No sentence end: it may still be mid-sentence, so it waits out MID_SENTENCE_MS of quiet first.
    advance(MID_SENTENCE_MS + GAP_MS + 400);
    expect(sent.map((s) => s.content)).toEqual(['stop']);
  });

  it('a track change waits until the audio has played the sentence the transcript ended (end_ms)', () => {
    const { arbiter, sent, advance, item } = timeline();
    arbiter.agentAudio(true);
    arbiter.agentDelta('I opened Slack.', { end_ms: 2000 });
    arbiter.submit(item('failed', P1, { bridge: 'update' }));
    advance(1500);
    expect(sent).toEqual([]);
    advance(600);
    expect(sent.map((s) => s.content)).toEqual(['Quick update: failed']);
  });

  it('an end_ms on another clock (far ahead) leaves the transcript to decide', () => {
    const { arbiter, sent, item } = timeline();
    arbiter.agentAudio(true);
    arbiter.agentDelta('Done.', { end_ms: END_MS_TRUST_MS * 10 });
    arbiter.submit(item('failed', P1, { bridge: 'update' }));
    expect(sent.map((s) => s.content)).toEqual(['Quick update: failed']);
  });

  it('a track change after the last utterance ended has no bridge', () => {
    const { arbiter, sent, advance, item, speak } = timeline();
    speak('All done.', 500);
    advance(1000);
    arbiter.submit(item('question', P1, { bridge: 'correction' }));
    expect(sent.map((s) => s.content)).toEqual(['question']);
  });

  it('several updates coalesce to the latest', () => {
    const { arbiter, sent, log, advance, item } = timeline();
    arbiter.agentAudio(true);
    arbiter.agentDelta('Working on it');
    arbiter.submit(item('step 3', P3));
    arbiter.submit(item('step 6', P3));
    arbiter.submit(item('step 9', P3));
    arbiter.agentAudio(false);
    advance(PROGRESS_SETTLE);
    expect(sent.map((s) => s.content)).toEqual(['step 9']);
    expect(log.filter((e) => e.why === 'coalesced')).toHaveLength(2);
  });

  it('stale and expired items drop, and progress drops for a waiting track change', () => {
    const { arbiter, sent, log, advance, item } = timeline();
    let done = false;
    arbiter.agentAudio(true);
    arbiter.agentDelta('Still talking');
    arbiter.submit(item('the question', P1, { stale: () => done }));
    arbiter.submit(item('old progress', P3));
    done = true;
    advance(EXPIRE_MS + 100);
    arbiter.agentAudio(false);
    advance(1000);
    expect(sent).toEqual([]);
    expect(log.map((e) => e.why)).toEqual(expect.arrayContaining(['stale', 'superseded']));
  });

  it('never repeats a line just said', () => {
    const { arbiter, sent, advance, item, speak } = timeline();
    arbiter.submit(item('first', P2, { said: 'It is done.' }));
    speak('It is done.', 500);
    advance(1000);
    arbiter.submit(item('again', P2, { said: 'It is done' }));
    advance(1000);
    expect(sent.map((s) => s.content)).toEqual(['first']);
  });

  it('barge-in: the person speaking cuts at once (GPT-Live does) and holds what waits', () => {
    const { arbiter, sent, log, advance, item } = timeline();
    arbiter.agentAudio(true);
    arbiter.agentDelta('Let me tell you about');
    arbiter.submit(item('answer', P2));
    arbiter.personSpeech();
    expect(log).toContainEqual(expect.objectContaining({ event: 'speech_cut', by: 'person', why: 'barge-in' }));
    arbiter.agentAudio(false);
    advance(300);
    arbiter.personSpeech();
    advance(300);
    expect(sent).toEqual([]);
    // Rule 10: GPT-Live's own reply to them may still come; with none, the answer goes after REPLY_WAIT_MS.
    advance(2000);
    expect(sent).toEqual([]);
    advance(REPLY_WAIT_MS);
    expect(sent.map((s) => s.content)).toEqual(['answer']);
  });

  it('holds progress after a question until the person answers or the hold passes', () => {
    const { arbiter, sent, advance, item, speak } = timeline();
    arbiter.submit(item('Delete it?', P1, { question: true }));
    speak('Should I delete it?', 800);
    arbiter.submit(item('progress', P3));
    advance(2000);
    expect(sent.map((s) => s.content)).toEqual(['Delete it?']);
    advance(QUESTION_HOLD_MS);
    expect(sent.map((s) => s.content)).toEqual(['Delete it?', 'progress']);
  });

  it('a silent state update waits for quiet, never counts as speech, and keeps only the latest', () => {
    const { arbiter, sent, advance, item } = timeline();
    arbiter.agentAudio(true);
    arbiter.agentDelta('Talking');
    arbiter.submit(item('state 1', P4));
    arbiter.submit(item('state 2', P4));
    advance(1000);
    expect(sent).toEqual([]);
    arbiter.agentAudio(false);
    advance(MID_SENTENCE_MS + 1000);
    expect(sent.map((s) => s.content)).toEqual(['state 2']);
    arbiter.submit(item('answer', P2));
    expect(sent.map((s) => s.content)).toEqual(['state 2', 'answer']);
  });

  it('a sent item that has not started speaking still blocks the next, until it starts or the wait passes', () => {
    const { arbiter, sent, advance, item } = timeline();
    arbiter.submit(item('line', P2));
    arbiter.submit(item('result', P2));
    advance(1000);
    expect(sent.map((s) => s.content)).toEqual(['line']);
    arbiter.agentAudio(true);
    arbiter.agentDelta('Let me open Clock.');
    advance(800);
    arbiter.agentAudio(false);
    advance(1000);
    expect(sent.map((s) => s.content)).toEqual(['line', 'result']);
  });

  it('works from the transcript alone where the audio can\'t be measured', () => {
    const { arbiter, sent, advance, item } = timeline();
    arbiter.agentDelta('Speaking without levels');
    arbiter.submit(item('next', P2));
    advance(500);
    expect(sent).toEqual([]);
    advance(400);
    arbiter.agentQuiet();
    advance(1000);
    expect(sent.map((s) => s.content)).toEqual(['next']);
  });

  it('never overlaps across a busy timeline', () => {
    const { arbiter, sent, advance, item, later } = timeline();
    const spans = [];
    // Whatever is sent is spoken 200 ms later, for 900 ms.
    const spoken = (source, priority, extra = {}) => {
      const base = item(source, priority, extra);
      return {
        ...base,
        send: (c) => {
          base.send(c);
          later(200, () => {
            const from = sent.at(-1).at + 200;
            arbiter.agentAudio(true);
            arbiter.agentDelta(`${source}.`);
            later(900, () => { arbiter.agentAudio(false); spans.push([from, from + 900]); });
          });
          return true;
        },
      };
    };
    const plan = [[0, 'a', P2], [100, 'b', P3], [150, 'c', P2], [300, 'd', P1], [700, 'e', P3], [2500, 'f', P2], [2600, 'g', P3], [2700, 'h', P1]];
    let at = 0;
    for (const [when, source, priority] of plan) {
      advance(when - at);
      at = when;
      arbiter.submit(spoken(source, priority));
    }
    advance(20_000);
    expect(sent.length).toBeGreaterThan(3);
    // No send falls inside another utterance, except a track change's cut at a sentence end.
    for (const s of sent) {
      const inside = spans.filter(([from, to]) => s.at > from && s.at < to);
      expect(inside.length === 0 || /^(d|h)$/.test(s.content.split(' ').at(-1))).toBe(true);
    }
  });

  it('stop drops everything waiting', () => {
    const { arbiter, sent, advance, item } = timeline();
    arbiter.agentAudio(true);
    arbiter.submit(item('waiting', P2));
    arbiter.stop();
    arbiter.agentAudio(false);
    advance(2000);
    expect(sent).toEqual([]);
    expect(arbiter.pending()).toEqual([]);
  });
});

const PROGRESS_SETTLE = 4_100;

describe('the speech arbiter, one thing said once', () => {
    it("drops a second acknowledgement: GPT-Live's own \"Let me look into that.\", then the task's \"On it.\"", () => {
      const { arbiter, sent, log, item, speak, advance } = timeline();
      speak('Let me look into that.', 800);
      advance(GAP_MS + 10);
      arbiter.submit(item('delegation-result', P2, { said: 'On it.' }));
      advance(200);
      expect(sent).toEqual([]);
      expect(log).toContainEqual(expect.objectContaining({ event: 'speech_drop', source: 'delegation-result', why: 'acknowledged' }));
      // Long after, an acknowledgement is said again.
      advance(ACK_MS);
      arbiter.submit(item('delegation-result', P2, { said: 'On it.' }));
      advance(200);
      expect(sent).toHaveLength(1);
    });

    it("never drops a question as acknowledged after a short line it corrects (the owner's 04:52 call)", () => {
      const { arbiter, sent, log, item, speak, advance } = timeline();
      speak('Done. Want me to send it?', 800);
      advance(GAP_MS + 10);
      const unsure = "I typed it but can't confirm it's there. Send anyway?";
      arbiter.submit(item('step-loop', P2, { said: unsure, ack: true, ackWithin: 1500 }));
      advance(200);
      // A plain ack line is still dropped there; the same words as a question are said.
      expect(log).toContainEqual(expect.objectContaining({ event: 'speech_drop', source: 'step-loop', why: 'acknowledged' }));
      arbiter.submit(item('step-loop', P1, { said: unsure, ack: true, ackWithin: 1500, question: true }));
      advance(200);
      expect(sent).toHaveLength(1);
    });

    it('says a hold line ("One moment.") seconds after "On it.", unless the voice spoke within ackWithin', () => {
      const { arbiter, sent, item, speak, advance } = timeline();
      speak('On it.', 300);
      advance(GAP_MS + 10);
      arbiter.submit(item('step-consult', P2, { said: 'One moment.', ack: true, ackWithin: 1500 }));
      advance(200);
      expect(sent).toEqual([]);
      advance(2000);
      arbiter.submit(item('step-consult', P2, { said: 'One moment.', ack: true, ackWithin: 1500 }));
      advance(200);
      expect(sent).toHaveLength(1);
    });

    it('never drops a question the person has not answered: the same step question asked again is said again', () => {
      const { arbiter, sent, log, item, speak, advance } = timeline();
      speak('Which channel do you mean?', 1200);
      advance(GAP_MS + 10);
      arbiter.submit(item('delegation-result', P2, { said: 'Which channel do you mean?', asks: true }));
      advance(200);
      expect(sent).toHaveLength(1);
      expect(log).not.toContainEqual(expect.objectContaining({ event: 'speech_drop', why: 'similar' }));
    });

    it('drops what says the same as a line heard in the last 30 s: a failure said by the narrator, then by the operator', () => {
      const { arbiter, sent, log, item, speak, advance } = timeline();
      speak("It didn't work: Terminal has no window open.", 1500);
      advance(GAP_MS + 10);
      arbiter.submit(item('delegation-result', P2, { retry: false, said: 'Terminal has no window open, so it did not work.' }));
      advance(200);
      expect(sent).toEqual([]);
      expect(log).toContainEqual(expect.objectContaining({ why: 'similar' }));
      // Something else is said.
      arbiter.submit(item('delegation-result', P2, { retry: false, said: 'Chrome has three tabs open: GitHub, Docs and Mail.' }));
      advance(200);
      expect(sent).toHaveLength(1);
      // After REPEAT_MS the same words may come again.
      advance(REPEAT_MS);
      arbiter.submit(item('task-failed', P1, { said: 'Terminal has no window open, so it did not work.' }));
      advance(200);
      expect(sent).toHaveLength(2);
    });

    it("says a task's event once: its result never twice, whoever brings it", () => {
      const { arbiter, sent, item, advance, speak } = timeline();
      arbiter.submit(item('task-done', P2, { event: 't1:end', said: 'Filled the form.' }));
      advance(200);
      speak('I filled the form.', 600);
      advance(GAP_MS + 10);
      arbiter.submit(item('task-done', P2, { event: 't1:end', said: 'All set, the contact form has your details.' }));
      advance(200);
      expect(sent).toHaveLength(1);
    });

    it('keeps what was heard for "what did you just say?", and hands each line on', () => {
      let t = 0;
      const lines = [];
      const clock = flushable();
      const arbiter = createSpeechArbiter({ now: () => t, setTimer: clock.setTimer, clearTimer: clock.clearTimer, onSaid: (l) => lines.push(l) });
      arbiter.agentAudio(true);
      arbiter.agentDelta('Chrome has three tabs ');
      arbiter.agentDelta('open.');
      t = 500;
      arbiter.agentAudio(false);
      clock.flush();
      expect(arbiter.said()).toEqual([{ text: 'Chrome has three tabs open.', at: 500 }]);
      expect(lines).toEqual(['Chrome has three tabs open.']);
      // Cut by the person: what they heard of it.
      arbiter.agentAudio(true);
      arbiter.agentDelta('The first one is');
      t = 2000;
      arbiter.personSpeech();
      expect(arbiter.said().map((h) => h.text)).toEqual(['Chrome has three tabs open.', 'The first one is']);
      t = 2000 + REPEAT_MS;
      expect(arbiter.said()).toEqual([]);
    });

    it('likeness and acknowledgements', () => {
      expect(likeness('It is done.', 'Done.')).toBe(1);
      expect(likeness('I filled the contact form.', 'The contact form is filled.')).toBeGreaterThanOrEqual(0.6);
      expect(likeness('Chrome has three tabs.', 'Slack has five channels.')).toBeLessThan(0.6);
      expect(['On it.', 'Okay.', 'Sure, one moment.', 'Let me look into that.', 'Got it!'].every(isAck)).toBe(true);
      expect(isAck('On it, opening Chrome.')).toBe(false);
    });
  });

describe('the speech arbiter, review of one thing said once (ENG-5770 overnight)', () => {
  it('a dropped answer still answers its delegation, silent: "Is Slack open?" → "Sure." → "Yes." is said, and a repeat goes out as "Say nothing."', () => {
    const { arbiter, sent, item, speak, advance } = timeline();
    speak('Sure.', 400);
    advance(GAP_MS + 10);
    // "Yes." answers something: never dropped as an acknowledgement.
    arbiter.submit(item('delegation-result', P2, { said: 'Yes.', closes: true }));
    advance(200);
    expect(sent.at(-1).content).toBe('delegation-result');
    speak('Yes, Slack is open.', 800);
    advance(GAP_MS + 10);
    arbiter.submit(item('delegation-result', P2, { said: 'Slack is open.', closes: true }));
    advance(200);
    expect(sent.at(-1).content).toBe(SAY_NOTHING);
    // A line that closes nothing just drops.
    arbiter.submit(item('delegation-line', P2, { said: 'Slack is open.' }));
    advance(200);
    expect(sent).toHaveLength(2);
  });

  it('"say that again": the same words go out, on purpose', () => {
    const { arbiter, sent, item, speak, advance } = timeline();
    speak('Chrome has three tabs: GitHub, Docs and Mail.', 1500);
    advance(GAP_MS + 10);
    arbiter.submit(item('delegation-result', P2, { said: 'Chrome has three tabs: GitHub, Docs and Mail.', closes: true, again: true }));
    advance(200);
    expect(sent.at(-1).content).toBe('delegation-result');
    expect(['Say that again?', 'what did you just say', 'Sorry, I didn\'t catch that.', 'Can you repeat that?'].every(asksAgain)).toBe(true);
    expect(asksAgain('Say hello to Ana.')).toBe(false);
  });

  it("a task's questions are keyed by their event, never by their words: the Company field's question after the Title field's", () => {
    const { arbiter, sent, item, speak, advance } = timeline();
    arbiter.submit(item('task-waiting_help', P1, { question: true, event: 't1:waiting_help:title', said: 'What should I put in the Title field?' }));
    advance(200);
    speak('What should I put in the Title field?', 1000);
    advance(QUESTION_HOLD_MS);
    arbiter.submit(item('task-waiting_help', P1, { question: true, event: 't1:waiting_help:company', said: 'What should I put in the Company field?' }));
    advance(200);
    expect(sent).toHaveLength(2);
  });

  it('what plays while the barge-in mutes the agent is not heard', () => {
    let t = 0;
    const clock = flushable();
    const arbiter = createSpeechArbiter({ now: () => t, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
    arbiter.agentAudio(true);
    arbiter.agentDelta('Chrome has three tabs. ');
    arbiter.agentMuted(true);
    arbiter.agentDelta('The first is GitHub.');
    arbiter.agentMuted(false);
    arbiter.agentDelta(' The last is Mail.');
    t = 500;
    arbiter.agentAudio(false);
    clock.flush();
    expect(arbiter.said().map((h) => h.text)).toEqual(['Chrome has three tabs.', 'The last is Mail.']);
  });

  it('a line already playing counts: the same answer sent again while it plays drops', () => {
    const { arbiter, sent, item, advance } = timeline();
    arbiter.submit(item('delegation-result', P2, { said: 'Chrome has three tabs open.', closes: true }));
    advance(100);
    arbiter.agentAudio(true);
    arbiter.agentDelta('Chrome has');
    arbiter.submit(item('delegation-result', P2, { said: 'Three tabs are open in Chrome.', closes: true }));
    advance(100);
    arbiter.agentAudio(false);
    // Its words stop mid-sentence: it is over once that quiet has lasted (the 20:48 call's mid-word pauses).
    advance(MID_SENTENCE_MS + GAP_MS + 200);
    expect(sent.map((x) => x.content)).toEqual(['delegation-result', SAY_NOTHING]);
  });

  it('likeness hears a no, what is about to happen, and any script', () => {
    expect(likeness('Chrome is open.', 'Chrome is not open.')).toBe(0);
    expect(likeness("Slack isn't running.", 'Slack is running.')).toBe(0);
    expect(likeness('Let me open Clock.', 'Clock is open.')).toBe(0);
    expect(likeness('Chrome est ouvert.', 'Chrome est ouvert.')).toBe(1);
    expect(likeness('Chrome ist nicht offen.', 'Chrome ist offen.')).toBe(0);
    expect(likeness('浏览器已经打开了', '浏览器已经打开了')).toBe(1);
    expect(likeness('浏览器已经打开了', '终端没有窗口')).toBeLessThan(0.6);
    expect(likeness('Chrome にタブが三つあります', 'Chrome にタブが三つあります')).toBe(1);
    expect(['Yes.', 'Done.', 'Right.'].some(isAck)).toBe(false);
  });
});

// ENG-5836, the owner's 17:03 call: a task's result went to GPT-Live and was never voiced.
describe('a result is never lost to silence (rule 9)', () => {
  const DONE = "If the person isn't talking, tell them: Here is what is new.";
  it('a result that never starts is sent once more, plainly; still nothing, it is unsaid and shown another way', () => {
    const { arbiter, sent, log, unsaid, advance, item } = timeline();
    arbiter.submit(item('task-done', P2, { content: DONE, event: 't1:end' }));
    expect(sent).toHaveLength(1);
    advance(START_WAIT_MS + 10);
    expect(sent).toHaveLength(2);
    expect(sent[1].content).toBe('Tell the person: Here is what is new.');
    expect(log.some((e) => e.event === 'speech_retry')).toBe(true);
    advance(START_WAIT_MS + 10);
    expect(sent).toHaveLength(2);
    expect(log.some((e) => e.event === 'speech_unsaid')).toBe(true);
    expect(unsaid).toEqual(['task-done']);
    // Owed: once more after the person next speaks, and only once.
    arbiter.personSpeech();
    advance(REPLY_WAIT_MS + 100);
    expect(sent).toHaveLength(3);
    advance(START_WAIT_MS * 3);
    arbiter.personSpeech();
    advance(START_WAIT_MS * 3);
    expect(sent).toHaveLength(3);
  });

  it('a result that starts is not sent again; progress and delegation commentary are never retried', () => {
    const { arbiter, sent, advance, item, speak } = timeline();
    arbiter.submit(item('task-done', P2, { content: DONE }));
    advance(500);
    speak('Here is what is new.', 1000);
    advance(START_WAIT_MS * 2);
    expect(sent).toHaveLength(1);
    arbiter.submit(item('task-line', P3, { content: 'progress' }));
    arbiter.submit(item('delegation-result', P2, { content: 'answer', retry: false }));
    advance(START_WAIT_MS * 3);
    expect(sent.map((s) => s.content)).toEqual([DONE, 'progress', 'answer']);
  });

  it('the person spoke after it was sent: it waits for them and goes out after, once', () => {
    const { arbiter, sent, advance, item } = timeline();
    arbiter.submit(item('task-done', P2, { content: DONE, event: 't1:end' }));
    advance(1000);
    arbiter.personSpeech();
    advance(START_WAIT_MS);
    expect(sent).toHaveLength(2);
    expect(sent[1].content).toBe(plainly(DONE));
  });

  it('a stale result is dropped, not retried', () => {
    const { arbiter, sent, advance, item } = timeline();
    let stale = false;
    arbiter.submit(item('task-done', P2, { content: DONE, stale: () => stale }));
    stale = true;
    advance(START_WAIT_MS + 10);
    expect(sent).toHaveLength(1);
  });
});

describe('what was heard', () => {
  it('a sound the transcript names ("[mouth noise]") is no line', () => {
    const lines = [];
    let t = 0;
    const clock = flushable();
    const arbiter = createSpeechArbiter({ now: () => t, setTimer: clock.setTimer, clearTimer: clock.clearTimer, onSaid: (l) => lines.push(l) });
    arbiter.agentAudio(true);
    arbiter.agentDelta('[mouth noise]');
    t += 500;
    arbiter.agentAudio(false);
    clock.flush();
    arbiter.agentAudio(true);
    arbiter.agentDelta('[laughs] Okay, done.');
    t += 500;
    arbiter.agentAudio(false);
    clock.flush();
    expect(lines).toEqual(['Okay, done.']);
  });
});

// ENG-5836, the owner's 18:33 call: a P1 went in while GPT-Live was still writing its reply to the person, and cut it mid-word.
describe('turn-taking (rule 10)', () => {
  it("after the person's turn, nothing is said until GPT-Live's reply has played, or REPLY_WAIT_MS pass with none", () => {
    const { arbiter, sent, log, advance, item } = timeline();
    arbiter.personSpeech();
    advance(800);
    arbiter.submit(item('question', P1, { question: true }));
    advance(900);
    expect(sent).toEqual([]);
    // Its reply starts (still not heard), plays, ends: then the question, never on top of it.
    arbiter.agentDelta('Sure, the daily');
    advance(200);
    expect(sent).toEqual([]);
    arbiter.agentDelta(' stats channel.');
    advance(400);
    expect(sent).toEqual([]);
    advance(400);
    arbiter.agentQuiet();
    advance(800);
    expect(sent.map((x) => x.content)).toEqual(['question']);
    expect(log.find((e) => e.event === 'response_start')).toMatchObject({ id: 'r1', source: 'gpt-live' });
    expect(log).toContainEqual(expect.objectContaining({ event: 'response_done', id: 'r1' }));
    arbiter.agentDelta('Which one?');
    advance(800);
    arbiter.agentQuiet();
    // No reply at all: it goes after REPLY_WAIT_MS.
    arbiter.personSpeech();
    arbiter.submit(item('answer', P2));
    advance(REPLY_WAIT_MS - 100);
    expect(sent).toHaveLength(1);
    advance(200);
    expect(sent).toHaveLength(2);
  });

  it('a stop never waits, nor does a delegation answer; a delegation counts as the reply', () => {
    const { arbiter, sent, advance, item } = timeline();
    arbiter.personSpeech();
    arbiter.submit(item('stop', P1, { urgent: true, retry: false }));
    expect(sent.map((x) => x.content)).toEqual(['stop']);
    advance(START_WAIT_MS + 10);
    arbiter.personSpeech();
    advance(800);
    arbiter.submit(item('delegation-result', P2, { closes: true, retry: false }));
    advance(200);
    expect(sent.map((x) => x.content).at(-1)).toBe('delegation-result');
    advance(START_WAIT_MS * 3);
    arbiter.personSpeech();
    advance(800);
    arbiter.delegated();
    arbiter.submit(item('progress', P3));
    advance(600);
    expect(sent.map((x) => x.content).at(-1)).toBe('progress');
  });

  it('a line sent that goes stale before it starts is recalled', () => {
    const { arbiter, sent, recalled, log, advance, item } = timeline();
    let stale = false;
    arbiter.submit(item('task-line', P3, { said: 'Typing now.', stale: () => stale }));
    expect(sent).toHaveLength(1);
    stale = true;
    advance(200);
    arbiter.pump();
    expect(recalled).toEqual(['Typing now.']);
    expect(log).toContainEqual(expect.objectContaining({ event: 'speech_recall' }));
  });
});


// ENG-5836, the owner's 19:42 call: one reply logged as r4–r9 (dips in its audio ended it), empty ones between.
describe('one reply, one response', () => {
  it('dips in the audio shorter than AUDIO_END_MS are the same response; a real pause ends it', () => {
    const { arbiter, log, advance } = timeline();
    arbiter.agentAudio(true);
    arbiter.agentDelta("I'm stuck in Slack. ");
    advance(500);
    for (let i = 0; i < 4; i += 1) { arbiter.agentAudio(false); advance(120); arbiter.agentAudio(true); advance(60); }
    arbiter.agentDelta('Where should I go?');
    advance(400);
    arbiter.agentAudio(false);
    advance(AUDIO_END_MS + 10);
    const starts = log.filter((e) => e.event === 'response_start');
    const done = log.filter((e) => e.event === 'response_done');
    expect(starts).toHaveLength(1);
    expect(done).toEqual([expect.objectContaining({ id: starts[0].id, chars: "I'm stuck in Slack. Where should I go?".length })]);
    expect(arbiter.said().map((h) => h.text)).toEqual(["I'm stuck in Slack. Where should I go?"]);
  });
});

describe('a question the person answered first (blind T-05)', () => {
  it('is dropped when the person takes their turn before it was asked; its owner hears, to ask again if still waiting', () => {
    const { arbiter, sent, log, advance, item } = timeline();
    arbiter.agentAudio(true);
    arbiter.agentDelta('Let me check the sidebar and then');
    const unasked = vi.fn();
    advance(100);
    arbiter.submit(item('task-waiting_help', P1, { question: true, said: 'Can you point me to it?', unasked }));
    advance(1400);
    arbiter.personSpeech();
    advance(1100);
    arbiter.agentAudio(false);
    advance(8000);
    expect(sent).toEqual([]);
    expect(unasked).toHaveBeenCalledTimes(1);
    expect(log).toContainEqual(expect.objectContaining({ event: 'speech_drop', why: 'answered_first' }));
  });
  it('a question already playing, or one submitted after the person spoke, is not touched', () => {
    const { arbiter, sent, advance, item } = timeline();
    arbiter.submit(item('q1', P1, { question: true }));
    expect(sent).toHaveLength(1);
    arbiter.personSpeech();
    advance(REPLY_WAIT_MS + 100);
    arbiter.submit(item('q2', P1, { question: true }));
    advance(START_WAIT_MS + 100);
    expect(sent.map((x) => x.content)).toContain('q2');
  });
});

describe('a blip of GPT-Live audio with no words is no response', () => {
  it('logs no response_start or empty response_done', () => {
    let t = 0;
    const timers = [];
    const log = [];
    const a = createSpeechArbiter({ now: () => t, setTimer: (fn, ms) => { const h = { fn, at: t + ms }; timers.push(h); return h; }, clearTimer: () => {}, log: (e) => log.push(e) });
    a.agentAudio(true);
    t += 100;
    a.agentAudio(false);
    t += AUDIO_END_MS + 10;
    for (const h of timers.splice(0)) if (h.at <= t) h.fn();
    expect(log.filter((e) => e.event === 'response_start' || e.event === 'response_done')).toEqual([]);
  });
});

describe('a pause mid-word is not the end of the reply (the owner\'s 20:48 call: "partly unme" / "asured")', () => {
  it('one response across a 400 ms pause mid-sentence; it ends at the sentence end', () => {
    let t = 0;
    let timers = [];
    const log = [];
    const a = createSpeechArbiter({ now: () => t, setTimer: (fn, ms) => { const h = { fn, at: t + ms }; timers.push(h); return h; }, clearTimer: (h) => { timers = timers.filter((x) => x !== h); }, log: (e) => log.push(e) });
    const advance = (ms) => { const end = t + ms; for (;;) { const due = timers.filter((h) => h.at <= end).sort((x, y) => x.at - y.at)[0]; if (!due) break; timers = timers.filter((h) => h !== due); t = due.at; due.fn(); } t = end; };
    a.agentAudio(true);
    a.agentDelta('payment amount fell 34 percent, partly unme');
    advance(500);
    a.agentAudio(false);
    advance(400);
    a.agentAudio(true);
    a.agentDelta('asured, while free-tier units rose.');
    advance(500);
    a.agentAudio(false);
    advance(AUDIO_END_MS + 50);
    expect(log.filter((e) => e.event === 'response_start')).toHaveLength(1);
    expect(log.filter((e) => e.event === 'response_done')).toHaveLength(1);
  });
});

// ENG-5836, the owner's 03:34 call: "Rethinking that." was recalled, played anyway in the question's place, and the
// question ("Do you mean acmehub daily stats or acmehub payments?") was never said.
describe('a question is heard, or asked again (rule 11)', () => {
  const QUESTION = 'I couldn\'t get to Acme Hub daily stats in Slack. Do you mean acmehub daily stats or acmehub payments?';
  it('a recalled line that plays in its place is not the question: sent once more, through its resend', () => {
    const { arbiter, sent, recalled, log, advance, item } = timeline();
    let stale = false;
    arbiter.submit(item('v2-heads-up', P3, { said: 'Rethinking that.', stale: () => stale }));
    expect(sent).toHaveLength(1);
    advance(5000);
    stale = true;
    const resent = [];
    arbiter.submit(item('delegation-result', P2, { said: QUESTION, asks: true, retry: true, resend: (c) => { resent.push(c); return true; }, resendContent: `Ask the person this now: "${QUESTION}"` }));
    expect(recalled).toEqual(['Rethinking that.']);
    expect(sent.at(-1).content).toBe('delegation-result');
    // GPT-Live plays the recalled line anyway, as the response to the question.
    arbiter.agentAudio(true);
    arbiter.agentDelta('Rethinking that.');
    advance(500);
    arbiter.agentAudio(false);
    advance(AUDIO_END_MS + 10);
    expect(log).toContainEqual(expect.objectContaining({ event: 'speech_retry', why: 'not_said', source: 'delegation-result' }));
    advance(GAP_MS + 200);
    expect(resent).toEqual([`Ask the person this now: "${QUESTION}"`]);
  });

  it('a response that asks it (in other words) is the question: nothing sent again', () => {
    const { arbiter, log, advance, item } = timeline();
    const resent = [];
    arbiter.submit(item('delegation-result', P2, { said: QUESTION, asks: true, retry: true, resend: (c) => { resent.push(c); return true; }, resendContent: 'again' }));
    arbiter.agentAudio(true);
    arbiter.agentDelta('I couldn\'t find it. Did you mean acmehub daily stats, or acmehub payments?');
    advance(1500);
    arbiter.agentAudio(false);
    advance(AUDIO_END_MS + GAP_MS + 300);
    expect(log.some((e) => e.event === 'speech_retry')).toBe(false);
    expect(resent).toEqual([]);
  });

  it('a question that never starts goes again through its resend, once', () => {
    const { arbiter, advance, item, log } = timeline();
    const resent = [];
    arbiter.submit(item('delegation-result', P2, { said: QUESTION, asks: true, retry: true, resend: (c) => { resent.push(c); return true; }, resendContent: 'Ask it now.' }));
    advance(START_WAIT_MS + 10);
    expect(resent).toEqual(['Ask it now.']);
    expect(log).toContainEqual(expect.objectContaining({ event: 'speech_retry', source: 'delegation-result' }));
  });

  it('a result that played as something else is asked again only once (no loop)', () => {
    const { arbiter, advance, item } = timeline();
    const resent = [];
    arbiter.submit(item('delegation-result', P2, { said: QUESTION, asks: true, retry: true, resend: (c) => { resent.push(c); return true; }, resendContent: 'again' }));
    for (let i = 0; i < 3; i += 1) {
      arbiter.agentAudio(true);
      arbiter.agentDelta('Checking.');
      advance(400);
      arbiter.agentAudio(false);
      advance(AUDIO_END_MS + GAP_MS + 200);
    }
    expect(resent).toEqual(['again']);
  });
});

// The owner's 05:49 call (2026-12-24): one phrasing for everything spoken; a question answered is never asked again;
// a background report waits for the floor.
describe("the owner's 05:49 call", () => {
  it('sayLine: a plain instruction, no "exactly", no quotes, no "once, and nothing more"; plainly drops the condition', async () => {
    const { sayLine } = await import('./speechArbiter');
    expect(sayLine('OK, sending it.')).toBe('Tell the person: OK, sending it.');
    expect(sayLine('Want me to send it?', { asks: true })).toBe('Ask the person: Want me to send it?');
    expect(sayLine('Still looking.', { ifQuiet: true })).toBe("If the person isn't talking, tell them: Still looking.");
    expect(plainly(sayLine('Still looking.', { ifQuiet: true }))).toBe('Tell the person: Still looking.');
    for (const line of [sayLine('a'), sayLine('b?', { asks: true }), sayLine('c', { ifQuiet: true })]) expect(line).not.toMatch(/exactly|once, and nothing more|"/);
  });

  it('answered: a question sent and not started is dropped, never retried; one queued is dropped too', () => {
    const { arbiter, sent, log, advance, item } = timeline();
    arbiter.submit(item('delegation-result', P2, { said: 'Send it to the terminal?', asks: true, retry: true }));
    expect(sent).toHaveLength(1);
    arbiter.submit(item('step-ask', P2, { said: 'Which one?', question: true }));
    arbiter.answered();
    advance(START_WAIT_MS * 3);
    expect(sent).toHaveLength(1);
    expect(log.filter((e) => e.event === 'speech_drop' && e.why === 'answered')).toHaveLength(2);
    expect(log.some((e) => e.event === 'speech_retry')).toBe(false);
  });

  it('answered: a question playing is never asked again after it', () => {
    const { arbiter, sent, advance, item, speak } = timeline();
    arbiter.submit(item('delegation-result', P2, { said: 'Send it to the terminal?', asks: true, retry: true }));
    arbiter.agentAudio(true);
    arbiter.agentDelta('Sure, sending it now.');
    arbiter.answered();
    advance(300);
    arbiter.agentAudio(false);
    advance(START_WAIT_MS * 3);
    speak('', 10);
    advance(START_WAIT_MS * 3);
    expect(sent).toHaveLength(1);
  });

  it('wait: an item that waits for the floor is passed over until it does not, the rest go on', () => {
    const { arbiter, sent, advance, item } = timeline();
    let busy = true;
    arbiter.submit(item('step-loop', P2, { wait: () => busy }));
    arbiter.submit(item('task-done', P2, { retry: false }));
    advance(200);
    expect(sent.map((s) => s.content)).toEqual(['task-done']);
    advance(START_WAIT_MS + 500);
    expect(sent).toHaveLength(1);
    busy = false;
    advance(500);
    expect(sent.map((s) => s.content)).toEqual(['task-done', 'step-loop']);
  });
});

describe("the owner's 06:37 call", () => {
  it('a line given up on and owed that goes stale is told it no longer applies, and never queued again', () => {
    const { arbiter, sent, recalled, advance, item } = timeline();
    let stale = false;
    arbiter.submit(item('delegation-result', P2, { said: 'The window shows three tabs.', retry: true, stale: () => stale }));
    advance(START_WAIT_MS * 2 + 20);
    expect(sent).toHaveLength(2);
    stale = true;
    arbiter.personSpeech();
    advance(START_WAIT_MS * 3);
    expect(sent).toHaveLength(2);
    expect(recalled).toEqual(['The window shows three tabs.']);
  });
});
