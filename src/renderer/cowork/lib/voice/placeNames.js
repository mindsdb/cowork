// The place a person names, among the labels seen (ENG-5836, the owner's 18:33 call: "daily dot" for
// acme_daily_stats). The same rules as the server's resolver (cowork-server voice_v2.resolve_place,
// draft.12), checked against the same fixtures (tests/voice-computer/recorded/place_names.json).

import { CHAT_APPS } from '../../../../shared/voice-risky-actions';
export const PLACE_MIN_SCORE = 0.5;
export const PLACE_MARGIN = 0.25;
export const PLACE_FUZZY = 0.8;
export const PLACE_MIN_TOKEN = 4;

const APP_WORDS = ['slack', 'teams', 'microsoft', 'discord', 'messages'];
// Words that never name a place: articles, the kind of place, where it is, and how people say a help answer.
const STOP = new Set([
  'the', 'a', 'an', 'my', 'our', 'channel', 'chat', 'dm', 'room', 'group', 'in', 'on', 'to', 'it', 'its', 's', 'is', 'not', 'of',
  'left', 'right', 'side', 'sidebar', 'nav', 'navigation', 'there', 'see', 'you', 'should', 'be', 'mine', 'underscore', 'dash',
  'hash', 'called', 'named', 'one', 'that', 'this', 'just', 'under', 'top', 'bottom', 'and', 'then', 'for', 'about', ...APP_WORDS,
]);

/** A place's words: lower case, split on anything not a letter or digit, without the stop words. */
export function placeTokens(text) {
  return String(text || '').toLowerCase().slice(0, 2000).split(/[^0-9a-z]+/).filter((t) => t && !STOP.has(t));
}

/* difflib.SequenceMatcher(None, a, b).ratio(): twice the matched characters over both lengths (Ratcliff/Obershelp). */
function matched(a, b) {
  if (!a.length || !b.length) return 0;
  let best = 0;
  let ai = 0;
  let bi = 0;
  for (let i = 0; i < a.length; i += 1) {
    for (let j = 0; j < b.length; j += 1) {
      let k = 0;
      while (i + k < a.length && j + k < b.length && a[i + k] === b[j + k]) k += 1;
      if (k > best) { best = k; ai = i; bi = j; }
    }
  }
  if (!best) return 0;
  return best + matched(a.slice(0, ai), b.slice(0, bi)) + matched(a.slice(ai + best), b.slice(bi + best));
}
export const ratio = (a, b) => (a.length + b.length ? (2 * matched(a, b)) / (a.length + b.length) : 1);

function tokenMatch(a, b) {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= PLACE_MIN_TOKEN && long.startsWith(short)) return true;
  return Math.min(a.length, b.length) >= PLACE_MIN_TOKEN && ratio(a, b) >= PLACE_FUZZY;
}

/**
 * The label `spoken` names among `labels`: {label}, or {ask: [a, b]} when two fit as well, or {} when none does.
 * An exact match wins; else by the share of the spoken words a label has (equal, a prefix of 4+ letters, or a
 * close spelling), with a clear margin; ties by the best share, then the fewest other words, then the first seen.
 */
export function resolvePlace(spoken, labels) {
  const words = placeTokens(spoken);
  if (!words.length) return {};
  const seen = new Map();
  for (const label of labels || []) {
    const toks = label && !seen.has(label) ? placeTokens(label) : [];
    if (toks.length) seen.set(label, toks);
  }
  const exact = [...seen.entries()].filter(([, toks]) => toks.join(' ') === words.join(' ')).map(([label]) => label);
  if (exact.length === 1) return { label: exact[0] };
  const scored = [];
  [...seen.entries()].forEach(([label, toks], i) => {
    const { hit, used } = placeHits(words, toks);
    const score = hit.filter(Boolean).length / words.length;
    if (score >= PLACE_MIN_SCORE && words.some((w, k) => hit[k] && w.length >= PLACE_MIN_TOKEN)) scored.push({ score, cover: used.size / toks.length, n: toks.length, i, label });
  });
  // The best share, then the most of the label said, the fewest words, the first seen.
  scored.sort((x, y) => y.score - x.score || y.cover - x.cover || x.n - y.n || x.i - y.i);
  if (!scored.length) return {};
  // One clearly best goes: by the share of the spoken words, else by how much of the label they cover (#1471 draft.12).
  if (scored.length === 1 || scored[0].score - scored[1].score >= PLACE_MARGIN || scored[0].cover - scored[1].cover >= PLACE_MARGIN) return { label: scored[0].label };
  return { ask: [scored[0].label, scored[1].label] };
}

