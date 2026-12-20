// The call's one speech arbiter (ENG-5748): the only thing that hands GPT-Live
// anything that can make it speak, so the call never talks over itself.
//
// Every path goes through it: the greeting and news on connect, the
// operator's lines and answers (a delegation's commentary), task news
// (announce, the tap's update), the computer task's narrator (its progress,
// its questions, the stuck ladder's lines, and its silent state updates) and
// the sign-off. GPT-Live starts a new response for what it is handed, and a
// new response cuts the one playing: that was the call interrupting itself.
//
// Rules:
// 1. Never two at once: while it speaks (or one was just sent and hasn't
//    started), a new item waits.
// 2. Priorities: P0 the person speaking (GPT-Live's own barge-in: it cuts at
//    once, and the arbiter holds everything), P1 a change of track (the
//    objective changed or stopped, a task failed or needs the person, a
//    question to them, the sign-off), P2 an answer, P3 progress. P4 is a
//    silent state update: never said, sent only while nothing speaks.
// 3. A P1 cuts what is playing only at a sentence's end, never mid-sentence
//    (GPT-Live's instructions.append cuts speech in progress): the
//    transcript ends with ". ? !" and, where the delta says when that
//    sentence ends in the audio (end_ms), the audio has played that far.
//    It starts with a short bridge ("Change of plan:"). With no sentence end,
//    it waits for the end of what is playing, like anything else.
// 4. Progress and silent updates coalesce to the latest; progress left
//    waiting EXPIRE_MS drops (P1 and P2 don't expire: a question or an
//    answer the call waits for must be said, unless `stale()`); an item whose `stale()` says so drops; progress drops when a P1
//    waits; a line said in the last REPEAT_MS is not said again.
// 5. Nothing starts within GAP_MS of the last utterance's end, nor while the
//    person speaks; after a question to the person, progress waits until
//    they answer or QUESTION_HOLD_MS pass.
// 6. Speaking is what the person hears: the agent's audio (`audible`), and,
//    where it can't be measured, its transcript.

export const P1 = 1;
export const P2 = 2;
export const P3 = 3;
export const P4 = 4;
export const GAP_MS = 400;
// A sentence end the audio is said to reach more than this far ahead is on another clock: the transcript alone decides.
export const END_MS_TRUST_MS = 30_000;
export const EXPIRE_MS = 6_000;
export const QUESTION_HOLD_MS = 5_000;
export const REPEAT_MS = 30_000;
export const PROGRESS_GAP_MS = 4_000;
// A sent item that never starts speaking counts as done after this.
export const START_WAIT_MS = 4_000;
// Without audio to measure: the transcript this recent counts as speaking.
export const TRANSCRIPT_SPEAKING_MS = 700;
// The person's speech this recent holds a start.
export const PERSON_HOLD_MS = 700;
const PUMP_MS = 100;

