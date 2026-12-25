// What the person's words mean, decided here with no model: a plain stop, a plain no, a question about what was
// done or a correction of it, and an app named plainly to move to. Each is read on the call's transcript
// (computerTasks.js, useVoiceCall.js); everything else goes to the operator and the step loop.

// Sounds the transcription marks rather than words ("[tongue click]", "(noise)",
// "*cough*", a cut-off "[tongue click").
const NON_SPEECH = /\[[^\]]*(?:\]|$)|\([^)]*(?:\)|$)|\*[^*]*(?:\*|$)|<[^>]*(?:>|$)/g;

// A plain no to "can you point me to it?", and nothing more. Not "wait", "hold on" or
// "not yet": those keep the question waiting.
const PLAIN_NO = /^(?:no|nope|nah|no thanks|no thank you|stop|cancel|never ?mind)[\s.!]*$/i;
/** Whether what was said is a plain no to the question: it ends the wait. */
export const saysNo = (utterance) => PLAIN_NO.test(String(utterance || '').replace(NON_SPEECH, ' ').replace(/[,]/g, ' ').replace(/\s+/g, ' ').trim());

/* The owner's 04:52 call: "Did you send it" got GPT-Live's own "Yep." while nothing was sent, and "no, you didn't" became
   a computer goal of its own. A question about what was done, and a correction of what was said about it, are
   answered from what was actually done; neither is ever a request. */
const DONE_LEAD = String.raw`^\W*(?:(?:so|and|wait|hey|okay|ok|um+|uh+|well|but)[\s,.!]+)*`;
const ASKS_DONE = new RegExp(`${DONE_LEAD}(?:(?:did|have|has)\\s+(?:you|it|that|this)\\s+(?:already\\s+|actually\\s+|really\\s+|just\\s+)?(?:send|sent|do|done|finish(?:ed)?|type|typed|go|gone|work|worked|press|pressed|submit|submitted|post|posted|get\\s+sent|go\\s+through|went\\s+through)|(?:is|was)\\s+(?:it|that|this)\\s+(?:already\\s+|actually\\s+|really\\s+)?(?:done|sent|finished|typed|posted|submitted)|are\\s+you\\s+done|what\\s+did\\s+you\\s+(?:do|send|type))\\b`, 'i');
/** Whether the words ask what was done ("did you send it?", "is it done?"): a status question, never a request. */
export const asksWhatWasDone = (said) => ASKS_DONE.test(String(said || '').replace(NON_SPEECH, ' ').replace(/[\u2019]/g, "'").trim());
const CONTRADICTS = /^(?:you\s+(?:didn'?t|did\s+not|haven'?t|have\s+not|never)(?:\s+(?:send|sent|do|done|type|typed|press|pressed|post|posted|go|finish|finished|it|that|anything))*|it\s+(?:didn'?t|did\s+not|hasn'?t|has\s+not)(?:\s+(?:been|get|gotten))?\s+(?:send|sent|go|gone|work|worked|done|typed|posted|through)|that'?s\s+(?:wrong|not\s+(?:right|true|what\s+happened))|(?:that\s+)?(?:wasn'?t|isn'?t)\s+done|(?:that'?s\s+)?wrong)(?:\s+(?:it|that|this|yet|at\s+all))*$/i;
// "It's not sent" is no correction of what was said: it asks for the send (computerTasks' RUN_WORDS).
const BARE_NO_PART = /^(?:no|nope|nah|wait|but|um+|uh+|hmm+|mm+|what)$/i;
/** Whether the words only contradict what was said about the work ("no, you didn't", "that's wrong"): a correction,
 * answered with what was actually done; never a goal. Anything asked with it ("…send it now") makes it a request. */
export function contradictsDone(said) {
  const parts = String(said || '').replace(NON_SPEECH, ' ').replace(/[\u2019]/g, "'").split(/[.!?;,]+/).map((p) => p.trim()).filter(Boolean)
    .map((p) => p.replace(/^(?:(?:no|nope|nah|wait|but|um+|uh+|mm+)\s+)+/i, '').trim()).filter((p) => p && !BARE_NO_PART.test(p));
  return parts.length === 1 && CONTRADICTS.test(parts[0]);
}

// "Go to the web browser", "switch to Chrome", "now in Slack", "open the browser instead":
// the person moves the task to another app (ENG-5770 owner retest).
// A polite lead ("hey, can you open Slack") is still the request (the owner's 15:25 call: GPT-Live said "On it" and
// handed nothing over, and nothing here took it either).
const GO_TO_APP = /^(?:(?:no|ok(?:ay)?|now|actually|and|then|so|please|hey|hi|can\s+you|could\s+you|would\s+you|will\s+you|can\s+we)[,\s]+)*(?:(?:go|switch|move|head|jump|come|get)\s+(?:over\s+|back\s+)*(?:to|into)|(?:back\s+)?to|open(?:\s+up)?|bring\s+up|use|try|(?:do\s+it\s+)?(?:in|on))\s+(?:the\s+|my\s+)?(.+?)(?:\s+(?:app|application|window))?(?:\s+(?:instead|now|please|then))*[.!]*$/i;
export const BROWSER_WORDS = /^(?:web\s+|internet\s+)?browser$|^(?:the\s+)?(?:web|internet)$/i;
// Places inside an app, never an app to go to ("go to settings" in Chrome is its settings).
const IN_APP_PLACES = new Set(['settings', 'preferences', 'home', 'search', 'help', 'top', 'bottom', 'start', 'end', 'next', 'previous', 'back', 'tab', 'page', 'form', 'field', 'menu', 'sidebar', 'inbox', 'folder', 'file', 'channel', 'chat', 'message', 'email', 'link', 'button']);

