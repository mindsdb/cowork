// The voice call's computer work (ENG-5836): the operator's tools (operate_computer, call_contact, open_app)
// and what the person says reach the step loop (stepLoop.js) here, which runs each request one decided step at a
// time over the computer map and API. A short command, a switch said plainly, "go back" or a desktop move runs in
// main at once; Anton's desktop requests run as background work (antonDo).
//
// This app itself is never a target: "open Cowork", "go back to the app",
// "show me what you did" bring its own window to the front (`showApp`, main's
// show_cowork), never through the helper.

import { runPlan } from './planLoop';
import { BROWSER_WORDS, MOVE_SAID_MAX, appsAsked, asksWhatWasDone, contradictsDone, saysNo, saysStop } from './intent';
import { likeness, sayLine } from './speechArbiter';
import { confirmReply, heldReply } from './stepLoop';
import { STOCK_SHORT_NAME, STOCK_WORDMARK } from '../../../../shared/product-name';

// What a person calls this app (main's computer-actions.ts isOwnApp knows the running app's own names too).
const OWN_APP = /^(?:the\s+|this\s+)?(?:mindshub\s+)?(?:cowork|mindshub|minds\s+hub|anton|app)(?:\s+app)?$/i;
/** Whether an app name is this app. */
export const isOwnApp = (app) => OWN_APP.test(String(app || '').trim().replace(/\.app$/i, ''));
// Our own windows by their app's name: "Cowork" behind any brand word ("<Brand> Cowork"), Electron in development, Anton.
const OWN_WINDOW_APPS = ['electron', 'cowork', 'anton'];
const isOwnWindow = (app) => {
  const name = String(app || '').trim().toLowerCase();
  return OWN_WINDOW_APPS.includes(name) || / cowork$/.test(name);
};
// Back to where the person was before: "go back to what I had before", "the previous app", "where I was".
const GO_BACK_LINE = /^(?:(?:ok(?:ay)?|now|and|please)[,\s]+)*(?:go|take\s+me|switch|get\s+me)\s+back\s+(?:to\s+)?(?:what\s+I\s+(?:had|was\s+(?:on|in|looking\s+at))(?:\s+(?:open\s+)?before)?|where\s+I\s+was|the\s+(?:previous|last|other)\s+(?:app|window|tab|one)|(?:the\s+)?(?:app|window)\s+(?:I\s+had\s+)?before)[.!]?$/i;
// Or as the operator words it: "Go back to the previous page or view you had open before."
const GO_BACK_START = /^(?:(?:ok(?:ay)?|now|and|please)[,\s]+)*(?:go|take\s+me|switch|get\s+me|return)\s+back\b/i;
const GO_BACK_WHERE = /\b(?:previous|last|other)\s+(?:app|application|window|one)\b|\b(?:had|was|were)\b.*\b(?:before|earlier)\b|\bwhere\s+(?:I|you)\s+(?:was|were)\b/i;
/** Whether a goal is to go back to where the person was before (main's focus history), never this app. */
export const isGoBack = (goal) => {
  const said = String(goal || '').trim();
  return GO_BACK_LINE.test(said) || (GO_BACK_START.test(said) && GO_BACK_WHERE.test(said));
};

/* The goal with its inputs, each once (the owner's 15:25 call: the server writes the name into the goal, "Go to the
   Acme Hub Payments channel", and the name joined again made the switcher look for "Acme Hub Payments Acme Hub
   Payments"). An input the goal already says (letters and digits compared, so spacing and case don't matter) is not
   added again. */
const squashed = (v) => String(v ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
function withInputs(goal, inputs) {
  const g = String(goal || '').trim();
  const out = [g];
  for (const v of Object.values(inputs && typeof inputs === 'object' ? inputs : {})) {
    const t = String(v ?? '').trim();
    if (!t || (squashed(t) && squashed(out.join(' ')).includes(squashed(t)))) continue;
    out.push(t);
  }
  return out.filter(Boolean).join(' ');
}

// Desktops (Mission Control Spaces; ENG-5822 owner retest): "go to my other desktop", "desktop 2", "scan my desktops".
const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, first: 1, second: 2, third: 3, fourth: 4, fifth: 5 };
const LEAD = String.raw`^(?:(?:ok(?:ay)?|now|and|please|can\s+you|could\s+you|hey)[,\s]+)*`;
const SCAN_DESKTOPS = new RegExp(`${LEAD}(?:scan|check|look\\s+(?:at|through|across|over)|go\\s+through|search|show\\s+me|tell\\s+me\\s+what'?s\\s+on|what'?s\\s+on)\\s+(?:(?:all|every|each)\\s+(?:of\\s+)?)?(?:my|the)?\\s*(?:other\\s+)?(?:desktops|spaces)\\b[.!?]?$`, 'i');
const TO_DESKTOP = new RegExp(`${LEAD}(?:go|switch|move|take\\s+me|jump|change|get\\s+me)\\s+(?:back\\s+)?(?:over\\s+)?to\\s+(?:my\\s+|the\\s+)?(?:(other|next|previous|left|right|first|second|third|fourth|fifth)\\s+)?(?:desktop|space)(?:\\s+(\\d|one|two|three|four|five|six|seven|eight|nine))?(?:\\s+please)?[.!]?$`, 'i');
/**
 * A request only about the person's desktops, as main's `desktop` takes it:
 * {scan: true}, {index: N} ("Desktop N"), {step: 1 | -1}, {other: true}; null otherwise.
 */
export function desktopAsk(goal) {
  const said = String(goal || '').trim();
  if (SCAN_DESKTOPS.test(said)) return { scan: true };
  const m = TO_DESKTOP.exec(said);
  if (!m) return null;
  const [, which = '', n = ''] = m;
  const word = which.toLowerCase();
  const index = Number(n) || NUMBER_WORDS[n.toLowerCase()] || NUMBER_WORDS[word] || 0;
  if (index) return { index };
  if (word === 'next' || word === 'right') return { step: 1 };
  if (word === 'previous' || word === 'left') return { step: -1 };
  return { other: true };
}
export const SCAN_LINE = 'Checking your other desktops.';




