import { describe, expect, it } from 'vitest';
import { END_MS_TRUST_MS, EXPIRE_MS, GAP_MS, P1, P2, P3, P4, QUESTION_HOLD_MS, createSpeechArbiter } from './speechArbiter';

/* A fake timeline: a clock, timers that run as it moves, and what was sent when. */
function timeline() {
  let t = 0;
  let timers = [];
  const sent = [];
  const log = [];
  const arbiter = createSpeechArbiter({
    now: () => t,
    setTimer: (fn, ms) => { const h = { fn, at: t + ms }; timers.push(h); return h; },
    clearTimer: (h) => { timers = timers.filter((x) => x !== h); },
    log: (e) => log.push(e),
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
  return { arbiter, sent, log, advance, item, speak, later, now: () => t };
}

describe('the speech arbiter', () => {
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
    advance(GAP_MS + 100);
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
    advance(2000);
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
    advance(1000);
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