const joinedMatch = (pair, t) => pair.length >= PLACE_MIN_TOKEN && (pair === t || (t.length >= PLACE_MIN_TOKEN && ratio(pair, t) >= PLACE_FUZZY));
/* Which spoken words a label has, and which of its words were said. Words run together count either way (#1485
   2c36d1b80, the owner's 03:33 call): two spoken words as one of the label's ("acme hub" is "acmehub"), and two of
   the label's as one spoken word ("acmehub" is "acme_hub"). */
function placeHits(words, toks) {
  const hit = words.map(() => false);
  const used = new Set();
  words.forEach((w, i) => {
    toks.forEach((t, j) => { if (tokenMatch(w, t)) { hit[i] = true; used.add(j); } });
    if (i + 1 < words.length) {
      toks.forEach((t, j) => { if (joinedMatch(w + words[i + 1], t)) { hit[i] = true; hit[i + 1] = true; used.add(j); } });
    }
    for (let j = 0; j + 1 < toks.length; j += 1) {
      if (joinedMatch(toks[j] + toks[j + 1], w)) { hit[i] = true; used.add(j); used.add(j + 1); }
    }
  });
  return { hit, used };
}

// A control whose label starts so does something to a place ("Channel details for #x", "Mute x"): not the place.
const PLACE_ACTION_START = /^(?:channel details|details|conversation details|open|close|mute|unmute|add|remove|leave|join|invite|edit|more|show|hide|view|search|start|new|jump|star|copy|share|call|huddle|notifications?|settings|members?|pin|unpin)\b/i;

/** The place a sidebar or switcher row names, or '' when the label isn't one (the server's place_name, draft.12):
 * message text (a sentence, quotes, a cut "…"), a button that acts on a place, anything over six words. "x, 3 unread" is x. */