// "Open the Terminal app", "the Slack app": an app named as one, anywhere in what was said.
const NAMED_APP = /\b(?:the|my)\s+([\p{L}\p{N}][\p{L}\p{N}.+-]*(?:\s+[\p{L}\p{N}][\p{L}\p{N}.+-]*){0,2}?)\s+(?:app|application)\b/iu;
// "…, my terminal": what they call theirs, at the end of a clause.
const MY_THING = /\bmy\s+([\p{L}\p{N}][\p{L}\p{N}.+-]*(?:\s+[\p{L}\p{N}][\p{L}\p{N}.+-]*)?)$/iu;
// "… on my computer": where, not which.
const ON_THIS_COMPUTER = /\s+(?:on|in)\s+(?:my|this|the)\s+(?:computer|mac|pc|laptop|desktop|screen)\b.*$/i;
// "Not in Chrome", "don't use Safari": an app they turn away from, never one to go to.
const NEGATED = /^(?:no\s+)?(?:not|never|don'?t|do\s+not)\b|\bnot\s+(?:in|on|to|into|with|from|the)\b/i;
// Words after "my" that are no app.
const NOT_APPS = new Set(['computer', 'mac', 'pc', 'laptop', 'desktop', 'screen', 'phone', 'info', 'information', 'details', 'name', 'address', 'number', 'account', 'password', 'card', 'work', 'stuff', 'things', 'files', 'documents', 'downloads', 'photos', 'own']);

/**
 * The apps the person tells a task to move to, in the order said:
 * {browser: true} for "the browser", {name} for an app named (resolved by the
 * caller, which checks it is one). "Go to / switch to / open / in X", "the X
 * app", "my X"; never one they turn away from ("not in Chrome"). [] for none.
 */
export function appsAsked(utterance) {
  const said = String(utterance || '').replace(NON_SPEECH, ' ').replace(/\s+/g, ' ').trim();
  if (!said || said.length > 200 || said.includes('?')) return [];
  const out = [];
  const add = (raw) => {
    const target = String(raw || '').replace(/[.,!]+$/, '').replace(/^(?:the|my)\s+/i, '').trim();
    if (!target) return;
    if (BROWSER_WORDS.test(target)) {
      if (!out.some((a) => a.browser)) out.push({ browser: true });
      return;
    }
    // "my Chrome tabs", "the Slack window": the app whose tabs or window they mean.
    const words = target.split(/\s+/);
    if (words.length > 1 && /^(?:tabs?|windows?)$/i.test(words.at(-1))) words.pop();
    const last = words.at(-1).toLowerCase();
    if (words.length > 3 || IN_APP_PLACES.has(last) || NOT_APPS.has(last)) return;
    const name = words.join(' ');
    if (!out.some((a) => a.name?.toLowerCase() === name.toLowerCase())) out.push({ name });
  };
  for (const clause of said.split(/[,;.!]+|\s+but\s+/i)) {
    const words = clause.trim().replace(ON_THIS_COMPUTER, '').trim();
    if (!words || NEGATED.test(words)) continue;
    add(GO_TO_APP.exec(words)?.[1]);
    add(NAMED_APP.exec(words)?.[1]);
    add(MY_THING.exec(words)?.[1]);
  }
  return out;
}


// "Stop", "cancel that", "never mind", "no, stop it", in a few languages: the whole of the last sentence, never
// "stop the timer" (a goal). The transcript may run lines together ("fill the form. Stop."): the last one counts.
const STOP_WORDS = String.raw`(?:stop|cancel|never ?mind|forget (?:it|about it)|leave it|that'?s enough|enough|para|párale|detente|alto|cancela|basta|déjalo|arrête|arrêtez|annule|laisse tomber|stopp|halt|hör auf|abbrechen|fermati|ferma|annulla|pare|cancele|deixa|やめて|止めて|止め|やめ|ストップ|キャンセル|멈춰|그만|취소|停|停止|别做了|取消|算了)`;
// A stop said twice ("para, para ya", "stop stop") is one stop; so is a Japanese one after ちょっと.
const STOP_TAIL = String.raw`(?:it|that|this|now|there|please|everything|the task|ya|já|jetzt|tout)`;
const STOP_LINE = new RegExp(String.raw`^(?:(?:no|nope|okay|ok|wait|hey|please|actually|oh|ahora|non|nein|nee)[,\s]+|(?:ちょっと|ちょ|ねえ)[,\s、]*)*${STOP_WORDS}(?:[,\s]+(?:${STOP_WORDS}|${STOP_TAIL}))*$`, 'iu');
/** Whether the last sentence said is a plain stop: a running task ends on it, whatever it is doing. */
export function saysStop(utterance) {
  const sentences = String(utterance || '').replace(NON_SPEECH, ' ').split(/[.!?。！？]+/u).map((x) => x.replace(/[\s,、，]+/gu, ' ').trim()).filter(Boolean);
  return sentences.length > 0 && STOP_LINE.test(sentences.at(-1));
}

// The longest line that is taken as a move on its own.
export const MOVE_SAID_MAX = 60;

