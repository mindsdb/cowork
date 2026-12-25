// The voice call's computer task (ENG-5770): one at a time, held here with
// its narrator, so the operator's tools (operate_computer, call_contact), the
// intent router and the call all reach the same TaskState.
//
// operate_computer starts the executor and answers at once ("Started: ..."):
// the narrator says how it goes, and what the person says next goes through
// the intent router. A new operate_computer while one runs takes its place.
//
// This app itself is never a target: "open Cowork", "go back to the app",
// "show me what you did" bring its own window to the front (`showApp`, main's
// show_cowork), never through the helper. When a task ends the window comes
// to the front with the result, unless the task's point was to show the
// person another app (open, show, start or join something there).

import { personWords, planLine, runPlan } from './planLoop';
import { nextItem, speechItem } from './presenters';
import { createRequestGroups, shortAnswer } from './requestGroups';
import { createHeadsUp } from './headsUp';
import { compactState, createTaskState, taskInputs } from './taskState';
import { runComputerTask, stuckContext } from './computerNav';
import { BROWSER_WORDS, MOVE_SAID_MAX, appsAsked, asksWhatWasDone, contradictsDone, forOperator, helpAnswer, isActive, routeIntent, saysNo, saysStop, spokenValue, switchTask } from './intent';
import { likeness, sayLine } from './speechArbiter';
import { createNarrator } from './narrator';
import { confirmReply, heldReply } from './stepLoop';
import { isOwnApp as isOwnWindow } from './stepMacros';
import { STOCK_SHORT_NAME, STOCK_WORDMARK } from '../../../../shared/product-name';
import { goalPlace, stuckQuestion } from './stuck';
import { arrivedAt, closestPlaces, placeLabels, resolvePlace, sayLabel, spokenPlace } from './placeNames';

// What a person calls this app (main's computer-actions.ts isOwnApp knows the running app's own names too).
const OWN_APP = /^(?:the\s+|this\s+)?(?:mindshub\s+)?(?:cowork|mindshub|minds\s+hub|anton|app)(?:\s+app)?$/i;
/** Whether an app name is this app. */
export const isOwnApp = (app) => OWN_APP.test(String(app || '').trim().replace(/\.app$/i, ''));
// A goal that is only to see this app: "open Cowork", "go back to the app", "show me what you did".
const ABOUT_THIS_APP = /^(?:(?:open|show|switch\s+to|go\s+(?:back\s+)?to|bring\s+(?:up|back)|focus)\s+(?:me\s+)?(?:the\s+|this\s+)?(?:mindshub\s+)?(?:cowork|mindshub|anton|app)(?:\s+app)?|show\s+me(?:\s+what\s+you\s+(?:did|found|made))?|go\s+back(?:\s+to\s+the\s+app)?)[.!]?$/i;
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
// A goal whose point is another app on screen: when it is done, that app stays in front.
const SHOWS_ANOTHER_APP = /^(?:(?:ok(?:ay)?|now|and|please|can\s+you|could\s+you)[,\s]+)*(?:open|show|start|join|call|go\s+to|switch\s+(?:over\s+)?to|bring\s+up|pull\s+up|take\s+me\s+to)\b/i;
/* "Bring up my terminal", "go to my browser", "show me Slack": the whole request is to see one app
   (owner retest: "it should bring it up, and then stay there so I can continue giving instructions").
   No more to it ("and", "then", a comma, a question): those are tasks. "Open my X" handed over as a
   task stays one (a folder, a calendar, a channel), though it ends where it is (SHOWS_ANOTHER_APP);
   the operator's open_app for an app raises it the same way (openApp below). */
const BRING_UP_ONLY = /^(?:(?:ok(?:ay)?|now|and|please|can\s+you|could\s+you)[,\s]+)*(?:bring\s+up|pull\s+up|go\s+(?:over\s+)?to|show\s+me|switch\s+(?:over\s+)?to|take\s+me\s+to)\s+(?!.*\b(?:and|then|to\s+(?:read|type|write|send|search|find|check))\b)[^,;?]+$/i;

/* A place inside the app (ENG-5836, the owner's 15:12 call: "go to the channel <X>" was handed over as {goal: "Go to
   the Slack channel", inputs: [the name]}, matched the bring-up, and only raised Slack, three times): a channel, a DM,
   a conversation, a file, a tab, a page, and the like; or the goal carries inputs (a name to go to). Never only a
   bring-up. */
const PLACE_INSIDE = /\b(?:channels?|dms?|direct\s+messages?|conversations?|threads?|chat\s+with|files?|tabs?|pages?|folders?|docs?|documents?|sheets?|spreadsheets?|slides?|repos?|repositories|projects?|inbox|emails?|mails?\s+from|messages?|meetings?|events?|cells?|rows?|views?)\b/i;
/* The goal with its inputs, each once (the owner's 15:25 call: the server writes the name into the goal, "Go to the
   Acme Hub Payments channel", and the name joined again made the switcher look for "Acme Hub Payments Acme Hub
   Payments"). An input the goal already says (letters and digits compared, so spacing and case don't matter) is not
   added again. */