export function placeName(label) {
  const text = String(label || '').split(/\s+/).filter(Boolean).join(' ');
  if (!text || text.includes('…') || text.endsWith('...') || /["“”?!]/.test(text) || PLACE_ACTION_START.test(text)) return '';
  const name = text.split(', ')[0];
  const n = placeTokens(name).length;
  return n > 0 && n <= 6 && name.length <= 80 ? name : '';
}

// ENG-5836, the owner's 19:42 call: a place named in a chat app, checked on arrival, and asked about by its closest rows.
// The chat apps: one list with main's send guard (src/shared/voice-risky-actions.ts).
export { CHAT_APPS };
export const isChatApp = (app) => CHAT_APPS.some((a) => a.toLowerCase() === String(app || '').trim().toLowerCase() || (a === 'Microsoft Teams' && /^teams$/i.test(String(app || '').trim())));
// The roles a place is never (the server's _NOT_PLACE_ROLES, #1471 0aaa33da7): fields, the menu bar, window buttons.
export const NOT_PLACE_ROLES = new Set(['textfield', 'textarea', 'searchfield', 'securetextfield', 'menubar', 'menubaritem', 'window_button', 'scrollbar', 'slider', 'image', 'valueindicator']);
const role = (e) => String(e?.role || '').toLowerCase().replace(/\s+/g, '');
/** The labels of the controls a place could be (given.stage.elements): any labeled one that isn't a field and the like. */
export function placeLabels(given) {
  const out = [];
  const keys = new Set();
  for (const e of (given?.stage?.elements) || []) {
    if (NOT_PLACE_ROLES.has(role(e)) || !e.label || e.enabled === false) continue;
    const name = placeName(String(e.label));
    const key = placeTokens(name).join(' ');
    // One per place: a channel and its details button are one.
    if (name && !keys.has(key)) { keys.add(key); out.push(name); }
  }
  return out;
}

// "the daily stats channel", "the channel named X", "the channel that says X", "go to X": up to five words.
const NAME = "#?[\"“]?([\\p{L}\\p{N}][\\p{L}\\p{N}_.-]*(?:[ -][\\p{L}\\p{N}][\\p{L}\\p{N}_.-]*){0,4}?)[\"”]?";
const END = "(?= and | then | to | in (?:slack|teams|microsoft teams|discord)\\b|[,.!?]|$)";
const PLACE_PATTERNS = [
  new RegExp(`\\b(?:channel|chat|dm|conversation|room)\\s+(?:that(?:'s| is)? (?:says|called|named)|which says|that says|named|called)\\s+${NAME}${END}`, 'iu'),
  // The owner's 03:33 call: "a channel there call daily stats or something like that", "the channel about payments".
  new RegExp(`\\b(?:channel|chat|dm|conversation|room)\\s+(?:there\\s+)?(?:called|named|call|about)\\s+${NAME}(?= or something| or so\\b| and | then | to | in (?:slack|teams|microsoft teams|discord)\\b|[,.!?]|$)`, 'iu'),
  new RegExp(`\\b(?:the|my)\\s+${NAME}\\s+(?:channel|chat|dm|conversation|room)\\b`, 'iu'),
  new RegExp(`\\b(?:channel|chat|dm)\\s+${NAME}${END}`, 'iu'),
  new RegExp(`\\b(?:go(?:ing)? (?:in)?to|open|jump to|switch to|head to|take me to|navigate to)\\s+(?:the |my )?${NAME}(?: channel| chat| dm)?${END}`, 'iu'),
];
const NOT_A_PLACE = new Set(['slack', 'teams', 'microsoft teams', 'discord', 'it', 'there', 'that', 'this', 'that channel', 'this channel', 'home', 'the app', 'app']);

/** The place the words name in a chat app, as spoken ("daily stats"), or ''. The app's own name is never a place. */
export function spokenPlace(text) {
  const words = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  for (const re of PLACE_PATTERNS) {
    for (const piece of words.split(/(?<=[.!?])\s+/)) {
      const m = piece.match(re);
      const name = m ? m[1].replace(/^(?:the|my)\s+/i, '').replace(/[.,!?]+$/, '').trim() : '';
      if (name && !NOT_A_PLACE.has(name.toLowerCase()) && placeTokens(name).length) return name;
    }
  }
  // "Daily stats. Acme Daily Stats. Go to that channel": the last short name said before "that channel".
  if (THAT_PLACE.test(words)) {
    const before = words.slice(0, words.search(THAT_PLACE)).split(/[.!?]+\s*/).map((x) => x.trim()).filter(Boolean);
    const name = [...before].reverse().find((x) => x.split(/\s+/).length <= 5 && !VERB.test(x) && placeTokens(x).length);
    if (name) return name;
  }
  return '';
}
const THAT_PLACE = /\b(?:go(?:ing)? (?:in)?to|open|jump to|switch to|take me to)\s+(?:that|this)\s+(?:channel|chat|dm|one|place)\b/i;
const VERB = /\b(?:go|open|read|tell|summari[sz]e|check|can|could|please|what|how|is|are|was|did|didn't|do|show|find)\b/i;

/** Whether the window is that place: its title, or a heading, has every word of the label (else of the spoken name). */
export function arrivedAt(given, label, spoken) {
  const want = placeTokens(label || spoken);
  if (!want.length) return false;
  const stage = given?.stage || {};
  const shown = [stage.window, ...((stage.elements || []).filter((e) => ['heading', 'header'].includes(role(e))).map((e) => e.label))];
  // The resolver's matching: "acme hub" is "acmehub", either way. The app's own name never counts (a stop word).
  return shown.some((text) => {
    const toks = placeTokens(text);
    return toks.length > 0 && placeHits(want, toks).hit.every(Boolean);
  });
}

/** The rows closest to what was said, best first (at most `most`): for one question, never a silent pick. */
export function closestPlaces(spoken, labels, most = 2) {
  const words = placeTokens(spoken);
  if (!words.length) return [];
  const seen = [...new Set((labels || []).filter(Boolean))].map((label) => ({ label, toks: placeTokens(label) })).filter((x) => x.toks.length);
  const scored = seen.map((x, i) => {
    const best = words.map((w) => Math.max(0, ...x.toks.map((t) => (tokenMatch(w, t) ? 1 : ratio(w, t)))));
    return { label: x.label, score: best.reduce((a, b) => a + b, 0) / words.length, top: Math.max(...best), i };
  }).filter((x) => x.top >= 0.6);
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  return scored.slice(0, most).map((x) => x.label);
}
/** A label as said out loud: "acme_daily_stats" is "acme daily stats". */
export const sayLabel = (label) => String(label || '').replace(/^#/, '').replace(/[_-]+/g, ' ').trim();