const plainName = (name) => String(name || '').toLowerCase().replace(/\.(?:app|exe)$/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();


/* A result the computer task speaks for: the operator asks no more rounds,
   and the call says nothing more (runOperator, operator.js). */
const narrated = (text) => ({ text, narrated: true });
/* The epoch of an Anton request's group (the server adopts a late replan only for the same group at the same epoch):
   the first one, as no request group moves on while the step loop runs the call. */
const ANTON_GROUP_EPOCH = 1;
// What a stop handed over as a goal answers: the run is stopped.
const STOPPED_LINE = 'The computer task is stopped.';
// A status question or a correction of one (intent.js), answered from what the runs did.
const asksAboutDone = (said) => asksWhatWasDone(said) || contradictsDone(said);
// Asked what was done with no computer run to tell about: the voice answers from the call, never starts one for it.
const NO_RUN_TO_CHECK = 'No computer run in this call to check. Answer from what was said, in a few words; never say something was done.';

// A switch said plainly is taken this long after the transcript stops moving, not at the end of the utterance.
export const QUICK_SETTLE_MS = 250;
// v2: how long a stop holds the line it was heard in, and GPT-Live's hand-off of the same words.
export const STOP_HOLD_MS = 5000;
// W1: words about a floating widget (its window, not new work), for main's widget commands first.
const WIDGET_WORDS = /\b(?:widgets?|charts?|infographics?|graphs?|panels?)\b/i;
// A quick move to the app it just moved to, this soon after, is the same move (the transcript growing).
export const MOVE_AGAIN_MS = 3_000;
// What a bring-up says: one short line, and the call goes on.
// Up from another desktop: which one it is on now ("Google Chrome's up on Desktop 4").
const upLine = (name, desktop = '') => `${name}'s up${desktop ? ` on ${desktop}` : ''}. Say only that, in a few words, then wait for what they say next.`;
// The grace on a yes: polled this often, its quiet tail after the line, and how long a line may take at most.
const GRACE_POLL_MS = 100;
const GRACE_TAIL_MS = 500;
const GRACE_START_MS = 1200;
const GRACE_WORD_MS = 450;
const GRACE_MOST_MS = 6000;
// Cowork itself, by name: this app (its stock names, shared/product-name.ts; "<Brand> Cowork"), or Anton.
const spokenName = (name) => name.trim().split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}]/gu, '').replace(/(\p{Ll})(\p{Lu})/gu, '$1\\s*$2')).join('\\s+');
const COWORK_WORDS = `(?:${spokenName(STOCK_WORDMARK)}(?:\\s+${spokenName(STOCK_SHORT_NAME)})?|${spokenName(STOCK_SHORT_NAME)})`;
const COWORK_APP = new RegExp(`^\\s*(?:the\\s+)?${COWORK_WORDS}(?:\\s+app)?\\s*$`, 'iu');
// Words that go to it: "open Cowork", "… on MindsHub", "bring up the Cowork app" (a mention alone isn't a place).
const COWORK_PLACE = new RegExp(`\\b(?:open|bring\\s+up|show(?:\\s+me)?|go\\s+(?:back\\s+)?to|switch\\s+to|on|in)\\s+(?:the\\s+)?${COWORK_WORDS}\\b`, 'iu');
/** Whether an app named, or the words, mean this app itself. */
const namesCowork = (app, words = '') => {
  const named = String(app || '').trim();
  const said = String(words || '').trim();
  return Boolean(named && (isOwnApp(named) || isOwnWindow(named) || COWORK_APP.test(named))) || (said.length <= 300 && COWORK_PLACE.test(said));
};
// Cowork's own work: connectors (connected apps and data), widgets, its settings.
const COWORK_WORK = /\b(?:widgets?|connect(?:ed|ing|ion|ions|or|ors)?\b|integrations?|apps and data|settings|preferences)/i;
// Something new to type or say into a field: "type X", "write X", "reply X"; never "type it again" (a correction).
const NEW_TO_TYPE = /(?:^|[.,!?;]\s*|\b(?:all right|alright|ok(?:ay)?|now|then|so|and|also|please|(?:can|could|would|will) you(?:\s+(?:also|please|just))*|you can|go ahead and|i want you to|i need you to)\s*,?\s+)(?:type|write|reply|respond)\s*[,:]?\s+(?!(?:it|that|this|them|again|in|out|back|the same)\b)["'\p{L}\p{N}]/iu;
// Words about a run's send, misheard ones included ("sent", "Resender", "it is not sent", "press enter").
const RUN_WORDS = /^\W*(?:(?:no|yes|yeah|okay|ok)[\s,.!]+)?(?:it(?:'s| is| was)?\s+(?:not\s+)?sent|not sent|re-?send(?:er)?|sen[dt]|(?:press|hit)\s+(?:the\s+)?(?:enter|return)|enter|return)\b/i;
/* ENG-5836, the owner's 03:34 call: "Okay" to "Do you mean A or B?" was taken as the answer, replanned with, and
   failed. A bare acknowledgement picks neither: the question is asked again, once, briefly. */
const BARE_ACK = /^(?:ok(?:ay)?|okey|yes|yeah|yep|yup|sure|mm+[- ]?hm+|uh[- ]?huh|right|alright|all right|got it|cool|fine)[\s.,!]*$/i;
/** Whether the words only acknowledge ("Okay", "Sure", "Mm-hm"): no choice made. */
const isBareAck = (said) => BARE_ACK.test(String(said || '').trim());
/* "Type the following (as well)" with nothing after it (the owner's 05:54 call: it got "What would you like me to
   type?" before they said it): a dictation opens, and the next words until a pause are the text, nothing asked. */
const DICTATE_OPEN = /\b(?:type|write)\s+(?:the\s+following|this(?:\s+(?:down|out))?|what\s+i(?:'m|\s+am)\s+(?:about|going)\s+to\s+say)(?:\s+(?:as\s+well|too|also|for\s+me|here|there|in(?:to)?\s+(?:the\s+)?[\p{L}\p{N}]+))*\s*[:,.?!]*\s*$/iu;
export const opensDictation = (text) => DICTATE_OPEN.test(String(text || '').trim());
/* "Type what I just said" (the owner's 05:53 call: "I don't have what you said before this"): the person's previous
   words, from what was heard, go to the run as the text. */
const WHAT_I_SAID = /\b(?:what|the\s+(?:thing|text|words?))\s+i\s+(?:just\s+)?(?:said|told\s+you|dictated|asked\s+(?:you\s+)?(?:to\s+(?:type|write)|for))\b/i;
export const asksWhatWasSaid = (text) => WHAT_I_SAID.test(String(text || ''));
// The text after a dictation's opener said in the same breath ("type the following as well? …").
const AFTER_OPENER = /\b(?:type|write)\s+(?:the\s+following|this)(?:\s+(?:as\s+well|too|also|for\s+me|here|there))*\s*[:,.?!]+\s*/i;
export const DICTATION_PAUSE_MS = 2_500;
export const DICTATION_MOST_MS = 15_000;
const DICTATION_EMPTY = 'What should I type?';
const DICTATION_ECHO_MS = 10_000;
/* The owner's simple-mode call: "Yeah", "Great" and "Are you sure" handed over as goals started runs of their own.
   Words that only react to what was said are never a goal. */
const REACTION = /^(?:great|nice|perfect|awesome|thanks?|thank you|good|are you sure|really|you sure)[\s.,!?]*$/i;
/** Whether the words only acknowledge or react ("Yeah", "Great", "Are you sure?"): never a goal of their own. */
const isReaction = (said) => isBareAck(said) || REACTION.test(String(said || '').trim());
/* Smoke test 2 (simple mode): "Yes, if you scroll down" and "No, that's where I wanted, now compare…" replaced the
   question being answered ("today's report vs yesterday's"). Words that only steer the work toward it (where to
   look, that this is the place) are no goal of their own. */
const ELABORATION = /^(?:(?:yes|yeah|yep|no|nope|ok(?:ay)?|right|so|well|um+|uh+|and|but)\b[\s,.!]*)*(?:(?:if|when) you |you can |you could |can you |could you |just |please |then |now |try (?:to )?)*(?:scroll|page (?:up|down)|go (?:up|down|back|further|higher|lower)|keep (?:going|scrolling|looking)|look (?:up|down|further|higher|lower|above|below|there)|(?:that'?s|that is|it'?s|it is) (?:where|it|the one|there|above|below|further|higher|lower))\b/i;
/** Whether the words steer the work toward the question already asked ("Yes, if you scroll down"), not a new one. */
export const isElaboration = (said) => ELABORATION.test(String(said || '').trim());
// How long the person's last question stays the objective for words that only steer toward it.
const OBJECTIVE_MS = 3 * 60_000;
const plainWords = (text) => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function createComputerTasks({ nav, openApp, resolveApp = null, tell, showApp = null, log = null, desktopRuntime = null, plan = null, callSince = null, reopenWidget = null, onStop = null, stepLoop, spokeAt = null, classifyConfirm = null, graceClock = null, onAnswered = null, dictationClock = null }) {
  // How long a fast step heard just now answers the operator's hand-back of the same words (fastAnswer).
  const HELP_ANSWER_MS = 15_000;

  /* The app the person asked for ("go to the web browser", "switch to
     Chrome"): the browser in front or the default one; or an installed app
     they named by its name or a whole word of it. Null for none. */
  const findApp = async (asked) => {
    if (asked?.browser) {
      const found = await Promise.resolve(nav('resolve_browser', {})).catch(() => null);
      return found?.app?.name ? { name: found.app.name } : null;
    }
    if (!asked?.name || !resolveApp) return null;
    const found = await Promise.resolve(resolveApp(asked.name)).catch(() => null);
    const name = String(found?.app?.name || '');
    const want = plainName(asked.name);
    const got = plainName(name);
    const same = got === want || got.replace(/ /g, '') === want.replace(/ /g, '') || got.split(' ').includes(want);
    return name && same ? { name } : null;
  };

  /* "Go back to what I had before" heard: main brings back the last place in its focus history now (app, then a
     browser's tab), from the person's words (ENG-5770 overnight: the operator reworded it, "Return to the previous
     app", and it became a task stuck in the app it should have left). */
  const goBack = () => Promise.resolve(nav('focus_back', {})).catch(() => null);
  /* ENG-5836 P2, on the desktop: a short command said on its own ("minimize this", "scroll down", "tile Terminal
     left") runs in main now (fast_step), no task; the operator's hand-back that follows only says it. */
  let fast = { at: 0, said: '', went: Promise.resolve(null) };
  // ENG-5836 v2: a stop heard on the partial transcript, until the line it was in is heard whole. That
  // line is the stop, whatever the rest of it says or the server makes of it: nothing routes it.
  let stoppedEarly = null;
  // v2: the last stop heard, so GPT-Live's hand-off of the same words can't start them as a goal.
  let lastStop = { at: 0, said: '' };
  /** Whether a goal handed over is the line just heard as a stop (the server's route can't undo a stop). */
  const heardAsStop = (goal) => {
    if (!lastStop.said || Date.now() - lastStop.at > STOP_HOLD_MS) return false;
    const plain = (x) => String(x || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const g = plain(goal);
    const was = plain(lastStop.said);
    // The same words, or a part of them: never a longer line that only starts with them.
    return !!g && was.includes(g);
  };
  // ENG-5836: Anton's requests running on the desktop (its desktop tool's `do`), by request id.
  const antonRuns = new Map();
  const stopAnton = (why, ids = null) => {
    let n = 0;
    for (const [id, run] of antonRuns) if (!ids || ids.includes(id)) { if (!run.stopped) { run.stopped = why; n += 1; } }
    return n;
  };
  const stopEveryLane = () => {
    if (!desktopRuntime?.()) return false;
    // Why it stopped, for the result line: a spoken stop. Anton's requests stop with it (and the server hears).
    stopAnton('heard');
    onStop?.();
    void Promise.resolve(nav('stop_actions', {})).catch(() => null);
    return true;
  };
  const fastLine = (r) => (r?.ok ? `${r.line} Say only that, in a few words.` : `That didn't work: ${String(r?.error || 'no answer').replace(/[.!]+$/, '')}. Say so in a few words.`);
  const toDesktop = (ask) => {
    if (ask.scan) tell(sayLine(SCAN_LINE, { ifQuiet: true }), { source: 'desktop-scan', priority: 3, said: SCAN_LINE, event: `desktop-scan:${Date.now()}`, ack: true, stale: () => false });
    const went = Promise.resolve(nav('desktop', ask)).catch(() => null);
    log?.({ intent: 'desktop', local: true, scan: Boolean(ask.scan) });
    return went;
  };

  /* The one way the call brings an app up for what the person said: main brings it to the front now (bring_to_front:
     nothing when it is in front already, so the operator's own open_app after it changes nothing). */
  const switchTo = (name, words = '') => {
    const started = Date.now();
    // What came of it, for a line said later: never "up" on the strength of having asked (the owner's 17:18 call).
    const went = Promise.resolve(nav('bring_to_front', { name, words })).catch(() => null);
    void went.then((r) => log?.({ intent: 'bring_up', app: name, ok: Boolean(r?.app), error: r?.error || null, ms: Date.now() - started }));
    return went;
  };
  /* "Switch to Slack", "go to the browser", "open Terminal": one app, named plainly (an installed
     app by its name or a whole word of it, or the browser), in a short line, goes up at once,
     before GPT-Live's delegation and the operator (ENG-5770 overnight: a switch
     took a median 3.8 s). The routing, or null. Each line once: from the transcript as it comes
     (partial) or when it ends (heard). */
  let quick = { said: '', moved: Promise.resolve(null) };
  // The last app a line said plainly brought up, and when: a later word wins over an older request's open_app.
  let lastMove = { at: 0, app: '', went: null };
  /* An app brought up (open_app, a switch said plainly, a bring-up): the call's last move, and the step memory follows
     the person there (where the next step's "it" is, and where "go back" returns from). */
  const movedTo = (app, went = null) => {
    lastMove = { at: Date.now(), app, went };
  };
  const moveFor = async (said) => {
    if (said.length > MOVE_SAID_MAX) return null;
    const asked = appsAsked(said);
    if (asked.length !== 1) return null;
    const found = await findApp(asked[0]);
    const name = String(found?.name || '').trim();
    if (!name || isOwnApp(name)) return null;
    // The same app again as the words grow ("go to Slack", "go to Slack, go to…"): moved already, not twice
    // (ENG-5836, the owner's 17:56 call: two go_to_window 0.3 s apart).
    if (plainWords(lastMove.app) === plainWords(name) && Date.now() - lastMove.at < MOVE_AGAIN_MS) return { tool: 'update_objective', p: 1, rewritten: null, app: name };
    const going = switchTo(name, said);
    if (!going) return null;
    movedTo(name, going === true ? null : going);
    log?.({ intent: 'move_app', local: true, quick: true });
    return { tool: 'update_objective', p: 1, rewritten: null, app: name };
  };
  const quickSwitch = (utterance) => {
    const said = String(utterance || '').trim();
    const key = plainWords(said);
    if (!key) return Promise.resolve(null);
    if (key !== quick.said) quick = { said: key, moved: moveFor(said).catch(() => null) };
    return quick.moved;
  };
  let partialTimer = null;

  /* The person's recent requests, as handed to the operator: the last one that is a question of its own
     is the objective that words steering toward it keep. Memory only, never logged. */
  const requests = [];
  function objectiveFor(goal) {
    const at = Date.now();
    const said = String(goal || '').trim().toLowerCase();
    for (let i = requests.length - 1; i >= 0; i -= 1) {
      const q = requests[i];
      if (at - q.at > OBJECTIVE_MS) break;
      const t = q.text.trim();
      if (!t || t.toLowerCase() === said || isReaction(t) || isElaboration(t)) continue;
      return t;
    }
    return '';
  }

  /* The grace on a yes (the owner: "say ok, sending it, and if right before you do send it the meaning hasn't changed,
     then do send it"): the line is said, and what the person says while it plays and GRACE_TAIL_MS after is read.
     Nothing heard: proceed, no call. A plain hold ("wait", "actually", "delete that"): stop or change, no call. Else
     one quick check (POST /voice/v2/confirm, the decisions model's choice); no answer is no proceed. */
  let graceHeard = null;
  const graceNow = graceClock?.now ?? (() => Date.now());
  const graceSleep = graceClock?.sleep ?? ((ms) => new Promise((res) => { setTimeout(res, ms); }));
  const CHECK_FAILED = /^(?:no_model|timeout|model_failed|unsure)\b/i;
  async function confirmGrace({ action, question = '', yes = '', said }) {
    const heardNow = [];
    graceHeard = heardNow;
    const started = graceNow();
    try {
      tell?.(sayLine(said), { source: 'grace', priority: 2, said, line: said, event: `grace:${started}` });
      // Until the line has played and GRACE_TAIL_MS of quiet after it; at most about its length, spoken.
      const cap = started + Math.min(GRACE_MOST_MS, GRACE_START_MS + said.split(/\s+/).length * GRACE_WORD_MS);
      let spoke = false;
      for (;;) {
        await graceSleep(GRACE_POLL_MS);
        const at = spokeAt?.() || 0;
        if (at > started) spoke = true;
        if (spoke && graceNow() - at >= GRACE_TAIL_MS) break;
        if (graceNow() >= cap + GRACE_TAIL_MS) break;
      }
    } finally {
      graceHeard = null;
    }
    if (!heardNow.length) return { choice: 'proceed' };
    const words = heardNow.join(' ').slice(0, 1000);
    const held = heldReply(words);
    if (held) return { choice: held, words };
    const got = classifyConfirm ? await Promise.resolve(classifyConfirm({ action, question, yes, said, heard: heardNow.slice(-6).map((h) => h.slice(0, 500)) })).catch(() => null) : null;
    // The server fails closed with a "stop" and why (no model, a timeout, a model failure, unsure): that is the check
    // failing, not the person saying no, so it is asked again, never sent and never closed.
    const failed = got?.choice === 'stop' && CHECK_FAILED.test(String(got.why || ''));
    const choice = !failed && ['proceed', 'stop', 'change'].includes(got?.choice) ? got.choice : null;
    log?.({ intent: 'grace_check', choice: choice || 'failed' });
    return choice ? { choice, words } : { choice: 'failed', words };
  }
  /* A dictation ("type the following"): the words heard from its opening until DICTATION_PAUSE_MS of quiet are its
     text (at most DICTATION_MOST_MS waiting for the first). Memory only, never logged. */
  const dictNow = dictationClock?.now ?? (() => Date.now());
  const dictTimer = dictationClock?.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const dictClear = dictationClock?.clearTimer ?? ((t) => clearTimeout(t));
  let dictation = null;
  // The last dictation's text and when it ended: the voice's hand-over of the same words comes a moment later.
  let dictated = null;
  // The app of a watching run let go for a new request: that request's run starts there unless it names another.
  let watchedApp = null;
  const lastApp = () => (watchedApp && Date.now() - watchedApp.at < OBJECTIVE_MS ? watchedApp.app : '');
  // The step loop's own lines just handed back (spokenAsIs).
  const asIsLines = new Set();
  const asIs = (going) => Promise.resolve(going).then((line) => {
    if (typeof line === 'string' && line.trim()) asIsLines.add(line.trim());
    if (asIsLines.size > 8) asIsLines.delete(asIsLines.values().next().value);
    return line;
  });
  // What the person said lately, with when: a dictation's first words may come before it opens.
  const heardLately = [];
  function dictate(goal) {
    if (dictation) dictation.end();
    const started = dictNow();
    const opener = squashed(goal);
    return new Promise((resolve) => {
      const d = { parts: [], timer: null };
      d.end = () => {
        dictClear(d.timer);
        if (dictation === d) dictation = null;
        const said = d.parts.join(' ').replace(/\s+/g, ' ').trim();
        dictated = { text: said, at: dictNow() };
        resolve(said);
      };
      d.add = (text) => { d.parts.push(text); dictClear(d.timer); d.timer = dictTimer(d.end, DICTATION_PAUSE_MS); };
      dictation = d;
      // Said between the opener and now, and not the opener itself.
      for (const h of heardLately) if (started - h.at < DICTATION_PAUSE_MS && !opener.includes(squashed(h.text))) d.add(h.text);
      if (!d.parts.length) d.timer = dictTimer(d.end, DICTATION_MOST_MS);
      log?.({ intent: 'dictation_open', local: true });
    });
  }
  /** Words heard while a dictation is open: its text, and nothing else's. The voice's hand-over of the same words
   * (`handedOver`), during it or just after, adds nothing. */
  const tookForDictation = (said, { handedOver = false } = {}) => {
    const words = squashed(said);
    if (!dictation) return Boolean(handedOver && words && dictated && dictNow() - dictated.at < DICTATION_ECHO_MS && squashed(dictated.text).includes(words));
    if (words && !squashed(dictation.parts.join(' ')).includes(words) && !handedOver) dictation.add(said);
    return true;
  };
  /* The person's words before this request (the request named "what I just said"): the last request before it, and
     what it dictated after its opener when it said one in the same breath. */
  function saidBefore(goal) {
    const now = squashed(goal);
    for (let i = requests.length - 1; i >= 0; i -= 1) {
      const t = requests[i].text;
      if (Date.now() - requests[i].at > OBJECTIVE_MS) break;
      if (!t || squashed(t) === now || asksWhatWasSaid(t)) continue;
      const m = AFTER_OPENER.exec(t);
      return (m ? t.slice(m.index + m[0].length) : t).trim();
    }
    return '';
  }
  /** Words heard while a grace line plays: the grace's, and nothing else's. */
  const tookForGrace = (said) => {
    if (!graceHeard) return false;
    if (said && graceHeard.at(-1) !== said) graceHeard.push(said);
    return true;
  };
  // Whether words start a new request rather than talk about the open run: never a yes, a no, a word about its
  // send; a request for another app than the run's (the app the operator names), or for Cowork's own work.
  const startsNew = (text, app = '') => {
    if (!stepLoop?.open?.()) return false;
    const said = String(text || '').trim();
    if (!said) return false;
    // "All right. Type, I like that. Do it" (smoke test 6): something new to type is a new run, whatever yes it holds.
    if (NEW_TO_TYPE.test(said)) return true;
    if (confirmReply(said) === 'yes' || isBareAck(said) || RUN_WORDS.test(said) || saysNo(said)) return false;
    const runApp = String(stepLoop.openApp?.() || '').toLowerCase();
    if (runApp && app && String(app).toLowerCase() !== runApp) return true;
    return COWORK_WORK.test(said) && said.split(/\s+/).length >= 4;
  };
  const self = {
    /** The grace on a yes, for the step loop: {choice: 'proceed' | 'stop' | 'change' | 'failed', words?}. */
    confirmGrace,
    /** Whether these words are a new request rather than something about the open run. */
    startsNew: (text, app = '') => startsNew(text, app),
    /** Whether operate_computer's answer is the run's own line, said as it is: no operator round after it (the owner:
     * "Done. Want me to send it?" waited ~2.6 s on one). Once per line. */
    spokenAsIs(result) {
      const line = typeof result === 'string' ? result.trim() : '';
      if (!line || !asIsLines.has(line)) return false;
      asIsLines.delete(line);
      return true;
    },
    /** When typing into a field that sends last finished, once (the dev log's typed_to_speech_ms), else 0. */
    typedAt: () => stepLoop?.typedAt?.() || 0,
    /** Whether the computer run waits on the person's yes (what it asks about is not done). */
    waitingOnYes: () => Boolean(stepLoop?.parked?.()),
    /** Whether these words belong to the computer run open now (working, waiting on its question, or just sent): a
     * yes, a send, Return, or a word about whether it sent. They go to the run, never to Anton or another tool. */
    owns(text) {
      const words = String(text || '').trim();
      // A dictation's opener, or words said while one is open: the computer's, no model picks a tool for them.
      if (dictation || opensDictation(words) || tookForDictation(words, { handedOver: true })) return true;
      // "Did you send it?" or "no, you didn't" with a run to tell about: answered from what it did, never by a model's guess.
      if (asksAboutDone(words) && stepLoop.status()) return true;
      if (!stepLoop.open()) return false;
      if (startsNew(words)) return false;
      // "Thank you", "Great", "OK" after a run sent (smoke test 8): the voice answers them; a run takes none of them
      // unless it's working or waiting on its question.
      if (isReaction(words) && !stepLoop.parked() && !stepLoop.running()) return false;
      // Waiting on its question ("Want me to send it?", "Send … to the terminal?"): a reply that holds it off, changes
      // it or says more than a bare yes is the run's too (smoke test 7; the review of #2127), asked again from there.
      if ((stepLoop.asksToSend?.() || stepLoop.parked()) && words) return true;
      // Only watching its send (the owner's 05:53 call: "Can you type the following as well? …" got "Nothing new
      // since."): only a word about that send is its; anything else is a request of its own.
      if (stepLoop.watching?.()) return RUN_WORDS.test(words);
      return confirmReply(words) === 'yes' || isBareAck(words) || RUN_WORDS.test(words);
    },
    /** A request the person made in the call (the operator's input), kept a few minutes as the objective. */
    noteRequest(text) {
      const t = String(text || '').trim().slice(0, 2000);
      if (!t) return;
      // A new request ends a run that only watches its send, quietly (its report never said): a word about the send
      // ("did it send?") or a pleasantry leaves it.
      if (stepLoop?.watching?.() && !RUN_WORDS.test(t) && !isReaction(t) && !dictation) {
        watchedApp = { app: stepLoop.openApp?.() || '', at: Date.now() };
        stepLoop.letGo?.();
      }
      requests.push({ text: t, at: Date.now() });
      if (requests.length > 6) requests.shift();
    },
    /**
     * operate_computer: a request for the step loop (a new run, a correction of the one going, or the reply to its
     * question), or a widget command. `confirmed` confirms nothing: only the person's own yes can.
     */
    operate(asked) {
      // W1 (the owner's 03:43: "move the widget to the desktop" went to the planner and got stuck in Chrome): a widget
      // request handed over as operate_computer goes to main's widget commands, never the planner.
      if (desktopRuntime?.() && WIDGET_WORDS.test(String(asked?.goal || ''))) {
        return Promise.resolve(nav('widget_op', { text: String(asked.goal).slice(0, 200) })).catch(() => null).then(async (r) => {
          if (r?.handled) return `${r.error || r.line || 'Done.'} Say so in a few words.`;
          if (r?.reopen && reopenWidget) {
            const card = await Promise.resolve(reopenWidget(r.reopen.name || '')).catch(() => null);
            return card ? "The widget's back on screen. Say so in a few words." : "No widget from this call to show again. Say so in a few words; don't open Cowork for it.";
          }
          return this.operateNow(asked);
        });
      }
      return this.operateNow(asked);
    },
    /** operate, past a widget request: the step loop's. */
    operateNow({ goal, app, inputs }) {
      // "Stop" handed over as a goal is never a task to start: the run stops (heard stopped it already, mostly).
      if (saysStop(goal) || (desktopRuntime?.() && heardAsStop(goal))) {
        stepLoop.stop();
        return narrated(STOPPED_LINE);
      }
      /* The step loop (ENG-5836, computer-api.1): every request is a goal run one decided step at a time. Words said
         while a run goes on join it as a correction (no restart, no new run); the reply to its question resumes it;
         anything else is a run of its own. */
      const text = withInputs(goal, inputs);
      // Said while a yes's grace line plays: the grace reads it (the voice may hand it over too).
      if (tookForGrace(String(goal || '').trim())) return narrated('');
      // Said while a dictation is open: its text (the voice hands the words over too).
      if (tookForDictation(String(goal || '').trim(), { handedOver: true })) return narrated('');
      /* "Did you send it?" or "no, you didn't" (the owner's 04:52 call: answered "Yep." with nothing sent, then run as
         a goal of its own): what the runs actually did, said; never a run, never a guess. A question still waiting is
         asked again with it, and stays open. */
      if (asksAboutDone(goal)) {
        const status = stepLoop.status?.();
        log?.({ intent: 'step_loop_status', local: true, contradicts: contradictsDone(goal), known: Boolean(status) });
        return status ? asIs(status.line) : NO_RUN_TO_CHECK;
      }
      // "Type the following": the next words until a pause are the text; nothing is asked first.
      if (opensDictation(goal) && !String(inputs && Object.values(inputs).join('') || '').trim()) {
        const runApp = app || stepLoop.openApp?.() || lastApp();
        return dictate(goal).then((said) => {
          if (!said) return DICTATION_EMPTY;
          log?.({ intent: 'dictation_done', local: true });
          return asIs(stepLoop.run(withInputs(goal, { text: said }), { app: runApp }));
        });
      }
      // "Type what I just said": the person's words before this request go with it as the text.
      if (asksWhatWasSaid(goal)) {
        const before = saidBefore(goal);
        if (before) {
          log?.({ intent: 'step_loop_said_before', local: true });
          return asIs(stepLoop.run(withInputs(text, { text: before }), { app: app || stepLoop.openApp?.() || lastApp() }));
        }
      }
      // Cowork itself (this app, by its name): never a computer run, never "which window" (smoke test 5). Its own
      // work (connectors, widgets, settings) goes back to the operator, which routes it; a bring-up shows Cowork.
      if (namesCowork(app, goal)) {
        log?.({ intent: 'cowork_named', local: true, work: COWORK_WORK.test(text) });
        if (COWORK_WORK.test(text)) return { notScreen: true, text: "That's Cowork's own work, not something on the screen." };
        return showApp ? showApp() : "Cowork's up.";
      }
      // A new request (another app, a new thing to type, Cowork's work) starts its own run, even while one watches
      // its send: an open run takes only what is about it (smoke tests 5 and 6).
      if (startsNew(text, app)) {
        log?.({ intent: 'step_loop_new', local: true });
        return asIs(stepLoop.run(text, { app: app || stepLoop.openApp?.() || lastApp() }));
      }
      if (stepLoop.running()) {
        const runApp = app || stepLoop.openApp?.() || lastApp();
        /* A run that took no step for a while is stuck (the owner's 04:54 call: three requests joined a run that never
           stepped again, each answered with nothing): the words start a run of their own. */
        if (stepLoop.stalled?.()) {
          log?.({ intent: 'step_loop_new', local: true, stalled: true });
          return asIs(stepLoop.run(text, { app: runApp }));
        }
        // A yes before the question (smoke test 4: "Send it" while the text was typed) answers the send it asks
        // next. The goal stays the run's.
        if (confirmReply(text) === 'yes') {
          stepLoop.preApprove(text);
          return narrated('Going on with that.');
        }
        // Other words join the run as a correction, once it takes its next step; none within HELD_STEP_MS, and they
        // start a run of their own. Either way something is said: never nothing for a request.
        stepLoop.correct(text);
        return stepLoop.tookStep().then((took) => {
          log?.({ intent: 'step_loop_correction', local: true, took });
          if (took) return 'Going on with that, with what you said.';
          return asIs(stepLoop.run(text, { app: runApp }));
        });
      }
      if (stepLoop.parked()) return asIs(stepLoop.answer(text).then((line) => line ?? 'Going on with that.'));
      // A run that sent and said what happened: the next words go on with it, its goal kept.
      if (stepLoop.continues?.()) {
        // A pleasantry after a send ("Thank you") is no word about it: the run stays as it is, its report its own.
        if (isReaction(goal)) {
          log?.({ intent: 'step_loop_reaction', local: true, sent: true });
          return 'Nothing is waiting on that. Answer in a few words.';
        }
        // Only a word about its send goes on with a run that watches it; anything else is a run of its own (the
        // owner's 05:55 call: a new request got the old watch's report back as its answer).
        if (RUN_WORDS.test(String(goal || '').trim())) return asIs(stepLoop.resume(text));
        const runApp = app || stepLoop.openApp?.() || lastApp();
        stepLoop.letGo?.();
        log?.({ intent: 'step_loop_new', local: true, watched: true });
        return asIs(stepLoop.run(text, { app: runApp }));
      }
      // Words that steer toward the question still open ("Yes, if you scroll down") go on with its run, or start one
      // for that question with them as its correction; the question stays the goal until answered.
      if (isElaboration(goal)) {
        if (stepLoop.resumable?.()) return stepLoop.resume(text);
        const asked = objectiveFor(goal);
        if (asked) {
          log?.({ intent: 'step_loop_objective', local: true });
          return stepLoop.run(asked, { app: app || '', corrections: [text] });
        }
      }
      // A reaction ("Yeah", "Great", "Are you sure?") goes on with the run that just stopped short, else is no goal.
      if (isReaction(goal)) {
        if (stepLoop.resumable?.()) return asIs(stepLoop.resume(text));
        log?.({ intent: 'step_loop_reaction', local: true });
        return 'Nothing is waiting on that. Answer in a few words.';
      }
      return asIs(stepLoop.run(text, { app: app || lastApp() }));
    },
    /**
     * ENG-5836: Anton's desktop tool asks for something done on the screen. It runs as background work
     * (lane bg: main waits while the person types; it asks before taking the screen only with "Ask before
     * Anton uses the screen" on), never the step loop,
     * and a spoken stop or a cancel ends it. Answers the contract's reply: {ok, result: {result, changed,
     * lane}} or {ok: false, error: {code, message}}.
     */
    async antonDo({ id, request, text = '', groupId = '' }) {
      // Main asks this only where its runtime runs; anywhere else there is no screen to work on.
      if (!desktopRuntime?.() || !plan) return { ok: false, error: { code: 'no_desktop', message: "This desktop can't work on the screen." } };
      const run = { stopped: null };
      antonRuns.set(id, run);
      try {
        // Anton wrote the words to type; the planner only places them.
        const goal = text ? `${request}. Type exactly this text, as given: ${text}` : request;
        /* Anton is the person's agent: its desktop work never waits on a call (the owner, after the 22:01 call, where
           three requests waited on a question with no call to ask it). Main's background lane guards the screen: never
           while the person types (it waits for a quiet moment, else says they're busy), one driver at a time, and a stop
           or a new epoch ends it. It asks first only when "Ask before Anton uses the screen" is on: main asks on screen
           (its confirm pill) and a no ends it as a stop (the owner's decision: no "take it now?" by default). Its result
           goes back to Anton, with or without a call. */
        const out = await runPlan({ goal, app: '', nav, plan, group: groupId ? { id: groupId, epoch: ANTON_GROUP_EPOCH } : null, stopped: () => Boolean(run.stopped), log, background: { background: true, consented: false, anton: true }, since: callSince?.() || 0 });
        log?.({ intent: 'anton_do', done: Boolean(out?.done), stopped: Boolean(run.stopped || out?.stopped), ...(out?.done ? {} : { why: out?.ask ? 'asked' : out?.waiting ? 'busy' : out?.cannot ? 'cannot' : out?.fallback ? 'fallback' : 'other' }) });
        if (run.stopped || out?.stopped) return { ok: false, error: { code: 'stopped', message: 'Stopped by the person.' } };
        if (out?.waiting) return { ok: false, error: { code: 'busy_typing', message: 'The person is using the screen.' } };
        if (out?.ask) return { ok: false, error: { code: 'timeout', message: 'It needs the person to say something first.' } };
        const ran = typeof out?.ran === 'number' ? out.ran : 0;
        if (out?.done) {
          const read = out.read ? ` It read: ${String(out.read).slice(0, 600)}` : '';
          return { ok: true, result: { result: out.said ? `Done: ${request}. ${out.said}` : `Done: ${request}.${read}`, changed: ran ? [`${ran} step${ran === 1 ? '' : 's'} ran on the screen`] : [], lane: 'background' } };
        }
        const why = out?.cannot ? String(out.cannot?.reason || out.cannot) : out?.fallback ? (out.escalated?.reason || 'it needs the screen in a way the background lane can\'t do') : (out?.error || 'it did not finish');
        return { ok: true, result: { result: `Not done: ${String(why).slice(0, 300)}.`, changed: [], lane: 'background' } };
      } finally {
        antonRuns.delete(id);
      }
    },
    /** Anton's cancel (its stop or a new epoch): the requests named stop. How many did. */
    antonCancel(ids) {
      return stopAnton('cancelled', Array.isArray(ids) ? ids.map(String) : []);
    },
    /** call_contact, kept for the operator's tool: the executor starts the call. */
    callContact({ app = 'zoom', name, announced = '' }) {
      const who = String(name || '').trim();
      if (!who) return 'Say who to call.';
      const appName = String(app || 'zoom').toLowerCase() === 'zoom' ? 'zoom.us' : String(app);
      return this.operate({ goal: `start a Zoom video call with ${who}`, app: appName, inputs: { contact: who }, announced });
    },
    /** What the person is saying, as the transcript comes: a switch said plainly goes up once it stops moving. */
    partial(soFar) {
      clearTimeout(partialTimer);
      const said = String(soFar || '').trim();
      if (!said || said.length > MOVE_SAID_MAX) return;
      // v2: a stop on the partial transcript acts now, before the line ends and before any server routing.
      if (desktopRuntime?.() && saysStop(said)) {
        stoppedEarly = { at: Date.now(), said };
        lastStop = { at: Date.now(), said };
        stopEveryLane();
        log?.({ intent: 'stop_task', local: true, quick: true, v2: true });
        return;
      }
      partialTimer = setTimeout(() => { void quickSwitch(said); }, QUICK_SETTLE_MS);
    },
    /** One final segment of what the person said: a stop, "go back", a desktop move, a short command or a switch said
        plainly runs now; words for a run going on are held for it. */
    heard(utterance) {
      const said = String(utterance || '').trim();
      if (!said) return Promise.resolve({ tool: null });
      if (tookForGrace(said)) { log?.({ intent: 'grace_heard', local: true }); return Promise.resolve({ tool: null }); }
      heardLately.push({ text: said, at: dictNow() });
      if (heardLately.length > 8) heardLately.shift();
      if (tookForDictation(said)) return Promise.resolve({ tool: null });
      // The step loop's late report keeps short once the person has moved on.
      stepLoop?.noteHeard?.();
      // P4: the conversation on the store (on the desktop): what the person said, for the planner and the feed.
      if (desktopRuntime?.()) void Promise.resolve(nav('store_write', { kind: 'utterance', by: 'conversation', text: said })).catch(() => null);
      clearTimeout(partialTimer);
      // v2: the line a partial stop was in is that stop, whole ("para, para ya, no sigas"): nothing routes it.
      const early = stoppedEarly;
      stoppedEarly = null;
      if (desktopRuntime?.() && (saysStop(said) || (early && Date.now() - early.at < STOP_HOLD_MS))) {
        stopEveryLane();
        log?.({ intent: 'stop_task', local: true, v2: true });
        lastStop = { at: Date.now(), said };
        return Promise.resolve({ tool: 'stop_task', p: 1, rewritten: null });
      }
      if (isGoBack(said)) {
        const went = goBack();
        log?.({ intent: 'go_back', local: true });
        return went.then(() => ({ tool: null }));
      }
      // The step loop holds the turn (running, or waiting on its question): the words go to it by the hand-over,
      // never to a quick step of their own (the owner's terminal call: "Press enter" ran here as a fast step, failed,
      // and its failure answered the yes meant for the run's question).
      if (stepLoop.parked() || stepLoop.running()) {
        log?.({ intent: 'held_for_loop', local: true, parked: Boolean(stepLoop.parked()) });
        // Their words answer the run's question: it isn't asked again, queued or owed (the owner's 05:50 call).
        if (stepLoop.parked() && !asksAboutDone(said)) onAnswered?.();
        return Promise.resolve({ tool: null });
      }
      const ask = desktopAsk(said);
      if (ask) return toDesktop(ask).then(() => ({ tool: null }));
      if (desktopRuntime?.()) {
        fast = { at: Date.now(), said, went: Promise.resolve(nav('fast_step', { text: said })).catch(() => null) };
        return fast.went.then((r) => {
          if (r?.handled) { log?.({ intent: 'fast_step', local: true, kind: r.kind || null, ok: Boolean(r.ok) }); return { tool: null }; }
          // "Open the widget again" with no widget shown this run: the call's own work's widget, floated again.
          if (r?.reopen && reopenWidget) {
            const went = Promise.resolve(reopenWidget(r.reopen.name || '')).catch(() => null).then((card) => (card ? { handled: true, ok: true, kind: 'widget.show', line: "The widget's back on screen." } : null));
            fast = { at: Date.now(), said, went };
            return went.then((shown) => {
              log?.({ intent: 'fast_step', local: true, kind: 'widget.show', ok: Boolean(shown) });
              if (!shown) fast = { at: 0, said: '', went: Promise.resolve(null) };
              return { tool: null };
            });
          }
          fast = { at: 0, said: '', went: Promise.resolve(null) };
          return quickSwitch(said).finally(() => { quick = { said: '', moved: Promise.resolve(null) }; }).then(() => ({ tool: null }));
        });
      }
      // Once this line is heard, the same words said again later are a new request.
      return quickSwitch(said).finally(() => { quick = { said: '', moved: Promise.resolve(null) }; }).then(() => ({ tool: null }));
    },
    /** The operator's open_app: main brings the app's window up (the one used last, on whatever desktop) and it
        stays; open_app only where main can't (control off, an older main). The tool's answer. */
    async openApp(name) {
      let asked = String(name || '').trim();
      if (!asked) return openApp?.(asked);
      // "My browser": the one they use (main's resolve_browser), not an app called "browser".
      if (BROWSER_WORDS.test(asked.replace(/^(?:my|the)\s+/i, ''))) asked = String((await findApp({ browser: true }))?.name || asked);
      const started = Date.now();
      const went = await Promise.resolve(nav('bring_to_front', { name: asked })).catch((err) => ({ error: err?.message || 'no answer' }));
      log?.({ intent: 'bring_up', app: asked, ok: Boolean(went?.app), error: went?.error || null, ms: Date.now() - started, via: 'open_app' });
      if (went?.app?.name) {
        movedTo(String(went.app.name));
        return upLine(String(went.app.name), went.desktop || '');
      }
      if (went?.not_front) return String(went.error);
      return openApp?.(asked);
    },
    /** The app a line said plainly brought up at or after `since` (ms), when it is not `name`; '' otherwise.
        "Slack… no, Chrome… back to Terminal": the operator's open_app for the older words must not undo the last. */
    movedSince(since, name) {
      if (!lastMove.app || lastMove.at < since) return '';
      return plainWords(lastMove.app) === plainWords(name) ? '' : lastMove.app;
    },
    /** A short command main ran from these words just now (fast_step): a promise of its line, which the
        operator's answer is; null when there is none (and its promise's null: main didn't take it). */
    fastAnswer(request) {
      if (!fast.at || Date.now() - fast.at >= HELP_ANSWER_MS) return null;
      if (likeness(fast.said, String(request || '')) < 0.5) return null;
      const pending = fast.went;
      fast = { at: 0, said: '', went: Promise.resolve(null) };
      return pending.then((r) => (r?.handled ? fastLine(r) : null));
    },
    /** Whether anything runs here now that a stop would end: Anton's desktop requests. */
    pending: () => antonRuns.size > 0,
    /** The person's stop (the menu bar, a takeover, the widget's Stop): the run ends, the call goes on. */
    stop() {
      // The Stop control or a takeover (main's stop_task), never words: logged, and said as such.
      stopAnton('control');
      stepLoop.stop();
      onStop?.();
      log?.({ intent: 'stop_task', by: 'control' });
    },
    /** The call ended (or began): any computer run stops with it (a run waiting on its question never takes the next
     * call's words). */
    end() {
      clearTimeout(partialTimer);
      // Nothing of this call's runs or dictation is kept for the next one (the owner's 04:54 call: a run from the call
      // before took the new call's requests); a dictation open now ends with no text, so nothing is typed after.
      if (dictation) { dictation.parts.length = 0; dictation.end(); }
      dictated = null;
      heardLately.length = 0;
      stepLoop.reset();
    },
  };
  return self;
}