const squashed = (v) => String(v ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
export function withInputs(goal, inputs) {
  const g = String(goal || '').trim();
  const out = [g];
  for (const v of Object.values(inputs && typeof inputs === 'object' ? inputs : {})) {
    const t = String(v ?? '').trim();
    if (!t || (squashed(t) && squashed(out.join(' ')).includes(squashed(t)))) continue;
    out.push(t);
  }
  return out.filter(Boolean).join(' ');
}
/** Whether a goal (and its inputs) names somewhere inside the app, not just the app. */
export const namesPlaceInside = (goal, inputs) => PLACE_INSIDE.test(String(goal || ''))
  || Object.values(inputs && typeof inputs === 'object' ? inputs : {}).some((v) => String(v ?? '').trim());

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
/** What GPT-Live says after main's `desktop` answer (a switch, or a scan of every desktop). */
export function desktopLine(went) {
  if (!went || went.error) return `${went?.error || "I couldn't switch desktops."} Say so in a few words.`;
  if (Array.isArray(went.desktops)) {
    const parts = went.desktops.map((d) => (d.reached === false
      ? `${d.desktop}: couldn't get there`
      : `${d.desktop}${d.current ? ' (where they are)' : ''}: ${(d.windows || []).join('; ') || 'nothing open'}${d.front ? `. In front: ${d.front}` : ''}${d.lines?.length ? `, showing "${d.lines.join(' / ')}"` : ''}`));
    return `Their desktops, checked one by one${went.back ? ', and back where they were' : ''}: ${parts.join('. ')}. Tell them in a sentence or two what is on each.`;
  }
  return `On ${went.desktop} now${went.front ? `, ${went.front} in front` : ''}. Say only that, in a few words.`;
}
export const SCAN_LINE = 'Checking your other desktops.';

/**
 * What a finished task did and saw, in a few sentences: its note, its last
 * step and where, and the window's title, from what it was to what it is
 * (ENG-5770 owner retest: the next call knows what happened, not just "Done.").
 */
export function outcomeOf(state) {
  const note = String(state.note || '').trim() || (state.status === 'done' ? 'Done.' : '');
  const did = state.steps.filter((s) => s.action !== 'none').at(-1);
  const seen = state.observation || {};
  const parts = [note];
  if (did) parts.push(`Last step: ${did.action}${did.target_label ? ` "${did.target_label}"` : ''} (${did.result})${seen.app ? ` in ${seen.app}` : ''}.`);
  if (seen.from && seen.window && seen.from !== seen.window) parts.push(`The window went from "${seen.from}" to "${seen.window}".`);
  else if (seen.window) parts.push(`The window showed "${seen.window}".`);
  return parts.filter(Boolean).join(' ').slice(0, 500);
}

/** What a finished task did: its objective, app, how it ended and what it says about it, and what a read first found. */
export function taskResult(state) {
  return {
    objective: state.objective.text,
    app: state.observation?.app || state.objective.app || '',
    status: state.status,
    outcome: outcomeOf(state),
    steps: state.steps.filter((s) => s.action !== 'none').length,
    ...(state.found && Object.keys(state.found).length ? { found: state.found } : {}),
    ...(state.items?.length ? { items: state.items } : {}),
  };
}

/**
 * operate_computer's `read_first` as the task takes it, {app, what} or null,
 * the same whichever path chose the call: the LLM's object, or the decision
 * model's arguments, where it may come as that object in JSON, or as the
 * app's name alone.
 */
export function readFirstOf(value) {
  let given = value;
  if (typeof given === 'string') {
    const text = given.trim();
    if (!text) return null;
    try { given = JSON.parse(text); } catch { given = { app: text }; }
  }
  if (!given || typeof given !== 'object' || Array.isArray(given)) return null;
  const app = String(given.app ?? '').trim();
  return app ? { app: app.slice(0, 120), what: String(given.what ?? '').trim().slice(0, 300) } : null;
}

const plainName = (name) => String(name || '').toLowerCase().replace(/\.(?:app|exe)$/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** A read's items for the answer card: one line each, who it is from and the gist. */
export function itemLines(items) {
  return (items || []).map((i) => [i.from, i.gist].filter(Boolean).join(': ')).filter(Boolean).join('\n');
}

/**
 * `nav`, `decide`, `openApp`: as runComputerTask takes them. `tell(content,
 * item)` hands GPT-Live instructions to the call's speech arbiter (the
 * narrator's item: its priority, and when it is stale), `endCall()` hangs up. `askBefore()`: the "Ask before" switches
 * now (computerAskPrefs.js). `onFinished(result)`: a task ended, with
 * {objective, app, status, outcome}, for the call's operator history (so the
 * server can remember what was done). `consult(body)`: POST /voice/consult
 * for the stuck ladder ({unavailable: true} where the server has none);
 * `record`: dev only.
 */
/* What the operator's hand-back says when the intent router already took the
   person's words for the running task: the task changed (moved, stopped) and
   goes on, and nothing more is said. A question, chit-chat or nothing clear
   is the operator's own to answer, or to start a task for. */
// Phase 6 (v2): what GPT-Live hears for background work Anton does with a connector.
export const BACKGROUND_TO_ANTON = "This is background work Anton does with the person's connected apps, not on the screen: hand it to ask_anton now, and don't operate the computer for it.";
const TAKEN_LINES = {
  append_to_objective: 'The running computer task already took that and goes on with it.',
  update_objective: 'The running computer task already took that change and goes on with it.',
  new_objective: 'The running computer task already switched to that.',
  switch_to: 'The running computer task already moved there and goes on.',
  stop_task: 'The computer task is stopped.',
  confirm: 'That answered the waiting question.',
  end_call: 'The call is ending.',
};
/* A result the computer task speaks for: the operator asks no more rounds,
   and the call says nothing more (runOperator, operator.js). */
const narrated = (text) => ({ text, narrated: true });
// A status question or a correction of one (intent.js), answered from what the runs did.
const asksAboutDone = (said) => asksWhatWasDone(said) || contradictsDone(said);
// Asked what was done with no computer run to tell about: the voice answers from the call, never starts one for it.
const NO_RUN_TO_CHECK = 'No computer run in this call to check. Answer from what was said, in a few words; never say something was done.';
// How long a new task waits for the one it replaces to finish its step: never two on the screen at once.
export const HANDOVER_MS = 8_000;

// A switch said plainly is taken this long after the transcript stops moving, not at the end of the utterance.
export const QUICK_SETTLE_MS = 250;
// v2: how long a stop holds the line it was heard in, and GPT-Live's hand-off of the same words.
export const STOP_HOLD_MS = 5000;
// What the call says when the person's words answered the task's question (it goes on with them).
export const HELP_TAKEN_LINE = 'Got it, going on with that.';
// A goal that asks for information (summarize, what happened, find): its answer may need a follow-up.
const INFO_GOAL = /\b(summari[sz]e|summary|what(?:'s| is| was| were| are)? (?:happened|new|going on|the)|tell me (?:what|how|about|the)|(?:the )?highlights|key points|find (?:out|me)?|how (?:many|much|did|are|is)|look up|catch me up)\b/i;
// A follow-up that moves the view to where the answer is (the server's list too): only these carry the question.
export const MOVES_VIEW = /\b(scroll|page (?:up|down)|it(?:'ll| will) (?:say|show)|show (?:me )?more|expand|open the thread|look (?:up|again)|further (?:up|down|back)|go (?:up|back) (?:a bit|more|further))\b/i;
// An answer that didn't answer.
const CANT_TELL = /\b(can(?:no|')t|could(?:n't| not)|unable to|don't see|doesn't show|not (?:able|visible|shown))\b/i;
// v2 (ENG-5836, the owner's 18:33 call): how long the person's answer to the request's question, or their
// correction of a request that just failed, goes to that request (never a new one).
// W1: words about a floating widget (its window, not new work), for main's widget commands first.
const WIDGET_WORDS = /\b(?:widgets?|charts?|infographics?|graphs?|panels?)\b/i;
export const BLOCKED_MS = 60_000;
// A correction: "it's not X, it's Y", "no, the other one", "I meant …", "wrong channel".
export const CORRECTION = /\b(?:it'?s not\b|it is not\b|not that\b|no,? (?:the|it'?s|it is|i meant|you didn'?t|you did not|that'?s not)\b|i meant\b|wrong (?:one|channel|place|app|window)\b|the other one\b|instead\b|actually,? (?:it'?s|the|go)\b|you didn'?t (?:go|get|open|do)\b|that'?s not (?:it|the|right)\b|not there\b)/i;
// The most questions one request asks the person when stuck: one, and one more only for a new answer to try.
export const MOST_QUESTIONS = 2;
/* Why it is stuck, said to the person: plain words of our own, never the planner's (the owner's 19:42 call
   heard "That didn't work: no step fits."). */
export function plainWhy(reason, { place = '', app = '' } = {}) {
  const r = String(reason || '').toLowerCase();
  const where = place ? `${place}${app ? ` in ${app}` : ''}` : '';
  if (/didn'?t come to the front|bring .* front/.test(r)) return `I couldn't bring ${app || 'the app'} to the front`;
  if (/answer on (?:the )?screen/.test(r)) return "I couldn't find the answer on the screen";
  if (where && /confirm|got to|get to/.test(r)) return `I couldn't get to ${where}`;
  if (where || /can'?t find|not on screen|no such/.test(r)) return where ? `I couldn't find ${where}` : "I couldn't find it on the screen";
  if (/shortcut|can'?t do that step|unsupported|can'?t do/.test(r)) return "this computer can't do that step";
  return "I couldn't find a way to do that from what's on the screen";
}
// How long a follow-up may still be about the unanswered question.
export const PENDING_MS = 120_000;
// A quick move to the app it just moved to, this soon after, is the same move (the transcript growing).
export const MOVE_AGAIN_MS = 3_000;
// What a bring-up says: one short line, and the call goes on.
// Up from another desktop: which one it is on now ("Google Chrome's up on Desktop 4").
const upLine = (name, desktop = '') => `${name}'s up${desktop ? ` on ${desktop}` : ''}. Say only that, in a few words, then wait for what they say next.`;
// A task started this soon after the call brought its app up acts where the person is looking.
const STAY_AFTER_MOVE_MS = 5 * 60_000;
/* ENG-5836, the owner's 20:48 call: "Yes" to "Did you mean acme daily stats?" waited 14 s on a delegation
   GPT-Live never made. An answer heard to the request's question goes to it at once; GPT-Live's hand-back of the
   same answer, within this long, is that answer (never a second run). */
export const ANSWER_HEARD_MS = 20_000;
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
/** Whether a question offers a choice ("Do you mean A or B?"): a yes picks none of them. */
const offersChoice = (question) => /\bor\b[^.?!]*\?\s*$/i.test(String(question || '').trim());
/** The question's own asking, without the why before it: "Do you mean A or B?". */
const brieflyAsked = (question) => (String(question || '').trim().match(/[^.?!]*\?\s*$/)?.[0] || String(question || '')).trim();
/* The same call: "You're looking right at it", "so what do you think" after a failure or a question. They mean: look
   again (read the window, check the arrival), never a new goal and never the failure said again. */
const CHECK_AGAIN = /\b(?:you'?re (?:looking (?:right )?at|on|in) it|you are (?:looking (?:right )?at|on|in) it|it'?s right (?:there|in front of you|on (?:the|your) screen)|(?:so )?what do you think|look again|check again|take another look|look (?:at it )?(?:now|closer)|it'?s (?:open|there) (?:now|already)|you'?re (?:already )?there)\b/i;
/** Whether the person says to look again at what is on screen (not a new goal). */
const asksCheckAgain = (said) => CHECK_AGAIN.test(String(said || ''));
/** Words that answer a question put to the person: a yes or no, a place, or a few words that aren't a question.
 * A bare acknowledgement doesn't answer an either/or `question`. */
function answersQuestion(said, question = '') {
  const text = String(said || '').trim();
  if (!text || /\?\s*$/.test(text)) return false;
  if (offersChoice(question) && isBareAck(text)) return false;
  if (shortAnswer(text)) return true;
  if (spokenPlace(text)) return true;
  return text.split(/\s+/).length <= 6;
}
// How long what was said stays paired with what was pointed at (main keeps its timeline as long).
const SPOKEN_KEEP_MS = 30_000;
/* Words that point ("this one", "right here", "look"): the step goes to what the person pointed at as they said it
   (the owner's 22:40 call: "create a new channel. It's right here, look… this one" described the screen and did nothing). */
const VOICE_SAID_KEEP_MS = 60_000;
const POINTING = /\b(?:this one|that one|right here|right there|over here|this button|that button|this|that|here|look)\b/i;
const plainWords = (text) => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** How long the hand-back waits for the router, and how recent its words must be to be these. */
export const ROUTED_WAIT_MS = 2_500;
export const ROUTED_RECENT_MS = 8_000;
// How long a hand-back that came before its words were routed waits for them.
export const ROUTED_EARLY_MS = 800;
// How much of a request the routed words must cover to be the words it came from.
export const ROUTED_MATCH = 0.34;
// Words that say nothing of which request it was.
const COMMON = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'please', 'can', 'you', 'actually', 'instead', 'just', 'now', 'then', 'open', 'want', 'like', 'what', 'how']);

export function createComputerTasks({ nav, decide, openApp, resolveApp = null, tell, endCall, askBefore = undefined, showApp = null, onFinished = null, consult = null, consultOutcome = null, extract = null, record = null, log = null, desktopRuntime = null, plan = null, routeV2 = null, resolveV2 = null, nextV2 = null, turnV2 = null, thinkV2 = null, callSince = null, reopenWidget = null, askAnton = null, onStop = null, stepTurn = null, stepLoop = null, spokeAt = null, classifyConfirm = null, graceClock = null, onAnswered = null, dictationClock = null }) {
  let task = null;
  // A stop also stops what main is running now (v2 kills it within a tick).
  const stopTask = (t, note, opts) => {
    t?.stop(note, opts);
    void Promise.resolve(nav('stop_actions', {})).catch(() => null);
  };
  // The running task's run, settled when it has finished (its last step too).
  let running = null;
  let narrator = null;
  let unsubscribe = null;
  const recent = [];
  // When the person last answered a stuck task's question: the operator's
  // hand-back of the same words must not start a new task over it.
  let helpedAt = -Infinity;
  const HELP_ANSWER_MS = 15_000;
  const STEP_FAILED_MS = 30_000;
  // What the intent router made of each thing the person said while a task ran
  // (heard), newest last: the operator's hand-back of the same words waits for
  // that routing and no other, so one path decides each request and a running
  // task is changed, never restarted under it. A hand-back that came before its
  // words were routed waits a moment for them.
  const routings = [];
  let onRouted = null;

  const words = (text) => new Set(String(text || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !COMMON.has(w)));
  /** How much of a request the routed words cover, 0 to 1. */
  const overlap = (request, said) => {
    const a = words(request);
    const b = words(said);
    if (!a.size || !b.size) return 0;
    let shared = 0;
    a.forEach((w) => { if (b.has(w)) shared += 1; });
    return Math.max(shared / a.size, shared / b.size);
  };
  const recentRoutings = () => routings.filter((r) => !r.used && Date.now() - r.at <= ROUTED_RECENT_MS);
  const matching = (request) => {
    let best = null;
    for (const r of recentRoutings()) {
      const score = overlap(request, r.said);
      if (score >= ROUTED_MATCH && (!best || score >= best.score)) best = { r, score };
    }
    return best?.r || null;
  };

  /** The router's call on the words this request came from; null when none (or not in time). */
  const routedFor = async (request) => {
    const deadline = Date.now() + ROUTED_WAIT_MS;
    let found = matching(request);
    // Not routed yet: the hand-back came first; the words' routing may be a moment behind.
    while (!found && Date.now() < Math.min(deadline, Date.now() + ROUTED_EARLY_MS)) {
      const arrived = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), ROUTED_EARLY_MS);
        onRouted = () => { clearTimeout(timer); resolve(true); };
      });
      onRouted = null;
      if (!arrived) break;
      found = matching(request);
    }
    if (!found) return null;
    found.used = true;
    const timeout = new Promise((resolve) => { setTimeout(() => resolve({ tool: null }), Math.max(0, deadline - Date.now())); });
    const { tool } = await Promise.race([found.result, timeout]);
    return tool || null;
  };

  /* The app the person moved a task to ("go to the web browser", "switch to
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

  /* The running apps, front first (main's apps op, as voice_step has them):
     voice_intent offers switch_to only with them. Read for each utterance (an app opened since counts). */
  const runningApps = async () => {
    const answer = await Promise.resolve(nav('apps', { running: true })).catch(() => null);
    return Array.isArray(answer?.apps) ? answer.apps.map(String).filter(Boolean).slice(0, 40) : [];
  };
  /* "Go back to what I had before": the last place in main's focus history.
     With no task, main brings it back now (app, then a browser's tab); with
     one running (`take`), it only comes off the history, and the task goes
     there at its next step, never in the middle of one. The app's name, or null. */
  const goBack = async ({ take = false } = {}) => {
    const went = await Promise.resolve(nav('focus_back', take ? { take: true } : {})).catch(() => null);
    return went?.app ? { name: String(went.app), tab: went.tab || '' } : null;
  };
  const backLine = (went) => (went ? `Back in ${went.name}${went.tab ? `, on ${went.tab}` : ''}. Say only that, in a few words.` : "I don't know where they were before; say so in a few words.");
  /* "Go back to what I had before" heard with no task: main goes back now, from the person's words
     (ENG-5770 overnight: the operator reworded it, "Return to the previous app", and it became a task
     stuck in the app it should have left). The operator's hand-back that follows only says where. */
  let back = { at: 0, went: Promise.resolve(null) };
  /* A request only about desktops, heard with no task: main moves now (or scans, after one short line);
     the operator's hand-back that follows only says where, or what is on each. */
  let desk = { at: 0, went: Promise.resolve(null) };
  /* ENG-5836 P2, on the desktop: a short command said on its own ("minimize this", "scroll down", "tile Terminal
     left") runs in main now (fast_step), no task; the operator's hand-back that follows only says it. */
  let fast = { at: 0, said: '', went: Promise.resolve(null) };
  // A plan loop going (P3): a stop ends it before its next round, and main kills its step.
  let planning = null;
  // ENG-5836 request groups: one group runs in front; related asks join it, independent ones wait.
  // The owner's ask: one short line when a request goes the slow way and nothing was said for it yet.
  const headsUp = plan ? createHeadsUp({ say: (item) => tell(item.content, item) }) : null;
  const groups = routeV2 ? createRequestGroups({ store: (e) => { void Promise.resolve(nav('store_write', e)).catch(() => null); } }) : null;
  // ENG-5836 v2: a stop heard on the partial transcript, until the line it was in is heard whole. That
  // line is the stop, whatever the rest of it says or the server makes of it: nothing routes it.
  let stoppedEarly = null;
  // v2: the last stop heard, so GPT-Live's hand-off of the same words can't start them as a goal.
  let lastStop = { at: 0, said: '' };
  /** v2: a heard stop ends the planner loop and kills every lane in main (fg, bg, present) at once. */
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
    if (planning) { planning.stopped = 'heard'; headsUp?.epoch(planning.heads, -1); }
    stopAnton('heard');
    onStop?.();
    void Promise.resolve(nav('stop_actions', {})).catch(() => null);
    return true;
  };
  const fastLine = (r) => (r?.ok ? `${r.line} Say only that, in a few words.` : `That didn't work: ${String(r?.error || 'no answer').replace(/[.!]+$/, '')}. Say so in a few words.`);
  const toDesktop = (ask) => {
    if (ask.scan) tell(sayLine(SCAN_LINE, { ifQuiet: true }), { source: 'desktop-scan', priority: 3, said: SCAN_LINE, event: `desktop-scan:${Date.now()}`, ack: true, stale: () => false });
    desk = { at: Date.now(), went: Promise.resolve(nav('desktop', ask)).catch(() => null) };
    log?.({ intent: 'desktop', local: true, scan: Boolean(ask.scan) });
    return desk.went;
  };

  /* The one way the call brings an app up for what the person said: a task going moves there
     (switchTask: its executor brings it up at its next step, dropping a decision for the app it
     left); with none, main brings it to the front now (bring_to_front: nothing when it is in
     front already, so the operator's own open_app after it changes nothing). */
  const switchTo = (name, words = '') => {
    if (isActive(task)) return switchTask(task, name);
    const started = Date.now();
    // What came of it, for a line said later: never "up" on the strength of having asked (the owner's 17:18 call).
    const went = Promise.resolve(nav('bring_to_front', { name, words })).catch(() => null);
    void went.then((r) => log?.({ intent: 'bring_up', app: name, ok: Boolean(r?.app), error: r?.error || null, ms: Date.now() - started }));
    return went;
  };
  /* "Switch to Slack", "go to the browser", "open Terminal": one app, named plainly (an installed
     app by its name or a whole word of it, or the browser), in a short line, goes up at once,
     before GPT-Live's delegation and the operator, or the router (ENG-5770 overnight: a switch
     took a median 3.8 s). The routing, or null. Each line once: from the transcript as it comes
     (partial) or when it ends (heard). */
  let quick = { said: '', moved: Promise.resolve(null) };
  // The last app a line said plainly brought up, and when: a later word wins over an older request's open_app.
  let lastMove = { at: 0, app: '', went: null };
  /* An app brought up (open_app, a switch said plainly, a bring-up): the call's last move, and the step memory follows
     the person there (where the next step's "it" is, and where "go back" returns from). */
  const movedTo = (app, went = null) => {
    lastMove = { at: Date.now(), app, went };
    stepTurn?.broughtUp?.(app);
  };
  const moveFor = async (said) => {
    if (said.length > MOVE_SAID_MAX) return null;
    if (isActive(task) && (task.wants?.() || task.get().status === 'waiting_confirm')) return null;
    // v2: words said for a running or waiting request never move the screen on their own.
    if (desktopRuntime?.() && plan && (planning || fresh(blocked))) return null;
    const asked = appsAsked(said);
    if (asked.length !== 1) return null;
    const found = await findApp(asked[0]);
    const name = String(found?.name || '').trim();
    if (!name || isOwnApp(name) || plainWords(name) === plainWords(isActive(task) ? task.get().objective.app : '')) return null;
    // The same app again as the words grow ("go to Slack", "go to Slack, go to…"): moved already, not twice
    // (ENG-5836, the owner's 17:56 call: two go_to_window 0.3 s apart).
    if (plainWords(lastMove.app) === plainWords(name) && Date.now() - lastMove.at < MOVE_AGAIN_MS) return { tool: 'update_objective', p: 1, rewritten: null, app: name };
    const going = switchTo(name, said);
    if (!going) return null;
    movedTo(name, going === true ? null : going);
    log?.({ intent: 'move_app', local: true, quick: true, task: isActive(task) });
    return { tool: 'update_objective', p: 1, rewritten: null, app: name };
  };
  const quickSwitch = (utterance) => {
    const said = String(utterance || '').trim();
    const key = plainWords(said);
    if (!key) return Promise.resolve(null);
    if (key !== quick.said) quick = { said: key, moved: moveFor(said).catch(() => null) };
    return quick.moved;
  };
  /* The last information goal ("summarize…", "what happened…") not yet answered, and what was said (draft.10
     `given.pending`): a follow-up ("scroll up a bit, it'll say exactly that") carries it, so the plan reads
     again and answers it rather than saying "Done" (ENG-5836, the owner's 17:56 call). */
  /* v2, one owner per request: the plan loop owns the goal end to end. Stuck (the planner's escalate or the loop's
     own judgment): one consult, then one question to the person; their answer (within BLOCKED_MS) replans the same
     goal with draft.11 `given.help`, never a new request. A request that failed takes a correction the same way. */
  let blocked = null; // { text, goal, app, question, at, group, asked: bool }
  // Step mode: the request whose step just failed, and its honest line (STEP_FAILED_MS).
  let stepFailed = null;
  let answerHeard = null; // { at, said, goal, going, claimed, told }
  /* Another app named ("go to Chrome"), never "that one" or the place itself. */
  const namesOtherApp = (b, text) => appsAsked(text).some((a) => {
    if (a.browser) return !BROWSER_WORDS.test(b.app || '');
    const n = String(a.name || '');
    if (!n || /^(?:that|this|it|one|there|here)\b/i.test(n) || /\b(?:one|channel|chat|dm|conversation)$/i.test(n)) return false;
    return plainWords(n) !== plainWords(b.app || '') && !plainWords(spokenPlace(text)).includes(plainWords(n));
  });
  let lastFailed = null; // { text, goal, app, why, at }
  const fresh = (b) => (b && Date.now() - b.at < BLOCKED_MS ? b : null);
  let pending = null;
  const pendingFor = (text) => {
    if (!pending || Date.now() - pending.at > PENDING_MS) { pending = null; return null; }
    if (INFO_GOAL.test(String(text || '')) || !MOVES_VIEW.test(String(text || ''))) return null;
    return { goal: pending.goal, said: pending.said };
  };
  const notePending = (text, line, answered = false) => {
    const said = String(line ?? '');
    if (INFO_GOAL.test(String(text || ''))) {
      pending = answered && !CANT_TELL.test(said) ? null : { goal: String(text).slice(0, 300), said: said.slice(0, 600), at: Date.now() };
    } else if (pending && answered && !CANT_TELL.test(said)) {
      pending = null;
    }
    return line;
  };
  let partialTimer = null;
  /* The voice's last line (the owner's 02:36 call: "I see it: acmehub_daily_stats is in your sidebar", then "Click
     that"): what a pointing request with nothing pointed at refers to. Kept a minute. */
  let voiceSaid = { text: '', at: 0 };
  /* What the person said as it grew, with times (the transcript across their pauses): main pairs it
     with what they pointed at or selected meanwhile (computer-attention.ts). Kept 30 s. */
  let spoken = { done: '', words: [] };
  const noteSpoken = (text, final = false) => {
    const t = Date.now();
    if (spoken.words.length && t - spoken.words.at(-1).t > SPOKEN_KEEP_MS) spoken = { done: '', words: [] };
    const all = `${spoken.done} ${text}`.trim();
    spoken.words = [...spoken.words, { t, text: all.slice(-2000) }].slice(-60);
    if (final) spoken.done = all.slice(-2000);
  };
  /* Where the person was looking as they said it (main's attention take): the task's lead line,
     what they selected as the input "selection", their app when the words point and name none,
     and the window brought back first when another came up meanwhile. Never in the way: no answer, nothing. */
  const attend = async (current, text, app) => {
    const said = spoken.words;
    spoken = { done: '', words: [] };
    const took = await Promise.resolve(nav('attention', { op: 'take', words: text, said })).catch(() => null);
    if (!took || took.none || took.error || !isActive(current)) return null;
    current.update((s) => ({
      ...(took.line ? { attention: String(took.line).slice(0, 1200) } : {}),
      objective: {
        ...s.objective,
        ...(took.deictic && !app && took.app && !isOwnApp(took.app) ? { app: String(took.app) } : {}),
        ...(took.deictic && took.selection ? { inputs: taskInputs({ ...s.objective.inputs, selection: String(took.selection) }) } : {}),
      },
    }));
    log?.({ attention: true, pointed: Array.isArray(took.pointed) ? took.pointed.length : 0, deictic: Boolean(took.deictic), frame: Boolean(took.image), restored: Boolean(took.restored) });
    return took.image ? `data:image/jpeg;base64,${took.image}` : null;
  };

  /* What the person pointed at as they said a pointing request (main's attention take): the last control under the
     pointer, by its name and role. Null when the words don't point, or nothing was pointed at. */
  const pointedAt = async (text) => {
    if (!POINTING.test(String(text || ''))) return null;
    const said = spoken.words;
    spoken = { done: '', words: [] };
    const took = await Promise.resolve(nav('attention', { op: 'take', words: text, said })).catch(() => null);
    const last = Array.isArray(took?.pointed) ? [...took.pointed].reverse().find((p) => p?.kind === 'pointed' && String(p.name || '').trim()) : null;
    log?.({ attention: true, step: true, pointed: Boolean(last) });
    return last ? { name: String(last.name).slice(0, 120), role: String(last.role || '').slice(0, 40), app: String(last.app || '').slice(0, 80) } : null;
  };

  const release = () => {
    unsubscribe?.();
    narrator?.stop();
    unsubscribe = null;
    narrator = null;
  };

  /* A task ends where the person is looking, never with Cowork brought in front, nor a way back: when
     it was to bring an app up (done or not), or ran in the app the call brought up for them since it
     started or just before (their next instruction acts on what they see). */
  const stays = (end, which) => {
    if (SHOWS_ANOTHER_APP.test(String(end.objective.text || '').trim())) return true;
    const app = plainWords(end.objective.app || end.app || '');
    return Boolean(app) && plainWords(lastMove.app) === app && lastMove.at >= (which.startedAt ?? 0) - STAY_AFTER_MOVE_MS;
  };
  /* "Bring up my terminal", "go to my browser": no task (nothing to read, nothing to come back from).
     Main brings the app's window up, the one the person used last, on whatever desktop, and it stays;
     a short line says so. One the quick switch brought up already is only said. Null: not that. */
  const bringUp = async (goal, app = '', inputs = {}) => {
    const said = String(goal || '').trim();
    if (said.length > MOVE_SAID_MAX || !BRING_UP_ONLY.test(said) || desktopAsk(said) || namesPlaceInside(said, inputs)) return null;
    const asked = appsAsked(said);
    const wanted = asked.length === 1 ? asked[0] : (asked.length === 0 && String(app || '').trim() ? { name: String(app).trim() } : null);
    if (!wanted) return null;
    const found = await findApp(wanted);
    const name = String(found?.name || '').trim();
    if (!name || isOwnApp(name)) return null;
    if (plainWords(lastMove.app) === plainWords(name) && Date.now() - lastMove.at < HELP_ANSWER_MS) {
      // The quick switch's own answer: up only when it came up; else what it said, honestly.
      const came = lastMove.went ? await lastMove.went : { app: { name } };
      if (came?.app) return upLine(name, came.desktop || '');
      if (came?.error) return `${came.error} Say that in a few words, and claim nothing beyond this.`;
    }
    const started = Date.now();
    const went = await Promise.resolve(nav('bring_to_front', { name, words: said })).catch((err) => ({ error: err?.message || 'no answer' }));
    log?.({ intent: 'bring_up', app: name, ok: Boolean(went?.app), error: went?.error || null, ms: Date.now() - started, local: true });
    if (went?.error && /no operation/i.test(went.error)) return null;
    if (!went?.app) return `I couldn't bring up ${name}${went?.error ? `: ${went.error}` : '.'} Say that in a few words.`;
    movedTo(name);
    return upLine(name, went.desktop || '');
  };

  function start({ goal, app = '', inputs = {}, announced = '', readFirst = null, escalated = null }) {
    const text = String(goal || '').trim();
    if (!text) return 'Say what to do on the computer.';
    // The task it replaces stops, and finishes its step before this one starts.
    const prior = task && isActive(task) ? running : null;
    if (task && isActive(task)) stopTask(task, 'Replaced by a new request.');
    release();
    const current = createTaskState({ text, inputs, app, readFirst });
    current.startedAt = Date.now();
    task = current;
    narrator = createNarrator({ send: (content, item) => tell(content, item) });
    const seen = narrator;
    unsubscribe = current.subscribe((state, before) => {
      if (before?.status === 'waiting_help' && state.status === 'running') helpedAt = Date.now();
      seen.observe(state, before);
    });
    seen.observe(current.get(), null);
    const say = (line) => seen.say(line, current.get());
    const attending = attend(current, text, app).catch(() => null);
    const run = () => attending.then((lookFirst) => runComputerTask(current, { nav, decide, openApp, resolveApp, record, log, consult, consultOutcome, extract, recent: () => recent.slice(), say, announced, lookFirst, ...(escalated ? { escalated } : {}), ...(askBefore ? { askBefore } : {}) }));
    const handedOver = prior ? new Promise((resolve) => {
      const gaveUp = setTimeout(resolve, HANDOVER_MS);
      prior.then(() => { clearTimeout(gaveUp); resolve(); });
    }) : null;
    running = (handedOver ? handedOver.then(() => (isActive(current) ? run() : null)) : run())
      .catch((err) => current.finish('failed', `It stopped on an error (${err?.message || err}).`))
      .then(() => {
        const end = current.get();
        onFinished?.(taskResult(end), end.id);
        // Blind C-04, on the desktop: a task that ended blocked or failed takes a correction for BLOCKED_MS, through
        // the plan loop (one owner).
        if (plan && desktopRuntime?.() && (end.status === 'blocked' || end.status === 'failed')) {
          lastFailed = { text: end.objective?.text || text, goal: end.objective?.text || text, app: end.objective?.app || app, why: String(end.outcome || end.note || 'it did not finish').slice(0, 200), at: Date.now() };
        }
        // It went to another desktop to read: back where the person was, unless the point was to bring it
        // up, or the person moved it there themselves ("go to my browser"): it stays where they look.
        if (end.came_from_desktop && !stays(end, current)) {
          return Promise.resolve(nav('desktop', end.came_from_desktop)).catch(() => null).then(() => end);
        }
        return end;
      })
      .then((end) => {
        // The result is in this app's window: in front, unless the person is to stay on the app (stays).
        if (task === current && !stays(end, current)) void showApp?.();
      });
    // Nothing more is said now (GPT-Live acknowledged it as it handed it over): the narrator says the result when it ends.
    return narrated(`Started on the computer${readFirst ? ` (reading ${readFirst.app} first)` : ''}${app ? ` in ${app}` : ''}. The result comes when it is done.`);
  }

  let self = null;
  let lastGoalId = '';
  const runGroup = (group, text, opts) => self.runGroupNow(group, text, opts);
  /* How a v2 request ended: a failure takes a correction for BLOCKED_MS; anything else clears it. */
  const noteOutcome = (text, goal, app, out) => {
    if (out?.stopped) { lastFailed = null; return; }
    // Done: a correction within BLOCKED_MS ("no, you didn't go to that channel") still goes to it.
    if (out?.done) { lastFailed = { text, goal, app, why: 'The person says it is not done.', at: Date.now() }; return; }
    if (out?.ask) { blocked = { text, goal, app, question: String(out.ask?.args?.question || out.ask?.question || out.ask || '').slice(0, 200), at: Date.now(), asked: true }; return; }
    lastFailed = { text, goal, app, why: String(out?.cannot?.args?.reason || out?.cannot?.reason || out?.cannot || out?.error || 'it did not finish').slice(0, 200), at: Date.now() };
  };
  /* The rows nearest a place the words name, for a question that names real ones ("Do you mean acme daily stats?"). */
  const nearest = async (app, ...said) => {
    const place = said.map((t) => spokenPlace(t) || '').find(Boolean) || '';
    if (!place) return { place: '', near: [] };
    const view = await Promise.resolve(nav('plan_given', { app })).catch(() => null);
    return { place, near: closestPlaces(place, placeLabels(view?.given)).map(sayLabel) };
  };
  /* Stuck under v2: one consult (the reasoning model's look), its advice replanned once; then one question. A second
     question only when the person's answer brought something new to try (MOST_QUESTIONS); never the planner's words. */
  const stuckV2 = async ({ text, goal, app, escalated, mine, group, asks = 0, answer = '' }) => {
    const target = String(escalated?.target || '').replace(new RegExp(`\\s+(?:in|on)\\s+${String(app || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), '');
    log?.({ intent: 'v2_stuck', reason: String(escalated?.reason || '').slice(0, 120), asked: asks > 0 });
    if (!asks && consult) {
      const shot = await Promise.resolve(nav('observe', { app, window: true, quiet: true })).catch(() => null);
      if (mine.stopped) return planLine({ stopped: true, why: mine.stopped }, goal);
      const picture = shot?.observation?.frame?.jpeg_b64 ? `data:image/jpeg;base64,${shot.observation.frame.jpeg_b64}` : null;
      const steps = (escalated?.attempts || []).slice(-8).map((a) => ({ action: a.action?.kind || 'step', target_label: String(a.action?.target?.label || a.action?.target?.app || ''), result: a.status === 'done' ? 'ok' : `failed: ${a.error || a.status}` }));
      const observe = shot?.observation ? { ...shot.observation, frame: undefined } : null;
      const advice = await Promise.resolve(consult({ mode: 'help', objective: text, app, last_steps: steps, inputs: {}, observe, images: picture ? [picture] : [], stuck: stuckContext('escalated', observe, [], escalated) })).catch(() => null);
      log?.({ intent: 'v2_consult', confident: advice?.confident ?? null, plan: Array.isArray(advice?.plan) ? advice.plan.length : 0 });
      if (mine.stopped) return planLine({ stopped: true, why: mine.stopped }, goal);
      const said = Array.isArray(advice?.plan) ? advice.plan.map(String).filter(Boolean).join('. ') : String(advice?.next?.name || '');
      if (advice && !advice.unavailable && advice.confident !== false && said) {
        const again = await runPlan({ goal: text, app: app || '', nav, plan, group: group ? { id: group.id, epoch: groups?.epoch() ?? 0 } : null, stopped: () => mine.stopped, log, since: callSince?.() || 0, help: { question: 'What would get this done from here?', answer: said.slice(0, 300) } });
        if (mine.stopped) return planLine({ stopped: true, why: mine.stopped }, goal);
        if (!again?.fallback) { noteOutcome(text, goal, app, again); return planLine(again, goal); }
      }
    }
    const { place, near } = await nearest(app, answer, target ? `go to ${target}` : '', text);
    const shown = place || target;
    const why = plainWhy(escalated?.reason, { place: shown, app });
    // Something new to try (a place the answer named, and real rows near it), and a question left: ask with them.
    const newToTry = !asks || Boolean(answer && spokenPlace(answer));
    if (asks < MOST_QUESTIONS && newToTry) {
      const question = near.length
        ? `${why}. Do you mean ${near.length > 1 ? `${near[0]} or ${near[1]}` : near[0]}?`
        : asks ? `${why}. Where should I look?` : stuckQuestion({ app, place: shown || goalPlace({ inputs: {} }) || '', tried: '' });
      blocked = { text, goal, app, question, at: Date.now(), asked: true, asks: asks + 1 };
      return planLine({ ask: question }, goal);
    }
    // Nothing new to try: said plainly, and a correction may still come.
    lastFailed = { text, goal, app, why, at: Date.now() };
    return `That didn't work: ${why}. Say that, in a few words; ask nothing.`;
  };
  /* The person's answer to the request's question, or their correction: the same goal, replanned with it (draft.11
     given.help), a new instruction in it and all. A "?" in it is no new question. */
  const resumeWith = (was, answer) => {
    blocked = null;
    lastFailed = null;
    log?.({ intent: 'v2_help', local: true });
    void Promise.resolve(nav('store_write', { kind: 'utterance', by: 'conversation', text: answer })).catch(() => null);
    return runGroup(null, was.text, { goal: was.goal, app: was.app, help: { question: was.question || `That didn't work: ${was.why || ''}`.slice(0, 200), answer: String(answer).slice(0, 300) }, asks: was.asks || 0 });
  };
  /* "Okay" to "A or B?": the question again, once and briefly (its line for GPT-Live); asked already, nothing more
     (null from `heard`, a quiet note from a delegation) and the question keeps waiting. */
  const reAsk = (was, by) => {
    log?.({ intent: 'v2_reask', local: by === 'heard', again: Boolean(was.reasked) });
    if (was.reasked) return by === 'heard' ? null : narrated('Asked them again already; waiting for which one.');
    was.reasked = true;
    was.at = Date.now();
    return `${brieflyAsked(was.question)} Ask the person that again, briefly, in their words, and wait.`;
  };
  /* "You're looking right at it": the window read again and the arrival checked, for the request that asked or
     failed. There: the request goes on from there (with that as its help). Not there: what the window shows. */
  const checkAgain = async (was) => {
    blocked = null;
    lastFailed = null;
    const place = spokenPlace(was.text) || spokenPlace(was.goal) || '';
    const view = place ? await Promise.resolve(nav('plan_given', { app: was.app })).catch(() => null) : null;
    const given = view?.given;
    const { label } = given ? resolvePlace(place, placeLabels(given)) : {};
    const there = Boolean(given) && arrivedAt(given, label || '', place);
    log?.({ intent: 'v2_check_again', place: Boolean(place), arrived: there });
    if (place && given && !there) {
      const window = String(given.stage?.window || '').slice(0, 120);
      const question = `I looked again: the window shows "${window || 'something else'}", not ${label || place}. Where should I look?`;
      blocked = { text: was.text, goal: was.goal, app: was.app, question, at: Date.now(), asked: true, asks: was.asks || 1 };
      return planLine({ ask: question }, was.goal);
    }
    const seen = place && there ? `${label || place} is open on screen now.` : 'The person says it is on screen now.';
    return resumeWith(was, `${seen} Read the window again and go on from there.`);
  };
  /** The group finished: a part that waited on it runs; else "Next: X, or something else?", once, never a start. */
  const afterGroup = (group) => {
    const out = groups.finish(group.id);
    // A compound request's agent part (draft.13): Anton's, with what the computer part read as its input, and on the
    // feed as the same group's second card. Never the screen.
    if (out.run === 'start' && out.group.tier === 'agent' && askAnton) {
      const part = out.group;
      void handToAnton(part, group.result).then((line) => { if (line) tell(line, { source: 'v2-part', priority: 2, event: `v2-part:${part.id}`, stale: () => false }); }).finally(() => afterGroup(part));
      return;
    }
    if (out.run === 'start') { void runGroup(out.group, out.group.goal); return; }
    if (!out.ask) return;
    const epoch = groups.epoch();
    const body = { groups: groups.snapshot(), answer: { finished: group.goal }, items: [] };
    void Promise.resolve(nextV2 ? nextV2(body) : null).catch(() => null).then((r) => {
      const line = groups.nextToSay(typeof r?.said === 'string' ? r.said : undefined);
      const item = nextItem(line, { live: () => groups.epoch() === epoch && !planning });
      if (item) tell(item.content, item);
    });
  };
  /* The agent part of a compound request to Anton (ask_anton, a new task): the server's own wording for the data. */
  const handToAnton = (part, before) => {
    const data = part.input === 'result' && before?.said ? before.said : '';
    const request = data ? `${part.goal}\n\nData read from the screen (use it as the input; don't open the app or go to the screen for it):\n${data}` : part.goal;
    const feedId = `anton-${part.id}`;
    void Promise.resolve(nav('store_write', { kind: 'goal', by: 'conversation', text: part.goal, goal_id: feedId, ...(before?.goalId ? { after: before.goalId } : {}) })).catch(() => {});
    void Promise.resolve(nav('store_write', { kind: 'goal', by: 'planner', goal_id: feedId, tier: 'agent' })).catch(() => {});
    log?.({ intent: 'v2_part_to_anton', input: Boolean(data) });
    return Promise.resolve(askAnton({ request, feedId, ...(part.produces ? { produces: part.produces } : {}) })).catch((err) => `It couldn't go to Anton: ${err?.message || err}. Say so in a few words.`);
  };
  /** A request while a group runs (or an answer to "Next:"): which group it joins, then that done. Never lost. */
  const routeGroup = (text, opts) => {
    const prompted = groups.prompted();
    // A plain no to "Next:": nothing starts (no server round trip for it).
    if (prompted && !planning && shortAnswer(text) === 'no') { groups.decline(); return Promise.resolve('Nothing starts. Say: OK, what else?'); }
    const body = { say: text, groups: groups.snapshot(), items: groups.overflowItems() };
    // draft.7: a final utterance goes to the turn job with the groups (the same group op, plus the route,
    // the step and the slow cue); /route only for an older server, or when the turn job gives no group.
    const viaTurn = turnV2
      ? Promise.resolve(nav('plan_given', { app: opts?.app || '' })).catch(() => null)
        .then((view) => Promise.resolve(turnV2({ ...body, given: view?.given || {} })).catch(() => null))
        .then((r) => (r?.group ? r : null))
      : Promise.resolve(null);
    return viaTurn.then((r) => r || Promise.resolve(routeV2(body)).catch(() => null)).then((r) => {
      const decision = r?.group || (prompted && !planning && shortAnswer(text) === 'yes' ? { decision: 'new', target: prompted.target } : { decision: planning ? 'independent' : 'new' });
      log?.({ intent: 'group', decision: decision.decision, by: r?.by ?? 'local', ms: r?.ms ?? null });
      const out = groups.apply(decision, text);
      if (out.stale || out.run === 'stop') stopEveryLane();
      if (out.run === 'start' || out.run === 'amend') {
        // The work in front stops first (its epoch is over); the group in front now runs.
        return Promise.resolve(planning ? new Promise((res) => setTimeout(res, QUICK_SETTLE_MS)) : null)
          .then(() => runGroup(out.group, out.group.goal, opts));
      }
      return out.said ? `${out.said} Say that in a few words.` : 'Noted. Say so in a few words.';
    });
  };

  /* The person's recent requests (simple mode), as handed to the operator: the last one that is a question of its own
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
  self = {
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
      if (stepLoop && !isActive(task) && (dictation || opensDictation(words) || tookForDictation(words, { handedOver: true }))) return true;
      // "Did you send it?" or "no, you didn't" with a run to tell about: answered from what it did, never by a model's guess.
      if (stepLoop && !isActive(task) && asksAboutDone(words) && stepLoop.status?.()) return true;
      if (!stepLoop?.open?.() || isActive(task)) return false;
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
    /** A request the person made in the call (the operator's input), kept a few minutes as the objective (simple mode). */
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
     * operate_computer: a new task, or the person's help when it is stuck.
     * It never answers a question that waits for the person's yes: only the
     * pill or their own spoken yes, through the intent router, can.
     * `confirmed` confirms nothing.
     */
    operate(asked) {
      // W1 (the owner's 03:43: "move the widget to the desktop" went to the planner and got stuck in Chrome): a widget
      // request handed over as operate_computer goes to main's widget commands, never the planner.
      if (plan && desktopRuntime?.() && !isActive(task) && WIDGET_WORDS.test(String(asked?.goal || ''))) {
        return Promise.resolve(nav('widget_op', { text: String(asked.goal).slice(0, 200) })).catch(() => null).then(async (r) => {
          if (r?.handled) return `${r.error || r.line || 'Done.'} Say so in a few words.`;
          if (r?.reopen && reopenWidget) {
            const card = await Promise.resolve(reopenWidget(r.reopen.name || '')).catch(() => null);
            return card ? "The widget's back on screen. Say so in a few words." : "No widget from this call to show again. Say so in a few words; don't open Cowork for it.";
          }
          return this.operateNow(asked);
        });
      }
      // One reconciliation of what the person said: words said while a task is going (running,
      // or waiting on them) went to the intent router first. What it made of them stands, and
      // only what it left alone reaches operateNow (a new task, or help for a stuck one).
      if (!isActive(task)) return this.operateNow(asked);
      const request = [asked?.goal, ...Object.values(asked?.inputs || {})].join(' ');
      return routedFor(request).then((taken) => (TAKEN_LINES[taken] ? narrated(TAKEN_LINES[taken]) : this.operateNow(asked)));
    },
    /** operate, with nothing the router is deciding. */
    operateNow({ goal, app, inputs, announced = '', read_first: readFirst = null, stepped = false }) {
      // "Stop" handed over as a goal is never a task to start: the running one stops (heard stopped it already, mostly).
      if (saysStop(goal) || (desktopRuntime?.() && heardAsStop(goal))) {
        if (isActive(task)) stopTask(task, 'Stopped: you said stop.', { heard: true });
        stepLoop?.stop();
        return narrated(TAKEN_LINES.stop_task);
      }
      if (task?.get().status === 'waiting_confirm') return narrated("That waits for the person's own yes or no, said out loud or on the pill.");
      /* The step loop (COWORK_VOICE_LOOP, ENG-5836 step-loop.1): every request is a goal run one decided step at a
         time. Words said while a run goes on join it as a correction (no restart, no new run); the reply to its
         question resumes it; anything else is a run of its own. */
      if (stepLoop && !isActive(task)) {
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
        // Simple mode: words that steer toward the question still open ("Yes, if you scroll down") go on with its run,
        // or start one for that question with them as its correction; the question stays the goal until answered.
        if (stepLoop.simple && isElaboration(goal)) {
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
      }
      if (plan && desktopRuntime?.() && !isActive(task)) {
        const text = withInputs(goal, inputs);
        // One owner per request (ENG-5836, the owner's 18:33 call: the answer to "point me to it?" started a new
        // task). The answer to the request's question, within BLOCKED_MS, goes to it, "?" or not, unless it names
        // another app; a correction goes to the request running, or to the one that just failed.
        // The answer heard already went to the request (20:48): this hand-back is that answer, not a new run.
        const heardIt = answerHeard && !answerHeard.claimed && Date.now() - answerHeard.at < ANSWER_HEARD_MS ? answerHeard : null;
        if (heardIt && (answersQuestion(text) || isBareAck(text) || asksCheckAgain(text) || overlap(text, heardIt.said) >= 0.5 || overlap(text, heardIt.goal) >= 0.5)) {
          heardIt.claimed = true;
          log?.({ intent: 'v2_answer_claimed', told: Boolean(heardIt.told) });
          return heardIt.told ? narrated('Already going on with what they said.') : heardIt.going;
        }
        const was = fresh(blocked);
        const otherApp = (b) => namesOtherApp(b, text);
        const failedYet = fresh(lastFailed);
        // "You're looking right at it": look again, for the question or the failure (not a new goal, not a repeat).
        if ((was || failedYet) && asksCheckAgain(text) && !otherApp(was || failedYet)) return checkAgain(was || failedYet);
        // "Okay" to "A or B?": no choice made; asked again once, briefly.
        if (was && offersChoice(was.question) && isBareAck(text)) return reAsk(was, 'delegation');
        if (was && !otherApp(was)) return resumeWith(was, text);
        if (planning && CORRECTION.test(text)) {
          planning.help = { question: 'The person corrected this while it ran.', answer: text.slice(0, 300) };
          log?.({ intent: 'v2_correction', local: true, running: true });
          return narrated('Going on with that.');
        }
        const failed = fresh(lastFailed);
        if (failed && CORRECTION.test(text) && !otherApp(failed)) return resumeWith(failed, text);
        blocked = null;
      }
      // Stuck and asking where to go: this is the answer, and the task goes on.
      if (task?.get().status === 'waiting_help' && String(goal || '').trim()) {
        // Noise handed back as words is no answer: the question keeps waiting.
        // A question back or "I don't know" handed over as words: no answer; the operator answers it.
        if (forOperator(goal)) return 'That is no answer to the question: answer what they asked, and the question keeps waiting.';
        if (saysNo(goal)) {
          stopTask(task, 'Stopped: you said no.', { heard: true });
          return narrated('Stopped, as they said no.');
        }
        const help = task.wants?.() ? spokenValue(goal) : helpAnswer(goal, { names: task.seen?.() || [] });
        // The objective handed back again is no answer: never joined to itself.
        if (!help || !task.answerHelp(help)) return narrated('That was no answer to the question.');
        return narrated('Going on with that.');
      }
      // Just helped on a stuck question: the hand-back of the same answer is no new request.
      if (task && isActive(task) && Date.now() - helpedAt < HELP_ANSWER_MS) return narrated('Already going on with what they said.');
      // "Go back to what I had before": the last place they were, by main's focus history; never this app.
      if (!isActive(task) && Date.now() - back.at < HELP_ANSWER_MS) return back.went.then(backLine);
      if (isGoBack(goal)) return goBack().then(backLine);
      if (!isActive(task) && Date.now() - desk.at < HELP_ANSWER_MS) return desk.went.then(desktopLine);
      // A fast step heard just now: the hand-back only says it (a command it didn't take goes on below).
      if (!isActive(task) && fast.at && Date.now() - fast.at < HELP_ANSWER_MS) {
        const pending = fast.went;
        fast = { at: 0, said: '', went: Promise.resolve(null) };
        return pending.then((r) => (r?.handled ? fastLine(r) : this.operateNow({ goal, app, inputs, announced, read_first: readFirst })));
      }
      const ask = desktopAsk(goal);
      if (ask && !isActive(task)) return toDesktop(ask).then(desktopLine);
      if (showApp && (isOwnApp(app) || ABOUT_THIS_APP.test(String(goal || '').trim()))) return Promise.resolve(showApp()).then((said) => String(said || 'Cowork is in front.'));
      // "Bring up my terminal": up, and it stays; the call goes on for what they say next.
      // A place inside it ("go to the channel X", inputs given) is no bring-up: step mode, or a task, goes there.
      if (!isActive(task) && !readFirst && BRING_UP_ONLY.test(String(goal || '').trim()) && !namesPlaceInside(goal, inputs)) {
        return bringUp(goal, app, inputs).then((line) => line ?? start({ goal, app, inputs, announced }));
      }
      // Step-by-step mode (COWORK_VOICE_STEP_MODE): one instruction is one macro the server picks, run in front;
      // more than one step (the server's `anton`), or no pick, goes on the way below.
      if (stepTurn && !stepped && !isActive(task) && !readFirst && !planning) {
        const text = withInputs(goal, inputs);
        /* The same request again right after its step failed (the owner's 17:18 call: the operator re-sent it and a
           task started behind the honest line, looping "unsure"): the honest line again, never a task behind it. */
        const again = stepFailed && Date.now() - stepFailed.at < STEP_FAILED_MS && overlap(text, stepFailed.text) >= 0.8 ? stepFailed : null;
        if (again) {
          log?.({ intent: 'step_mode', repeat_after_failure: true });
          return Promise.resolve(`${again.line} Say that in a few words, and claim nothing beyond this.`);
        }
        const lastLine = Date.now() - voiceSaid.at < VOICE_SAID_KEEP_MS ? voiceSaid.text : '';
        // The person's last words (a request heard in pieces): the app the step acts in is named only there (stepApp).
        const heardNow = recent.slice(-3).join(' ');
        return pointedAt(text).then((pointed) => stepTurn(text, app || '', { inputs, heard: heardNow, ...(pointed ? { pointed } : {}), ...(lastLine ? { lastLine } : {}) })).catch(() => null)
          .then((line) => {
            stepFailed = line && /claim nothing beyond this\.$/.test(line) ? { text, line: personWords(line), at: Date.now() } : null;
            return line ?? this.operateNow({ goal, app, inputs, announced, read_first: readFirst, stepped: true });
          });
      }
      // ENG-5836 P3, on the desktop: the server's planner first; anything it can't serve starts the step task below.
      if (plan && desktopRuntime?.() && !isActive(task) && !readFirst) {
        const text = withInputs(goal, inputs);
        // A request while a group runs, or an answer to "Next:": the server's route says which group it joins.
        if (groups && (planning || groups.prompted())) return routeGroup(text, { app, inputs, announced });
        return runGroup(groups ? groups.begin(text) : null, text, { goal, app, inputs, announced, readFirst });
      }
      // Look, then act: `read_first` {app, what}, an app to read for what it then types.
      return start({ goal, app, inputs, announced, readFirst: readFirstOf(readFirst) });
    },
    /** v2: one group's plan, in front. */
    runGroupNow(group, text, { goal = text, app = '', inputs = {}, announced = '', readFirst = null, help = null, asks = 0 } = {}) {
        const heads = group?.id ?? `req-${Date.now().toString(36)}`;
        planning = { stopped: false, group: group?.id ?? null, heads };
        const mine = planning;
        headsUp?.begin(heads, { epoch: groups?.epoch() ?? 0, goal: text });
        // GPT-Live acknowledged it as it handed it over: the person has heard something for this request.
        if (String(announced || '').trim()) headsUp?.fed(heads);
        // P4: the speech presenter hands the loop's progress to the arbiter, never GPT-Live directly.
        const onEvent = (e) => {
          if (e?.type === 'slow') { headsUp?.slow(heads, e); return; }
          const item = speechItem(e, { goal, live: () => planning === mine && !mine.stopped });
          // No silent state update while the request runs (the owner's 20:48 call: each one made GPT-Live say "Task
          // running."): its result comes back as the delegation's answer; the heads-up covers the wait.
          if (item && !item.silent) { headsUp?.fed(heads); tell(item.content, item); }
        };
        // Phase 6: background work a connector can do goes to Anton's task path, never to the screen.
        return Promise.resolve(nav('background_route', { goal: text })).catch(() => null)
          .then((route) => (route?.connector ? BACKGROUND_TO_ANTON
            : runPlan({ goal: text, app: app || '', nav, plan, route: routeV2, resolve: resolveV2, turn: turnV2, think: thinkV2, group: group ? { id: group.id, epoch: groups.epoch() } : null, stopped: () => mine.stopped, log, onEvent, background: route?.background ? route : null, since: callSince?.() || 0, pending: pendingFor(text), help: help || null, incoming: () => { const h = mine.help; mine.help = null; return h; } })
              .then((out) => {
                if (mine.stopped) return planLine({ stopped: true, why: mine.stopped }, goal);
                // Stuck: the plan loop keeps the goal (one consult, then one question): never the step task's own ladder.
                if (out?.fallback && out.escalated && !route?.background) return stuckV2({ text, goal, app, escalated: out.escalated, mine, group, asks: help ? Math.max(1, asks) : 0, answer: help?.answer || '' });
                if (out?.fallback) mine.handedToStep = true;
                // The planner can't serve this at all (none, or unavailable): the step task (/decide), as on the web.
                // What the person added (their answer, or their correction) goes with it: never lost on the way.
                const asked = help?.answer ? `${goal} (The person added: ${String(help.answer).slice(0, 300)})` : goal;
                if (out?.fallback) return Promise.resolve(start({ goal: asked, app, inputs, announced, readFirst: readFirstOf(readFirst), escalated: out.escalated || null })).then((line) => notePending(text, line));
                noteOutcome(text, goal, app, out);
                // The input a part that waits on this one takes (draft.13): what it said or read, and its feed card.
                if (out?.goalId) lastGoalId = out.goalId;
                if (group) group.result = { said: String(out?.said || out?.read || '').slice(0, 4000), goalId: out?.goalId || '', done: Boolean(out?.done) };
                // Stopped by main with no stop of this loop's own (another task's stop): never "as they asked".
                const line = planLine(out?.stopped ? { ...out, why: 'other' } : out, goal);
                // A compound request (draft.13): its agent part to Anton, with what this part read; one group on the feed.
                if (out?.next?.tier === 'agent' && askAnton && !out.ask && !out.notArrived) {
                  const result = { said: String(out.said || out.read || '').slice(0, 4000), goalId: out.goalId || '' };
                  return handToAnton({ id: group?.id ?? `req-${Date.now().toString(36)}`, goal: out.next.goal, input: out.next.input }, result)
                    .then((sent) => notePending(text, `${out.done && out.said ? out.said : line} ${String(sent || '').trim()}`.trim(), Boolean(out.done && out.said)));
                }
                return notePending(text, out?.done && out.said ? out.said : line, Boolean(out?.done && out.said));
              })))
          .finally(() => {
            // The result reaches the person now: no heads-up after it.
            headsUp?.fed(heads);
            headsUp?.end(heads);
            if (planning === mine) planning = null;
            // The group is over (a step task it handed to ends it there): what waited on it, or "Next:".
            if (group && !mine.stopped) { if (mine.handedToStep) groups.finish(group.id); else afterGroup(group); }
          });
    },
    /**
     * ENG-5836: Anton's desktop tool asks for something done on the screen. It runs as background work
     * (lane bg: main waits while the person types; it asks before taking the screen only with "Ask before
     * Anton uses the screen" on), never the step task,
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
        const out = await runPlan({ goal, app: '', nav, plan, group: groupId ? { id: groupId, epoch: groups?.epoch() ?? 0 } : null, stopped: () => Boolean(run.stopped), log, background: { background: true, consented: false, anton: true }, since: callSince?.() || 0 });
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
    /** The feed card of the last request planned here: the server's srv-1 hand-over to Anton joins it. */
    lastGoal() { return lastGoalId; },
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
    /** A line the voice said, as said. */
    said(line) {
      const text = String(line || '').trim();
      if (text) voiceSaid = { text: text.slice(0, 600), at: Date.now() };
    },
    /** What the person is saying, as the transcript comes: a switch said plainly goes up once it stops moving. */
    partial(soFar) {
      clearTimeout(partialTimer);
      const said = String(soFar || '').trim();
      if (said) noteSpoken(said);
      if (!said || said.length > MOVE_SAID_MAX) return;
      // v2: a stop on the partial transcript acts now, before the line ends and before any server routing.
      if (desktopRuntime?.() && saysStop(said)) {
        stoppedEarly = { at: Date.now(), said };
        lastStop = { at: Date.now(), said };
        stopEveryLane();
        if (isActive(task)) stopTask(task, 'Stopped: you said stop.', { heard: true });
        log?.({ intent: 'stop_task', local: true, quick: true, v2: true });
        return;
      }
      partialTimer = setTimeout(() => {
        // "Stop", as soon as it stops moving: the task ends before its next step, not after the pause that ends the line.
        if (isActive(task) && saysStop(said)) {
          stopTask(task, 'Stopped: you said stop.', { heard: true });
          log?.({ intent: 'stop_task', local: true, quick: true });
          return;
        }
        void quickSwitch(said);
      }, QUICK_SETTLE_MS);
    },
    /** One final segment of what the person said: a switch said plainly goes up; the rest is routed only while a task runs. */
    heard(utterance) {
      const said = String(utterance || '').trim();
      if (!said) return Promise.resolve({ tool: null });
      noteSpoken(said, true);
      if (tookForGrace(said)) { log?.({ intent: 'grace_heard', local: true }); return Promise.resolve({ tool: null }); }
      heardLately.push({ text: said, at: dictNow() });
      if (heardLately.length > 8) heardLately.shift();
      if (tookForDictation(said)) return Promise.resolve({ tool: null });
      // The step loop's late report keeps short once the person has moved on.
      stepLoop?.noteHeard?.();
      // P4: the conversation on the store (on the desktop): what the person said, for the planner and the feed.
      if (desktopRuntime?.()) void Promise.resolve(nav('store_write', { kind: 'utterance', by: 'conversation', text: said })).catch(() => null);
      clearTimeout(partialTimer);
      const before = recent.slice();
      recent.push(said);
      if (recent.length > 8) recent.shift();
      // v2: the line a partial stop was in is that stop, whole ("para, para ya, no sigas"): nothing routes it.
      const early = stoppedEarly;
      stoppedEarly = null;
      if (desktopRuntime?.() && (saysStop(said) || (early && Date.now() - early.at < STOP_HOLD_MS))) {
        stopEveryLane();
        if (isActive(task)) stopTask(task, 'Stopped: you said stop.', { heard: true });
        log?.({ intent: 'stop_task', local: true, v2: true });
        lastStop = { at: Date.now(), said };
        return Promise.resolve({ tool: 'stop_task', p: 1, rewritten: null });
      }
      // "Stop" ends a running task here and now, whatever it is doing and whatever GPT-Live or the router make
      // of it: its decision in flight is dropped with it (computerNav). The delegation that follows finds it routed.
      if (isActive(task) && saysStop(said)) {
        stopTask(task, 'Stopped: you said stop.', { heard: true });
        log?.({ intent: 'stop_task', local: true });
        const stopped = Promise.resolve({ tool: 'stop_task', p: 1, rewritten: null });
        routings.push({ at: Date.now(), said, used: false, result: stopped });
        while (routings.length > 8) routings.shift();
        onRouted?.();
        return stopped;
      }
      if (!isActive(task) && isGoBack(said)) {
        back = { at: Date.now(), went: goBack().catch(() => null) };
        log?.({ intent: 'go_back', local: true, task: false });
        return back.went.then(() => ({ tool: null }));
      }
      // v2: while a request runs or waits on the person's answer, what they say is for it, by GPT-Live's one
      // routing of their whole turn (the delegation): no fragment of it moves, switches or runs anything here.
      // The answer to the request's question goes to it now (20:48), with the result said when it comes, unless
      // GPT-Live's hand-back claims it first (then the result is that delegation's answer).
      const asked = desktopRuntime?.() && plan && !isActive(task) && !planning ? fresh(blocked) : null;
      const failedYet = desktopRuntime?.() && plan && !isActive(task) && !planning ? fresh(lastFailed) : null;
      // "Okay" to "A or B?" (03:34): no choice made, so no answer: the question again, once, briefly; then it waits.
      if (asked && offersChoice(asked.question) && isBareAck(said)) {
        const line = reAsk(asked, 'heard');
        if (line) tell(line, { source: 'v2-reask', priority: 1, question: true, said: brieflyAsked(asked.question), event: `v2-reask:${asked.at}`, stale: () => fresh(blocked) !== asked });
        answerHeard = { at: Date.now(), said, goal: asked.goal, going: Promise.resolve(narrated('Asked them again which one; waiting for their answer.')), claimed: false, told: false };
        return Promise.resolve({ tool: null });
      }
      const lookAgain = (asked || failedYet) && asksCheckAgain(said) && !namesOtherApp(asked || failedYet, said) ? asked || failedYet : null;
      if (lookAgain || (asked && answersQuestion(said, asked.question) && !namesOtherApp(asked, said))) {
        const at = Date.now();
        log?.({ intent: lookAgain ? 'v2_check_again_heard' : 'v2_answer_heard', local: true });
        const going = Promise.resolve(lookAgain ? checkAgain(lookAgain) : resumeWith(asked, said));
        const mine = { at, said, goal: (lookAgain || asked).goal, going, claimed: false, told: false };
        answerHeard = mine;
        void going.then((line) => {
          if (answerHeard !== mine || mine.claimed) return;
          const content = typeof line === 'string' ? line : line?.narrated ? '' : String(line?.text || '');
          if (!content.trim()) return;
          mine.told = true;
          tell(content, { source: 'v2-answer', priority: 2, event: `v2-answer:${at}`, stale: () => false });
        }).catch(() => {});
        return Promise.resolve({ tool: null });
      }
      if (desktopRuntime?.() && plan && !isActive(task) && (planning || fresh(blocked))) {
        log?.({ intent: 'held_for_request', local: true, running: Boolean(planning) });
        return Promise.resolve({ tool: null });
      }
      // The step loop holds the turn (running, or waiting on its question): the words go to it by the hand-over,
      // never to a quick step of their own (the owner's terminal call: "Press enter" ran here as a fast step, failed,
      // and its failure answered the yes meant for the run's question).
      if (stepLoop && !isActive(task) && (stepLoop.parked() || stepLoop.running())) {
        log?.({ intent: 'held_for_loop', local: true, parked: Boolean(stepLoop.parked()) });
        // Their words answer the run's question: it isn't asked again, queued or owed (the owner's 05:50 call).
        if (stepLoop.parked() && !asksAboutDone(said)) onAnswered?.();
        return Promise.resolve({ tool: null });
      }
      const ask = !isActive(task) ? desktopAsk(said) : null;
      if (ask) return toDesktop(ask).then(() => ({ tool: null }));
      if (desktopRuntime?.() && !isActive(task)) {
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
      const quickly = quickSwitch(said).finally(() => { quick = { said: '', moved: Promise.resolve(null) }; });
      if (!isActive(task)) return quickly.then(() => ({ tool: null }));
      const working = task;
      // The router's verdict still lands after a quick switch: the same app is a no-op (switchTask), another verdict overrides it.
      const routed = quickly.then((moved) => routeIntent({ utterance: said, recent: before, task: working }, { decide, endCall, log, findApp, apps: runningApps, back: () => goBack({ take: true }) })
        .then((verdict) => {
          // The router moved the task ("go to my terminal"): the person is to stay there.
          if (verdict?.tool === 'switch_to' && working.get().objective.app) movedTo(String(working.get().objective.app));
          // ENG-5836 (the owner's 17:03 call): an answer to the task's question is answered out loud, even when
          // GPT-Live hands nothing over; an acknowledgement, so it drops if the call just said one.
          if (verdict?.tool === 'append_to_objective') tell?.(sayLine(HELP_TAKEN_LINE, { ifQuiet: true }), { source: 'task-help', priority: 2, said: HELP_TAKEN_LINE, ack: true, event: `${working.get().id}:help:${Date.now()}`, stale: () => !isActive(working) });
          return verdict?.tool ? verdict : moved || verdict;
        }));
      routings.push({ at: Date.now(), said, used: false, result: routed.catch(() => ({ tool: null })) });
      while (routings.length > 8) routings.shift();
      onRouted?.();
      return routed;
    },
    /** The operator's open_app: with no task going, main brings the app's window up (the one used
        last, on whatever desktop) and it stays; open_app only where main can't (control off, an
        older main). With a task going, open_app as before. The tool's answer. */
    async openApp(name) {
      let asked = String(name || '').trim();
      if (!asked || isActive(task)) return openApp?.(asked);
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
    /** The running task, compact, for the operator's request (task_state), or null. */
    state: () => (isActive(task) ? compactState(task.get()) : null),
    /** The app a line said plainly brought up at or after `since` (ms), when it is not `name`; '' otherwise.
        "Slack… no, Chrome… back to Terminal": the operator's open_app for the older words must not undo the last. */
    movedSince(since, name) {
      if (!lastMove.app || lastMove.at < since) return '';
      return plainWords(lastMove.app) === plainWords(name) ? '' : lastMove.app;
    },
    current: () => task,
    /** A short command main ran from these words just now (fast_step): a promise of its line, which the
        operator's answer is; null when there is none (and its promise's null: main didn't take it). */
    fastAnswer(request) {
      if (isActive(task) || !fast.at || Date.now() - fast.at >= HELP_ANSWER_MS) return null;
      if (likeness(fast.said, String(request || '')) < 0.5) return null;
      const pending = fast.went;
      fast = { at: 0, said: '', went: Promise.resolve(null) };
      return pending.then((r) => (r?.handled ? fastLine(r) : null));
    },
    /** Whether anything runs here now: a plan or its step, Anton's desktop request, or the computer task. */
    pending: () => Boolean(planning) || antonRuns.size > 0 || Boolean(task && isActive(task)),
    /** The request epoch (requestGroups: it moves on with a stop or a new request); 0 without v2. */
    epoch: () => groups?.epoch() ?? 0,
    /** The person's stop (the menu bar, a takeover, the widget's Stop): the task ends, the call goes on. */
    stop(note = 'Stopped by the person.') {
      // The Stop control or a takeover (main's stop_task), never words: logged, and said as such.
      if (planning) { planning.stopped = 'control'; void Promise.resolve(nav('stop_actions', {})).catch(() => null); }
      stopAnton('control');
      stepLoop?.stop();
      onStop?.();
      log?.({ intent: 'stop_task', by: 'control', task: Boolean(task && isActive(task)), plan: Boolean(planning) });
      if (task && isActive(task)) stopTask(task, note);
    },
    /** The call ended: the task stops with it, and so does any computer run (a run waiting on its question never
     * takes the next call's words). */
    end() {
      clearTimeout(partialTimer);
      // Nothing of this call's runs or dictation is kept for the next one (the owner's 04:54 call: a run from the call
      // before took the new call's requests); a dictation open now ends with no text, so nothing is typed after.
      if (dictation) { dictation.parts.length = 0; dictation.end(); }
      dictated = null;
      heardLately.length = 0;
      if (stepLoop?.reset) stepLoop.reset();
      else stepLoop?.stop();
      if (task && isActive(task)) stopTask(task, 'The call ended.');
      release();
    },
  };
  return self;
}