const SENTENCE_END = /[.?!…]["'”’)\]]*\s*$/;
const norm = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** The bridge a P1 starts with when it cuts what was playing. */
export const BRIDGES = { change: 'Change of plan:', update: 'Quick update:', correction: 'Actually,' };

/**
 * `log(event)` gets `{event: 'speech_submit' | 'speech_start' | 'speech_cut' | 'speech_drop', source, priority, by?, why?, waited_ms?, key?, said?, text?}`
 * (dev). Returns the arbiter: `submit(item)`, and the signals it decides on.
 *
 * An item: `{ source, priority, content, send(content) => bool, key?, stale?() => bool,
 * question?, said?, bridge?, silent? }` (`silent`: it makes nothing play). `content(bridge)` may be a function; `bridge` is a
 * BRIDGES name for a P1; `said` is the words to check for a repeat.
 */
export function createSpeechArbiter({ now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, log = null } = {}) {
  let queue = [];
  // What is speaking: { source, priority, text, sentAt, started }.
  let current = null;
  let audible = false;
  let measured = false; // audio levels come in
  let lastDeltaAt = -Infinity;
  let lastEndAt = -Infinity;
  let personAt = -Infinity;
  let questionAt = -Infinity;
  let lastProgressAt = -Infinity;
  let recent = []; // { said, at }
  let timer = null;

  const note = (event) => { try { log?.(event); } catch { /* a log never breaks the call */ } };

  // The transcript can run ahead of the audio: either one means it speaks.
  // The audio, when measured, says when it has finished.
  const speaking = () => audible || now() - lastDeltaAt < TRANSCRIPT_SPEAKING_MS;
  // Busy: something is playing, or was just sent and hasn't started yet.
  const busy = () => speaking() || Boolean(current && !current.started && now() - current.sentAt < START_WAIT_MS);

  const schedule = () => {
    if (timer || !queue.length) return;
    timer = setTimer(() => { timer = null; pump(); }, PUMP_MS);
  };

  // Dev: what an item is, for the voice test harness's text log (its key, its words, what it sends).
  const about = (item, content = item.content) => ({ key: item.key || null, said: item.said || null, text: typeof content === 'string' ? content : null });

  const drop = (item, why) => {
    note({ event: 'speech_drop', source: item.source, priority: item.priority, why, waited_ms: now() - item.at, ...about(item) });
  };

  const repeated = (item) => {
    const said = norm(item.said);
    if (!said) return false;
    return recent.some((r) => r.said === said && now() - r.at < REPEAT_MS);
  };

  function start(item, { bridge = false } = {}) {
    const words = bridge && item.bridge ? BRIDGES[item.bridge] || '' : '';
    const content = typeof item.content === 'function' ? item.content(words) : item.content;
    if (!item.send(content)) { drop(item, 'not sent'); return; }
    // Silent: nothing will play (a state update, or a reply that tells it to say nothing).
    if (item.priority === P4 || item.silent) return;
    current = { source: item.source, priority: item.priority, text: '', sentAt: now(), started: false };
    if (item.question) questionAt = now();
    if (item.priority === P3) lastProgressAt = now();
    if (item.said) recent = [...recent.filter((r) => now() - r.at < REPEAT_MS), { said: norm(item.said), at: now() }];
    note({ event: 'speech_start', source: item.source, priority: item.priority, waited_ms: now() - item.at, ...(words ? { why: 'bridge' } : {}), ...about(item, content) });
  }

  function prune() {
    const t = now();
    const p1Waiting = queue.some((i) => i.priority === P1);
    queue = queue.filter((item) => {
      if (item.stale?.()) { drop(item, 'stale'); return false; }
      if (item.priority === P3 && t - item.at > EXPIRE_MS) { drop(item, 'expired'); return false; }
      if (item.priority === P3 && p1Waiting) { drop(item, 'superseded'); return false; }
      if (item.priority !== P4 && repeated(item)) { drop(item, 'repeat'); return false; }
      return true;
    });
  }

  function next() {
    // Highest priority first, oldest first within it; silent updates last.
    return [...queue].sort((a, b) => a.priority - b.priority || a.at - b.at)[0] || null;
  }

  /* Whether the audio has played up to the sentence end the transcript reached
     (its delta's end_ms, from when this response's audio started). Unknown: yes. */
  function heardTo(playing, t) {
    if (typeof playing.endMs !== 'number' || playing.audioAt == null) return true;
    const played = t - playing.audioAt;
    if (playing.endMs - played > END_MS_TRUST_MS) return true;
    return played >= playing.endMs;
  }

  function pump() {
    prune();
    const t = now();
    const item = next();
    if (!item) return;
    // The person is speaking (or just was): they come first.
    if (t - personAt < PERSON_HOLD_MS) { schedule(); return; }
    if (busy()) {
      // A change of track cuts what plays, at a sentence's end or after a short wait.
      const cuttable = item.priority === P1 && Boolean(current) && (current.priority > P1 || !current.started);
      if (cuttable) {
        const atBoundary = SENTENCE_END.test(current.text) && heardTo(current, t);
        if (!current.started || atBoundary) {
          queue = queue.filter((i) => i !== item);
          if (current.started) note({ event: 'speech_cut', source: current.source, priority: current.priority, by: item.source, why: 'sentence end' });
          const bridge = current.started;
          current = null;
          start(item, { bridge });
          schedule();
          return;
        }
      }
      schedule();
      return;
    }
    if (t - lastEndAt < GAP_MS) { schedule(); return; }
    // Progress waits after a question until the person answers, and keeps its gap.
    if (item.priority === P3 && (t - questionAt < QUESTION_HOLD_MS || t - lastProgressAt < PROGRESS_GAP_MS)) {
      const other = queue.filter((i) => i.priority !== P3).sort((a, b) => a.priority - b.priority || a.at - b.at)[0];
      if (!other) { schedule(); return; }
      queue = queue.filter((i) => i !== other);
      start(other);
      schedule();
      return;
    }
    queue = queue.filter((i) => i !== item);
    start(item);
    schedule();
  }

  function ended() {
    if (current?.started) lastEndAt = now();
    current = null;
  }

  return {
    /** Hands an item over: said now if it can be, else queued. */
    submit(item) {
      const entry = { ...item, at: now() };
      if (entry.priority === P3 || entry.priority === P4) {
        // The latest of its kind wins.
        const key = entry.key || (entry.priority === P4 ? 'state' : 'progress');
        entry.key = key;
        queue = queue.filter((i) => {
          if (i.priority !== entry.priority || i.key !== key) return true;
          drop(i, 'coalesced');
          return false;
        });
      }
      if (log) note({ event: 'speech_submit', source: entry.source, priority: entry.priority, question: Boolean(entry.question), silent: Boolean(entry.silent), ...about(entry, typeof entry.content === 'function' ? entry.content('') : entry.content) });
      queue.push(entry);
      pump();
      return true;
    },
    /** The agent's transcript as it speaks. */
    agentDelta(delta, timing = {}) {
      lastDeltaAt = now();
      if (!current) current = { source: 'gpt-live', priority: P2, text: '', sentAt: now(), started: true };
      current.started = true;
      current.text = `${current.text}${delta}`.slice(-200);
      // Where this delta ends in the audio (output_transcript's end_ms), when it says.
      current.endMs = SENTENCE_END.test(current.text) && typeof timing.end_ms === 'number' ? timing.end_ms : null;
    },
    /** Whether the agent's audio is playing now (sampled from its stream). */
    agentAudio(isAudible) {
      measured = true;
      const was = audible;
      audible = Boolean(isAudible);
      if (audible && !current) current = { source: 'gpt-live', priority: P2, text: '', sentAt: now(), started: true };
      if (audible) {
        current.started = true;
        if (current.audioAt == null) current.audioAt = now();
      }
      if (was && !audible) { ended(); pump(); }
    },
    /** Without audio levels: the transcript went quiet. */
    agentQuiet() {
      if (!measured && current?.started && !speaking()) { ended(); pump(); }
    },
    /** The person speaks: GPT-Live cuts its own speech (barge-in); what waits, waits for them. */
    personSpeech() {
      const t = now();
      if (current?.started && speaking() && t - personAt > PERSON_HOLD_MS) {
        note({ event: 'speech_cut', source: current.source, priority: current.priority, by: 'person', why: 'barge-in' });
      }
      personAt = t;
      // They answered: the question no longer holds progress.
      questionAt = -Infinity;
      schedule();
    },
    /** The person's microphone picked up sound: it holds a start, and is not an answer. */
    personSound() {
      personAt = now();
    },
    /** Whether something is speaking, or about to. */
    busy,
    /** What waits, for tests and the dev log. */
    pending: () => queue.map((i) => ({ source: i.source, priority: i.priority })),
    stop() {
      if (timer) clearTimer(timer);
      timer = null;
      queue = [];
      current = null;
    },
    pump,
  };
}
