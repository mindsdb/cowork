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
// 7. One thing said once (ENG-5770 overnight), by one mechanism with two keys:
//    an item's `event` (a task's result, its question, a milestone: task id
//    and kind) is said once, and only that key decides it; a free-form line
//    (no event) drops when its words are as good as one heard in the last
//    REPEAT_MS or the one playing (token likeness SIMILAR or more, Unicode and
//    negation aware). An acknowledgement ("On it.", "Okay.") drops when a
//    short line was just heard (ACK_MS). An item answering "say that again"
//    (`again`) is never a repeat. Heard is what played: GPT-Live's words per
//    response, cut where the person spoke over it or the barge-in muted it.
//    `said()` is the ring; `onSaid(line)` gets each line heard.
// 8. A delegation is always answered: an item that `closes` one (its result)
//    and drops goes out instead as the silent SAY_NOTHING, so GPT-Live's
//    delegation never stays open.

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
// Words this alike (token Jaccard over the words that carry meaning) are the same thing said again.
export const SIMILAR = 0.6;
// An acknowledgement heard this recently is enough: another one drops.
export const ACK_MS = 8_000;
// The recently heard lines kept, at most.
export const SAID_RING = 12;
const PUMP_MS = 100;
// What a delegation's answer says when there is nothing to say (cowork-server #1449's VOICE_PROMPT keys on these words).
export const SAY_NOTHING = 'Say nothing.';

