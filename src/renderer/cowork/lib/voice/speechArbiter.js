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
// 9. A result or a question is never lost to silence (ENG-5836, the owner's 17:03 call: a task's result
//    went out and GPT-Live never voiced it). A P1 or P2 that doesn't start within START_WAIT_MS is sent
//    once more, plainly (sayLine's words, no "if the person isn't talking"), logged `speech_retry`; still
//    nothing, it is `speech_unsaid`, owed: sent once more after the person next speaks; `onUnsaid(item)` hears of it. The person spoke since
//    it was sent: it waits for them, as its retry. A delegation's commentary (`retry: false`) is not resent.
// 10. Turn-taking (ENG-5836, the owner's 18:33 call: a line sent while GPT-Live was still writing its reply cut it
//    mid-word). After the person speaks, GPT-Live owes them a reply: P1-P3 wait until that reply has started and
//    ended, or REPLY_WAIT_MS pass with none (it chose silence, or handed over). GPT-Live sends no response events,
//    so the reply's start is its first audio or transcript after the person's turn. `urgent` (a stop) never waits.
//    Each response gets an id, logged at its start and end (`response_start`/`response_done`): the transcript
//    groups by it, not by a quiet gap. A sent line gone stale before it started is recalled (`recall(content)`:
//    a silent note that it no longer applies), where the caller gives one.
// 11. A question is heard, or asked again (ENG-5836, the owner's 03:34 call: a recalled "Rethinking that." played
//    in the question's place, and the question was never said). A response that plays for a question but asks
//    nothing like it (no "?", little in common), or plays a line that was recalled, is not the question (`question`, or
//    `asks`: a delegation's answer that asks, kept when the person speaks first): it is sent
//    once more (`speech_retry`, why `not_said`), through `resend(content)` with `resendContent` where the item gives
//    them (a delegation's question, its delegation already closed, goes again as plain instructions).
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
// After the person's turn, how long GPT-Live's own reply may take to start before a line can go (rule 10).
export const REPLY_WAIT_MS = 2_500;
/** The owner's 19:42 call: GPT-Live's audio dips between words and sentences. Silence this long ends a response;
 * shorter, the same response goes on (no splitting one reply in several, no empty ones). The log's AUDIO_OFF_MS kin. */
export const AUDIO_END_MS = 350;
/* The owner's 20:48 call ("partly unme" / "asured"): GPT-Live's audio paused ~0.4 s mid-word. A reply whose words
   stop mid-sentence, with words this recent, is still going: it ends at a sentence's end, or after this much quiet. */
export const MID_SENTENCE_MS = 1_500;
// Words this alike (token Jaccard over the words that carry meaning) are the same thing said again.
export const SIMILAR = 0.6;
// An acknowledgement heard this recently is enough: another one drops.
export const ACK_MS = 8_000;
// The recently heard lines kept, at most.
export const SAID_RING = 12;
// Rule 11: a question's response whose words have less than this in common with it asked something else.
const NOT_SAID = 0.2;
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
 * question?, said?, bridge?, silent?, event?, ack?, again?, closes?, resend?, resendContent? }` (`resend`/`resendContent`: how its
 * second try goes, rule 11; `silent`: it makes nothing play; `event`: said once,
 * by that key alone; `ack`: a line that only says it is under way, dropped after a short line was just heard; `again`:
 * it answers "say that again", never a repeat; `closes`: it answers a delegation, so dropped it still goes, silent).
 * `content(bridge)` may be a function; `bridge` is a BRIDGES name for a P1; `said` is the words to check for a repeat.
 */
/* How a line of ours is put to GPT-Live as instructions, the one phrasing for everything spoken (the owner's
   05:49 call: every 'Say exactly this now, once, and nothing more: "…"' came out in another timbre, as if someone
   else spoke): a plain instruction, no "exactly", no quotes, no "once, and nothing more". `asks`: a question for the
   person; `ifQuiet`: only when they aren't talking (a narrator's progress). A delegation open now takes the words as
   its commentary instead (useVoiceCall's tell), the way its answers go. */
export function sayLine(words, { asks = false, ifQuiet = false } = {}) {
  const line = String(words ?? '').replace(/\s+/g, ' ').trim();
  if (ifQuiet) return `If the person isn't talking, ${asks ? 'ask' : 'tell'} them: ${line}`;
  return `${asks ? 'Ask' : 'Tell'} the person: ${line}`;
}

