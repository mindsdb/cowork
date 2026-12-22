import { describe, expect, it } from 'vitest';
import { AUDIO_OFF_MS, createTranscriptLog, MIC_OFF_MS, SAID_QUIET_MS } from './transcriptLog';

function clock() {
  let t = 1000;
  let timers = [];
  return {
    now: () => t,
    setTimer: (fn, ms) => { const timer = { fn, at: t + ms }; timers.push(timer); return timer; },
    clearTimer: (timer) => { timers = timers.filter((x) => x !== timer); },
    advance(ms) {
      t += ms;
      const due = timers.filter((x) => x.at <= t);
      timers = timers.filter((x) => x.at > t);
      due.forEach((x) => x.fn());
    },
  };
}

describe('createTranscriptLog', () => {
  it('says one row per response once its transcript goes quiet', () => {
    const c = clock();
    const rows = [];
    const log = createTranscriptLog({ emit: (r) => rows.push(r), ...c });
    log.agent('On ');
    c.advance(200);
    log.agent('it.');
    c.advance(SAID_QUIET_MS - 1);
    expect(rows).toEqual([]);
    c.advance(1);
    expect(rows).toEqual([{ event: 'said', source: 'gpt-live', text: 'On it.', start_t: 1000, end_t: 1200, interrupted: false }]);
    log.agent('Done.');
    log.stop();
    expect(rows[1]).toMatchObject({ text: 'Done.', start_t: 2400 });
  });

  it('marks a response the person spoke over, and skips an empty one', () => {
    const c = clock();
    const rows = [];
    const log = createTranscriptLog({ emit: (r) => rows.push(r), ...c });
    log.person();
    log.agent('Let me ');
    log.person();
    log.stop();
    expect(rows).toEqual([expect.objectContaining({ text: 'Let me', interrupted: true })]);
    log.agent('  ');
    log.stop();
    expect(rows).toHaveLength(1);
  });

  it('says when the audio and the microphone go on and off, past a hold', () => {
    const c = clock();
    const rows = [];
    const log = createTranscriptLog({ emit: (r) => rows.push(r), ...c });
    log.levels(true, null);
    log.levels(true, true);
    c.advance(100);
    log.levels(false, false);
    c.advance(AUDIO_OFF_MS);
    log.levels(false, false);
    c.advance(MIC_OFF_MS);
    log.levels(null, false);
    expect(rows).toEqual([
      { event: 'agent_audio', on: true, t: 1000 },
      { event: 'mic', on: true, t: 1000 },
      { event: 'agent_audio', on: false, t: 1000 },
      { event: 'mic', on: false, t: 1000 },
    ]);
  });

  it('never lets a failing emit break the call', () => {
    const c = clock();
    const log = createTranscriptLog({ emit: () => { throw new Error('x'); }, ...c });
    log.agent('Hi.');
    expect(() => log.stop()).not.toThrow();
  });
});

// ENG-5836, the owner's 18:33 call: two responses less than a quiet gap apart read as one spliced line.
describe('rows by response id', () => {
  it('a new response id ends the last row at once; one response with a pause stays one row', () => {
    const c = clock();
    const rows = [];
    const log = createTranscriptLog({ emit: (r) => rows.push(r), ...c });
    log.agent('Can you point me ', 'r1');
    c.advance(SAID_QUIET_MS + 500);
    log.agent('to it?', 'r1');
    expect(rows).toEqual([]);
    c.advance(100);
    log.agent('Okay, going there.', 'r2');
    expect(rows).toEqual([expect.objectContaining({ event: 'said', text: 'Can you point me to it?', response: 'r1' })]);
    log.stop();
    expect(rows.at(-1)).toMatchObject({ text: 'Okay, going there.', response: 'r2' });
  });
});