const SENTENCE_END = /[.?!…]["'”’)\]]*\s*$/;
// Letters and digits in any script; apostrophes kept inside words ("don't").
const norm = (text) => String(text || '').toLowerCase().replace(/[\u2019]/g, "'").replace(/[^\p{L}\p{N}']+/gu, ' ').replace(/(^|\s)'+|'+(?=\s|$)/g, '$1').trim();
// Scripts written without spaces (Chinese, Japanese): their words are character pairs.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2,}/u;
const pairs = (word) => Array.from({ length: [...word].length - 1 }, (_, i) => [...word].slice(i, i + 2).join(''));
// Words that carry no meaning of their own, left out of the likeness.
const FILLER_WORDS = new Set('a an the i im i\'m it its it\'s is are was were be been to of in on for and or so that this with you your me my we us our now just okay ok sure alright yes yeah right all let lets let\'s will ll ve s t do did'.split(' '));
// A line that says no: "Chrome is not open" is no repeat of "Chrome is open".
const NEGATION = /(?:^|\s)(?:not|no|never|none|nothing|nobody|cannot|without|isn't|aren't|wasn't|weren't|don't|doesn't|didn't|can't|couldn't|won't|wouldn't|haven't|hasn't|hadn't|shouldn't|nicht|kein\w*|pas|jamais|nunca|nada|non|não|nao|nessun\w*|не|нет)(?=\s|$)|[不没沒別别]|ない|않|안 /u;
// A line about what is about to happen ("Let me open Clock.") is no repeat of what happened ("Clock is open.").
const UNDER_WAY = /^(?:(?:ok(?:ay)?|sure|alright)\s+)?(?:let\s+me|let's|lets|i'll|i\s+will|i'm\s+going\s+to|im\s+going\s+to|going\s+to|i'm\s+about\s+to|about\s+to)\s/;
const meaning = (text) => new Set(norm(text).split(' ').flatMap((w) => (UNSPACED.test(w) ? pairs(w) : [w])).filter((w) => w && !FILLER_WORDS.has(w)));
// A line that only says it is under way: "On it.", "Okay.", "Sure, one moment.", "Let me look into that." Never an
// answer: "Yes." and "Done." answer something.
const ACK = /^(?:(?:ok(?:ay)?|sure|alright|all right|got it|on it|one (?:moment|sec(?:ond)?)|just a (?:moment|sec(?:ond)?)|let me (?:look into|check|see|do) (?:that|it|this)|i'?ll (?:do|check|look into) (?:that|it)|working on it|will do)[\s,.!-]*)+$/i;
// The person asks to hear the last thing again: its answer is the same words, on purpose.
const ASKS_AGAIN = /\b(?:say\s+(?:that|it|this)\s+again|repeat\s+(?:that|it|this|yourself|what\s+you\s+said)|what\s+did\s+you\s+(?:just\s+)?say|what\s+was\s+that|come\s+again|(?:didn'?t|did\s+not)\s+(?:catch|hear)\s+(?:that|you|it|what\s+you\s+said)|one\s+more\s+time)\b/i;

/** Whether the person asks to hear the last thing again ("say that again", "what did you just say?"). */
export const asksAgain = (text) => ASKS_AGAIN.test(String(text || ''));

/**
 * Token Jaccard of two lines over their meaningful words; 1 when both are only
 * filler words and equal; 0 when one says no and the other doesn't, or one is
 * about to do what the other says is done.
 */
export function likeness(a, b) {
  const [x0, y0] = [norm(a), norm(b)];
  if (NEGATION.test(x0) !== NEGATION.test(y0) || UNDER_WAY.test(`${x0} `) !== UNDER_WAY.test(`${y0} `)) return 0;
  const x = meaning(a);
  const y = meaning(b);
  if (!x.size || !y.size) return norm(a) === norm(b) && norm(a) ? 1 : 0;
  let both = 0;
  x.forEach((w) => { if (y.has(w)) both += 1; });
  return both / (x.size + y.size - both);
}

/** Whether a line only acknowledges ("On it.", "Okay.", "Let me look into that."). */
export const isAck = (text) => ACK.test(String(text || '').trim());

/** The bridge a P1 starts with when it cuts what was playing. */
export const BRIDGES = { change: 'Change of plan:', update: 'Quick update:', correction: 'Actually,' };

/**
 * `log(event)` gets `{event: 'speech_submit' | 'speech_start' | 'speech_cut' | 'speech_drop', source, priority, by?, why?, waited_ms?, key?, said?, text?}`
 * (dev). Returns the arbiter: `submit(item)`, and the signals it decides on.
 *
 * An item: `{ source, priority, content, send(content) => bool, key?, stale?() => bool,
 * question?, said?, bridge?, silent?, event?, ack?, again?, closes? }` (`silent`: it makes nothing play; `event`: said once,
 * by that key alone; `ack`: a line that only says it is under way, dropped after a short line was just heard; `again`:
 * it answers "say that again", never a repeat; `closes`: it answers a delegation, so dropped it still goes, silent).
 * `content(bridge)` may be a function; `bridge` is a BRIDGES name for a P1; `said` is the words to check for a repeat.
 */
export function createSpeechArbiter({ now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, log = null, onSaid = null } = {}) {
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
  // The barge-in muted the agent: what it says meanwhile is not heard.
  let muted = false;
  // What was heard: GPT-Live's words per response, whoever prompted them. { text, at }
  let heard = [];
  // Events said, and when: a task's end once ever (`…:end`), anything else once in REPEAT_MS.
  const events = new Map();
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

  /* Drops an item. One that answers a delegation still answers it: silent, so the delegation
     never stays open (GPT-Live waits on it); returned to take its place in the queue. */
  const drop = (item, why) => {
    note({ event: 'speech_drop', source: item.source, priority: item.priority, why, waited_ms: now() - item.at, ...about(item) });
    if (!item.closes || item.silent) return null;
    return { ...item, content: SAY_NOTHING, silent: true, said: null, event: null, ack: false, question: false, again: false, stale: null };
  };

  const lately = (ms) => heard.filter((h) => now() - h.at < ms);
  // Why an item is the same thing said again, or '' when it isn't.
  const sameAgain = (item) => {
    if (item.again) return '';
    const at = item.event ? events.get(item.event) : undefined;
    if (at !== undefined && (item.event.endsWith(':end') || now() - at < REPEAT_MS)) return 'said already';
    const said = String(item.said || '').trim();
    if (!said) return '';
    if ((item.ack || isAck(said)) && lately(ACK_MS).some((h) => isAck(h.text) || h.text.split(/\s+/).length <= 8)) return 'acknowledged';
    // A task's event or question is decided by its key alone: "…the Company field?" is no repeat of "…the Title field?".
    if (item.event || item.question) return '';
    const playing = current?.said ? [current.said] : [];
    if ([...lately(REPEAT_MS).map((h) => h.text), ...playing].some((text) => likeness(text, said) >= SIMILAR)) return 'similar';
    return '';
  };
  // A line heard: it is what was said.
  const hear = (text) => {
    const line = String(text || '').replace(/\s+/g, ' ').trim();
    if (!line) return;
    heard = [...heard.filter((h) => now() - h.at < REPEAT_MS), { text: line.slice(0, 600), at: now() }].slice(-SAID_RING);
    try { onSaid?.(line.slice(0, 600)); } catch { /* the history is no reason to stop speaking */ }
  };

  function start(item, { bridge = false } = {}) {
    const words = bridge && item.bridge ? BRIDGES[item.bridge] || '' : '';
    const content = typeof item.content === 'function' ? item.content(words) : item.content;
    if (!item.send(content)) { drop(item, 'not sent'); return; }
    // Silent: nothing will play (a state update, or a reply that tells it to say nothing).
    if (item.priority === P4 || item.silent) return;
    current = { source: item.source, priority: item.priority, text: '', sentAt: now(), started: false, said: String(item.said || '').trim() };
    if (item.question) questionAt = now();
    if (item.priority === P3) lastProgressAt = now();
    if (item.event) events.set(item.event, now());
    note({ event: 'speech_start', source: item.source, priority: item.priority, waited_ms: now() - item.at, ...(words ? { why: 'bridge' } : {}), ...about(item, content) });
  }

  function prune() {
    const t = now();
    const p1Waiting = queue.some((i) => i.priority === P1);
    const why = (item) => {
      if (item.stale?.()) return 'stale';
      if (item.priority === P3 && t - item.at > EXPIRE_MS) return 'expired';
      if (item.priority === P3 && p1Waiting) return 'superseded';
      return item.priority !== P4 && !item.silent ? sameAgain(item) : '';
    };
    queue = queue.flatMap((item) => {
      const reason = why(item);
      if (!reason) return [item];
      const instead = drop(item, reason);
      return instead ? [instead] : [];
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
    if (current?.words) hear(current.words);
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
      // Muted, it isn't heard.
      if (!muted) current.words = `${current.words || ''}${delta}`.slice(-600);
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
        // What they heard of it, before they spoke over it.
        if (current.words) { hear(current.words); current.words = ''; }
      }
      personAt = t;
      // They answered: the question no longer holds progress.
      questionAt = -Infinity;
      schedule();
    },
    /** The barge-in muted the agent's voice (true) or gave it back: what played before the mute is what was heard of it. */
    agentMuted(on) {
      muted = Boolean(on);
      if (muted && current?.words) { hear(current.words); current.words = ''; }
    },
    /** The person's microphone picked up sound: it holds a start, and is not an answer. */
    personSound() {
      personAt = now();
    },
    /** Whether something is speaking, or about to. */
    busy,
    /** What was heard lately, oldest first: { text, at }. */
    said: () => heard.filter((h) => now() - h.at < REPEAT_MS).map((h) => ({ ...h })),
    /** What waits, for tests and the dev log. */
    pending: () => queue.map((i) => ({ source: i.source, priority: i.priority })),
    stop() {
      if (timer) clearTimer(timer);
      timer = null;
      queue = [];
      current = null;
      muted = false;
    },
    pump,
  };
}