/* The same instructions, without the condition GPT-Live can take as a reason to stay quiet. */
export function plainly(content) {
  return String(content || '').replace(/^If the person isn't talking, (tell|ask) them: /, (m, verb) => `${verb === 'ask' ? 'Ask' : 'Tell'} the person: `);
}

export function createSpeechArbiter({ now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, log = null, onSaid = null, onUnsaid = null, recall = null } = {}) {
  let queue = [];
  // Rule 10: responses by id, and when the last one after the person's turn started.
  let responses = 0;
  let replyAt = -Infinity;
  // What is speaking: { source, priority, text, sentAt, started }.
  let current = null;
  let audible = false;
  let measured = false; // audio levels come in
  let audioEnd = null; // the audio went quiet: it ends the response unless it comes back within AUDIO_END_MS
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
  // A result or question sent and not yet started: checked once START_WAIT_MS has passed (rule 9).
  let startCheck = null;
  // A result given up on, said after the person next speaks (rule 9).
  let owed = null;
  // Rule 11: lines recalled lately ({ text, at }): one of them playing is not what was sent.
  let recalled = [];

  const note = (event) => { try { log?.(event); } catch { /* a log never breaks the call */ } };

  // The transcript can run ahead of the audio: either one means it speaks.
  // The audio, when measured, says when it has finished.
  const speaking = () => audible || audioEnd !== null || now() - lastDeltaAt < TRANSCRIPT_SPEAKING_MS;
  // Busy: something is playing, or was just sent and hasn't started yet.
  const busy = () => speaking() || Boolean(current && !current.started && now() - current.sentAt < START_WAIT_MS);
  // Rule 10: the person spoke and GPT-Live's reply to them hasn't started yet (and may still).
  const replyOwed = () => personAt > replyAt && now() - personAt < REPLY_WAIT_MS;
  /* A response starts playing: its id, logged. */
  const began = (playing) => {
    if (playing.id) return;
    responses += 1;
    playing.id = `r${responses}`;
    // GPT-Live's own reply to the person's turn: never cut by a line of ours (rule 10).
    if (personAt > replyAt) { replyAt = now(); playing.reply = playing.source === 'gpt-live'; }
    // GPT-Live's own audio with no words yet: logged once it says something (a blip of sound is no response).
    if (playing.source === 'gpt-live' && !playing.words && !playing.text) { playing.unlogged = true; return; }
    note({ event: 'response_start', id: playing.id, source: playing.source, priority: playing.priority });
  };
  /* A response's end, logged only if its start was. */
  const doneNote = (playing) => {
    if (!playing?.id || playing.unlogged) return;
    note({ event: 'response_done', id: playing.id, source: playing.source, chars: String(playing.words || '').length });
  };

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
    // `ackWithin`: a hold line ("One moment." while a consult runs, seconds after "On it.") is said unless the voice
    // spoke just now (the owner's 17:18 call: dropped as acknowledged every time).
    // A question is never an acknowledgement (the owner's 04:52 call: the line taking back "Done. Want me to send it?"
    // was dropped as acknowledged after it): only a plain ack line is.
    if (((item.ack && !item.question && !item.asks) || isAck(said)) && lately(typeof item.ackWithin === 'number' ? item.ackWithin : ACK_MS).some((h) => isAck(h.text) || h.text.split(/\s+/).length <= 8)) return 'acknowledged';
    // A task's event or question is decided by its key alone: "…the Company field?" is no repeat of "…the Title field?".
    // A question the person hasn't answered is asked again, never dropped as a repeat (the owner's 16:34 call: the
    // step's second "What should I do?" was dropped as similar, and the person heard nothing back).
    if (item.event || item.question || item.asks) return '';
    const playing = current?.said ? [current.said] : [];
    if ([...lately(REPEAT_MS).map((h) => h.text), ...playing].some((text) => likeness(text, said) >= SIMILAR)) return 'similar';
    return '';
  };
  // A line heard: it is what was said.
  const hear = (text) => {
    // A sound the transcript names ("[mouth noise]", ENG-5836) is no line: never history, never a repeat key.
    const line = String(text || '').replace(/\[[^\]\n]{1,40}\]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!line) return;
    heard = [...heard.filter((h) => now() - h.at < REPEAT_MS), { text: line.slice(0, 600), at: now() }].slice(-SAID_RING);
    try { onSaid?.(line.slice(0, 600)); } catch { /* the history is no reason to stop speaking */ }
  };

  function start(item, { bridge = false } = {}) {
    const words = bridge && item.bridge ? BRIDGES[item.bridge] || '' : '';
    const content = typeof item.content === 'function' ? item.content(words) : item.content;
    if (!item.send(content)) { drop(item, 'not sent'); return; }
    // What played before this is over: its response ends here, if nothing said so yet.
    if (current?.started && current.id && item.priority !== P4 && !item.silent) doneNote(current);
    // Silent: nothing will play (a state update, or a reply that tells it to say nothing).
    if (item.priority === P4 || item.silent) return;
    current = { source: item.source, priority: item.priority, text: '', sentAt: now(), started: false, said: String(item.said || '').trim(), item, content, tries: item.tries || 1 };
    watchStart(current);
    if (item.question) questionAt = now();
    if (item.priority === P3) lastProgressAt = now();
    if (item.event) events.set(item.event, now());
    note({ event: 'speech_start', source: item.source, priority: item.priority, waited_ms: now() - item.at, ...(words ? { why: 'bridge' } : {}), ...about(item, content) });
  }

  /* Rule 9: a result or a question that never started. Sent once more, plainly; then given up on, out loud in the log. */
  function watchStart(sent) {
    if (startCheck) clearTimer(startCheck);
    startCheck = null;
    if (sent.priority > P2 || sent.item.retry === false) return;
    startCheck = setTimer(() => {
      startCheck = null;
      if (current !== sent || sent.started) return;
      const { item } = sent;
      current = null;
      if (item.stale?.()) { recallItem(item, sent.content); drop(item, 'stale'); pump(); return; }
      // The person spoke since: it waits for them, and goes out after (as its retry).
      if (sent.tries < 2 && personAt > sent.sentAt) {
        if (item.event) events.delete(item.event);
        queue.push({ ...again2(item, sent), at: now() });
        schedule();
        return;
      }
      if (sent.tries < 2) {
        note({ event: 'speech_retry', source: item.source, priority: item.priority, waited_ms: now() - item.at, ...about(item, sent.content) });
        const again = again2(item, sent);
        // Its event must not make the retry a repeat of itself.
        if (item.event) events.delete(item.event);
        start(again);
        return;
      }
      note({ event: 'speech_unsaid', source: item.source, priority: item.priority, waited_ms: now() - item.at, ...about(item, sent.content) });
      // Owed: it goes out once more after the person next speaks (GPT-Live answers them, then this).
      if (!item.owed) owed = { ...item, owed: true, content: sent.content };
      try { onUnsaid?.(item); } catch { /* shown another way, or not at all: never breaks the call */ }
      pump();
    }, START_WAIT_MS);
  }

  /* Rules 9 and 11: an item's second try: plainly, or through its own resend (a closed delegation's question). */
  function again2(item, sent) {
    const content = item.resendContent ?? plainly(sent.content);
    return { ...item, tries: 2, content, send: item.resend || item.send, bridge: null, ...(item.resend ? { closes: false } : {}) };
  }

  /* Rule 10: a line sent that hasn't started and no longer holds: a silent note that it no longer applies. */
  function recallItem(item, content) {
    if (!recall || item.silent || item.priority === P4) return;
    const line = String(item.said || content || '').slice(0, 300);
    recalled = [...recalled.filter((r) => now() - r.at < REPEAT_MS), { text: line, at: now() }];
    try { if (recall(line)) note({ event: 'speech_recall', source: item.source, priority: item.priority, ...about(item, content) }); } catch { /* never breaks the call */ }
  }

  /* Rule 11: a response ended that played for a question or a result: what it said was not that item. */
  function notSaid(playing) {
    const { item } = playing || {};
    if (!item || (playing.tries || 1) >= 2 || item.priority > P2 || !playing.said || !playing.words) return false;
    const words = String(playing.words).trim();
    const wasRecalled = recalled.some((r) => now() - r.at < REPEAT_MS && likeness(r.text, words) >= SIMILAR && likeness(playing.said, words) < SIMILAR);
    const askedElse = Boolean(item.question || item.asks) && !/\?/.test(words) && likeness(playing.said, words) < NOT_SAID;
    return wasRecalled || askedElse;
  }

  function prune() {
    // Rule 10: a sent line that went stale before it started is recalled, and what it held is free.
    if (current && !current.started && current.item?.stale?.()) {
      recallItem(current.item, current.content);
      drop(current.item, 'stale');
      current = null;
    }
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
      // A line owed (sent, never voiced) that went stale: GPT-Live still holds it, so it is told it no longer applies.
      if (reason === 'stale' && item.owed) recallItem(item, item.content);
      const instead = drop(item, reason);
      return instead ? [instead] : [];
    });
  }

  function next() {
    // Highest priority first, oldest first within it; silent updates last. An item that waits for the floor
    // (`wait()`: a background report while the person is mid-request) is passed over until it doesn't.
    return queue.filter((i) => !i.wait?.()).sort((a, b) => a.priority - b.priority || a.at - b.at)[0] || null;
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
    if (!item) { schedule(); return; }
    // The person is speaking (or just was): they come first. A stop goes at once.
    if (t - personAt < PERSON_HOLD_MS && !item.urgent) { schedule(); return; }
    // Rule 10: GPT-Live's reply to them comes first; a line now would cut it before it plays.
    // A delegation's answer is that reply (`closes`): it never waits for itself.
    if (replyOwed() && !item.urgent && !item.closes && item.priority !== P4 && !item.silent) { schedule(); return; }
    if (busy()) {
      // A change of track cuts what plays, at a sentence's end or after a short wait.
      const cuttable = item.priority === P1 && Boolean(current) && !current.reply && (current.priority > P1 || !current.started);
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
      const other = queue.filter((i) => i.priority !== P3 && !i.wait?.()).sort((a, b) => a.priority - b.priority || a.at - b.at)[0];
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
    doneNote(current);
    if (current?.words) hear(current.words);
    const missed = notSaid(current) ? current : null;
    current = null;
    if (missed) {
      const { item } = missed;
      note({ event: 'speech_retry', source: item.source, priority: item.priority, why: 'not_said', waited_ms: now() - item.at, ...about(item, missed.content) });
      if (item.event) events.delete(item.event);
      queue.push({ ...again2(item, missed), at: now() });
    }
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
      began(current);
      if (current.unlogged && String(delta || '').trim()) {
        current.unlogged = false;
        note({ event: 'response_start', id: current.id, source: current.source, priority: current.priority });
      }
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
        if (audioEnd) { clearTimer(audioEnd); audioEnd = null; }
        current.started = true;
        began(current);
        if (current.audioAt == null) current.audioAt = now();
      }
      if (was && !audible && !audioEnd) {
        const offAt = now();
        // It ended when it went quiet (the gap before the next line counts from there).
        const settle = () => {
          audioEnd = null;
          if (audible) return;
          // The transcript often runs seconds ahead of a long line's audio (the 20:51 call-back), so only how long it has
          // been quiet counts: never held past MID_SENTENCE_MS.
          const midSentence = current?.text && !SENTENCE_END.test(current.text) && now() - offAt < MID_SENTENCE_MS;
          if (midSentence) { audioEnd = setTimer(settle, AUDIO_END_MS); return; }
          ended(); lastEndAt = offAt; pump();
        };
        audioEnd = setTimer(settle, AUDIO_END_MS);
      }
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
      // Blind T-05 (the 18:33 call: "point me to it?" after the answer): a question still waiting to be asked when the
      // person takes their turn is not asked over it. Its owner hears (item.unasked) and asks again if still unanswered.
      const kept = [];
      for (const i of queue) {
        if (!i.question || i.urgent || i.at >= t) { kept.push(i); continue; }
        const left = drop(i, 'answered_first');
        if (left) kept.push(left);
        try { i.unasked?.(); } catch { /* the owner may be gone: never breaks the call */ }
      }
      queue = kept;
      if (owed) {
        if (!owed.stale?.()) {
          if (owed.event) events.delete(owed.event);
          queue.push({ ...owed, at: t });
        } else recallItem(owed, owed.content);
        owed = null;
      }
      // They answered: the question no longer holds progress.
      questionAt = -Infinity;
      schedule();
    },
    /** The person answered the question waiting on them (the computer run took their words as its answer; the owner's
     * 05:50 call: "Send … to the terminal?" was asked again after their "send it", then voiced a third time): a question
     * still queued, sent and not started, or owed is dropped, and one playing is never retried. */
    answered() {
      const asks = (i) => Boolean(i && (i.question || i.asks) && !i.urgent);
      const kept = [];
      for (const i of queue) {
        if (!asks(i)) { kept.push(i); continue; }
        const left = drop(i, 'answered');
        if (left) kept.push(left);
      }
      queue = kept;
      if (owed && asks(owed)) owed = null;
      if (current?.item && asks(current.item)) {
        if (!current.started) {
          recallItem(current.item, current.content);
          drop(current.item, 'answered');
          current = null;
          if (startCheck) clearTimer(startCheck);
          startCheck = null;
        } else current.tries = 2;
      }
      questionAt = -Infinity;
      schedule();
    },
    /** Whether what plays now is GPT-Live's own reply (nothing of ours sent for it). */
    ownReply: () => Boolean(current?.started && current.source === 'gpt-live'),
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
    /** Whether a line was sent and never started. */
    stuck: () => Boolean(current && !current.started),
    /** The call's watchdog (the owner's 05:24 call): a line sent that never started holds nothing any more. */
    unstick() {
      if (!current || current.started) return;
      if (current.item) drop(current.item, 'unstuck');
      current = null;
      if (startCheck) clearTimer(startCheck);
      startCheck = null;
      schedule();
    },
    /** GPT-Live handed the person's turn over (a delegation): its reply is the delegation's answer (rule 10). */
    delegated() {
      replyAt = now();
      schedule();
    },
    /** The id of the response playing now (rule 10), or null. */
    responseId: () => (current?.started ? current.id || null : null),
    /** What was heard lately, oldest first: { text, at }. */
    said: () => heard.filter((h) => now() - h.at < REPEAT_MS).map((h) => ({ ...h })),
    /** What waits, for tests and the dev log. */
    pending: () => queue.map((i) => ({ source: i.source, priority: i.priority })),
    stop() {
      if (timer) clearTimer(timer);
      if (startCheck) clearTimer(startCheck);
      timer = null;
      startCheck = null;
      owed = null;
      queue = [];
      recalled = [];
      current = null;
      muted = false;
    },
    pump,
  };
}
