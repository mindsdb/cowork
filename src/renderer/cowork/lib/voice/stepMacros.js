/*
 * Step-by-step mode (ENG-5770, the owner's catalog "Voice computer control: step-by-step instruction catalog"):
 * one spoken instruction is one named macro with its params (tests/voice-computer/recorded/step_macros.json,
 * step-macros.1, agreed with cowork-server's picker). The server picks; this file runs it:
 *   1. bring the place up (switch to the app, unminimize; our own windows are never the target),
 *   2. run the macro's fixed steps (catalog actions, always on the visible lane: in front of the person, as if
 *      they used the mouse and keyboard themselves; only work handed to Anton runs in the background),
 *   3. check the effect by reading the screen again,
 *   4. say only what the check saw ("Typed MINURA; 3 results." / "The search box is open but empty.").
 * Call memory (last place, object, value, candidates, macro, offer, question, confirmed names) resolves "it",
 * "type it", "the other one", "again", "a bit more", corrections and spellings.
 */
import { CHAT_APPS, ratio } from './placeNames.js';
import { isMessageBox, isTerminal, postsMessage } from '../../../../shared/voice-risky-actions';

// Our own windows: never a target, never left in front while acting on another app.
// The app's name is "Cowork" behind any brand word ("<Brand> Cowork"); the product name lives in shared/product-name.ts.
export const OWN_APPS = ['Electron', 'Cowork', 'Anton'];
export const isOwnApp = (app) => {
  const name = String(app || '').trim().toLowerCase();
  return OWN_APPS.some((a) => a.toLowerCase() === name) || / cowork$/.test(name);
};
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const lower = (s) => String(s || '').trim().toLowerCase();

/* ---------------------------------------------------------------- spelling and names */

const LETTER_WORDS = {
  ay: 'a', bee: 'b', be: 'b', see: 'c', cee: 'c', dee: 'd', ee: 'e', ef: 'f', eff: 'f', gee: 'g', aitch: 'h', eye: 'i', jay: 'j',
  kay: 'k', el: 'l', ell: 'l', em: 'm', en: 'n', oh: 'o', pee: 'p', cue: 'q', queue: 'q', ar: 'r', are: 'r', es: 's', ess: 's',
  tee: 't', you: 'u', vee: 'v', 'double-u': 'w', doubleu: 'w', ex: 'x', why: 'y', wye: 'y', zee: 'z', zed: 'z',
};
/**
 * Letters said one by one ("M I N U R A", "em eye en you ar ay", "M-I-N-U-R-A") joined into one word, upper case;
 * null when the words aren't a spelling (fewer than 3 letters in a row).
 */
export function joinSpelled(text) {
  const words = String(text || '').replace(/[.,]/g, ' ').split(/[\s-]+/).filter(Boolean);
  let best = [];
  let run = [];
  for (const w of words) {
    const l = w.length === 1 && /[a-z0-9]/i.test(w) ? w : LETTER_WORDS[w.toLowerCase()] || null;
    if (l) run.push(l);
    else { if (run.length > best.length) best = run; run = []; }
  }
  if (run.length > best.length) best = run;
  return best.length >= 3 ? best.join('').toUpperCase() : null;
}

/** A name's sound: consonant skeleton with common spellings folded ("Menorah", "Minura" -> "MNR"). */
export function soundKey(name) {
  let s = lower(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z]/g, '');
  if (!s) return '';
  s = s.replace(/^h(?=[aeiou])/, '');
  s = s.replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/q/g, 'k').replace(/x/g, 'ks').replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k')
    .replace(/z/g, 's').replace(/v/g, 'f').replace(/dg/g, 'j').replace(/gh/g, '').replace(/kn/g, 'n').replace(/wr/g, 'r');
  const first = s[0];
  const rest = s.slice(1).replace(/[aeiouyhw]/g, '');
  return (/[aeiouy]/.test(first) ? 'A' : first.toUpperCase()) + rest.toUpperCase().replace(/(.)\1+/g, '$1');
}

/* One name, as the server reads it (cowork-server voice_step name_tokens / name_key / same_name; the owner's 02:36
   call: "AcmeHub Daily Stats" said never matched "acmehub_daily_stats"). Whitespace runs collapsed; a row's trailing
   "(Channel)" / "(DM …)" off; a leading # @ or space off; accents off and case folded; split on space _ - . / and ·;
   tokens with no letter or digit dropped. The key joins the tokens with nothing between: two names are the same
   when their keys are, and not empty. */
const ROW_DESCRIPTOR = /\s*\((?:private |public )?(?:channel|dm|direct message|group dm|group)[^()]{0,40}\)\s*$/i;
const casefold = (x) => x.toLowerCase().replace(/ß/g, 'ss').replace(/ς/g, 'σ');
export function nameTokens(x) {
  const t = String(x ?? '').replace(/\s+/g, ' ').replace(ROW_DESCRIPTOR, '').replace(/^[#@ ]+/, '');
  return casefold(t.normalize('NFD').replace(/\p{Mn}/gu, '')).split(/[\s_\-./·]+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
}
/** The tokens with a space between (a name's words, for phrase matches). */
export const nameKey = (x) => nameTokens(x).join(' ');
/** The server's name_key: the tokens joined. */
export const nameJoined = (x) => nameTokens(x).join('');
/** The server's same_name. */
export const sameName = (a, b) => { const k = nameJoined(a); return Boolean(k) && k === nameJoined(b); };

/** How well a heard name fits a shown one, 0..1: spelling, or sound when the transcript misheard it. */
export function nameFit(heard, shown) {
  const fold = (x) => nameKey(String(x ?? '').replace(/'s\b/gi, ''));
  const h = fold(heard);
  const s = fold(shown);
  if (!h || !s) return 0;
  if (h === s) return 1;
  // Spaces, hyphens, underscores, dots, slashes and joined words are the same name ("acme hub payments" is
  // "acmehub_payments" and "acmehub-payments").
  const hs = h.replace(/ /g, '');
  const ss = s.replace(/ /g, '');
  if (hs && hs === ss) return 0.99;
  const words = s.split(' ').filter(Boolean);
  if (words.some((w) => w === h)) return 0.95;
  if (hs.length >= 4 && ss.startsWith(hs)) return 0.9;
  // Several names said ("dana and minura"): every one of them is in the label.
  const said = h.split(/[\s,]+/).filter((t) => t.length > 2 && !['and', 'the', 'with', 'con', 'chat', 'group', 'grupo', 'dm'].includes(t));
  if (said.length > 1 && said.every((t) => words.some((w) => w.startsWith(t)))) return 0.95;
  if (s.startsWith(h) && h.length >= 3) return 0.9;
  const spell = Math.max(ratio(h, s), ...words.map((w) => ratio(h, w)));
  const hk = soundKey(h);
  const sound = Math.max(...[s, ...words].map((w) => { const k = soundKey(w); if (!hk || !k) return 0; const r = ratio(hk, k); return Math.min(hk.length, k.length) < 3 ? (r === 1 ? 1 : 0) : r; }));
  return Math.max(spell, 0.92 * sound);
}

export const NAME_FIT = 0.72;

/* The owner's 16:34 call: a calendar's event chips are buttons whose label is long ("11:30am to 12pm, Acme Standup,
   Dana Example, Accepted, December 22, 2026"), so "click Acme Standup" found nothing. A label that holds the name said
   as a whole phrase matches; with several, today's comes first, and the one on now when the person said "right now". */
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const phraseOf = (x) => ` ${lower(x).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
const minutesOf = (h, m, ap) => ((Number(h) % 12) + (/p/i.test(ap || '') ? 12 : 0)) * 60 + Number(m || 0);
/** Whether a label says the given day ("December 22", "22 December", "today"). */
export function saysDay(label, at) {
  const t = phraseOf(label);
  const d = new Date(at);
  const month = MONTHS[d.getMonth()];
  const day = d.getDate();
  return t.includes(' today ') || t.includes(` ${month} ${day} `) || t.includes(` ${day} ${month} `) || t.includes(` ${month.slice(0, 3)} ${day} `);
}
/** Whether a label's time range ("11:30am to 12pm") holds the given moment. */
export function holdsTime(label, at) {
  const r = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:to|–|—|-)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i.exec(String(label || ''));
  if (!r) return false;
  const end = minutesOf(r[4], r[5], r[6]);
  let start = minutesOf(r[1], r[2], r[3] || r[6]);
  if (start > end) start -= 12 * 60;
  const d = new Date(at);
  const now = d.getHours() * 60 + d.getMinutes();
  return now >= start && now < end;
}
/**
 * The elements whose label holds the name said as a whole phrase, best first: [{n, name, score}]. Only labels longer
 * than the name (an exact name is matched as before); controls before plain text.
 */
export function phraseHits(said, elements, { words = '', at = Date.now() } = {}) {
  const h = phraseOf(said);
  if (h.trim().length < 3) return [];
  const squashed = h.replace(/\s+/g, '');
  const now = /\b(?:right now|now|currently|happening|on now|this one|ongoing)\b/i.test(words);
  const today = now || /\btoday\b/i.test(words);
  const hits = (elements || []).filter((e) => typeof e.n === 'number' && e.name && phraseOf(e.name).length > h.length
    && (phraseOf(e.name).includes(h) || (squashed.length >= 6 && phraseOf(e.name).replace(/\s+/g, '').includes(squashed))));
  const controls = hits.filter((e) => !/statictext|^text$|heading/i.test(e.role || ''));
  return (controls.length ? controls : hits)
    .map((e, i) => ({ n: e.n, name: e.name, i, score: (saysDay(e.name, at) ? (today ? 2 : 1) : 0) + (now && holdsTime(e.name, at) ? 2 : 0) }))
    .sort((a, b) => b.score - a.score || a.i - b.i);
}

/* The owner's 15:25 call: the switcher was read before its suggestions came in, then the step got lost. After typing
   into a quick switcher or a search box, the list is read once it has come and settled: non-empty and the same on
   two reads a beat apart, or what it shows when the time is up. */
export const LIST_SETTLE = { gapMs: 150, maxMs: 2500 };
/**
 * Reads until a list settles: read() -> screen, rowsOf(screen) -> string[]. Returns {screen, rows} of the last read:
 * the settled list, or what showed when maxMs passed (empty when nothing came).
 */
export async function waitForList(read, rowsOf, { gapMs = LIST_SETTLE.gapMs, maxMs = LIST_SETTLE.maxMs, wait = (ms) => new Promise((r) => { setTimeout(r, ms); }) } = {}) {
  let prev = null;
  let waited = 0;
  for (;;) {
    const screen = await Promise.resolve(read()).catch(() => null);
    const rows = screen ? rowsOf(screen) : [];
    const key = JSON.stringify(rows);
    if (rows.length && key === prev) return { screen, rows };
    prev = key;
    if (waited >= maxMs) return { screen, rows };
    await wait(gapMs);
    waited += gapMs;
  }
}

/* Keys that bring up an app's Help: never pressed by a step that wasn't asked for them (15:25: a failed click opened
   Slack's Help dialog). */
const HELP_KEYS = /^(?:f1|help|shift\+\/|(?:cmd|ctrl)\+(?:shift\+)?(?:\?|\/))$/i;
export const opensHelp = (a) => (a?.kind === 'key.press' && HELP_KEYS.test(String(a.args?.combo || '').replace(/\s+/g, '')))
  || (a?.kind === 'key.type' && String(a.args?.text || '').trim() === '?')
  || (/^(?:element\.press|pointer\.click)$/.test(String(a?.kind || '')) && /^help$/i.test(String(a.target?.label || '').trim()));

/* A request sentence handed over as the name to look for ("Open the Acme channel from the visible list"): never typed
   into a query. The name it carries, when it plainly does ("the X channel", a quoted name); else null (ask). */
const INSTRUCTION = /^(?:please\s+)?(?:open|go|click|select|press|switch|navigate|take|show|find|search|pick|choose|jump)\b/i;
export function nameFromInstruction(text) {
  const t = String(text || '').trim();
  const words = t.split(/\s+/).filter(Boolean);
  if (!INSTRUCTION.test(t) || words.length < 4) return { instruction: false, name: t };
  const quoted = /["“']([^"”']{2,80})["”']/.exec(t)?.[1];
  if (quoted) return { instruction: true, name: quoted.trim() };
  const kind = /\b(?:the|a)\s+(.+?)\s+(?:channel|dm|conversation|chat|thread|group)\b/i.exec(t)?.[1];
  if (kind && kind.split(/\s+/).length <= 5 && !/\b(?:visible|list|result|search|slack)\b/i.test(kind)) return { instruction: true, name: kind.trim() };
  return { instruction: true, name: null };
}
/**
 * The shown name a heard one means (screen context first): {name, fit, others} or null. A confirmed name in the
 * call wins over the screen; two equally close names come back as `others` so the line can name both.
 */
export function matchName(heard, shown, confirmed = [], opts = {}) {
  const several = opts.group || /,|\band\b|\by\b|group|grupo/i.test(String(heard || ''));
  const pool = [...new Set([...(confirmed || []), ...(shown || [])].filter(Boolean))].filter((n) => several || !String(n).includes(','));
  const scored = pool.map((n, i) => ({ name: n, fit: nameFit(heard, n) + ((confirmed || []).includes(n) ? 0.05 : 0), i }))
    .filter((x) => x.fit >= NAME_FIT).sort((a, b) => b.fit - a.fit || a.i - b.i);
  if (!scored.length) return null;
  // A name said that is a whole word of only one shown name ("Dana" in "Dana Example") is that one: a name that only
  // sounds or spells like it ("Donna", "Dan") is no second choice to ask about.
  const said = nameKey(String(heard || '').replace(/'s\b/gi, ''));
  const literal = scored.filter((x) => said && nameKey(x.name).split(' ').includes(said));
  if (literal.length === 1 && literal[0] === scored[0]) return { name: scored[0].name, fit: Math.min(1, scored[0].fit), others: [] };
  return { name: scored[0].name, fit: Math.min(1, scored[0].fit), others: scored.slice(1).filter((x) => scored[0].fit - x.fit < 0.05).map((x) => x.name) };
}

/* A list that marks the letters typed (Slack's switcher shows "Mi" apart from "ndsHub Daily Stats", the owner's 22:40
   call): read as text, each name comes in two pieces; the typed piece is joined back to the one after it. */
export function joinHighlighted(rows, typed) {
  const t = lower(String(typed || '').replace(/^[#@]/, ''));
  if (!t) return rows;
  const out = [];
  for (let i = 0; i < rows.length; i += 1) {
    const r = String(rows[i]);
    const next = rows[i + 1];
    if (lower(r.trim()) === t && next !== undefined && !lower(String(next)).startsWith(t)) { out.push(`${r.trim()}${next}`); i += 1; } else out.push(r);
  }
  return out;
}

/** Whether the screen shows the place a name names: the window's title or the conversation's header fits it. */
export function placeShown(screen, name) {
  const heard = String(name || '').replace(/\b(?:channel|canal|dm|chat|conversation)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  if (!heard || !screen) return false;
  const header = conversationName(screen);
  const title = String(screen.window || '');
  // A title carries more than the name ("acme-daily-stats (Channel) - Example - Slack"): each of its parts.
  const parts = [header, ...title.split(/\s+[-–—|]\s+|\s*\(/)].map((x) => x.replace(/\)$/, '').trim()).filter(Boolean);
  return parts.some((x) => nameFit(heard, x) >= 0.85);
}

/* ---------------------------------------------------------------- call memory */

const TERMINAL_APP = /^(?:terminal|iterm2?|warp|ghostty|alacritty|kitty|wezterm|hyper|windows terminal|terminal lab)$/i;
const SHELLS = /^-?(?:zsh|bash|fish|sh|tcsh|ksh|login|pwsh|powershell|cmd)$/i;
/** A process runs in the front terminal: its window title names one that isn't the shell ("npm — node — 80×24"),
 *  or the window shows a running command (a fixture terminal marks it). */
export function terminalRunning(screen = {}) {
  if (!TERMINAL_APP.test(String(screen.app || '').trim())) return false;
  if ((screen.elements || []).some((e) => /^running:/i.test(String(e.name || '')))) return true;
  const parts = String(screen.window || '').split(/\s+[—–-]\s+/).map((x) => x.trim()).filter((x) => x && !/^\d+×\d+$|^\d+x\d+$/.test(x));
  // "user — zsh — 80×24": the middle part is the process (the first is the user or the folder).
  const proc = parts.length >= 2 ? parts[parts.length - 1] : '';
  return Boolean(proc) && !SHELLS.test(proc) && !/[/~]/.test(proc);
}
/* The owner's 05:33 call: the operator's goal `Type “ship it” into the currently open terminal prompt and submit it.`
   was typed whole, "into the …" and "and submit it" with it. The text to type is the payload only: the operator's
   own text (inputs) when it gave one, else the quoted words, else the words without where they go ("into the
   terminal prompt") or what comes after ("and submit it", "and press enter"): those are never typed, and
   submitting is a step of its own. */
const QUOTED = /[“"]([^“”"]{1,2000})[”"]|‘([^‘’]{1,2000})’|(?:^|\s)'([^']{1,2000})'(?=[\s.,!?;:]|$)/;
const THEN_ACT = /[\s,]+(?:and|then|y)\s+(?:then\s+)?(?:submit|send|press|hit|run|execute|enter|envía|envia|pulsa|ejecuta)\b.*$/i;
const WHERE_TO = /\s+(?:into|in|on|onto|inside|at|to|en)\s+(?:the|this|that|my|your|its|el|la)\s+(?:[\w’'-]+\s+){0,4}(?:prompt|terminal|field|box|window|chat|input|bar|editor|console|shell|tab|line|composer|area|document|doc|page|session|cell)\b.*$/i;
/** What a type step types: the payload only. `candidate`: the operator's own text (operate_computer's inputs). */
export function typePayload(text, { candidate = '' } = {}) {
  const given = String(candidate || '').trim();
  if (given) return given;
  const t = String(text ?? '');
  const q = QUOTED.exec(t);
  if (q) return q[1] ?? q[2] ?? q[3];
  let x = t.replace(THEN_ACT, '');
  x = x.replace(WHERE_TO, '');
  return x === t ? t : x.replace(/[\s.,;:!]+$/, '');
}

/** The code editor's command palette is open: its quick-input field has the focus. */
export function paletteOpen(screen = {}) {
  if (!/^(?:code|visual studio code|vs ?code|cursor|vscode lab)$/i.test(String(screen.app || '').trim())) return false;
  const f = (screen.elements || []).find((e) => e.focused);
  return Boolean(f) && (/command palette|type the name of a command|quick input/i.test(`${f.name || ''} ${f.placeholder || ''}`) || String(f.value ?? '').startsWith('>'));
}
/** A mail draft with something in it is on screen: a Send button beside a To, Subject or body field that holds text
 * (step-macros.9 context draft: closing its tab or window discards it, so the picker asks first). */
export function draftOpen(screen = {}) {
  const els = screen.elements || [];
  if (!els.some((e) => /button/i.test(e.role || '') && /^send(?: now)?$/i.test(String(e.name || '').trim()))) return false;
  return els.some((e) => /^(?:to|cc|bcc|subject|body|message body|message)$/i.test(String(e.name || '').trim()) && /text|field|area|combo/i.test(e.role || '') && String(e.value ?? '').trim());
}

/** The conversation in view: its heading; on a web page whose heading reads as plain text, the one text that repeats
 * a conversation's entry in the list (the header over the messages names the open conversation). '' when none. */
export function conversationName(screen) {
  const els = screen?.elements || [];
  const entries = new Set(els.filter((e) => /button|row|link/i.test(e.role || '')).map((e) => lower(e.name)).filter(Boolean));
  const echoes = [...new Set(els.filter((e) => /statictext/i.test(e.role || '') && entries.has(lower(e.name))).map((e) => e.name))];
  return String(els.find((e) => e.role === 'heading')?.name || (echoes.length === 1 ? echoes[0] : '')).replace(/^#\s*/, '#');
}

/* Writing for the person (the owner: text to type that they didn't dictate goes to their model, with context). What
   the model sees: the app and field, who it goes to, the text in view (the thread or the message replied to, its
   last lines, each trimmed), the draft so far, the language; never logged. */
const COMPOSE_LINES = 15;
const COMPOSE_LINE_CHARS = 300;
const COMPOSE_MOST_MS = 15000;
export function composeContext(screen, p = {}, said = '') {
  const els = screen?.elements || [];
  const controls = new Set(els.filter((e) => !/statictext/i.test(e.role || '')).map((e) => lower(e.name)));
  const thread = els.filter((e) => /statictext/i.test(e.role || '') && String(e.name || '').trim() && !controls.has(lower(e.name)))
    .map((e) => String(e.name).trim().slice(0, COMPOSE_LINE_CHARS)).slice(-COMPOSE_LINES);
  const field = p.field ? els.find((e) => same(e.name, p.field)) || fieldByWords(screen, p.field) : els.find((e) => e.focused && /text|area|field|combo/i.test(e.role || ''));
  const c = p.compose && typeof p.compose === 'object' ? p.compose : {};
  return {
    instruction: String(c.instruction || said || '').slice(0, 1000),
    app: screen?.app || '', window: screen?.window || '', field: field?.name || p.field || '',
    to: String(c.to || conversationName(screen) || ''), thread, draft: String(field?.value ?? '').slice(0, 2000),
    ...(c.lang ? { lang: c.lang } : {}), ...(c.kind ? { kind: c.kind } : {}), ...(c.topic ? { topic: c.topic } : {}),
  };
}

/** An event editor in view (a title field and a guests field): its title and the guests it lists, the plain text
 * after the guests field up to the next control (its suggestions are options, not guests). Null otherwise. */
export function eventOpen(screen = {}) {
  const els = screen.elements || [];
  const isField = (e) => /text|field|area|combo/i.test(e.role || '');
  const title = els.find((e) => isField(e) && /^(?:add )?title$/i.test(String(e.name || '').trim()));
  const at = els.findIndex((e) => isField(e) && /^(?:add )?guests?$/i.test(String(e.name || '').trim()));
  if (!title || at < 0) return null;
  const guests = [];
  for (const e of els.slice(at + 1)) {
    if (!/statictext|option/i.test(e.role || '')) break;
    if (/statictext/i.test(e.role || '') && String(e.name || '').trim()) guests.push(String(e.name).trim());
  }
  return { title: String(title.value ?? '').trim(), guests: [...new Set(guests)].slice(0, 20) };
}

const NAMES_MOST = 200;
const LABEL_MOST = 120;
/* The names a request sends: the window's, in order, each once and trimmed, then the windows' titles; past
   NAMES_MOST, plain text gives way to controls (the owner's 16:34 call: the calendar's event chips were cut). */
// A field said shorter than the screen names it ("the title" for "Title box", "notes" for "Speaker notes"): the one
// text field whose name holds the words, when only one does.
function fieldByWords(screen, label) {
  const w = lower(label).replace(/^the\s+/, '');
  const hits = (screen?.elements || []).filter((e) => typeof e.n === 'number' && /text|field|area|combo/i.test(e.role || '') && !/statictext|^text$/i.test(e.role || '') && w && new RegExp(`(?:^|\\s)${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`, 'i').test(lower(e.name)));
  return hits.length === 1 ? hits[0] : null;
}
function screenNames(screen, wins) {
  const els = (screen.elements || []).filter((e) => e.name);
  const keep = els.length + wins.length > NAMES_MOST ? els.filter((e) => !/statictext|^text$|^cell$|gridcell|image/i.test(e.role || '') || e.focused) : els;
  const titles = wins.filter((w) => !w.minimized && !isOwnApp(w.app)).map((w) => w.title);
  return [...new Set([...keep.map((e) => String(e.name).slice(0, LABEL_MOST)), ...titles].filter(Boolean))].slice(0, NAMES_MOST);
}
/** The window's controls for a consult: role and label, long labels trimmed (the model picks from what is there). */
export function actionableElements(screen = {}) {
  return (screen.elements || []).filter((e) => e.name && !/statictext|^text$|image|group|scrollarea|splitter/i.test(e.role || ''))
    .slice(0, 250).map((e) => ({ role: e.role || '', label: String(e.name).slice(0, LABEL_MOST) }));
}

/** One call's memory for step-by-step mode; the request block step-macros.1 sends the picker. */
export function createStepMemory() {
  const m = { last_place: null, last_object: null, last_value: '', candidates: [], last_macro: null, offer: null, question: null, confirmed_names: [], aliases: {}, typed: null, stopped: null, app_history: [], drafts: [] };
  return {
    get: () => m,
    request(say, screen = {}) {
      const wins = screen.windows || [];
      // A sentence that stopped before its words ("in the body write"): the next one is what to write there
      // (memory.pending_field, for that next request only).
      // So did one with the verb first and the field last ("can you put in the body", "escribe en el cuerpo").
      const before = String(m.said || '').trim();
      const pending = /\b(?:in|into|en)\s+(?:the\s+|el\s+|la\s+)?([\p{L}\p{N} ]{2,24}?)\s+(?:write|type|put|enter|escribe|pon)\s*[.,!?]*$/iu.exec(before)?.[1]
        || /\b(?:put|type|write|enter|escribe|pon|pone)\s+(?:it\s+|lo\s+)?(?:in|into|en)\s+(?:the\s+|el\s+|la\s+)?([\p{L}\p{N} ]{2,24}?)\s*[.,!?]*$/iu.exec(before)?.[1] || '';
      m.said = say;
      // A window seen holding a draft is remembered by its title: from another tab, "close the mail tab" still asks.
      if (screen.window && draftOpen(screen) && !m.drafts.includes(screen.window)) m.drafts = [...m.drafts, screen.window].slice(-10);
      else if (screen.window && (screen.elements || []).length && !draftOpen(screen)) m.drafts = m.drafts.filter((t) => t !== screen.window);
      // Our widgets: the screen's list when it has one, else the widget windows it shows.
      const widgetWins = wins.filter((w) => isOwnApp(w.app) && /^widget:/i.test(String(w.title || '')));
      const widgets = screen.widgets || widgetWins.map((w) => String(w.title).replace(/^widget:\s*/i, ''));
      const focused = (screen.elements || []).find((e) => e.focused);
      return {
        say,
        context: {
          front_app: screen.app || '',
          ...(screen.window ? { front_window: screen.window } : {}),
          ...(m.last_place ? { place: m.last_place } : {}),
          // A busy page (a calendar: its mini month, its day cells) holds more than 80 names: its controls are kept.
          screen_names: screenNames(screen, wins),
          apps: [...new Set([...(screen.apps || []), ...wins.map((w) => w.app)].filter((a) => a && !isOwnApp(a)))].slice(0, 40),
          windows: wins.filter((w) => !isOwnApp(w.app)).map((w) => ({ app: w.app, title: w.title, ...(w.desktop ? { desktop: w.desktop } : {}), ...(w.minimized ? { minimized: true } : {}) })).slice(0, 40),
          ...(focused ? { focused: focused.name, value: String(focused.value ?? '') } : {}),
          // step-macros.7 apps: a process running in the front terminal ("stop it" is ctrl+c), and the editor's
          // command palette open (what is said next is a command).
          ...(terminalRunning(screen) ? { running: true } : {}),
          ...(paletteOpen(screen) ? { palette_open: true } : {}),
          ...(draftOpen(screen) || (screen.window && m.drafts.includes(screen.window)) ? { draft: true } : {}),
          ...(eventOpen(screen) ? { event: eventOpen(screen) } : {}),
          widgets, widgets_shown: screen.widgets_shown || widgetWins.filter((w) => !w.minimized).map((w) => String(w.title).replace(/^widget:\s*/i, '')),
          ...(screen.widgets_minimized?.length ? { widgets_minimized: screen.widgets_minimized } : {}),
          ...(isOwnApp(screen.app) && /^widget:/i.test(String(screen.window || '')) ? { ours_front: 'widget' } : {}),
          memory: {
            last_place: m.last_place, last_object: m.last_object, last_value: m.last_value, candidates: m.candidates,
            // The offer as the contract has it: what was offered (a macro or the words said), never our place for it.
            last_macro: m.last_macro, offer: m.offer?.say ? { say: m.offer.say } : m.offer ? { macro: m.offer.macro, params: m.offer.params } : null, question: m.question, confirmed_names: m.confirmed_names, app_history: m.app_history,
            ...(pending ? { pending_field: pending.trim().toLowerCase() } : {}),
          },
        },
      };
    },
    /** The app that was in front before another came up, newest last: where "go back" goes. */
    left(app) { if (app && !isOwnApp(app)) m.app_history = [...m.app_history.filter((a) => a !== app), app].slice(-10); },
    // Our own app is never a place, except our widget window ("widget: …"), which widget steps go to.
    place(p) { if (p?.app && (!isOwnApp(p.app) || /^widget:/i.test(String(p.window || '')))) m.last_place = { ...p }; },
    value(v) { if (v) m.last_value = String(v); },
    confirm(name, heard) { if (name && !m.confirmed_names.includes(name)) m.confirmed_names = [...m.confirmed_names, name].slice(-20); if (name && heard) m.aliases = { ...m.aliases, [lower(heard)]: name }; },
    set(patch) { Object.assign(m, patch); },
  };
}

/* ---------------------------------------------------------------- the macro table */

const M = (os) => (os === 'win' ? 'ctrl' : 'cmd');
const key = (combo, n = 1) => Array.from({ length: Math.max(1, Math.min(20, n)) }, () => ({ kind: 'key.press', args: { combo } }));
// What can't move a window between desktops: a PC (no app may), and "every desktop" on a Mac (the Dock's own menu).
// A Mac moves one to desktop N as a person does: held by its title bar while the desktop changes (window.to_desktop).
const cantMoveToDesktop = (p, c) => (c.os === 'win' ? "I can't move a window to another desktop; Task View (Win+Tab) lets you drag it there."
  : p.all ? "I can't put a window on every desktop; its Dock menu has Options, All Desktops." : !p.n ? 'Which desktop should it go to?' : null);
const press = (label, role) => ({ kind: 'element.press', target: { label, ...(role ? { role } : {}) } });
/* A divider moved a way by an amount (step-macros: drag to left|right|up|down with amount bit|some|lot, "make the
   sidebar a bit wider"): main moves it by a share of the pane it splits. Without an amount, a drag to a place, as before. */
const DRAG_WAYS = new Set(['left', 'right', 'up', 'down']);
const DRAG_AMOUNTS = new Set(['bit', 'some', 'lot']);
const dragsAWay = (p) => DRAG_WAYS.has(p?.to) && DRAG_AMOUNTS.has(p?.amount);
/** The divider a drag names: the one by that name, else the only one, else (for the sidebar's) the leftmost or topmost. */
function dividerFor(screen, what) {
  const all = (screen?.elements || []).filter((e) => /splitter|divider/i.test(e.role || '') && typeof e.n === 'number');
  const named = all.filter((e) => e.name && same(e.name, what));
  if (named.length === 1) return named[0];
  if (all.length === 1) return all[0];
  const at = (e) => (typeof e.x === 'number' ? e.x : Infinity) + (typeof e.y === 'number' ? e.y : Infinity);
  return /sidebar|side bar|left/i.test(String(what || '')) && all.length ? [...all].sort((p, q) => at(p) - at(q))[0] : null;
}
/* The chat app's direct messages (step-macros: search scope direct_messages, "go to messages and filter by M"): the
   sidebar's row or the app's tab by that name, and the view that shows them, by its heading or its window title. */
const DMS_NAME = /^(?:direct messages?|dms?)$/i;
const dmsEntry = (screen) => (screen?.elements || []).find((e) => typeof e.n === 'number' && DMS_NAME.test(String(e.name || '').trim()) && /row|cell|link|item|button|tab/i.test(e.role || ''));
const dmsShown = (screen) => (screen?.elements || []).some((e) => /heading/i.test(e.role || '') && DMS_NAME.test(String(e.name || '').trim())) || /\b(?:direct messages?|dms)\b/i.test(String(screen?.window || ''));
// The word just before the caret (the end of the focused field's value), and it with a capital.
const lastWord = (screen) => (String((screen?.elements || []).find((e) => e.focused)?.value ?? '').match(/(\S+)\s*$/) || [])[1] || '';
const capitalized = (w) => (w ? w[0].toLocaleUpperCase() + w.slice(1) : '');
const typeText = (text) => ({ kind: 'key.type', args: { text } });
// In pages, as the catalog's pointer.scroll takes it (main makes a page 12 wheel lines); 12 here was 12 pages.
// Main sizes a page from the pane it scrolls (SCROLL_PAGE, 80% of its visible height): "a bit" is a third of it.
const SCROLL_AMOUNT = { bit: 0.42, third: 0.42, page: 1, more: 0.5, less: 0.21 };
/* Words that carry on the scroll just made (the owner: "after each scroll you may want to ask: did I scroll too far"):
   more of it, or back the other way; "too far" goes back half of it. */
const SCROLL_MORE = /^(?:(?:ok(?:ay)?|yes|yeah|and|now|so)[,.]?\s+)*(?:(?:a\s+)?(?:little|bit|tad)\s+)?(?:(?:a\s+(?:little|bit)\s+)?more|further|keep (?:going|scrolling)|again|m[aá]s|un poco m[aá]s|sigue)(?:\s+(?:please|down|up))?[.!]?$/i;
const SCROLL_BACK = /^(?:(?:oh|no|oops|whoa|okay|ok)[,.]?\s+)*(?:(?:that'?s\s+|you\s+went\s+|you\s+scrolled\s+)?too\s+far|(?:go\s+)?back(?:\s+(?:up|down))?(?:\s+a\s+(?:little|bit|tad))?|(?:a\s+(?:little|bit)\s+)?back|te\s+pasaste|vuelve(?:\s+un\s+poco)?|regresa(?:\s+un\s+poco)?)(?:\s+please)?[.!]?$/i;
/* Where a thing is, said after its name ("in the sidebar", "on the left", "at the top of the list"): no part of it. */
const WHERE_SAID = /\s+(?:(?:in|on|at|from|under)\s+(?:the\s+)?(?:top\s+of\s+the\s+|bottom\s+of\s+the\s+)?(?:side\s*bar|left|right|list|menu|toolbar|top|bottom|inbox|channel list|nav(?:igation)?(?: bar)?|panel|page|screen|window)|(?:en|de)\s+(?:la\s+|el\s+)?(?:barra lateral|lista|izquierda|derecha))\s*$/i;
/** The name said without where it is, or the name as said. */
export function withoutWhere(label) {
  return String(label || '').replace(WHERE_SAID, '').trim() || String(label || '');
}
/** A scroll that carries on the one just made ("more", "a bit more", "too far", "go back a little"), or null. */
export function scrollContinuation(text, last) {
  if (!last || last.macro !== 'scroll' || last.params?.amount === 'top' || last.params?.amount === 'bottom') return null;
  const t = String(text || '').trim();
  const dir = last.params?.dir || 'down';
  const pages = typeof last.params?.pages === 'number' ? last.params.pages : SCROLL_AMOUNT[last.params?.amount] || SCROLL_AMOUNT.page;
  const back = { up: 'down', down: 'up', left: 'right', right: 'left' }[dir];
  // "A bit" said is a third of a page, as the amount says too.
  if (SCROLL_BACK.test(t)) {
    const far = /too\s+far|te\s+pasaste/i.test(t);
    return { macro: 'scroll', params: { ...last.params, dir: back, pages: far ? pages / 2 : Math.min(pages, SCROLL_AMOUNT.bit), ...(far ? {} : { amount: 'third' }), continues: true }, by: 'continuation' };
  }
  if (SCROLL_MORE.test(t)) {
    const bit = /\b(?:little|bit|tad|poco)\b/i.test(t);
    return { macro: 'scroll', params: { ...last.params, dir, pages: bit ? SCROLL_AMOUNT.bit : pages, ...(bit ? { amount: 'third' } : {}), continues: true }, by: 'continuation' };
  }
  return null;
}
/* The top line of the pane after a scroll: of what moved (a sidebar that stayed put is not it), the highest. */
function topLine(before, after) {
  const LIST = /row|cell|option|result|text|heading|link/;
  const was = new Map((before.elements || []).map((e) => [e.name, e.y]));
  const moved = (after.elements || []).filter((e) => LIST.test(lower(e.role)) && String(e.name || '').trim() && typeof e.y === 'number' && was.get(e.name) !== e.y);
  return moved.sort((a, b) => a.y - b.y)[0]?.name || '';
}
const selectAll = (os) => ({ kind: 'key.press', args: { combo: `${M(os)}+a` } });

// The app's search, per app (E19): a chat app's search box, a browser's address bar, else find in the window.
const SEARCH_KEY = { slack: 'cmd+g', 'microsoft teams': 'cmd+e', discord: 'cmd+k', finder: 'cmd+f', 'google chrome': 'cmd+l', chrome: 'cmd+l', safari: 'cmd+l', firefox: 'cmd+l', 'microsoft edge': 'cmd+l', edge: 'cmd+l', arc: 'cmd+l' };
const searchKey = (app, os) => { const k = SEARCH_KEY[lower(app)] || 'cmd+f'; return os === 'win' ? k.replace('cmd', 'ctrl') : k; };
// A page's own search box, in a browser or an app without a search key of its own: a search field, or a text box
// named for search. The page's search is the one meant ("search for X" on a search page), not find in page.
const pageSearchBox = (c) => {
  if (SEARCH_KEY[lower(c.app)] && SEARCH_KEY[lower(c.app)] !== 'cmd+l') return null;
  const els = (c.screen?.elements || []).filter((e) => typeof e.n === 'number');
  // Never the browser's own address bar ("Address and search bar"): that is the no-box fallback below.
  const page = els.filter((e) => !/address/.test(lower(e.name)));
  return page.find((e) => /searchfield/.test(lower(e.role))) || page.find((e) => /textfield|text field|combobox|combo box|textarea/.test(lower(e.role)) && /\bsearch\b|\bbusca/.test(lower(e.name))) || null;
};
const BROWSERS = ['google chrome', 'chrome', 'safari', 'firefox', 'microsoft edge', 'arc', 'chromium', 'brave browser'];
/** A web address as said or typed ("mail.google.com", "https://example.com/a"): never a sentence. */
export const looksLikeAddress = (t) => /^(?:https?:\/\/)?(?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,}(?::\d+)?(?:\/\S*)?$/iu.test(String(t || '').trim());
// The browser's address bar by any of its names (Chrome's reads "Address and search bar").
const ADDRESS_BAR = /\b(?:address|url|location|omnibox)\b|\bsearch bar\b|\baddress and search bar\b/i;
export const isBrowser = (app) => BROWSERS.includes(lower(app));
// A chat app's quick switcher (E20): cmd+K in Slack and Discord, cmd+E in Teams.
const switcherKey = (app, os) => (/teams/i.test(app || '') ? `${M(os)}+e` : `${M(os)}+k`);

/**
 * Each macro: `place` (it acts in an app, so the place is brought up first), `steps(params, ctx)` (the fixed catalog
 * actions; ctx = {os, app, screen, memory}), `check(params, ctx)` (what to look for after), `line(params, seen, ctx)`.
 * Steps never carry a lane: run_actions runs them on the visible lane.
 */
export const STEP_MACROS = {
  // Main's app.front: the app's real window raised (never an untitled or offscreen one an activation leaves in
  // front, the owner-calls Chrome case), and the app opened when it isn't running.
  app_open: { cat: 'E1', place: false, steps: (p) => [{ kind: 'app.front', target: { app: p.app }, args: { name: p.app } }], check: (p) => ({ front: p.app }) },
  window_pick: {
    cat: 'E2', place: true,
    steps: (p, c) => (p.title ? [{ kind: 'window.focus', target: { app: p.app || c.app, window_title: p.title } }]
      : p.which === 'minimized' ? [{ kind: 'window.restore', target: { app: p.app || c.app } }]
        : /^display:(\d)/.test(p.which || '') ? [{ kind: 'window.focus', target: { app: p.app || c.app } }]
          : c.os === 'win' ? [{ kind: 'window.focus', target: { app: p.app || c.app } }] : [{ kind: 'window.cycle', target: { app: p.app || c.app } }]),
    check: (p, c) => ({ front: p.app || c.app, title: p.title || null }),
  },
  // Back to the app before: brought up by name when it is known (the call's history, else the front window that
  // isn't ours); the switcher keys only when nothing of ours is in front and no app is known.
  go_back: { cat: 'E3', place: false, steps: (p, c) => (p.to ? [{ kind: 'app.front', target: { app: p.to }, args: { name: p.to } }] : key(c.os === 'win' ? 'alt+tab' : 'cmd+tab')), check: () => ({ frontChanged: true }) },
  desktop_switch: {
    cat: 'E4', place: false,
    steps: (p, c) => (p.n ? [{ kind: 'desktop.switch', args: { n: p.n } }] : key(c.os === 'win' ? `win+ctrl+${p.dir || 'right'}` : `ctrl+${p.dir || 'right'}`)),
    check: (p) => ({ desktop: p.n || p.dir }),
  },
  overview: {
    cat: 'E4', place: false,
    steps: (p, c) => key(c.os === 'win' ? (p.kind === 'show_desktop' ? 'win+d' : 'win+tab') : ({ all_windows: 'ctrl+up', app_windows: 'ctrl+down', show_desktop: 'f11' }[p.kind] || 'ctrl+up')),
    check: (p) => ({ overview: p.kind }),
  },
  window_state: {
    cat: 'E5', place: true,
    // Full screen is the app's own key on a Mac (ctrl+cmd+f, a toggle); a PC's nearest is maximized.
    steps: (p, c) => (p.state === 'restore' && p.window ? [{ kind: 'window.restore', args: {}, target: { ...(p.app ? { app: p.app } : {}), window_title: p.window } }]
      : /fullscreen$/.test(p.state || '') && c.os !== 'win' ? key('ctrl+cmd+f')
      : [{ kind: { minimize: 'window.minimize', maximize: 'window.maximize', fullscreen: 'window.maximize', exit_fullscreen: 'window.restore', restore: 'window.restore' }[p.state] || 'window.restore', args: {} }]),
    check: (p) => ({ state: p.state }),
  },
  window_place: {
    cat: 'E6', place: true,
    // Halves, quarters, centred, a bit bigger or smaller: the helper's tile, on the window's own display.
    cannot: (p) => (p.where === 'other_display' ? "I can't move a window to another display yet; it stays where it is." : null),
    steps: (p) => (p.where === 'fill' || p.where === 'maximize' ? [{ kind: 'window.maximize', args: {} }] : [{ kind: 'window.tile', args: { side: p.where || 'center' } }]),
    check: (p) => ({ frame: p.where }),
  },
  window_to_desktop: {
    cat: 'E7', place: true,
    // Where it already is, or a desktop that isn't there, is said as such; else that no app can move it.
    cannot: (p, c) => {
      const s = c.screen || {};
      const front = (s.windows || []).find((w) => same(w.app, c.app) && same(w.title, s.front_window || s.window));
      if (p.n && s.desktops && p.n > s.desktops) return `There's no desktop ${p.n}; there are ${s.desktops}.`;
      if (p.n && front?.desktop === p.n) return `It's already on desktop ${p.n}.`;
      if (p.all && front?.all_desktops) return "It's already on every desktop.";
      return cantMoveToDesktop(p, c);
    },
    steps: (p, c) => [{ kind: 'window.to_desktop', target: { app: c.app, ...(c.screen?.front_window || c.screen?.window ? { window_title: c.screen.front_window || c.screen.window } : {}) }, args: { n: p.n } }],
    check: (p) => ({ leftDesktop: p.n || 'all' }),
  },
  close: {
    cat: 'E8', place: true,
    confirm: (p, c) => ((c.screen?.windows || []).some((w) => w.edited && same(w.app, p.app || c.app) && (p.what === 'app' || same(w.title, c.screen.window))) ? 'unsaved' : null),
    // A named tab or window first comes to the front, so the one closed is the one said.
    steps: (p, c) => (p.what === 'tab' ? [...(p.title ? [{ kind: 'tab.switch', ...(c.app ? { target: { app: c.app } } : {}), args: { title: p.title } }] : []), ...key(`${M(c.os)}+w`)]
      : p.what === 'app' ? (c.os === 'win' ? key('alt+f4') : [{ kind: 'app.quit', args: { name: p.app || c.app } }])
      : [...(p.title ? [{ kind: 'window.focus', target: { app: p.app || c.app, window_title: p.title } }] : []), { kind: 'window.close', args: {} }]),
    check: (p, c) => ({ gone: p.what, app: p.app || c.app }),
  },
  scroll: {
    cat: 'E9', place: true,
    steps: (p, c) => {
      if (p.amount === 'top' || p.amount === 'bottom') return key(c.os === 'win' ? `ctrl+${p.amount === 'top' ? 'home' : 'end'}` : `cmd+${p.amount === 'top' ? 'up' : 'down'}`).map((a) => (p.area ? { ...a, target: { label: p.area } } : a));
      const at = areaPoint(c.screen, p.area);
      return [{ kind: 'pointer.scroll', ...(at ? { target: { point: at } } : {}), args: { direction: p.dir || 'down', amount: typeof p.pages === 'number' ? p.pages : SCROLL_AMOUNT[p.amount] || SCROLL_AMOUNT.page, ...(p.area ? { to: { label: p.area } } : {}) } }];
    },
    check: (p) => ({ scrolled: p.dir || 'down', area: p.area || null }),
  },
  scroll_find: {
    cat: 'E10', place: true, loop: true,
    // At the area said, as a scroll is (a sidebar scrolled by the middle of the window never moved).
    steps: (p, c) => { const at = areaPoint(c.screen, p.area); return [{ kind: 'pointer.scroll', ...(at ? { target: { point: at } } : {}), args: { direction: p.dir || 'down', amount: SCROLL_AMOUNT.page, ...(p.area ? { to: { label: p.area } } : {}) } }]; },
    check: (p) => ({ visible: p.text }),
  },
  click: {
    cat: 'E11-E14', place: true,
    steps: (p, c) => {
      const target = p.there ? { point: c.screen?.pointer || { x: 0, y: 0 } } : p.element_id ? { element_id: p.element_id, ...(c.screen?.table_id ? { table_id: c.screen.table_id } : {}) } : { label: p.label };
      if (p.hover) return [{ kind: 'pointer.hover', target }];
      if (p.new_tab) return [{ kind: 'pointer.click', target, args: { button: 'middle' } }];
      if (p.button === 'right') return [{ kind: 'pointer.click', target, args: { button: 'right' } }];
      if (p.button === 'middle') return [{ kind: 'pointer.click', target, args: { button: 'middle' } }];
      // "Click there": a click where the pointer is; without its place, nothing to click.
      if (p.there) return target.point && typeof target.point.x === 'number' && c.screen?.pointer ? [{ kind: 'pointer.click', target, args: { count: p.count || 1, ...(p.button ? { button: p.button } : {}) } }] : [];
      // A link opens on one press (a double click would land its second click on the page it opened).
      const isLink = p.element_id !== undefined && /link/i.test((c.screen?.elements || []).find((e) => e.n === p.element_id)?.role || '');
      if ((p.count || 1) > 1 || (p.open && !isLink && !/^(?:link|button|suggestion|bar)$/.test(p.of || ''))) return [{ kind: 'pointer.click', target, args: { count: p.count > 1 ? p.count : 2 } }];
      return [{ kind: 'element.press', target }];
    },
    check: (p) => ({ pressed: p.label || (p.nth ? `#${p.nth}` : 'there'), menu: p.button === 'right' }),
  },
  type_text: {
    cat: 'E15', place: true,
    steps: (p, c) => {
      // A cell said by its reference ("put 42 in B6"): reached by the sheet's Name box, as a person would, then the
      // text and Return (a cell takes its value on Return).
      const ref = /^(?:cell\s+)?([a-z]{1,3}\d{1,6})$/i.exec(String(p.field || '').trim())?.[1];
      const nameBox = ref && (c.screen?.elements || []).find((e) => typeof e.n === 'number' && /^name box$/i.test(String(e.name || '').trim()));
      // Back on the cell after, so the formula bar shows what it holds now (the check reads it there).
      const toCell = nameBox ? [{ kind: 'element.focus', target: { element_id: nameBox.n, ...(c.screen?.table_id ? { table_id: c.screen.table_id } : {}) } }, selectAll(c.os), typeText(ref.toUpperCase()), ...key('return')] : [];
      if (nameBox) return [...toCell, typeText(p.text), ...key('return'), ...toCell];
      return [
        ...(p.field ? [{ kind: 'element.focus', target: { label: p.field } }] : []),
        // "Type it" again replaces what we typed before in that field, never appends to it; so does typing into a
        // field said by name that holds other text (focusing one puts the caret anywhere: live eval typed in front
        // of a name), as a typing step into a named element does in main.
        ...(p.replaces || (p.field && !/^(?:append|add)$/.test(p.mode || '') && [...(c.screen?.elements || []).filter((e) => same(e.name, p.field)), fieldByWords(c.screen, p.field)].some((e) => e && typeof e.value === 'string' && e.value.trim())) ? [selectAll(c.os)] : []),
        typeText(p.text),
        // step-macros.7: Return after typing ("run ls", "put 42 in B6", "go to cell B4"); in a chat's message box
        // that is a send, asked about first like any other.
        ...(p.submit ? key('return') : []),
      ];
    },
    check: (p) => ({ fieldHas: p.text, field: p.field || null }),
  },
  replace_text: {
    cat: 'E16', place: true,
    // "replace Tuesday with Wednesday": the field's text with only that part changed, typed over it.
    steps: (p, c) => {
      // The field named, else the focused one, else the only field that holds the words (a web page may not say
      // which has the focus: live eval typed "Wednesday" over the whole note).
      const els = c.screen?.elements || [];
      const holds = p.find ? els.filter((e) => typeof e.value === 'string' && lower(e.value).includes(lower(p.find)) && /text|area|field|combo|search/i.test(e.role || '')) : [];
      const field = els.find((e) => (p.field ? same(e.name, p.field) : e.focused) && typeof e.value === 'string') || (!p.field && holds.length === 1 ? holds[0] : null);
      const text = p.find && field && lower(field.value).includes(lower(p.find)) ? field.value.replace(new RegExp(p.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), p.text || '') : p.text;
      // A field found by its words, not by the focus, is focused first.
      const focusOn = p.field || (field && !field.focused ? field.name : '');
      // The words asked for, not in the field to change: nothing is typed over it.
      if (p.find && field && !lower(field.value).includes(lower(p.find))) return [];
      return [...(focusOn ? [{ kind: 'element.focus', target: { label: focusOn } }] : []), selectAll(c.os), ...(text ? [typeText(text)] : key('delete'))];
    },
    check: (p) => ({ fieldIs: p.text || '', field: p.field || null }),
  },
  edit_text: {
    cat: 'E17', place: true,
    steps: (p, c) => {
      const win = c.os === 'win';
      const combos = {
        delete_word: win ? 'ctrl+backspace' : 'alt+backspace', delete_char: 'backspace', undo: `${M(c.os)}+z`, redo: win ? 'ctrl+y' : 'cmd+shift+z',
        select_all: `${M(c.os)}+a`, new_line: CHAT_APPS.some((a) => same(a, c.app)) ? 'shift+return' : 'return', select_word: win ? 'ctrl+shift+left' : 'alt+shift+left',
        cut: `${M(c.os)}+x`, copy: `${M(c.os)}+c`, paste: `${M(c.os)}+v`,
      };
      // The word before the caret, typed again with a capital (the field's value says what it is).
      if (p.op === 'capitalize') return [{ kind: 'key.press', args: { combo: combos.select_word } }, { kind: 'key.type', args: { text: capitalized(lastWord(c.screen)) } }];
      if (p.op === 'move_cursor') {
        const to = { line_end: win ? 'end' : 'cmd+right', line_start: win ? 'home' : 'cmd+left', doc_end: win ? 'ctrl+end' : 'cmd+down', doc_start: win ? 'ctrl+home' : 'cmd+up', word_left: win ? 'ctrl+left' : 'alt+left', word_right: win ? 'ctrl+right' : 'alt+right' }[p.to] || (win ? 'end' : 'cmd+right');
        return key(to, p.count || 1);
      }
      return key(combos[p.op] || 'backspace', p.count || 1);
    },
    check: (p) => ({ edited: p.op }),
  },
  submit: {
    cat: 'E18', place: true, confirm: (p, c) => (CHAT_APPS.some((a) => same(a, c.app)) && c.screen?.focused?.role === 'textarea' ? 'send' : null),
    steps: () => key('return'),
    check: () => ({ submitted: true }),
  },
  search: {
    cat: 'E19', place: true,
    steps: (p, c) => {
      // In the direct messages: their own search or filter box, before the app's search key (which searches the app).
      // Its name goes with it, so the Return after the words is the search's, never a message's post.
      const dmBox = p.scope === 'direct_messages' ? (c.screen?.elements || []).find((e) => typeof e.n === 'number' && /searchfield|textfield|combobox/.test(lower(e.role)) && /search|find|filter/.test(lower(e.name))) : null;
      const box = dmBox || pageSearchBox(c);
      return [...(box ? [{ kind: 'element.press', target: { ...(dmBox ? { label: dmBox.name } : {}), element_id: box.n, ...(c.screen?.table_id ? { table_id: c.screen.table_id } : {}) } }] : key(searchKey(c.app, c.os))), selectAll(c.os), typeText(p.text), ...key('return')];
    },
    check: (p) => ({ results: p.text }),
  },
  open_place: {
    cat: 'E20', place: true, resolve: true,
    // On screen: press its row. Otherwise the quick switcher, the full name, and Return.
    steps: (p, c) => (p.onScreen ? [press(p.name, 'row')] : [...key(switcherKey(c.app, c.os)), selectAll(c.os), typeText(p.name), ...key('return')]),
    check: (p) => ({ title: p.name }),
  },
  press_keys: { cat: 'E21', place: true, steps: (p, c) => key(c.os === 'win' ? String(p.combo).replace(/\bcmd\b/g, 'ctrl') : p.combo, p.repeat || 1), check: (p) => ({ pressed: p.combo }) },
  pick_option: {
    cat: 'E22', place: true,
    // Radio buttons: the one named (or the nth of the group) pressed. A box you can type in (a combo box) takes the
    // option as its text, and so does a closed pop-up menu with the focus (it picks the option its name starts like,
    // with no menu opened). By position on a pop-up: the menu, opened and chosen from.
    steps: (p, c) => {
      const els = c.screen?.elements || [];
      const radio = radioFor(els, p);
      if (radio) return [press(radio.name, radio.role)];
      // A pop-up menu: opened, and the option chosen from it by name (a web page's pop-up takes no value set through
      // Accessibility, nor keys typed at it).
      if (p.option && els.some((e) => same(e.name, p.menu) && /popup/i.test(e.role || ''))) return [{ kind: 'element.select', target: { label: p.menu }, args: { option: p.option } }];
      if (p.option && els.some((e) => same(e.name, p.menu) && /combo/i.test(e.role || ''))) return [{ kind: 'element.set', target: { label: p.menu }, args: { text: p.option } }];
      // A suggestion list open under a field (a To or guests field): the suggestion itself pressed, so the field takes
      // what the list gives (the address), never the name typed over it.
      const listed = p.option && els.filter((e) => /option/i.test(e.role || '') && phraseOf(e.name).startsWith(phraseOf(p.option)));
      if (listed?.length === 1) return [press(listed[0].name, listed[0].role)];
      // A suggestion a page shows as text (a name with its address, "Minura Testperson <minura@example.com>"): pressed.
      const addressed = p.option && els.filter((e) => /<[^<>@\s]+@[^<>\s]+>/.test(String(e.name || '')) && phraseOf(e.name).startsWith(phraseOf(p.option)));
      if (addressed?.length === 1) return [press(addressed[0].name, addressed[0].role)];
      // A text field (a web page's date box): what it holds is replaced, never added to.
      if (p.option && els.some((e) => same(e.name, p.menu) && /text\s*field/i.test(e.role || ''))) return [{ kind: 'element.focus', target: { label: p.menu } }, selectAll(c.os), typeText(p.option)];
      return [{ kind: 'element.select', target: { label: p.menu || '' }, args: { option: p.option || String(p.nth || 1) } }];
    },
    check: (p) => ({ shows: p.option }),
  },
  toggle: {
    cat: 'E23', place: true,
    steps: (p) => [{ kind: 'element.toggle', target: { label: p.label }, args: typeof p.on === 'boolean' ? { on: p.on } : {} }],
    check: (p) => ({ toggled: p.label, on: p.on }),
  },
  set_value: {
    cat: 'E24', place: true,
    steps: (p, c) => {
      // The system's volume, unless the window has a control by that name.
      if (/^(?:volume|sound)$/i.test(p.label || '') && typeof p.value === 'number' && !(c.screen?.elements || []).some((e) => same(e.name, p.label))) return [{ kind: 'system.volume', args: { level: Math.round(p.value) } }];
      // A notch: the control focused, then its arrow key (a slider's right and left, a stepper's up and down).
      // A page's zoom is the browser's own keys.
      if (/^zoom/i.test(p.label || '') && (p.step || p.value === 100)) return key(`${M(c.os)}+${p.value === 100 ? '0' : p.step === 'down' ? '-' : '='}`, p.count || 1);
      if (p.step) {
        const role = lower((c.screen?.elements || []).find((e) => same(e.name, p.label))?.role);
        const k = /slider/.test(role) ? (p.step === 'down' ? 'left' : 'right') : (p.step === 'down' ? 'down' : 'up');
        return [{ kind: 'element.focus', target: { label: p.label || '' } }, ...key(k)];
      }
      // A slider to a number: focused, then its arrow key once per step from the value it shows (typing doesn't move
      // a slider, and a web page's slider takes no value set through Accessibility). The value is read back after.
      const slider = typeof p.value === 'number' ? (c.screen?.elements || []).find((e) => same(e.name, p.label) && /slider/i.test(e.role || '')) : null;
      if (slider) {
        const now = Number(slider.value);
        if (!Number.isFinite(now)) return [{ kind: 'element.set', target: { label: p.label }, args: { text: String(p.value), background: true } }];
        // One press first: the rest, once the step it moved by is seen (runStep's sliderRest).
        if (Math.round(p.value) === now) return [];
        return [{ kind: 'element.focus', target: { label: p.label } }, { kind: 'key.press', args: { combo: p.value < now ? 'left' : 'right' } }];
      }
      // A number field (a stepper) is emptied first: typing into one adds to what it holds.
      const stepper = (c.screen?.elements || []).some((e) => same(e.name, p.label) && /incrementor|stepper|spin/i.test(e.role || ''));
      return [...(stepper ? [{ kind: 'element.clear', target: { label: p.label || '' } }] : []), { kind: 'element.set', target: { label: p.label || '' }, args: { text: String(p.value ?? '') } }];
    },
    check: (p) => ({ value: p.value ?? p.step, label: p.label }),
  },
  menu: {
    cat: 'E25', place: true,
    steps: (p, c) => (p.settings ? key(`${M(c.os)}+,`) : [{ kind: 'menu.click', args: { path: p.path } }]),
    check: (p) => ({ menu: p.settings ? ['Settings'] : p.path }),
  },
  tab: {
    cat: 'E26', place: true,
    steps: (p, c) => ({
      new: key(`${M(c.os)}+t`), close: key(`${M(c.os)}+w`), next: key('ctrl+tab'), prev: key('ctrl+shift+tab'), reopen: key(`${M(c.os)}+shift+t`),
      index: [{ kind: 'tab.switch', ...(c.app ? { target: { app: c.app } } : {}), args: { ...tabTitleAt(c.screen, p.index || 1) } }], title: [{ kind: 'tab.switch', ...(c.app ? { target: { app: c.app } } : {}), args: { title: p.title || '' } }],
    }[p.op] || []),
    check: (p) => ({ tab: p.op, index: p.index, title: p.title }),
  },
  browse: {
    cat: 'E27', place: true,
    steps: (p, c) => ({
      // A new tab when asked (cmd+T), then the address bar by its key (cmd+L), its text all selected, the address, Return.
      url: [...(p.new_tab ? key(`${M(c.os)}+t`) : []), ...key(`${M(c.os)}+l`), selectAll(c.os), typeText(p.url || ''), ...key('return')], back: key(c.os === 'win' ? 'alt+left' : 'cmd+['), forward: key(c.os === 'win' ? 'alt+right' : 'cmd+]'),
      refresh: key(`${M(c.os)}+r`), open_link: [press(p.label || p.url || '', 'link')],
    }[p.op] || []),
    check: (p) => ({ page: p.op, url: p.url }),
  },
  find_on_page: {
    cat: 'E28', place: true,
    steps: (p, c) => (p.dir === 'previous' ? key(c.os === 'win' ? 'shift+f3' : 'cmd+shift+g') : p.next || p.dir === 'next' ? key(c.os === 'win' ? 'f3' : `${M(c.os)}+g`) : [...key(`${M(c.os)}+f`), selectAll(c.os), typeText(p.text || ''), ...key('return')]),
    check: (p) => ({ found: p.text || 'next' }),
  },
  list_rows: {
    cat: 'E29', place: true,
    steps: (p, c) => ({
      select: [press(p.label || '', 'row')],
      select_many: (p.labels || (p.rows || []).map((n) => ({ nth: n }))).map((l, i) => {
        const target = typeof l === 'string' ? { label: l } : { label: String(l.nth), role: 'row' };
        return i ? { kind: 'pointer.click', target, args: { modifiers: [M(c.os)] } } : { kind: 'element.press', target };
      }),
      // A header press sorts ascending; a second press turns it around.
      sort: [press(p.column || '', 'columnheader'), ...(p.order === 'descending' ? [press(p.column || '', 'columnheader')] : [])], 
      // A row selected, then its arrow key: right opens it, left closes it (outlines and trees on both OSes).
      expand: [press(p.label || '', 'row'), ...key('right')], collapse: [press(p.label || '', 'row'), ...key('left')],
    }[p.op] || []),
    check: (p) => ({ rows: p.op, label: p.label, labels: p.labels, column: p.column }),
  },
  drag: {
    cat: 'E30', place: true,
    steps: (p, c) => {
      if (!dragsAWay(p)) return [{ kind: 'pointer.drag', target: { label: p.what }, args: { to: { label: p.to } } }];
      const d = dividerFor(c.screen, p.what);
      return [{ kind: 'pointer.drag', target: d ? { element_id: d.n, ...(c.screen?.table_id ? { table_id: c.screen.table_id } : {}) } : { label: p.what }, args: { direction: p.to, amount: p.amount } }];
    },
    check: (p) => ({ moved: p.what, to: p.to }),
  },
  dialog: {
    cat: 'E31', place: true,
    steps: (p) => [press({ ok: 'OK', cancel: 'Cancel', dont_save: "Don't Save", allow: 'Allow', replace: 'Replace', save: 'Save' }[p.button] || p.button || 'OK', 'button')],
    check: () => ({ dialogGone: true }),
  },
  files: {
    cat: 'E32', place: true,
    steps: (p, c) => ({
      open_folder: [press(p.name || '', 'row')], open_file: [{ kind: 'pointer.click', target: { label: p.name || '' }, args: { count: 2 } }],
      new_folder: key(c.os === 'win' ? 'ctrl+shift+n' : 'cmd+shift+n'),
    }[p.op] || []),
    check: (p) => ({ files: p.op, name: p.name }),
  },
  clipboard: {
    cat: 'E33', place: true,
    // A copy reads the clipboard before and after, only to tell whether it changed and how long it is: its text is
    // never said, logged or kept.
    steps: (p, c) => {
      const read = (id) => ({ kind: 'clip.read', args: {}, id });
      // "copy the invoice number": the element on screen that shows it, copied by its number.
      const shown = p.what ? (c.screen?.elements || []).find((e) => typeof e.n === 'number' && (lower(e.value).includes(lower(p.what)) || lower(e.name).includes(lower(p.what)))) : null;
      const copy = shown ? { kind: 'clip.copy', target: { element_id: shown.n, ...(c.screen?.table_id ? { table_id: c.screen.table_id } : {}) }, args: {} } : { kind: 'clip.copy', args: {} };
      return ({ copy: [read('clip_before'), copy, read('clip_after')], cut: [read('clip_before'), ...key(`${M(c.os)}+x`), read('clip_after')], paste: [...(p.into ? [{ kind: 'element.focus', target: { label: p.into } }] : []), { kind: 'clip.paste', args: {} }], copy_link: [read('clip_before'), ...key(`${M(c.os)}+l`), { kind: 'clip.copy', args: {} }, read('clip_after')] }[p.op] || []);
    },
    check: (p) => ({ clip: p.op }),
  },
  system: {
    cat: 'E34', place: false,
    steps: (p) => ({
      volume_up: [{ kind: 'system.volume', args: { step: 'up' } }], volume_down: [{ kind: 'system.volume', args: { step: 'down' } }], volume_set: [{ kind: 'system.volume', args: { level: p.level ?? 50 } }],
      mute: [{ kind: 'system.volume', args: { mute: true } }], unmute: [{ kind: 'system.volume', args: { mute: false } }],
      screenshot: [{ kind: 'system.screenshot', args: {} }],
    }[p.op] || []),
    // No API an app may use turns Focus on or off, or closes another app's notification, on either OS.
    cannot: (p, c) => ({
      dnd_on: `I can't turn on Do Not Disturb myself; it's in ${c.os === 'win' ? 'the notification center (Win+N)' : 'Control Center, under Focus'}.`,
      dnd_off: `I can't turn off Do Not Disturb myself; it's in ${c.os === 'win' ? 'the notification center (Win+N)' : 'Control Center, under Focus'}.`,
      dismiss_notification: "I can't close another app's notification; its close button or a swipe dismisses it.",
    }[p.op] || null),
    check: (p) => ({ system: p.op }),
  },
  // What the person asks about: the dialog when one is open, else what was just discussed, the last message, the
  // results; else the window. Answered from the screen read after (check), never from memory.
  look: { cat: 'E35', place: false, steps: () => [{ kind: 'read.window', args: {} }], check: () => ({ read: true }) },
  // step-macros.2
  open_view: {
    cat: 'E20', place: true,
    steps: (p, c) => (/direct|dm|message/i.test(p.view || '') && CHAT_APPS.some((a) => same(a, c.app)) ? [press('DMs', 'button')] : [press(p.view || '')]),
    check: (p) => ({ view: p.view }),
  },
  context_menu: {
    cat: 'E14', place: true,
    steps: (p) => [{ kind: 'pointer.click', target: { label: p.target }, args: { button: 'right' } }, press(p.item, 'menuitem')],
    check: (p) => ({ item: p.item }),
  },
  name_lookup: {
    cat: 'SPELL', place: true,
    steps: (p, c) => [...key(switcherKey(c.app, c.os)), selectAll(c.os), typeText(String(p.prefix || p.heard || '').slice(0, 2))],
    check: (p) => ({ suggestions: p.heard }),
  },
  confirm: { cat: 'rule 9', place: true, steps: () => [], check: () => ({ asked: true }) },
  refuse: { cat: 'gaps', place: false, steps: () => [], check: () => ({ refused: true }) },
  none: { cat: '-', place: false, steps: () => [], check: () => ({}) },
};

export const WIDGET_MACROS = ['widget_show', 'widget_close', 'widget_move', 'widget_scroll', 'widget_click', 'widget_set', 'widget_change', 'widget_minimize', 'widget_restore'];
export const META_MACROS = ['repeat', 'undo', 'correct', 'recheck', 'stop', 'go_on', 'yes', 'no', 'scope', 'ask', 'anton'];

/* ---------------------------------------------------------------- picks: referents, corrections, spellings */

const VALUE_KEYS = { type_text: 'text', replace_text: 'text', search: 'text', open_place: 'name', find_on_page: 'text', scroll_find: 'text' };
const IT = /^(?:it|that|this|the name|the same|them)$/i;

/** The value a macro carries ("type X", "search X", "open X"), or ''. */
export const valueOf = (macro, params) => (VALUE_KEYS[macro] ? String(params?.[VALUE_KEYS[macro]] ?? '') : '');

/**
 * The pick, with the call's referents filled in: "type it" is the last value (a spelling replaces it), a
 * correction reruns the last macro with the new value, "again" repeats it (bigger or smaller), "okay" after an
 * offer runs the offer. {macro, params, place} or {say} for a meta step that only talks.
 */
export function resolvePick(pick, memory) {
  const m = memory.get();
  const spelled = pick.spelled || null;
  let macro = pick.macro;
  let params = { ...(pick.params || {}) };
  if (pick.rerun?.macro && ['correct', 'yes', 'repeat'].includes(macro)) {
    const was = macro;
    macro = pick.rerun.macro; params = { ...(pick.rerun.params || {}) };
    if (was === 'yes' && macro === 'open_place' && !params.via) params.via = 'accepted_match';
  }
  else if (macro === 'yes') {
    if (!m.offer) return { say: "There's nothing waiting for a yes." };
    if (!m.offer.macro) return { say: "There's nothing waiting for a yes." };
    ({ macro } = m.offer); params = { ...m.offer.params };
    // A name the person just said yes to is the accepted match.
    if (macro === 'open_place' && !params.via) params.via = 'accepted_match';
  } else if ((macro === 'correct' || macro === 'yes') && !m.last_macro && spelled && m.question?.kind === 'name') {
    // A spelling answering "spell it for me?": the place it names.
    macro = 'open_place'; params = { name: spelled };
  } else if (macro === 'correct' || macro === 'repeat' || macro === 'recheck') {
    if (!m.last_macro) {
      if (macro === 'correct' && spelled && m.question?.kind === 'name') { macro = 'open_place'; params = { name: spelled }; return { macro, params: { ...params, via: 'spelled' }, place: pick.place || null }; }
      return { say: macro === 'correct' ? 'What should I change?' : "There's nothing to do again yet.", ask: macro === 'correct' };
    }
    const was = m.last_macro;
    params = { ...was.params };
    if (macro === 'correct' && pick.params?.wrong_target) {
      const next = (m.candidates || []).find((c) => !same(c, valueOf(was.macro, was.params) || was.params.label));
      if (!next) return { say: 'Which one did you mean?', ask: true };
      if (VALUE_KEYS[was.macro]) params[VALUE_KEYS[was.macro]] = next; else params.label = next;
    } else if (macro === 'correct') {
      const v = spelled || pick.params?.value || '';
      if (!v) return { say: 'What should it be instead?', ask: true };
      if (VALUE_KEYS[was.macro]) params[VALUE_KEYS[was.macro]] = v; else if ('label' in params) params.label = v; else params.text = v;
      params.replaces = true;
      if (spelled && was.macro === 'open_place') params.via = 'spelled';
    } else if (macro === 'repeat' && pick.params?.scale && pick.params.scale !== 'same' && was.macro === 'scroll') {
      params.amount = pick.params.scale === 'more' ? 'page' : 'less';
    } else if (macro === 'repeat' && was.macro === 'open_place') {
      // "Try again" after a miss: clear the field and start over from the first letter.
      params.retry = true;
    }
    ({ macro } = was);
  }
  // "close the tab" is the close macro.
  if (macro === 'tab' && params.op === 'close') { macro = 'close'; params = { what: 'tab', ...(params.title ? { title: params.title } : {}) }; }
  // "it", "that", "this one": the object of the last instruction.
  for (const k of ['label', 'what', 'name']) {
    if (macro === 'open_place' || macro === 'close') continue;
    if (k in params && IT.test(String(params[k] ?? '').trim()) && m.last_object?.name) params[k] = m.last_object.name;
  }
  if (['list_rows', 'files', 'click', 'drag'].includes(macro) && !params.label && !params.labels && !params.name && !params.what && !params.column && m.last_object?.name && !params.nth && !params.there) {
    if (macro === 'drag') params.what = m.last_object.name; else if (macro === 'files') params.name = m.last_object.name; else params.label = m.last_object.name;
  }
  // A spelled value wins over the heard one.
  // The spelled letters win over the heard word, but a heard value that already holds them keeps the rest it said.
  const holds = (v) => typeof v === 'string' && v.split(/\s+/).some((w) => w.toUpperCase() === spelled) && v.trim().toUpperCase() !== spelled;
  if (spelled && VALUE_KEYS[macro] && holds(params[VALUE_KEYS[macro]])) { if (macro === 'open_place') params.via = 'spelled'; } else if (spelled && VALUE_KEYS[macro]) { params[VALUE_KEYS[macro]] = spelled; if (macro === 'open_place') params.via = 'spelled'; }
  if (spelled && macro === 'name_lookup') { macro = 'open_place'; params = { name: spelled, via: 'spelled' }; }
  // "type it", "search it": the last value named or spelled.
  const vk = VALUE_KEYS[macro];
  if (vk && IT.test(String(params[vk] ?? '').trim())) {
    if (!m.last_value) return { say: 'What should I type?', ask: true };
    params[vk] = m.last_value;
  }
  // Typing again into the field we typed into: replace, never append.
  if (macro === 'type_text' && m.typed && (!params.field || same(params.field, m.typed.field)) && ['type_text', 'search'].includes(m.last_macro?.macro)) params.replaces = true;
  return { macro, params, place: pick.place || null };
}

/**
 * The control a click means, by the shared name rule (nameJoined): the picked label when the request's words name it
 * (or name no control on screen); else the one control on screen whose whole name the request says, the longest when
 * several are said ("acmehub_daily_stats" over "stats"). Names shorter than four letters are never taken from words.
 */
export function namedTarget(label, said, elements) {
  const words = nameJoined(said);
  const controls = (elements || []).filter((e) => e.name && !/statictext|^text$|heading/i.test(e.role || ''));
  const inWords = (name) => { const k = nameJoined(name); return k.length >= 4 && words.includes(k); };
  if (!words || inWords(label)) return label;
  const said2 = controls.filter((e) => inWords(e.name)).sort((a, b) => nameJoined(b.name).length - nameJoined(a.name).length);
  if (!said2.length) return label;
  const best = said2[0];
  // Two different controls said as long as each other: the request doesn't settle it, so the pick stands.
  if (said2.length > 1 && nameJoined(said2[1].name).length === nameJoined(best.name).length && !sameName(said2[1].name, best.name)) return label;
  return best.name;
}

// Words of a spoken label that name no control: ordinals, the kind of thing, and fillers.
const LABEL_FILLER = new Set(['the', 'first', 'second', 'third', 'fourth', 'fifth', 'last', 'next', 'previous', 'top', 'one', 'that', 'this', 'about', 'from', 'with', 'for', 'called', 'named', 'labeled', 'labelled', 'and',
  'email', 'emails', 'mail', 'message', 'messages', 'row', 'item', 'link', 'button', 'tab', 'file', 'folder', 'channel', 'chat', 'thread', 'entry', 'result', 'open', 'click', 'press', 'please']);

/* ---------------------------------------------------------------- the step's app */
// Macros whose own words name the app they go to.
const APP_MACROS = new Set(['app_open', 'window_pick', 'go_back']);
// Macros that act on a window, and words that refer back to one ("restore it").
const WINDOW_MACROS = new Set(['window_state', 'window_place', 'window_to_desktop', 'close']);
const REFERS_BACK = /\b(?:it|that|this one|that one|lo|la)\b/i;
// Words that say the place is a chat app's conversation.
const CHAT_WORDS = /\b(?:channels?|dms?|direct messages?|chats?|conversations?|threads?|canal|chat)\b/i;
// Words of an app's name that don't name it alone ("Google", "Microsoft").
const VENDOR_WORDS = new Set(['google', 'microsoft', 'apple', 'the', 'app']);
/** Whether `text` names `app`: its whole name, or a word of it four letters or longer that isn't the vendor's. */
export function namesApp(text, app) {
  const words = (x) => nameTokens(String(x ?? '').replace(/[^\p{L}\p{N}]+/gu, ' ')).join(' ');
  const said = ` ${words(text)} `;
  const key = words(app);
  if (!key) return false;
  if (said.includes(` ${key} `)) return true;
  return key.split(' ').some((w) => w.length >= 4 && !VENDOR_WORDS.has(w) && said.includes(` ${w} `));
}
/**
 * The app a step acts in (the owner's 04:35 call: "open the first email" in Chrome raised Slack, the app a step before
 * had used): the app in front as main sees it when the step runs, unless this request names another. The picker's or
 * the operator's app is a hint, taken only when the person's words name it; the kind of app the request needs (a web
 * address's browser, a channel's chat app) when the front one isn't of it; a remembered app only when nothing but our
 * own window is in front. {app, why: 'named' | 'kind' | 'front' | 'remembered' | 'none'}.
 */
export function stepApp({ front = '', named = '', macro = '', heard = '', kind = '', remembered = '', oursFront = false, scope = '' }) {
  if (named && (APP_MACROS.has(macro) || namesApp(heard, named))) return { app: named, why: 'named' };
  // "In Slack" said just before, with no step run since: named by the person too.
  if (scope) return { app: scope, why: 'named' };
  // The kind of app the request needs, when the front one isn't of it: a web address's browser, a channel's chat app.
  if (kind) return { app: kind, why: 'kind' };
  // Our own window in front: the app the call was in, else the one behind ours.
  if (oursFront && remembered && !isOwnApp(remembered)) return { app: remembered, why: 'remembered' };
  // A window the request refers back to ("restore it", "put it on the left") that isn't in front any more.
  if (remembered && WINDOW_MACROS.has(macro) && REFERS_BACK.test(heard) && !same(remembered, front)) return { app: remembered, why: 'referred' };
  if (front) return { app: front, why: 'front' };
  if (named && !isOwnApp(named)) return { app: named, why: 'named' };
  if (remembered) return { app: remembered, why: 'remembered' };
  return { app: '', why: 'none' };
}

/* ---------------------------------------------------------------- running a step */

const DAYS = { monday: 'Mon', tuesday: 'Tue', wednesday: 'Wed', thursday: 'Thu', friday: 'Fri', saturday: 'Sat', sunday: 'Sun', lunes: 'Mon', martes: 'Tue', miercoles: 'Wed', miércoles: 'Wed', jueves: 'Thu', viernes: 'Fri', sabado: 'Sat', sábado: 'Sat', domingo: 'Sun' };
/** A widget control as said, as the words on it and the kind said ("bar", "legend", "row"). */
export function widgetLabel(said) {
  const asSaid = String(said || '').trim();
  let t = lower(asSaid);
  const kind = /\bbar\b/.test(t) ? 'bar' : /\blegend\b/.test(t) ? 'legend' : /\b(?:list|row)\b/.test(t) ? 'row' : '';
  t = t.replace(/\b(?:in|on|from|of) (?:the )?(?:widget(?:'s)? )?(?:list|legend|chart|widget|header)\b/g, '')
    .replace(/'s\b/g, '').replace(/\b(?:the|button|bar|row|on the widget)\b/g, '').replace(/\s+dot\s+/g, '.').replace(/\s+/g, ' ').trim();
  const day = DAYS[t];
  if (day) t = day;
  else if (t === lower(asSaid)) t = asSaid;
  else if (t) t = t.replace(/^./, (c) => c.toUpperCase());
  return { label: t || asSaid, kind };
}

// Icons people name by their look, and the names their controls carry.
const ICON_WORDS = {
  'gear|cog|cogwheel|engrane|engranaje': /settings|preferences|options|ajustes|preferencias/,
  'bell|campana': /activity|notifications|alerts|inbox/,
  'magnifier|magnifying glass|lupa': /search|find|buscar/,
  'pencil|lápiz|lapiz': /compose|edit|new message|write/,
  'plus|más': /^(?:new|add|create)\b|\b(?:new|add)\b/,
  'trash can|trash|bin|papelera': /delete|trash|remove/,
  'three dots|dots|kebab|ellipsis|puntos': /more|options|actions/,
  'house|home|casa': /^home$/,
  'star|estrella': /star|favorite/,
  'paperclip|clip': /attach/,
};

/** The screen a step sees, from main's plan_given read ({given: {stage, windows}}). */
export function screenFromGiven(read) {
  const stage = read?.given?.stage || {};
  return {
    app: stage.app || '', window: stage.window || '', table_id: stage.table_id || null,
    // A checkbox, switch or radio button reads its state as "0" or "1"; it is said as on or off.
    // Each element keeps the dialog it sits in, so a question that comes up over another dialog is told apart.
    elements: (stage.elements || []).map((e) => ({ n: e.n, role: e.role || '', name: e.label || '', ...(e.value !== undefined ? { value: e.value } : {}), ...(e.dialog ? { dialog: e.dialog } : {}),
      ...(e.focused ? { focused: true } : {}), ...(typeof e.y === 'number' ? { y: e.y } : {}), ...(typeof e.x === 'number' ? { x: e.x } : {}), ...(/check|switch|radio/i.test(e.role || '') && (e.value === '0' || e.value === '1') ? { checked: e.value === '1' } : {}) })),
    windows: read?.given?.windows || [],
    // A dialog the window shows (the helper names each element's dialog by its text): its text and buttons.
    ...dialogOf(stage.elements || []),
    // The front window's place and size (the window read, else the app's first on screen), for a move's readback.
    ...frameOf(read?.given?.windows || [], stage.app, stage.window),
    ...(read?.given?.pointer ? { pointer: read.given.pointer } : {}),
    // Widgets folded into the orb (titles and status): "bring the Acme widget back" names one of them.
    ...(Array.isArray(read?.given?.widgets_minimized) ? { widgets_minimized: read.given.widgets_minimized } : {}),
  };
}

function dialogOf(elements) {
  const inside = elements.filter((e) => e.dialog);
  if (!inside.length) return {};
  const text = inside[0].dialog;
  return { dialog: { text, buttons: inside.filter((e) => e.dialog === text && /button/i.test(e.role || '') && e.label).map((e) => e.label).slice(0, 6) } };
}

function frameOf(windows, app, title) {
  const w = windows.find((x) => x.app === app && x.title === title && x.frame) || windows.find((x) => x.app === app && !x.minimized && x.frame);
  return w ? { frame: JSON.stringify(w.frame) } : {};
}

const ok = (r) => r && Array.isArray(r.results) && r.results.length > 0 && r.results.every((x) => x.status === 'done');
const firstError = (r) => (r?.results || []).find((x) => x.status !== 'done')?.error || r?.error || '';
const quote = (s) => String(s || '').slice(0, 60);
// A message read back short: its first words, at most 60 characters.
const shortText = (s) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  if (t.length <= 60) return t;
  const cut = t.slice(0, 60);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 40)).trim()}…`;
};
const SEND_LABEL = /^send(?: now)?$/i;
/** A yes said outright with the request ("send them, yes", "sí, mándalo"); never a question ("yes?") or a no. */
const SAID_YES = /(?:^|[\s,.;!])(?:yes|yeah|yep|s[ií]|go ahead|do it)(?=$|[\s,.;!])(?![^?]*\?)/iu;
// A field that takes people (a mail's To, Cc and Bcc, an invite's guests): it suggests as you type.
const RECIPIENT_FIELD = /^(?:to|cc|bcc|recipients?|para|guests?|add guests|invite(?: people)?|add people)\b/i;

// What a confirmed step is: the kind main's guard lets through once the person said yes.
const CONFIRM_KINDS = { submit: 'send', close: 'unsaved', files: 'destroy', clipboard: null };
// A destructive action the server asked us to confirm, as the macro that runs after the yes.
const CONFIRMED_MACRO = {
  quit: (p) => ({ macro: 'close', params: { what: 'app', ...(p.app ? { app: p.app } : {}) } }), close_window: (p) => ({ macro: 'close', params: { what: 'window', ...(p.window ? { window: p.window } : {}) } }),
  close_tab: () => ({ macro: 'close', params: { what: 'tab' } }), send: () => ({ macro: 'submit', params: {} }),
  trash: (p) => ({ macro: 'files', params: { op: 'trash', name: p.target || '' } }), rename: (p) => ({ macro: 'files', params: { op: 'rename', name: p.target || '', to: p.to || '' } }),
  delete_message: (p) => ({ macro: 'click', params: { label: p.target || 'Delete' } }), delete: () => ({ macro: 'click', params: { label: 'Delete' } }),
  // Creating something others see (a channel): asked once, then its control pressed.
  create: (p) => ({ macro: 'click', params: { label: p.label || p.target || 'Create' } }), empty_trash: () => ({ macro: 'files', params: { op: 'empty_trash' } }),
};

/**
 * Runs one picked step. deps: {see() -> screen {app, window, elements:[{n, role, name, value?, focused?, checked?}],
 * windows?, front_target?, table_id?}, act(actions) -> {results:[{id, status, error?, read?}]} (main's run_actions:
 * always the visible lane), widget(op, args) -> {handled, ok, line} (main's widget_op), stop?(), voiceAsk?(target) (main's own question about the Send control 'c<n>', asked out loud), permit?(kind) (the
 * person said yes to this destructive step), os, memory}.
 * Returns {ok, line, asks?, record: {macro, params}} — line is only what the check saw; record is what ran.
 */
export async function runStep(pick, deps) {
  // A step never presses what opens the app's Help unless that is what it was asked for.
  if (!deps.helpGuarded) {
    const act = deps.act;
    const askedHelp = /\bhelp\b/i.test(JSON.stringify(pick.params || {})) || pick.macro === 'press_keys';
    deps = { ...deps, helpGuarded: true, act: (actions) => (!askedHelp && (actions || []).some(opensHelp) ? Promise.resolve({ results: (actions || []).map((a) => ({ id: a.id, status: 'failed', error: 'That would open Help, so I stopped.' })) }) : act(actions)) };
  }
  // Text to write, not dictated ("tell her I'm running late", "write a nice reply"): "Writing it…", the person's model
  // writes it from what is in view, then it is typed like any text (a send still shows it and asks first). A composed
  // text the voice model already gave (operate_computer's inputs) goes along as a candidate.
  // A rewrite ("make it sound friendlier": replace_text with compose) gets the whole field written over.
  if (['type_text', 'replace_text'].includes(pick.macro) && pick.params?.compose && !String(pick.params.text || '').trim()) {
    const fail = (line) => ({ ok: false, line, macro: pick.macro, params: { field: pick.params.field || '' }, record: { macro: pick.macro, params: { field: pick.params.field || '', composed: true } } });
    if (!deps.compose) return fail("I can't write that here, so nothing was typed.");
    await Promise.resolve(deps.say?.('Writing it…')).catch(() => null);
    const screen = await Promise.resolve(deps.see()).catch(() => null);
    const context = composeContext(screen, pick.params, deps.said);
    const wrote = await Promise.race([Promise.resolve(deps.compose({ context, ...(deps.candidate ? { candidate: String(deps.candidate).slice(0, 4000) } : {}) })).catch(() => null),
      new Promise((r) => { setTimeout(() => r(null), COMPOSE_MOST_MS); })]);
    const text = String(wrote?.text || '').trim();
    if (!text) return fail("I couldn't write it just now, so nothing was typed.");
    const { compose: _c, ...rest } = pick.params;
    const res = await runStep({ ...pick, params: { ...rest, text, payload: true } }, deps);
    return { ...res, record: { ...(res.record || {}), params: { ...(res.record?.params || {}), composed: true } } };
  }
  // Only the payload is typed (typePayload); the text itself never goes to a log.
  if (['type_text', 'replace_text'].includes(pick.macro) && typeof pick.params?.text === 'string' && !pick.params.payload) {
    const text = typePayload(pick.params.text, { candidate: deps.candidate });
    if (text !== pick.params.text) deps.log?.({ intent: 'type_payload', trimmed: true, from_inputs: Boolean(String(deps.candidate || '').trim()) });
    if (!text.trim() && pick.params.text.trim()) return { ok: true, asks: true, line: 'What should I type?', macro: 'ask', params: {}, record: { macro: 'ask', params: {} } };
    pick = { ...pick, params: { ...pick.params, text, payload: true } };
  }
  // A request sentence handed over as the name or query: the name it carries, or a question (never typed as is).
  const said = pick.params?.name ?? pick.params?.query ?? (pick.macro === 'search' ? pick.params?.text : undefined);
  if (['open_place', 'search', 'name_lookup'].includes(pick.macro) && typeof said === 'string') {
    const got = nameFromInstruction(said);
    if (got.instruction && !got.name) {
      deps.memory.set({ question: { kind: 'name' }, offer: null });
      return { ok: true, asks: true, line: 'Which name should I look for? You can spell it for me.', macro: 'ask', params: { offer_spelling: true }, record: { macro: 'ask', params: { question: 'name' } } };
    }
    if (got.instruction) pick = { ...pick, params: { ...pick.params, [pick.params?.name !== undefined ? 'name' : pick.params?.query !== undefined ? 'query' : 'text']: got.name } };
  }
  const { memory } = deps;
  const os = deps.os || 'mac';
  const m = memory.get();
  const out = (r, record) => ({ ...r, record: record || { macro: r.macro || pick.macro, params: r.params || pick.params || {} } });
  if (pick.macro === 'none') return out({ ok: true, line: '', macro: 'none', params: {} });
  // "You didn't type anything", "you're looking right at it": what the screen shows first, then the step again.
  if (pick.macro === 'recheck' && !pick.rechecked) {
    const now = await Promise.resolve(deps.see()).catch(() => null);
    const typedField = m.typed?.field;
    const f = (now?.elements || []).find((e) => (typedField ? same(e.name, typedField) : e.focused) && typeof e.value === 'string');
    const res = await runStep({ ...pick, rechecked: true }, deps);
    const seen = f ? (String(f.value || '').trim() ? `${f.name} showed "${quote(f.value)}".` : `${f.name} was empty.`) : '';
    return seen && res.line ? { ...res, line: `${seen} ${res.line}` } : res;
  }
  // A stop keeps the macro it stopped as the last one, so "go on" resumes it.
  if (pick.macro === 'stop') { await Promise.resolve(deps.stop?.()).catch(() => null); memory.set({ stopped: m.last_macro }); return out({ ok: true, line: 'Stopped.', macro: 'stop', params: {} }); }
  if (pick.macro === 'go_on') {
    if (!m.stopped) return out({ ok: false, line: "There's nothing to go on with.", macro: 'none', params: {} });
    return runStep({ macro: m.stopped.macro, params: m.stopped.params }, deps);
  }
  // No to a send: nothing posts, and the draft stays where it is (the person can change it or send it themselves).
  if (pick.macro === 'no' && m.question?.kind === 'yes_no' && ['submit', 'click'].includes(m.offer?.macro) && m.offer?.params?.confirmed) {
    memory.set({ question: null, offer: null });
    return out({ ok: true, line: "Okay, I didn't send it. The message is still in the box.", macro: 'no', params: {} });
  }
  // No to a name offered ("A or B?", "did you mean A?"): which name, then. No to anything else offered: nothing done.
  // No with nothing asked: nothing to answer (never a question about a name nobody offered).
  if (pick.macro === 'no') {
    const aboutName = m.question?.kind === 'either_or' || m.question?.kind === 'name' || (m.question?.kind === 'yes_no' && ['open_place', 'open_conversation', 'name_lookup'].includes(m.offer?.macro));
    if (aboutName) { memory.set({ question: { kind: 'name' }, offer: null }); return out({ ok: true, asks: true, line: 'Neither, then. What is the name? You can spell it for me.', macro: 'ask', params: { offer_spelling: true } }); }
    const asked = Boolean(m.question);
    memory.set({ question: null, offer: null });
    return out({ ok: true, line: asked ? "Okay, I won't." : 'Okay.', macro: asked ? 'no' : 'none', params: {} });
  }
  if (pick.macro === 'ask') {
    // A question named by its subject ("name", "window") is said as one.
    const key = /^[a-z_]+$/.test(String(pick.params?.question || '')) ? pick.params.question : '';
    let q = pick.params?.question || 'Which one do you mean?';
    if (key === 'name') q = pick.params?.offer_spelling === false ? 'Which name do you mean?' : 'Which name do you mean? You can spell it for me.';
    else if (key === 'window') {
      const now = await Promise.resolve(deps.see()).catch(() => null);
      const wins = (now?.windows || []).filter((w) => !isOwnApp(w.app) && w.app !== now?.app).map((w) => w.title);
      const options = pick.params?.options?.length ? pick.params.options : wins.slice(0, 3);
      q = options.length >= 2 ? `Which window: ${options.slice(0, -1).join(', ')} or ${options[options.length - 1]}?` : 'Which window do you mean?';
      if (options.length) pick = { ...pick, params: { ...pick.params, options } };
    } else if (key) q = `Which ${key.replace(/_/g, ' ')} do you mean?`;
    memory.set({ question: { kind: pick.params?.options?.length === 2 ? 'either_or' : 'name', options: pick.params?.options } });
    return out({ ok: true, line: q, asks: true, macro: 'ask', params: pick.params || {} });
  }
  if (pick.macro === 'refuse') {
    const why = pick.params?.reason === 'system_prompt' ? "That's a system prompt; I never answer those. Please answer it yourself." : "That's a password field; I never type or read passwords. Please type it yourself.";
    return out({ ok: true, line: why, macro: 'refuse', params: pick.params || {} });
  }
  if (pick.macro === 'anton') return out({ ok: true, handoff: pick.params?.request || '', line: '', macro: 'anton', params: pick.params || {} });
  if (pick.macro === 'scope') {
    memory.place(pick.place);
    // "In Slack": the person named the app the next step goes to (stepApp), until a step runs.
    memory.set({ scope: pick.place?.app && !isOwnApp(pick.place.app) ? pick.place.app : '' });
    const where = /^widget:/i.test(String(pick.place?.window || '')) ? `the ${String(pick.place.window).replace(/^widget:\s*/i, '')} widget` : pick.place?.app;
    return out({ ok: true, line: where ? `Okay, in ${where}.` : 'Okay.', macro: 'scope', params: pick.place?.window ? { window: pick.place.window } : {} });
  }
  if (pick.macro === 'confirm') {
    let p = pick.params || {};
    // Dictated words to send in a terminal (cowork-server 801f11919: confirm {action: 'send', text, app}): the words go
    // in, and the terminal guard asks the one question ('Send "<text>" to the terminal?') before Return.
    if (p.action === 'send' && p.text && !p.confirmed) {
      const shown = await Promise.resolve(deps.see()).catch(() => null);
      const app = p.app || shown?.app || '';
      if (isTerminal(app, (shown?.elements || []).find((e) => e.focused)?.name || '')) return runStep({ macro: 'type_text', params: { text: String(p.text), submit: true, payload: true }, place: pick.place }, deps);
    }
    // "Delete this", "delete this slide": the thing a delete acts on, said in the question (never "Delete it?"): what
    // the last step opened or pressed, else the title of what is open (a slide's title box).
    if (['delete', 'delete_message', 'trash'].includes(p.action) && (!p.target || /^(?:it|this|that|this one|the )?\s*(?:slide|email|mail|message|row|item|file|event|note|one|page)?$/i.test(String(p.target).trim()))) {
      const shown = await Promise.resolve(deps.see()).catch(() => null);
      const titled = (shown?.elements || []).find((e) => /text\s*field/i.test(e.role || '') && /^title(?:\s+box)?$/i.test(String(e.name || '').trim()) && String(e.value ?? '').trim());
      const last = ['click', 'open_place'].includes(m.last_macro?.macro) && m.last_object?.name ? m.last_object.name : '';
      const named = last || (titled ? String(titled.value).trim() : '');
      if (named) p = { ...p, target: named };
    }
    // The thing named loosely ("the go no go meeting"): the one item on screen whose name holds those words, by its
    // own name (up to its first comma: a calendar chip's "Launch go/no-go, 4:00 PM, …").
    if (p.target && p.action !== 'send') {
      const shown = await Promise.resolve(deps.see()).catch(() => null);
      const want = phraseOf(String(p.target).replace(/\b(?:the|meeting|event|one)\b/gi, ' ')).split(' ').filter(Boolean);
      const hits = [...new Set((shown?.elements || []).map((e) => String(e.name || '').split(', ')[0].trim())
        .filter((n) => n && want.length && want.every((w) => phraseOf(n).split(' ').includes(w))))];
      if (hits.length === 1) p = { ...p, target: hits[0] };
    }
    // Who a share goes to, said loosely ("minura"): the one person the screen or the call names that way.
    if (p.action === 'share' && p.to) {
      const shown = await Promise.resolve(deps.see()).catch(() => null);
      const who = matchName(String(p.to), [...(shown?.elements || []).map((e) => String(e.name || '').replace(/\s*<[^>]*>\s*$/, '')).filter((n) => n && !n.includes(',')), ...(m.confirmed_names || [])], m.confirmed_names);
      if (who && !who.others.length && who.fit >= 0.9) p = { ...p, to: who.name };
    }
    // A send asked about: what the message box holds and where it goes, from the screen.
    const now = p.action === 'send' ? await Promise.resolve(deps.see()).catch(() => null) : null;
    if (p.action === 'send' && (!p.to || !p.text)) {
      const box = (now?.elements || []).find((e) => /textarea|composer/.test(lower(e.role) + lower(e.name)));
      // A mail draft's own To field says where it goes; else the conversation in view.
      const toField = (now?.elements || []).find((e) => /text\s*field|combo/i.test(e.role || '') && /^(?:to|para|an|à|a)$/i.test(String(e.name || '').trim()) && String(e.value ?? '').trim());
      const to = toField ? String(toField.value).trim().replace(/,\s*$/, '') : conversationName(now);
      p = { ...p, ...(!p.text && box?.value ? { text: box.value } : {}), ...(!p.to && to ? { to } : {}) };
    }
    // The words to send, said with the send ("send see you at three"), go in the empty message box first: the draft
    // in view, then the one question (the owner: "just show what you are about to send and ask for confirmation").
    // A box that already holds other words is left as the person wrote it. Only a conversation's own box, with the
    // conversation in view and it the one named (never a box elsewhere: a mail page's closed compose body, another app).
    const here = p.to && (!p.target || phraseOf(p.target).trim() === phraseOf(p.to).trim());
    const box = p.action === 'send' && p.text && here ? (now?.elements || []).find((e) => typeof e.n === 'number' && /textarea|composer/.test(lower(e.role) + lower(e.name))) : null;
    // An empty box may say no value at all (a web page's empty text area).
    if (box && !String(box.value ?? '').trim() && !isOwnApp(now.app)) {
      const wrote = await deps.act([{ id: 'd1', kind: 'element.focus', target: { element_id: box.n, ...(now.table_id ? { table_id: now.table_id } : {}) } }, { id: 'd2', ...typeText(String(p.text)) }]).catch(() => null);
      if (!ok(wrote)) return out({ ok: false, line: "I couldn't put the message in the box, so nothing was sent.", macro: 'confirm', params: p });
      memory.set({ typed: { field: box.name || 'composer', text: String(p.text) } });
      const shown = await Promise.resolve(deps.see()).catch(() => null);
      const held = (shown?.elements || []).find((e) => typeof e.n === 'number' && isMessageBox(shown.app, e.role, e.name, shown.window));
      if (held && CHAT_APPS.some((a) => same(a, shown.app))) await Promise.resolve(deps.voiceAsk?.(`c${held.n}`)).catch(() => null);
    } else if (box && !phraseOf(box.value ?? '').includes(phraseOf(p.text))) {
      return out({ ok: false, line: `The message box already says "${quote(box.value)}", so I left it as it is.`, macro: 'confirm', params: p });
    }
    // Outside a chat app, Return in a mail's body is a new line: the yes presses the Send button the draft shows.
    const sendButton = now && !CHAT_APPS.some((a) => same(a, now.app)) ? (now.elements || []).find((e) => typeof e.n === 'number' && /button/i.test(e.role || '') && SEND_LABEL.test(String(e.name || '').trim())) : null;
    if (sendButton) await Promise.resolve(deps.voiceAsk?.(`c${sendButton.n}`)).catch(() => null);
    const then = sendButton ? { macro: 'click', params: { label: sendButton.name } } : CONFIRMED_MACRO[p.action]?.(p) || null;
    memory.set({ offer: then ? { ...then, params: { ...then.params, confirmed: true }, place: pick.place || m.last_place } : null, question: { kind: 'yes_no' } });
    const what = { quit: `Quit ${p.app || 'it'}`, close_window: `Close ${p.window || 'the window'}`, close_tab: 'Close the tab', send: `Send ${p.text ? `"${quote(p.text)}"` : 'it'}${p.to ? ` to ${p.to}` : ''}`, trash: `Move ${p.target || 'it'} to the Trash`, rename: `Rename ${p.target || 'it'}${p.to ? ` to ${p.to}` : ''}`, share: `Share ${p.target ? `"${quote(p.target)}"` : 'it'}${p.to ? ` with ${p.to}` : ''}`, delete_message: `Delete ${p.target ? `"${quote(p.target)}"` : 'the message'}`, delete: `Delete ${p.target ? `"${quote(p.target)}"` : 'it'}`, create: `Create ${p.what ? `${quote(p.what)}` : p.target ? `"${quote(p.target)}"` : 'it'}`, empty_trash: 'Empty the Trash' }[p.action] || 'Do that';
    return out({ ok: true, asks: true, line: `${what}${p.reason ? ` (${p.reason})` : ''}? Say yes to go ahead.`, macro: 'confirm', params: p });
  }
  if (pick.macro === 'undo') {
    const was = m.last_macro;
    if (!was) return out({ ok: false, line: "There's nothing to undo.", macro: 'none', params: {} });
    const inverse = ['app_open', 'window_pick', 'open_place'].includes(was.macro) ? { macro: 'go_back', params: {} }
      : was.macro === 'scroll' ? { macro: 'scroll', params: { ...was.params, dir: { up: 'down', down: 'up', left: 'right', right: 'left' }[was.params.dir || 'down'] } }
        : { macro: 'edit_text', params: { op: 'undo' } };
    return runStep({ macro: inverse.macro, params: inverse.params, place: was.place }, deps);
  }
  // Widgets: main's widget commands (W1-W3), never the planner; they never take focus.
  if (WIDGET_MACROS.includes(pick.macro)) {
    let p = pick.params || {};
    // A press said with where it is ("wednesday's bar", "trials in the legend", "example dot net in the list"):
    // the page is asked for the words that name it; the record keeps the kind said.
    let recorded = p;
    if (pick.macro === 'widget_click' && p.label) {
      const { label, kind: said } = widgetLabel(p.label);
      const kind = p.of || said;
      p = { ...p, label };
      delete p.of;
      recorded = { ...p, label: kind ? `${kind}:${label}` : label };
    }
    // A widget shown again after it was hidden or closed: a reopen.
    const shown = pick.macro === 'widget_show' ? await Promise.resolve(deps.see()).catch(() => null) : null;
    // Already on screen: said so, nothing moved.
    if (shown && p.title && (shown.widgets_shown || []).some((w) => same(w, p.title))) return out({ ok: true, line: `The ${p.title} widget is already on screen.`, macro: pick.macro, params: recorded });
    const r = await deps.widget('widget_op', { tool: pick.macro, ...p }).catch(() => null);
    const reopen = Boolean(shown && p.title && !(shown.widgets_shown || []).some((w) => same(w, p.title)));
    if (r?.handled && r.ok) memory.set({ last_macro: { macro: pick.macro, params: p, place: null }, last_object: { kind: 'widget', name: p.title || '' } });
    // Main's line for a show doesn't name the widget; the line does.
    let line = pick.macro === 'widget_show' && r?.handled && r.ok && p.title && /^The widget's back on screen\.?$/.test(String(r.line || '')) ? `The ${p.title} widget is on screen.` : r?.line || r?.error || "The widget didn't answer.";
    let done = Boolean(r?.handled && r.ok);
    // A show or close is said as the screen reads after it, never as the op that ran.
    if (done && (pick.macro === 'widget_show' || pick.macro === 'widget_close')) {
      const now = await Promise.resolve(deps.see()).catch(() => null);
      const list = now?.widgets_shown;
      if (Array.isArray(list)) {
        const name = p.title || memory.get().last_object?.name || '';
        const there = name ? list.some((w) => same(w, name)) : list.length > 0;
        const label = name ? `The ${name} widget` : 'The widget';
        if (pick.macro === 'widget_close') { done = !there; line = there ? `${label} is still on screen.` : `${label} is closed.`; }
        else if (!there) { done = false; line = `${label} isn't on screen.`; }
      }
    }
    return out({ ok: done, line, macro: pick.macro, params: reopen ? { ...recorded, reopen: true } : recorded });
  }
  const resolved = resolvePick(pick, memory);
  if (resolved.say) return out({ ok: false, line: resolved.say, asks: Boolean(resolved.ask), macro: resolved.ask ? 'ask' : 'none', params: {} });
  if (WIDGET_MACROS.includes(resolved.macro) || ['confirm', 'refuse', 'ask', 'none', 'scope'].includes(resolved.macro)) return runStep({ macro: resolved.macro, params: resolved.params, place: resolved.place }, deps);
  let { macro } = resolved;
  let { params } = resolved;
  let def = STEP_MACROS[macro];
  if (!def) return out({ ok: false, line: "That isn't a step I know.", macro: 'none', params: {} });
  const confirmed = Boolean(params.confirmed);
  delete params.confirmed;

  // "Now send it" after words were typed in a widget's ask box (not sent): that ask is sent, in the widget.
  const lastAsk = m.last_macro?.macro === 'widget_change' && m.last_macro.params?.send === false ? m.last_macro.params : null;
  if (macro === 'submit' && lastAsk && (!resolved.place?.app || isOwnApp(resolved.place.app) || /cowork/i.test(resolved.place.app))) {
    const r = await deps.widget('widget_op', { tool: 'widget_change', ...lastAsk, send: true }).catch(() => null);
    if (r?.handled && r.ok) memory.set({ last_macro: { macro: 'widget_change', params: { ...lastAsk, send: true }, place: null } });
    return out({ ok: Boolean(r?.handled && r.ok), line: r?.line || r?.error || "The widget didn't answer.", macro: 'submit', params: { field: 'widget:ask' } });
  }
  // 1. The place: named now, else the one discussed last, else the front window. Never ours.
  let screen = await deps.see();
  /* The address bar (the owner's 17:37 call: "type mail.google.com into the address bar" found no field, and a web
     address read as a tab's title found no tab): a web address goes in by the browser's own keys, never a field
     looked for by its label. A tab "titled" with an address no tab has, a tab with a url, and typing into the
     address, URL or search bar are browse {op: url}, in a new tab when one was asked for. */
  const tabShown = (t) => (screen.windows || []).some((w) => lower(w.title).includes(lower(t))) || (screen.elements || []).some((e) => /tab/i.test(e.role || '') && lower(e.name).includes(lower(t)));
  if (macro === 'tab' && (params.url || (params.op === 'title' && looksLikeAddress(params.title) && !tabShown(params.title)))) {
    params = { op: 'url', url: params.url || params.title, new_tab: params.op === 'new' || params.new_tab === true || /\bnew tab\b/i.test(deps.said || '') };
    macro = 'browse';
    def = STEP_MACROS.browse;
  } else if (macro === 'type_text' && typeof params.text === 'string' && (ADDRESS_BAR.test(params.field || '') || (!params.field && looksLikeAddress(params.text) && ADDRESS_BAR.test(deps.said || '')))) {
    params = { op: 'url', url: params.text.trim(), new_tab: /\bnew tab\b/i.test(deps.said || '') };
    macro = 'browse';
    def = STEP_MACROS.browse;
  } else if (macro === 'browse' && params.op === 'url' && params.new_tab === undefined && /\bnew tab\b/i.test(deps.said || '')) params = { ...params, new_tab: true };
  const behindOurs = isOwnApp(screen.app) ? screen.front_target || (screen.windows || []).find((w) => !isOwnApp(w.app) && !w.minimized)?.app || '' : screen.app;
  const startApp = behindOurs;
  let named = resolved.place?.app || (macro === 'app_open' ? params.app : '') || params.app || '';
  // A window named by its title: whichever app has it.
  if (!named && macro === 'window_pick' && params.title) named = (screen.windows || []).find((w) => lower(w.title).includes(lower(params.title)))?.app || '';
  const heardNow = String(deps.heard ?? deps.said ?? '');
  // A conversation said as one ("the channel X", "my DM with Dana") lives in a chat app: the one running, when the
  // app in front isn't one. Only the person's words make it one: an operator's goal never does (the 04:35 call).
  const chatRunning = (screen.windows || []).find((w) => CHAT_APPS.some((a) => same(a, w.app)))?.app || '';
  const chatKind = ['open_place', 'name_lookup', 'open_view'].includes(macro) && !CHAT_APPS.some((a) => same(a, behindOurs)) && CHAT_WORDS.test(heardNow) ? chatRunning : '';
  // A web address or a tab only exists in a browser: the one named, else the one running, when the front app isn't.
  const browserRunning = (screen.windows || []).find((w) => isBrowser(w.app))?.app || '';
  const browserMacro = ['browse', 'tab'].includes(macro);
  if (browserMacro && named && !isBrowser(named) && browserRunning) named = browserRunning;
  const browserKind = browserMacro && !isBrowser(behindOurs) ? (isBrowser(named) ? named : browserRunning) : '';
  // A folder or a file opens in the file manager.
  const filer = os === 'win' ? 'File Explorer' : 'Finder';
  const filesKind = macro === 'files' && !same(behindOurs, filer) ? filer : '';
  const chosen = stepApp({ front: behindOurs, named, macro, heard: heardNow, kind: browserKind || chatKind || filesKind, remembered: m.last_place?.app || '', oursFront: isOwnApp(screen.app), scope: m.scope || '' });
  let app = chosen.app;
  if (def.place) deps.log?.({ intent: 'step_app', front: behindOurs || '', chosen: app || '', why: chosen.why });
  // Never a different app than the one in front unless this request named it (or nothing of another app is in front).
  if (def.place && app && behindOurs && !same(app, behindOurs) && !['named', 'kind', 'referred'].includes(chosen.why) && !(chosen.why === 'remembered' && isOwnApp(screen.app))) return out({ ok: false, line: `${behindOurs} is in front, so I didn't switch to ${app}.`, macro, params });
  if (def.place && app && (!same(screen.app, app) || isOwnApp(screen.app))) {
    const up = await deps.act([{ id: 'p1', kind: 'app.front', target: { app: app }, args: { name: app } }]).catch(() => null);
    screen = await deps.see();
    if (!ok(up) || !same(screen.app, app)) return out({ ok: false, line: `I couldn't bring ${app} up${firstError(up) ? `: ${firstError(up)}` : screen.app ? `; ${isOwnApp(screen.app) ? 'our own window' : screen.app} is in front` : ''}.`, macro, params });
  }
  // A question about a named app while our widget is in front: that app's window is read, brought up first.
  if (macro === 'look' && resolved.place?.app && !isOwnApp(resolved.place.app) && !same(screen.app, resolved.place.app) && isOwnApp(screen.app)) {
    const up = await deps.act([{ id: 'p1', kind: 'app.front', target: { app: resolved.place.app }, args: { name: resolved.place.app } }]).catch(() => null);
    if (ok(up)) { screen = await deps.see(); app = resolved.place.app; }
  }
  if (def.place && !app) app = screen.app;
  if (def.place && isOwnApp(app)) return out({ ok: false, line: 'Which app should I do that in?', asks: true, macro: 'ask', params: {} });
  // "Toggle it": the switch discussed last, else the focused one; flipping it is setting it to the other state.
  if (macro === 'toggle' && !params.label) {
    const els = screen.elements || [];
    const it = (m.last_object?.name && els.find((e) => same(e.name, m.last_object.name) && typeof e.checked === 'boolean')) || els.find((e) => e.focused && typeof e.checked === 'boolean');
    if (!it) return out({ ok: false, asks: true, line: 'Which setting should I switch?', macro: 'ask', params: { about: 'setting' } });
    params = { ...params, label: it.name, ...(typeof params.on === 'boolean' ? {} : { on: !it.checked }) };
  }
  // A setting to turn on or off in an app showing no switches at all: its settings window first (the app's
  // settings shortcut), then the switch is looked for there.
  if (macro === 'toggle' && params.label && !(screen.elements || []).some((e) => /check|switch|toggle/.test(lower(e.role)))) {
    const opened = await deps.act([{ id: 's1', kind: 'key.press', args: { combo: `${M(os)}+,` } }]).catch(() => null);
    if (ok(opened)) screen = await deps.see();
  }
  // A name that is only text inside one row, link or button ("Kenzie Example" in the row "Kenzie Example, Lunch on
  // Friday?"): that control, as the person meant the item, never its text.
  if (macro === 'click' && params.label && params.element_id === undefined) {
    const els = screen.elements || [];
    const exact = els.filter((e) => same(e.name, params.label));
    if (exact.length && exact.every((e) => /statictext|^text$/i.test(e.role || ''))) {
      const holders = els.filter((e) => /row|link|button|cell|option|listitem/i.test(e.role || '') && String(e.name || '').split(/,\s*/).some((part) => same(part, params.label)));
      // Pressed by its element; the name said stays what is said and checked ("Opened Lunch on Friday?").
      // The line says the whole row ("Opened Kenzie Example, Lunch on Friday?"), the name said and what came with
      // it. "Delete this" then names what follows the name said in the row (a mail's subject after its sender),
      // or the name said when nothing follows it.
      const parts = holders[0] ? String(holders[0].name).split(/,\s*/) : [];
      const at = parts.findIndex((part) => same(part, params.label));
      const after = at >= 0 ? parts.slice(at + 1).join(', ') : '';
      if (holders.length === 1 && holders[0].n !== undefined) params = { ...params, element_id: holders[0].n, row: holders[0].name, item: after || params.label };
    }
  }
  // "Change it to 4500" on a sheet's selected cell (no field focused, a Name box naming the cell): what a cell said by
  // its reference takes, the text and Return, then back on it so the formula bar shows what it holds; select all
  // would select every cell.
  if (macro === 'replace_text' && !params.field && params.text && !(screen.elements || []).some((e) => e.focused && /text|area|combo/i.test(e.role || '') && !/^(?:name box|formula bar)$/i.test(String(e.name || '').trim()))) {
    const cell = /^[a-z]{1,3}\d{1,6}$/i.exec(String((screen.elements || []).find((e) => /^name box$/i.test(String(e.name || '').trim()))?.value || '').trim())?.[0];
    if (cell) { macro = 'type_text'; def = STEP_MACROS.type_text; params = { text: params.text, field: `cell ${cell.toUpperCase()}`, submit: true }; }
  }
  // "Click eng oncall in the sidebar": where it is is no part of its name; the name alone is looked for (and matched
  // as any name said is, "weekly standup" being "#weekly-standup").
  if (macro === 'click' && params.label && !(screen.elements || []).some((e) => sameName(e.name, params.label))) {
    const bare = withoutWhere(params.label);
    if (bare && bare !== params.label && (screen.elements || []).some((e) => e.name && nameFit(bare, e.name) >= NAME_FIT)) params = { ...params, label: bare };
  }
  // A click's target, by the shared name rule (the owner's 04:35 call: "click the sidebar channel labeled
  // acmehub_daily_stats" was picked as "Manage my sidebar"): the control the request names wins over a label it doesn't.
  if (macro === 'click' && params.label && params.element_id === undefined && !params.there && !params.nth) {
    // "…in a new tab" says how to open it, never a control to press (E14-03: "open it in a new tab" pressed New Tab).
    const how = (t) => (params.new_tab ? String(t || '').replace(/\b(?:in|on)\s+(?:a\s+)?new\s+(?:tab|window)\b/gi, ' ') : String(t || ''));
    const named = namedTarget(params.label, `${how(deps.heard)} ${how(deps.said)}`, screen.elements || []);
    if (named && named !== params.label) params = { ...params, label: named };
  }
  const ctx = { os, app, screen, memory: m };
  // "Go to messages and filter by M": the direct messages first, seen open by their heading, then the search there.
  // Not seen: said, and nothing searched (never the whole app's search in their place).
  if (macro === 'search' && params.scope === 'direct_messages' && !dmsShown(screen)) {
    const entry = dmsEntry(screen);
    if (!entry) return finish({ ok: false, line: `I don't see the direct messages in ${app || 'this app'}, so I didn't search.` });
    const went = await deps.act([{ id: 'd1', kind: 'element.press', target: { label: entry.name, element_id: entry.n, ...(screen.table_id ? { table_id: screen.table_id } : {}) } }]).catch(() => null);
    const now = ok(went) ? await deps.see() : null;
    if (!now || !dmsShown(now)) return finish({ ok: false, line: `I pressed ${entry.name}, but I can't see the direct messages open, so I didn't search.` });
    screen = now;
    ctx.screen = now;
  }
  const shownNames = (screen.elements || []).map((e) => e.name).filter(Boolean);
  // The page already showing is no click target (its selected tab, its window's title): "click the pricing one" on a
  // search for pricing is the result, never the tab the search is in.
  // Nor is an address the page prints as text under a result (the result's link is).
  const showing = (e) => (/tab/i.test(e.role || '') && String(e.value) === '1') || Boolean(screen.window && same(e.name, screen.window))
    || (/statictext|^text$/i.test(e.role || '') && /^(?:https?:\/\/|www\.)\S+$/i.test(String(e.name || '').trim()));
  const clickable = (screen.elements || []).filter((e) => e.name && !showing(e));
  // A name said that only a longer label holds (a calendar's event chip): that control, by its number.
  if (macro === 'click' && params.label && params.element_id === undefined && !shownNames.some((n) => same(n, params.label))) {
    // step-macros.8: an event's `when` (now | today) says which showing, as the person's words would.
    const when = params.when === 'now' ? 'right now' : params.when === 'today' ? 'today' : '';
    const hits = phraseHits(params.label, clickable, { words: `${deps.said || ''} ${params.label} ${when}`, at: deps.now?.() ?? Date.now() });
    if (hits.length > 1 && hits[0].score === hits[1].score && !pick.spelled) {
      const short = (x) => quote(String(x).slice(0, 60));
      memory.set({ candidates: hits.map((x) => x.name), question: { kind: 'either_or', options: [hits[0].name, hits[1].name] } });
      return out({ ok: false, asks: true, line: `Do you mean ${short(hits[0].name)} or ${short(hits[1].name)}?`, macro: 'ask', params: { about: params.label, options: [hits[0].name, hits[1].name] } });
    }
    if (hits.length) params = { ...params, label: hits[0].name, element_id: hits[0].n };
  }

  // Names: a spelled or confirmed name wins, then the screen; a loose match is said, never typed as heard.
  if (macro === 'open_place' || (macro === 'click' && params.label)) {
    const heard = macro === 'open_place' ? params.name : params.label;
    const alias = (m.aliases || {})[lower(heard)];
    const hit = alias ? { name: alias, fit: 1, others: [] } : matchName(heard, macro === 'open_place' ? shownNames.filter((n) => !/^(?:search|send|preferences|activity|dms|composer)$/i.test(n)) : clickable.map((e) => e.name), m.confirmed_names, { group: params.kind === 'group_dm' });
    if (hit && hit.others.length && hit.fit < 1 && !pick.spelled) {
      memory.set({ candidates: [hit.name, ...hit.others], question: { kind: 'either_or', options: [hit.name, hit.others[0]] } });
      return out({ ok: false, asks: true, line: `Do you mean ${hit.name} or ${hit.others[0]}?`, macro: 'ask', params: { about: heard, options: [hit.name, hit.others[0]] } });
    }
    if (hit) {
      memory.set({ candidates: [hit.name, ...hit.others] });
      params = macro === 'open_place' ? { ...params, name: hit.name, via: ['spelled', 'accepted_match'].includes(params.via) ? params.via : alias || Object.entries(m.aliases || {}).some(([h, n]) => n === hit.name && !same(h, n)) || ((m.confirmed_names || []).includes(hit.name) && !shownNames.includes(heard)) ? 'memory' : 'screen', onScreen: shownNames.includes(hit.name) } : { ...params, label: hit.name };
    }
  }
  // "replace Tuesday with Wednesday" with no field said or focused: the one field that holds the words, recorded.
  if (macro === 'replace_text' && params.find && !params.field && !(screen.elements || []).some((e) => e.focused && typeof e.value === 'string')) {
    const holds = (screen.elements || []).filter((e) => typeof e.value === 'string' && lower(e.value).includes(lower(params.find)) && /text|area|field|combo|search/i.test(e.role || ''));
    if (holds.length === 1 && holds[0].name) params = { ...params, field: holds[0].name };
  }
  // A label that only says which in order ("that last one", "the second result", "el primero"): by its place.
  if (macro === 'click' && params.label && !params.nth) {
    const said = /^(?:(?:that|the|this|el|la)\s+)?(first|second|third|fourth|fifth|last|primero|primera|segundo|segunda|tercero|tercera|[uú]ltimo|[uú]ltima)\s*(one|result|link|row|item|email|message|file|event|option|suggestion|resultado|enlace)?$/i.exec(String(params.label).trim());
    const ORDER = { first: 1, primero: 1, primera: 1, second: 2, segundo: 2, segunda: 2, third: 3, tercero: 3, tercera: 3, fourth: 4, fifth: 5, last: -1, último: -1, ultimo: -1, última: -1, ultima: -1 };
    if (said && !(screen.elements || []).some((e) => same(e.name, params.label))) {
      const of = { one: '', item: '', resultado: 'result', enlace: 'link', email: 'row' }[lower(said[2] || 'one')] ?? lower(said[2]);
      const rest = { ...params, nth: ORDER[lower(said[1])] };
      delete rest.label;
      params = of ? { ...rest, of } : rest;
    }
  }
  // "the second link", "the last message": order the matching elements, pick.
  if (macro === 'click' && params.nth && !params.label) {
    const KIND = { event: /button|link|cell/, suggestion: /option|suggestion/, result: /result|row|link|cell/, message: /text|message/, link: /link/, row: /row/, file: /row/, button: /button/, tab: /tab/ };
    const kindOf = KIND[lower(params.of || '').replace(/s$/, '')];
    // Results first when there are results; the main list before the sidebar.
    let rows = (screen.elements || []).filter((e) => (params.of ? (kindOf || new RegExp(lower(params.of))).test(lower(e.role)) : /row|link|result|option/.test(lower(e.role))) && !(e.area === 'sidebar' && params.of && params.of !== 'row'));
    if (/^results?$/.test(lower(params.of || '')) && rows.some((e) => e.area === 'results' || /result/.test(lower(e.role)))) rows = rows.filter((e) => e.area === 'results' || /result/.test(lower(e.role)));
    if (rows.some((e) => e.area !== 'sidebar')) rows = rows.filter((e) => e.area !== 'sidebar');
    // A search page's results, not its tabs (All, Images): the links whose title the page shows under an address,
    // as result lists do.
    if (!params.of || /^results?$/.test(lower(params.of))) {
      const els = screen.elements || [];
      const titled = new Set(els.flatMap((e, i) => (/statictext|^text$/i.test(e.role || '') && /^(?:https?:\/\/|www\.)\S+$/i.test(String(e.name || '').trim()) && els[i + 1]?.name ? [els[i + 1].name] : [])));
      const results = rows.filter((e) => /link/i.test(e.role || '') && titled.has(e.name));
      if (results.length) { rows = results; if (!params.of) params = { ...params, of: 'result' }; }
    }
    // A table's rows are the items, not their cells as well (live eval: "the next one" pressed the first row's cell).
    if (rows.some((e) => /row/.test(lower(e.role))) && rows.some((e) => /cell/.test(lower(e.role)))) rows = rows.filter((e) => !/cell/.test(lower(e.role)));
    // Items the page names by their number ("Slide 3: Metrics", "Page 2"), whatever their role: by that number.
    if (!rows.length && params.of) {
      const word = lower(params.of).replace(/s$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const numbered = (screen.elements || []).filter((e) => typeof e.n === 'number' && new RegExp(`^${word}\\s+\\d+\\b`, 'i').test(String(e.name || '').trim()));
      const byNumber = new Map();
      for (const e of numbered) { const k = Number(/\d+/.exec(e.name)[0]); if (!byNumber.has(k)) byNumber.set(k, e); }
      rows = [...byNumber.entries()].sort((x, y) => x[0] - y[0]).map(([, e]) => e);
    }
    // Suggestions the screen reads as text: the ones the typing brought up, still on screen.
    if (!rows.length && kindOf === KIND.suggestion && (m.suggestions || []).length) rows = m.suggestions.map((name) => (screen.elements || []).find((e) => typeof e.n === 'number' && e.name === name)).filter(Boolean);
    const at = params.nth < 0 ? rows[rows.length + params.nth] : rows[params.nth - 1];
    if (!at) return out({ ok: false, line: `I see ${rows.length} ${params.of || 'item'}${rows.length === 1 ? '' : 's'}; there isn't a ${params.nth < 0 ? 'last one' : `number ${params.nth}`}.`, macro, params });
    params = { ...params, label: at.name, element_id: at.n };
    memory.set({ candidates: rows.map((r) => r.name) });
  }
  // Words to search or type: no trailing "in <app>", and a heard word that sounds like a name confirmed earlier in
  // the call is that name ("menorah" after Minura was confirmed).
  if ((macro === 'search' || macro === 'type_text') && typeof params.text === 'string') {
    const apps = [...new Set([app, ...(screen.windows || []).map((w) => w.app)].filter(Boolean))];
    let text = params.text;
    for (const a of apps) text = text.replace(new RegExp(`\\s+(?:in|en|on)\\s+${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), '');
    const people = (screen.elements || []).filter((e) => /row|option/.test(lower(e.role)) && /sidebar|dms/.test(lower(e.area || '')) && !String(e.name).startsWith('#')).map((e) => e.name);
    const known = [...(m.confirmed_names || []), ...people].flatMap((n) => String(n).replace(/^[#@]/, '').split(/\s+/)).filter((t) => t.length >= 4);
    text = text.split(/(\s+)/).map((wd) => {
      if (wd.trim().length < 4 || known.some((k) => same(k, wd))) return wd;
      const hit = known.find((k) => soundKey(k) === soundKey(wd) && nameFit(wd, k) >= NAME_FIT);
      return hit || wd;
    }).join('');
    if (text !== params.text) params = { ...params, text };
  }
  // Labels as said ("the row with acme", "date", "dana's row"): the control on screen they name.
  const resolveLabel = (said, roles) => {
    if (!said || typeof said !== 'string') return said;
    const pool = (screen.elements || []).filter((e) => e.name && (!roles || roles.test(lower(e.role))));
    const clean = said.replace(/^(?:the )?(?:row|column|file|folder|button|tab|card)s? (?:with|called|named)\s+/i, '').replace(/\b(?:row|column|file|folder|too|also)\b/gi, '').replace(/'s\b/g, '').trim();
    const exact = pool.find((e) => same(e.name, clean));
    if (exact) return exact.name;
    // "The blue button": the default button, the one a Mac draws in blue.
    if (/\b(?:blue|default|primary|azul)\b/i.test(said)) {
      const def0 = pool.filter((e) => e.default && /button/.test(lower(e.role)));
      if (def0.length === 1) return def0[0].name;
    }
    // An icon said by its look ("the little gear", "the bell"): the control it stands for, when only one fits.
    const bare = lower(clean).replace(/\b(?:little|small|tiny|big|icon|button|the|that|this|one)\b/g, '').replace(/\s+/g, ' ').trim();
    const icon = Object.entries(ICON_WORDS).find(([k]) => new RegExp(`\\b(?:${k})\\b`).test(bare))?.[1];
    if (icon) {
      const fit = pool.filter((e) => icon.test(lower(e.name)) || icon.test(lower(e.description || '')));
      if (fit.length === 1) return fit[0].name;
    }
    if (bare && bare !== lower(clean)) { const again = pool.find((e) => same(e.name, bare)); if (again) return again.name; }
    // A control named by its kind ("the slider", "the checkbox"): the only one of that kind on screen.
    const kindSaid = /^(?:the )?(slider|checkbox|check box|switch|toggle|stepper|field|text field|popup|dropdown|menu)$/i.exec(clean)?.[1];
    if (kindSaid) {
      const role = { 'check box': 'checkbox', toggle: 'switch|checkbox', 'text field': 'field|textfield', dropdown: 'popup|combo', menu: 'popup|menu' }[lower(kindSaid)] || lower(kindSaid);
      const ofKind = pool.filter((e) => new RegExp(role).test(lower(e.role)));
      if (ofKind.length === 1) return ofKind[0].name;
    }
    // Words said that only part of a label holds: every word that names something (never an ordinal, the kind of
    // thing, or a filler) in the one label (the owner's 04:35 call: "the first email about Northwind" was pressed as
    // "first time", by its first word alone).
    const named = nameTokens(clean.replace(/[^\p{L}\p{N}_\-. ]+/gu, ' ')).filter((w) => w.length >= 3 && !LABEL_FILLER.has(w));
    const word = named.length ? pool.filter((e) => { const have = nameTokens(e.name); return named.every((w) => have.some((h) => h.startsWith(w))); }) : [];
    if (word.length === 1) return word[0].name;
    // A word said in another language that shares its stem ("notificaciones", "notifications").
    const fold = (x) => lower(x).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const stem = fold(bare || clean).split(/\s+/).filter((w) => w.length >= 7).map((w) => w.slice(0, 6));
    const stemmed = stem.length ? pool.filter((e) => fold(e.name).split(/[\s_.-]+/).some((w) => stem.some((st) => w.startsWith(st)))) : [];
    if (stemmed.length === 1) return stemmed[0].name;
    const hit = matchName(clean, pool.map((e) => e.name));
    return hit && !hit.others.length ? hit.name : said;
  };
  if (macro === 'click' && params.label && !shownNames.some((n) => same(n, params.label))) params = { ...params, label: resolveLabel(params.label) };
  if (macro === 'list_rows') {
    if (params.label) params = { ...params, label: resolveLabel(params.label, /row|cell|card/) };
    if (params.labels) params = { ...params, labels: params.labels.map((l) => resolveLabel(l, /row|cell|card/)) };
    if (params.column) params = { ...params, column: resolveLabel(params.column.replace(/\b(?:biggest|largest|smallest|newest|oldest|first|last|descending|ascending)\b/gi, '').trim(), /header/) };
  }
  if (['toggle', 'set_value'].includes(macro) && params.label) params = { ...params, label: resolveLabel(params.label, /check|switch|slider|field|stepper|combo|popup|radio/) };
  if (macro === 'pick_option' && params.menu) params = { ...params, menu: resolveLabel(params.menu, /popup|radio|combo|menu/) };
  // A menu named by what it offers ("Day/Week/Month") rather than its own name ("View"): the one pop-up holding the option.
  if (macro === 'pick_option' && params.option && !(screen.elements || []).some((e) => same(e.name, params.menu))) {
    // A pop-up that lists no options: the one whose value is among the choices the menu was named by.
    const named = String(params.menu || '').split(/\s*(?:\/|\||,|\bor\b)\s*/i).filter(Boolean);
    let holding = (screen.elements || []).filter((e) => Array.isArray(e.options) && e.options.some((o) => same(o, params.option)));
    if (!holding.length && named.length > 1) holding = (screen.elements || []).filter((e) => /popup|combo/i.test(e.role || '') && named.some((x) => same(x, e.value)));
    if (holding.length === 1 && holding[0].name) params = { ...params, menu: holding[0].name };
  }
  // "Bring back the minimized one": the minimized window, the front app's first.
  if (macro === 'window_state' && params.state === 'restore' && !params.window) {
    const mins = (screen.windows || []).filter((w) => w.minimized && !isOwnApp(w.app));
    const it = mins.find((w) => same(w.app, app || screen.app)) || (mins.length === 1 ? mins[0] : null);
    if (it) { params = { ...params, window: it.title, app: it.app }; app = it.app; }
  }
  // An option the menu doesn't have: nothing is chosen; the menu's options are said, and which one is asked.
  if (macro === 'pick_option' && params.option) {
    const menuEl = (screen.elements || []).find((e) => Array.isArray(e.options) && e.options.length && (params.menu ? same(e.name, params.menu) : e.options.some((o) => same(o, params.option))));
    if (menuEl && !menuEl.options.some((o) => same(o, params.option))) {
      memory.set({ question: { kind: 'option', about: menuEl.name }, candidates: [...menuEl.options] });
      return out({ ok: false, asks: true, line: `${menuEl.name} has no ${quote(params.option)} option; it has ${andList(menuEl.options).replace(/ and ([^,]+)$/, ' or $1')}. Which one?`, macro, params: { ...params, menu: menuEl.name, ...(app ? { app } : {}) } });
    }
  }
  // "Close the tab", "close this window": a title that is only a pointing word means the one in front.
  if (['close', 'tab'].includes(macro) && typeof params.title === 'string' && /^(?:the|this|that|it|current|this one|esta|este|la|el)$/i.test(params.title.trim())) { params = { ...params }; delete params.title; }
  // A drag with no item named (step-macros.5) moves the selection, else what was discussed last.
  if (macro === 'drag' && !params.what) {
    const sel = (screen.elements || []).find((e) => e.selected && e.name && !/tab/.test(lower(e.role)))?.name || m.last_object?.name;
    if (sel) params = { ...params, what: sel };
  }
  if (macro === 'drag' && !params.what) return finish({ ok: false, line: "I don't know what to drag; nothing is selected. Say which one." });
  if (macro === 'drag' && dragsAWay(params) && !dividerFor(screen, params.what)) return finish({ ok: false, line: `I don't see the ${String(params.what).replace(/^the\s+/i, '')} on screen.` });
  if (macro === 'drag' && !dragsAWay(params)) params = { ...params, what: resolveLabel(params.what), to: resolveLabel(params.to) };
  if (macro === 'files' && params.name) params = { ...params, name: resolveLabel(params.name, /row|cell/) };
  // A press on a button of the open dialog is the dialog macro.
  if (macro === 'click' && params.label && screen.dialog && !screen.dialog.system) {
    const b = (screen.dialog.buttons || []).find((x) => same(x, params.label));
    if (b) { macro = 'dialog'; def = STEP_MACROS.dialog; params = { button: b }; }
  }
  // "Read that", "what does it say": the dialog when one is open, else what was discussed last; a count is of results.
  // "What does it say" with a dialog open: the dialog, unless what was discussed is itself on screen.
  if (macro === 'look' && params.target === 'last_object' && screen.dialog && !(m.last_object?.name && (screen.elements || []).some((e) => lower(e.name).includes(lower(m.last_object.name))))) params = { ...params, target: 'dialog' };
  if (macro === 'look' && !params.target) {
    if (params.question === 'read') params = { ...params, target: screen.dialog ? 'dialog' : m.last_object?.name ? 'last_object' : (screen.elements || []).some((e) => e.area === 'messages' || /message/.test(lower(e.role))) ? 'last_message' : undefined };
    if (params.question === 'count' && (screen.elements || []).some((e) => e.area === 'results' || /result/.test(lower(e.role)))) params = { ...params, target: 'results' };
    if (!params.target) delete params.target;
  }
  // What no step can do here: said plainly, nothing run.
  const cannot = def.cannot?.(params, ctx) || (macro === 'edit_text' && params.op === 'capitalize' && !lastWord(screen) ? "I can't see the word to capitalize; the field doesn't show its text." : null);
  if (cannot) return finish({ ok: false, line: cannot });
  if (macro === 'click' && params.there && !screen.pointer) return finish({ ok: false, line: "I can't tell where the pointer is, so I didn't click. Say what to click instead." });
  // A system prompt is never ours to answer.
  if (screen.dialog?.system && (macro === 'dialog' || macro === 'click')) return runStep({ macro: 'refuse', params: { reason: 'system_prompt' } }, deps);
  // A send with nothing in the message box.
  if (macro === 'submit' && CHAT_APPS.some((a) => same(a, app))) {
    const box = (screen.elements || []).find((e) => /textarea/.test(lower(e.role)) || /composer|message/.test(lower(e.name)));
    if (box && !String(box.value || '').trim() && !(screen.elements || []).some((e) => /search|switcher/.test(lower(e.name)) && e.focused)) return finish({ ok: false, line: 'The message box is empty, so there is nothing to send.' });
  }
  // Already there.
  if (macro === 'desktop_switch' && params.n && screen.desktop === params.n) return finish({ ok: true, line: `You're already on desktop ${params.n}.` });
  if ((macro === 'desktop_switch' || macro === 'window_to_desktop') && params.n && screen.desktops && params.n > screen.desktops) return finish({ ok: false, line: `There are ${screen.desktops} desktops; there's no desktop ${params.n}.` });
  if (macro === 'window_to_desktop' && params.n && screen.desktop === params.n && !(screen.windows || []).find((w) => same(w.title, screen.window))?.all_desktops) return finish({ ok: true, line: `It's already on desktop ${params.n}.` });
  // Toggle: read the state; press only if needed.
  if (macro === 'toggle' && typeof params.on === 'boolean') {
    const el = (screen.elements || []).find((e) => nameFit(params.label, e.name) >= NAME_FIT && typeof e.checked === 'boolean');
    if (el && el.checked === params.on) return finish({ ok: true, line: `${el.name} is already ${params.on ? 'on' : 'off'}; I left it.` });
  }
  // Destructive or a send: ask first, unless the person already said yes. Whatever the macro, steps that would
  // post a chat app's non-empty message (Return in the message box, or pressing Send) are a send.
  const box = (screen.elements || []).find((e) => isMessageBox(app, e.role, e.name, screen.window)) || null;
  // A terminal (the owner's 05:33 call): Return after typed text runs it or sends it to the program there, a send too.
  const term = isTerminal(app, (screen.elements || []).find((e) => e.focused)?.name || '');
  const termTyped = term && m.typed?.terminal ? String(m.typed.text || '') : '';
  const otherFocus = (screen.elements || []).some((e) => e.focused && e !== box && /field|search|combo|switcher/.test(lower(e.role) + lower(e.name)));
  // Text reaches the message box unless a step first opens another field (a switcher, search or find).
  // The step that would post: its index, and whether it is the Send control or Return (in a typed text's newline
  // too), or -1.
  const postAt = (st) => {
    if (term) {
      let filled = Boolean(termTyped.trim());
      for (const [i, a] of st.entries()) {
        const text = String(a.args?.text || '');
        if (a.kind === 'key.type' && /\n/.test(text) && (filled || text.split('\n')[0].trim())) return i;
        if (a.kind === 'key.type' && text.trim()) filled = true;
        if (filled && a.kind === 'key.press' && /^(?:return|enter)$/i.test(String(a.args?.combo || ''))) return i;
      }
      return -1;
    }
    if (!box) return -1;
    let filled = Boolean(String(box.value || '').trim());
    let elsewhere = otherFocus;
    for (const [i, a] of st.entries()) {
      if ((a.kind === 'key.press' && /^(?:cmd|ctrl)\+(?:shift\+)?[kgftj]$/i.test(a.args?.combo || '')) || ((a.kind === 'element.press' || a.kind === 'element.focus') && /search|find|switcher|filter/i.test(String(a.target?.label || '')))) elsewhere = true;
      if (a.kind === 'key.type' && !elsewhere && String(a.args?.text || '').trim()) filled = true;
      const enter = (a.kind === 'key.press' && postsMessage(app, a.args?.combo || '', screen.window)) || (a.kind === 'key.type' && /\n/.test(a.args?.text || '') && postsMessage(app, 'return', screen.window));
      if (filled && ((enter && !elsewhere) || (a.kind === 'element.press' && SEND_LABEL.test(String(a.target?.label || '').trim())))) return i;
    }
    return -1;
  };
  const planned = def.steps(params, ctx);
  const posts = macro !== 'confirm' ? postAt(planned) : -1;
  const kind = def.confirm?.(params, ctx) || (posts >= 0 ? 'send' : null);
  if (kind && !confirmed) {
    let shown = screen;
    let then = { macro, params: { ...params, confirmed: true }, place: { app } };
    // Anything that goes to another person: the draft first goes where it will be sent, in view (the message box,
    // under the conversation's name), and the question is asked about what the screen then shows. Only the post
    // waits for the yes; a no, or no answer, leaves the draft there (the owner: "just show what you are about to
    // send and ask for confirmation").
    if (kind === 'send' && posts >= 0 && !isOwnApp(screen.app)) {
      const at = planned[posts];
      const typedPost = at.kind === 'key.type' && /\n/.test(at.args?.text || '');
      const draft = [...planned.slice(0, posts), ...(typedPost && String(at.args.text).replace(/\n+$/, '').trim() ? [{ ...at, args: { ...at.args, text: String(at.args.text).replace(/\n+$/, '') } }] : [])];
      if (draft.some((a) => /^(?:key\.type|element\.(?:type|set))$/.test(a.kind))) {
        const wrote = await deps.act(draft.map((a, i) => ({ id: `d${i + 1}`, ...a }))).catch(() => null);
        if (!ok(wrote)) return finish({ ok: false, line: term ? "I couldn't type it in the terminal, so nothing was sent." : "I couldn't put the message in the box, so nothing was sent." });
        shown = (await deps.see()) || screen;
        const typedNow = draft.filter((a) => a.kind === 'key.type').map((a) => String(a.args?.text || '')).join('');
        memory.set({ typed: term ? { field: 'terminal', terminal: true, text: `${termTyped}${typedNow}` } : { field: 'composer' } });
      }
      then = at.kind === 'element.press' ? { macro: 'click', params: { label: at.target?.label || 'Send', confirmed: true }, place: { app } } : { macro: 'submit', params: { confirmed: true }, place: { app } };
    }
    memory.set({ offer: then, question: { kind: 'yes_no' } });
    const text = term ? String(memory.get().typed?.text ?? termTyped) : (shown.elements || []).find((e) => /textarea|composer/.test(lower(e.role) + lower(e.name)))?.value;
    const to = term ? 'the terminal' : String((shown.elements || []).find((e) => e.role === 'heading')?.name || '').replace(/^#\s*/, '#');
    const edited = (screen.windows || []).find((w) => w.edited && same(w.app, params.app || app) && (params.what === 'app' || same(w.title, screen.window)));
    if (kind === 'send' && term) await Promise.resolve(deps.voiceAsk?.('terminal')).catch(() => null);
    else if (kind === 'send') {
      // Main's question too, for what the yes will post with (the Send control, or Return in the message box): the
      // spoken yes is the only confirmation it needs.
      const by = then.macro === 'click'
        ? (shown.elements || []).find((e) => typeof e.n === 'number' && /button/i.test(e.role || '') && SEND_LABEL.test(String(e.name || '').trim()))
        : (shown.elements || []).find((e) => typeof e.n === 'number' && isMessageBox(app, e.role, e.name, shown.window || screen.window));
      if (by) await Promise.resolve(deps.voiceAsk?.(`c${by.n}`)).catch(() => null);
    }
    const line = kind === 'send' ? `Send "${shortText(text)}"${to ? ` to ${to}` : ''}?` : `${edited?.title || params.app || app} has unsaved changes. ${params.what === 'app' ? `Quit ${params.app || app}` : 'Close it'} without saving?`;
    const cp = kind === 'send' ? { action: 'send', text: text || '', to, app } : { action: params.what === 'app' ? 'quit' : 'close_window', reason: 'unsaved', app: params.app || app, ...(edited ? { window: edited.title } : {}) };
    return out({ ok: true, asks: true, line, macro: 'confirm', params: cp });
  }
  if (confirmed) await Promise.resolve(deps.permit?.(kind || CONFIRM_KINDS[macro] || 'destroy')).catch(() => null);

  // Not on screen: let the app's autocomplete help, from the first letter (name_lookup when nothing fits).
  /* The place shown in a list on screen (the sidebar) by the same name, however it's joined (the owner's 02:36 call:
     "AcmeHub Daily Stats" said, "acmehub_daily_stats" in the sidebar, and the switcher's lookup said nothing starts
     like it): its row clicked, before any switcher. */
  if ((macro === 'open_place' && !params.onScreen) || macro === 'name_lookup') {
    const said = macro === 'name_lookup' ? params.heard : params.name;
    const row = (screen.elements || []).find((e) => e.name && /row|cell|link|item|button|tab/i.test(e.role || '') && sameName(e.name, said));
    if (row) { macro = 'open_place'; def = STEP_MACROS.open_place; params = { name: row.name, via: params.via === 'spelled' ? 'spelled' : 'screen', onScreen: true }; }
  }
  if (macro === 'open_place' && !params.onScreen && params.via !== 'memory') return openByAutocomplete(params);
  if (macro === 'name_lookup') return openByAutocomplete({ name: params.heard, lookup: true });

  // A context menu: opened first, and the item said ("mute") is the one the menu shows ("Mute channel").
  if (macro === 'context_menu' && params.item) {
    const opened = await deps.act([{ id: 'm1', ...def.steps(params, ctx)[0] }]).catch(() => null);
    if (ok(opened)) {
      const mid = (await deps.see()) || screen;
      const menu = (mid.elements || []).filter((e) => /menuitem/.test(lower(e.role)));
      const said = lower(params.item);
      const hit = menu.find((e) => same(e.name, params.item)) || menu.find((e) => lower(e.name).startsWith(said)) || menu.find((e) => lower(e.name).split(/\s+/).includes(said.split(/\s+/)[0]));
      if (!hit && menu.length) return finish({ ok: false, line: `The menu has ${andList(menu.map((e) => e.name))}; no ${quote(params.item)}.` });
      if (hit) params = { ...params, item: hit.name };
      const pressed = await deps.act([{ id: 'm2', ...press(params.item, 'menuitem') }]).catch((e) => ({ results: [], error: String(e?.message || e) }));
      // Checked against the open menu: the menu closing on the item is what changed.
      return finish(check(macro, params, pressed, mid, await deps.see(), ctx));
    }
  }
  // "Go back": the call's previous app, brought up by name. The switcher keys go to whatever the Mac used last, which
  // may be an app the call never touched; they are only for when the call knows of no other app.
  if (macro === 'go_back' && !params.to) {
    const hist = (m.app_history || []).filter((a) => !isOwnApp(a) && !same(a, behindOurs));
    const to = hist[hist.length - 1] || (isOwnApp(screen.app) ? behindOurs : '');
    if (to) params = { ...params, to };
    else if (isOwnApp(screen.app)) return finish({ ok: false, line: "I don't know which app you were in before. Which one?", asks: true });
  }
  // A click on a name no control on screen has (by the shared name rule): said as not seen, never pressed by a guess.
  if (macro === 'click' && params.label && params.element_id === undefined && !params.there && !params.nth && !params.hover && (screen.elements || []).length
    && !(screen.elements || []).some((e) => sameName(e.name, params.label))) {
    return finish({ ok: false, line: `I couldn't find ${quote(params.label)} on the screen.`, checked: 'not_found' });
  }
  // 2. The steps, in front of the person.
  // A step aimed at a label: the control on screen with that name, by its number (a label alone is ambiguous
  // when the window also shows it as text, as a form's field label is).
  const byName = (label) => {
    const named = (screen.elements || []).filter((e) => typeof e.n === 'number' && same(e.name, label));
    const controls = named.filter((e) => !/statictext|^text$|heading/i.test(e.role || ''));
    // One control read several times over (a grid's header cell and the cells inside it: same name, same role, the
    // same place): the first.
    const near = (a, b) => typeof a.x === 'number' && typeof a.y === 'number' && typeof b.x === 'number' && typeof b.y === 'number' && Math.abs(a.x - b.x) <= 4 && Math.abs(a.y - b.y) <= 4;
    const once = controls.length > 1 && controls.every((e) => e.role === controls[0].role && near(e, controls[0]));
    return (controls.length === 1 || once ? controls[0] : named.length === 1 ? named[0] : null);
  };
  const steps = def.steps(params, ctx).map((a, i) => {
    const named = a.target?.label && a.target.element_id === undefined && /^(?:element|pointer)\./.test(a.kind) ? byName(a.target.label) : null;
    // A focus lands in a field, never on a label that reads the same words.
    const el = a.kind === 'element.focus' && a.target?.label && a.target.element_id === undefined && (!named || /statictext|^text$|heading/i.test(named.role || '')) ? fieldByWords(screen, a.target.label) || named : named;
    return { id: `m${i + 1}`, ...a, ...(a.id ? { id: a.id } : {}), ...(el ? { target: { ...a.target, element_id: el.n, ...(screen.table_id ? { table_id: screen.table_id } : {}) } } : {}) };
  });
  // No key or pointer input ever goes to one of our windows: with ours in front, the place comes up first, or the
  // step doesn't run.
  const INPUT = /^(?:key\.|pointer\.|element\.|clip\.(?:copy|paste))/;
  if (steps.some((a) => INPUT.test(a.kind)) && steps[0]?.kind !== 'app.front' && steps[0]?.kind !== 'window.focus') {
    const now = isOwnApp(screen.app) ? screen : null;
    if (now) {
      const target = app && !isOwnApp(app) ? app : behindOurs;
      const up = target ? await deps.act([{ id: 'g1', kind: 'app.front', target: { app: target }, args: { name: target } }]).catch(() => null) : null;
      const again = up && ok(up) ? await deps.see() : null;
      if (!again || isOwnApp(again.app)) return finish({ ok: false, line: `Our own window is in front${target ? ` and I couldn't bring ${target} up` : ''}, so I didn't press anything.` });
      screen = again;
    }
  }
  let ran = steps.length ? await deps.act(steps).catch((e) => ({ results: [], error: String(e?.message || e) })) : { results: [{ id: 'm0', status: 'done' }] };
  // Main stopped before a control that sends, posts or calls (Ask before is on for sending): asked here, out loud,
  // once; main holds the question for that control, and the spoken yes is the only confirmation it needs.
  if (ran?.ask && !confirmed) {
    const asked = byName(String(ran.ask));
    const held = asked ? await Promise.resolve(deps.voiceAsk?.(`c${asked.n}`)).catch(() => null) : null;
    if (held?.ok) {
      memory.set({ offer: { macro, params: { ...params, confirmed: true }, place: { app } }, question: { kind: 'yes_no' } });
      // "Send them, yes" to the app's own question (its dialog, about something already made, such as invitations):
      // the yes said in the same breath is that yes. Never for a message the voice wrote or the person dictated
      // (mail, chat, a terminal): there the words are read back and asked about once, whatever was said with it.
      const appAsks = screen.dialog && !screen.dialog.system && (screen.dialog.buttons || []).some((b) => same(b, ran.ask));
      if (appAsks && SAID_YES.test(String(deps.said || ''))) return runStep({ macro: 'yes', params: {} }, deps);
      return out({ ok: true, asks: true, line: `${quote(ran.ask)}${app ? ` in ${app}` : ''}? Say yes to go ahead.`, macro: 'confirm', params: { action: 'press', target: String(ran.ask), app } });
    }
  }
  // Ten scrolls in all, the first included: the line after says ten pages.
  if (def.loop) {
    for (let i = 1; i < 10 && ok(ran); i += 1) {
      const now = await deps.see();
      if (foundOnScreen(now.elements, params.text, macro === 'scroll_find' ? screen.elements : null)) break;
      ran = await deps.act(steps).catch(() => null);
    }
  }
  if (macro === 'set_value' && ok(ran) && steps.length === 2 && steps[1].kind === 'key.press' && typeof params.value === 'number') ran = await sliderRest(ran);
  // A press that changed nothing is clicked once with the pointer in main, the one path every press takes (the owner's
  // 02:36 and 04:35 calls: a "pointer click" sent from here with a label only was a press again in main).
  let screenAfter = await deps.see();
  // A scroll shows on screen a beat later in some apps (a web view's tree catches up): read again before saying
  // nothing moved, so this turn's line, and the next turn's start, are what the screen settled on.
  // A change that lands a beat after the step reports done (a value, a scroll, an app's window coming to the front):
  // read again briefly before it is said as not done.
  if (['scroll', 'pick_option', 'toggle', 'set_value', 'app_open', 'window_pick'].includes(macro) && ok(ran)) {
    const wait = deps.wait || ((ms) => new Promise((r) => { setTimeout(r, ms); }));
    for (let i = 0; i < 3 && !check(macro, params, ran, screen, screenAfter, ctx).ok; i += 1) { await wait(150); screenAfter = await deps.see(); }
  }
  // Typed in an address field (To, Cc, guests): its suggestions come a beat later. Waited for, briefly, so the line
  // names them and the next turn ("the first suggestion") sees them.
  const field = (screenAfter?.elements || []).find((e) => e.focused);
  if (macro === 'type_text' && ok(ran) && field && RECIPIENT_FIELD.test(String(field.name || '').trim())) {
    // A browser can read a list's options as their text: then the text that came with the typing.
    const had = new Set((screen.elements || []).map((e) => `${e.role}|${e.name}`));
    const optionsOf = (s) => {
      const listed = (s?.elements || []).filter((e) => /option/.test(lower(e.role)) && e.name).map((e) => e.name);
      return listed.length ? listed : (s?.elements || []).filter((e) => /statictext|^text$/.test(lower(e.role)) && e.name && !had.has(`${e.role}|${e.name}`) && !same(e.name, params.text)).map((e) => e.name);
    };
    const settled = await waitForList(() => deps.see(), optionsOf, { maxMs: 1200, ...(deps.listSettle || {}), ...(deps.wait ? { wait: deps.wait } : {}) });
    if (settled.screen) screenAfter = settled.screen;
    const done = check(macro, params, ran, screen, screenAfter, ctx);
    const shown = optionsOf(screenAfter);
    // "The first suggestion" next: these, in order, even where the screen reads them as text.
    if (shown.length) memory.set({ candidates: shown, suggestions: shown });
    return finish(done.ok && shown.length ? { ...done, line: `${done.line.replace(/\.$/, '')}; suggestions: ${shown.slice(0, 3).map((n) => quote(n)).join(', ')}${shown.length > 3 ? `, and ${shown.length - 3} more` : ''}.` } : done);
  }
  // A press that brought up the app's own question about sending ("Send invitation emails?" after Save): that
  // question is the one asked out loud, and a yes presses its Send. Nothing is sent here.
  // The new question may sit over a dialog already open (an event editor), so it is the one whose text is new.
  if ((macro === 'click' || macro === 'dialog') && ok(ran) && screenAfter && !screenAfter.dialog?.system) {
    const had = new Set((screen.elements || []).map((e) => e.dialog).filter(Boolean));
    const fresh = (screenAfter.elements || []).filter((e) => e.dialog && !had.has(e.dialog));
    const d = fresh.length ? { text: fresh[0].dialog, buttons: fresh.filter((e) => e.dialog === fresh[0].dialog && /button/i.test(e.role || '')).map((e) => e.label || e.name) }
      : screenAfter.dialog && !screen.dialog ? screenAfter.dialog : null;
    const send = (d?.buttons || []).find((b) => SEND_LABEL.test(String(b || '').trim()));
    if (send) {
      memory.set({ offer: { macro: 'dialog', params: { button: send, confirmed: true }, place: { app } }, question: { kind: 'yes_no' } });
      // What it is about, from the form under it before the press (the title field's value): "… for Planning?".
      const about = String((screen.elements || []).find((e) => /^(?:add )?title$|^event title$/i.test(String(e.name || '').trim()) && String(e.value || '').trim())?.value || '').trim();
      return finish({ ok: true, asks: true, line: `${quote(String(d.text || 'Send it').replace(/[?.]\s*$/, ''))}${about ? ` for "${quote(about)}"` : ''}? Say yes to send, or no.`, macro: 'confirm', params: { action: 'press', target: send, app, ...(about ? { about } : {}) }, checked: 'dialog' });
    }
  }
  // 3. The check, and 4. the line from what it saw.
  if (macro === 'scroll' && !['top', 'bottom'].includes(params.amount)) return finish(scrollSaid(check(macro, params, ran, screen, screenAfter, ctx)));
  return finish(check(macro, params, ran, screen, screenAfter, ctx));

  /* What a scroll says (the owner: "do it so you can capture all the things, and after each scroll ask: did I scroll
     too far"): where the pane is now, and, the first time in a run of scrolls only, "More, or back a bit?"; at an
     edge, that it is the top or the bottom. Never the question on every scroll. */
  function scrollSaid(res) {
    const edge = params.dir === 'up' ? 'top' : 'bottom';
    const still = (x) => JSON.stringify((x?.elements || []).map((e) => [e.name, e.y]));
    if (!res.ok) return ran && ok(ran) && still(screen) === still(screenAfter) ? { ...res, ok: true, line: `That looks like the ${edge}: nothing moved.`, checked: 'edge' } : res;
    const first = m.last_macro?.macro !== 'scroll';
    const top = topLine(screen, screenAfter || {});
    const where = top ? `Now at "${quote(top)}".` : res.line;
    return { ...res, line: first ? `${where} More, or back a bit?` : where };
  }

  /** A slider moved one press: the presses left to reach the value, by the step that press made (a slider says no step). */
  async function sliderRest(first) {
    const valueOf = (s) => Number((s?.elements || []).find((e) => same(e.name, params.label) && /slider/i.test(e.role || ''))?.value);
    const was = valueOf(screen);
    const now = valueOf(await deps.see());
    const step = now - was;
    if (!Number.isFinite(step) || step === 0) return first;
    const left = Math.round((params.value - now) / step);
    if (left <= 0) return first;
    const combo = step * (params.value - was) > 0 ? steps[1].args.combo : steps[1].args.combo === 'left' ? 'right' : 'left';
    const rest = Array.from({ length: Math.min(100, left) }, (_, i) => ({ id: `s${i + 1}`, kind: 'key.press', args: { combo } }));
    return (await deps.act(rest).catch(() => null)) || first;
  }

  async function openByAutocomplete(p) {
    const heard = String(p.name || '');
    const typedOnce = [];
    let best = null;
    let rows = [];
    let textRows = false;
    // A retry clears the field and starts from the first letter; never appends to the wrong attempt.
    let ran = await deps.act([...key(switcherKey(app, os)), selectAll(os), ...(p.retry ? key('delete') : [])].map((a, i) => ({ id: `a${i + 1}`, ...a }))).catch(() => null);
    if (!ok(ran)) return finish(check('open_place', p, ran, screen, await deps.see(), ctx));
    for (let n = 1; n <= Math.min(2, heard.replace(/^[#@]/, '').length); n += 1) {
      const prefix = heard.replace(/^[#@]/, '').slice(0, n);
      await deps.act([{ id: `t${n}`, kind: 'key.type', args: { text: n === 1 ? prefix : prefix.slice(-1) } }]).catch(() => null);
      typedOnce.push(prefix);
      // The suggestions, once they have come and settled (never the empty or stale list of the moment after typing).
      const had = new Set((screen.elements || []).map((e) => `${e.role}|${e.name}`));
      const listedOf = (after) => (after?.elements || []).filter((e) => /option|row|item|cell/.test(lower(e.role)) && e.name && e.area !== 'sidebar').map((e) => e.name);
      // A web app's suggestions can read as plain text (a browser shows a list's options as their text): the text
      // that came with the typing, in order.
      const textOf = (after) => (after?.elements || []).filter((e) => /statictext|^text$/.test(lower(e.role)) && e.name && !had.has(`${e.role}|${e.name}`)).map((e) => e.name);
      const rowsOf = (after) => { const listed = listedOf(after); return listed.length ? listed : joinHighlighted(textOf(after), prefix); };
      const settled = await waitForList(() => deps.see(), rowsOf, deps.listSettle || {});
      rows = settled.rows;
      textRows = rows.length > 0 && !listedOf(settled.screen).length;
      best = matchName(heard, rows, m.confirmed_names);
      if (best || !rows.length) break;
    }
    // Act on a suggestion only when it plainly is the name; otherwise show the closest and ask.
    if (best && !p.lookup && best.fit >= 0.85 && !(best.others.length && best.fit < 1)) {
      // A suggestion that reads as text is chosen as the list is, by its place: down to it, then Return.
      const at = textRows ? rows.indexOf(best.name) : -1;
      ran = await deps.act(at >= 0 ? [...(at ? key('down', at) : []), ...key('return')].map((a, i) => ({ id: `o${i + 1}`, ...a })) : [{ id: 'o1', kind: 'element.press', target: { label: best.name } }]).catch(() => null);
      params = { ...params, name: best.name, via: params.via === 'spelled' ? 'spelled' : 'autocomplete', typed_prefix: typedOnce[typedOnce.length - 1], ...(p.retry ? { retry_from_first_letter: true } : {}) };
      if (best.fit >= 0.95) memory.confirm(best.name);
      memory.set({ candidates: [best.name, ...best.others] });
      return finish(check('open_place', params, ran, screen, await deps.see(), ctx));
    }
    // Nothing fits well: show the closest and ask in tandem; never type the heard name.
    const closest = best?.name || rows.map((r) => ({ r, f: nameFit(heard, r) })).sort((a, b) => b.f - a.f).find((x) => x.f >= 0.45)?.r || null;
    memory.set({ candidates: rows, question: { kind: 'name' }, offer: closest ? { macro: 'open_place', params: { name: closest, via: 'accepted_match' }, place: { app } } : null });
    const line = closest ? `I don't see ${quote(heard)}. The closest is ${closest}. Is that it, or can you spell it for me?` : `Nothing in ${app} starts like ${quote(heard)}. Can you spell it for me?`;
    memory.set({ last_macro: { macro: 'open_place', params: { name: heard }, place: { app } }, heard });
    memory.place({ app });
    const look = { heard, prefix: typedOnce[typedOnce.length - 1] || '', app, ...(closest ? { closest } : {}), ...(p.retry ? { retry_from_first_letter: true } : {}) };
    return { ok: true, asks: true, line, record: { macro: 'name_lookup', params: look }, macro: 'name_lookup', params: look };
  }

  function finish(res) {
    const place = { app: app || screen.app };
    // The app that was in front before this step brought another up: where "go back" goes.
    if (startApp && res.ok && !same(place.app, startApp)) memory.left(startApp);
    memory.place(place);
    memory.set({ scope: '', last_macro: { macro, params: { ...params }, place }, offer: res.asks ? memory.get().offer : null, question: res.asks ? memory.get().question : null });
    const v = valueOf(macro, params);
    if (v) memory.value(v);
    // In a terminal: what this step left at its prompt, unsent (a Return later sends it, and asks first).
    const inTerminal = isTerminal(place.app, (screen.elements || []).find((e) => e.focused)?.name || '');
    const before = inTerminal && m.typed?.terminal ? String(m.typed.text || '') : '';
    if (inTerminal && (macro === 'type_text' || macro === 'replace_text')) {
      const sent = res.ok && !res.asks && params.submit;
      memory.set({ typed: { field: 'terminal', terminal: true, text: sent ? '' : macro === 'replace_text' ? String(params.text || '') : `${before}${String(params.text || '').replace(/\n+$/, '')}` } });
    } else if (macro === 'type_text' || macro === 'replace_text') memory.set({ typed: { field: params.field || res.field || '', text: params.text || '' } });
    if (inTerminal && macro === 'submit' && res.ok && !res.asks) memory.set({ typed: null });
    // A search types its words into the search box: "type it" next replaces them there too.
    if (macro === 'search') memory.set({ typed: { field: 'Search', text: params.text || '' } });
    if (params.label) memory.set({ last_object: { kind: macro, name: params.item || params.label } });
    if (macro === 'open_place' && res.ok) memory.confirm(params.name, memory.get().heard);
    const record = { macro, params: { ...params, ...(def.place && app ? { app } : {}) } };
    if (macro === 'set_value' && params.step) record.params.delta = (params.step === 'down' ? -1 : 1) * Math.max(1, Number(params.count) || 1);
    // What ran, in the record's words: a find's direction, and a click that opened its item.
    if (macro === 'find_on_page' && params.dir) { record.params.next = true; record.params.direction = params.dir; delete record.params.dir; }
    if (macro === 'click' && params.open) { record.params.action = 'open'; delete record.params.open; }
    // Where the keys went: the field typed in, cleared or sent from.
    if (['type_text', 'replace_text', 'submit'].includes(macro) && !record.params.field) {
      const f = res.field || (screen.elements || []).find((e) => e.focused && /text|search|combo|field|area|composer/.test(lower(e.role)))?.name;
      if (f) record.params.field = f;
    }
    // A close the person said yes to with unsaved work: its changes are discarded.
    if (macro === 'close' && confirmed && (screen.windows || []).some((w) => w.edited)) record.params.discard_changes = true;
    // Rows are a list, one or many.
    if (macro === 'list_rows' && params.label && !params.labels) { record.params.labels = [params.label]; delete record.params.label; }
    // What a copy took and where a paste went.
    if (macro === 'clipboard' && params.op === 'copy_link' && !record.params.what) record.params.what = 'page_url';
    if (macro === 'clipboard' && params.op === 'paste' && !record.params.into) {
      const f = (screen.elements || []).find((e) => e.focused);
      if (f) record.params.into = /composer|message/i.test(String(f.name)) ? 'composer' : f.name;
    }
    // Found under its own spelling ("sales pipeline" as #sales-pipeline): the record says what was found.
    if (macro === 'scroll_find' && res.found && !lower(res.found).includes(lower(params.text))) record.params.text = String(res.found).replace(/^#\s*/, '');
    delete record.params.replaces; delete record.params.element_id; delete record.params.onScreen;
    if (macro === 'type_text' && params.replaces) record.params.mode = 'replace';
    return { macro, params, ...res, record };
  }
}

/** What the check saw, and the line that says only that. */
// The first and last items that came into view, said as what shows now.
function nowShowing(before, after) {
  const LIST = /row|cell|columnheader|option|result|text/;
  const had = new Set((before.elements || []).map((e) => e.name));
  const fresh = (after.elements || []).filter((e) => LIST.test(lower(e.role)) && e.name && !had.has(e.name)).map((e) => e.name);
  if (!fresh.length) return '';
  return fresh.length === 1 ? `${quote(fresh[0])} shows now.` : `Now showing ${quote(fresh[0])} to ${quote(fresh[fresh.length - 1])}.`;
}

// What a paste put in a field, read back.
function pasteSeen(before, after) {
  const was = new Map((before.elements || []).map((e) => [e.name, e.value]));
  const f = (after.elements || []).find((e) => typeof e.value === 'string' && was.has(e.name) && was.get(e.name) !== e.value);
  return f ? `${quote(f.name)} says "${quote(f.value)}".` : '';
}

// What a key press visibly did: the field with the focus, a counter, else what a press does.
function keysSeen(before, after) {
  const f = (s) => (s.elements || []).find((e) => e.focused)?.name || '';
  if (f(after) && f(after) !== f(before)) return `${quote(f(after))} has the focus.`;
  const counter = (s) => (s.elements || []).map((e) => String(e.name || '')).find((t) => /^\d+ of \d+$/.test(t)) || '';
  if (counter(after) && counter(after) !== counter(before)) return `Match ${counter(after)}.`;
  return seenChange(before, after);
}

// The windows and tabs on screen before that are gone after.
function goneOf(before, after) {
  const idOf = (w) => w.id ?? `${w.app}|${w.title}`;
  const now = new Set((after.windows || []).map(idOf));
  const wins = (before.windows || []).filter((w) => !now.has(idOf(w)));
  const tabsNow = new Set((after.elements || []).filter((e) => e.role === 'tab').map((e) => e.name));
  const tabs = (before.elements || []).filter((e) => e.role === 'tab' && !tabsNow.has(e.name)).map((e) => e.name);
  return { wins, tabs };
}

// What a press visibly did, said from the screen after it: a window or dialog that opened or closed, a new selection.
/**
 * A view that scrolled with the same elements in it (a web page keeps them all): they moved the way asked (down
 * moves the content up the screen). null when the screen gives no positions.
 */
function movedOnScreen(before, after, dir = 'down') {
  const was = new Map((before.elements || []).filter((e) => typeof e.y === 'number' && e.name).map((e) => [`${e.role}|${e.name}`, e.y]));
  if (!was.size) return null;
  const moved = (after.elements || []).filter((e) => typeof e.y === 'number' && was.has(`${e.role}|${e.name}`)).map((e) => e.y - was.get(`${e.role}|${e.name}`)).filter((d) => Math.abs(d) >= 8);
  return moved.some((d) => (dir === 'up' ? d > 0 : d < 0));
}
/** What a scroll-until finds: the element whose words hold the words said ("sales pipeline" is #sales-pipeline),
    content before navigation (a "Pricing" link at the top isn't the pricing section). */
function foundOnScreen(elements, said, shownBefore = null) {
  const words = (x) => lower(x).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[#_\-.]+/g, ' ').split(/\s+/).filter(Boolean);
  const want = words(said);
  if (!want.length) return null;
  const fits = (e) => { const have = words(e.name); return want.every((w) => have.some((h) => h.startsWith(w))); };
  // Scrolling to it: not a link that was on screen before the scrolling began, nor its text (a browser lists a
  // link's text as text too: live eval stopped "scroll to the pricing section" on the Pricing link). Text first;
  // a row or button named so when that is all there is (a browser lists a sidebar row as a button alone).
  const links = new Set((shownBefore || []).filter((e) => /^(?:link|tab)$/.test(lower(e.role))).map((e) => lower(e.name)));
  const hits = (elements || []).filter((e) => e.name && fits(e) && !links.has(lower(e.name)));
  return hits.find((e) => !/^(?:link|tab|button|menuitem)$/.test(lower(e.role))) || (shownBefore ? hits.find((e) => !/^(?:tab|menuitem)$/.test(lower(e.role))) : null) || null;
}
const andList = (xs) => (xs.length <= 1 ? String(xs[0] || 'nothing') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
/** The option a control shows after a pick by position: its value, read back. */
/**
 * Where to scroll an area said by name, from the positions on screen: a sidebar is the leftmost column of rows,
 * a chat's messages its newest text. null when the screen gives no positions or no such area (main then scrolls
 * the middle of the window).
 */
function areaPoint(screen, area) {
  const els = (screen?.elements || []).filter((e) => typeof e.x === 'number' && typeof e.y === 'number' && e.name);
  if (!area || !els.length) return null;
  if (/side|bar lateral/i.test(area)) {
    // The leftmost column of five rows or more (a toolbar's few buttons are not a sidebar).
    const rows = els.filter((e) => /button|row|cell|link/i.test(e.role || '') && !/window_button/.test(e.role || ''));
    const cols = new Map();
    for (const e of rows) { const k = Math.round(e.x / 40); cols.set(k, [...(cols.get(k) || []), e]); }
    const col = [...cols.entries()].filter(([, v]) => v.length >= 5).sort((a, b) => a[0] - b[0])[0]?.[1];
    return col ? { x: Math.round(col[0].x), y: Math.round(col[Math.floor(col.length / 2)].y) } : null;
  }
  if (/message|chat|channel|conversa|canal|mensaje/i.test(area)) {
    const text = els.filter((e) => /statictext|^text$/i.test(e.role || ''));
    const last = text[text.length - 1];
    return last ? { x: Math.round(last.x), y: Math.round(last.y) } : null;
  }
  return null;
}

/** "Tab 3": its title from the tab strip on screen (main switches tabs by title), else the number as asked. */
function tabTitleAt(screen, index) {
  const tabs = (screen?.elements || []).filter((e) => e.role === 'tab' && e.name);
  const t = index === -1 ? tabs[tabs.length - 1] : tabs[index - 1];
  return t ? { title: t.name } : { index };
}

/** The radio button a pick means: the one named, else the nth of the only group on screen (a run of radios). */
function radioFor(els, p) {
  const radios = els.filter((e) => /radio/i.test(e.role || '') && e.name);
  if (!radios.length) return null;
  if (p.option) return radios.find((e) => same(e.name, p.option)) || null;
  const runs = [];
  els.forEach((e, i) => { if (/radio/i.test(e.role || '') && e.name) { if (i && /radio/i.test(els[i - 1].role || '') && runs.length) runs[runs.length - 1].push(e); else runs.push([e]); } });
  const menuIsRadio = !p.menu || !els.some((e) => same(e.name, p.menu) && !/radio|statictext|text$/i.test(e.role || ''));
  return runs.length === 1 && menuIsRadio && p.nth ? runs[0][p.nth === -1 ? runs[0].length - 1 : p.nth - 1] || null : null;
}

function optionNow(before, after, params) {
  const was = new Map((before.elements || []).map((e) => [e.name, e.value]));
  const c = (after.elements || []).find((e) => (params.menu ? same(e.name, params.menu) : true) && e.value !== undefined && was.get(e.name) !== e.value);
  return c ? String(c.value) : '';
}

/** What a press can change besides what seenChange says: the front app, a control's value, checked, selected or
    focused state, or a couple of controls that came or went (main's pressChanged, from the renderer's reads). */
function pressSeen(before, after) {
  if (after.app !== before.app || after.desktop !== before.desktop) return true;
  const state = (e) => `${e.value ?? ''}|${e.checked ?? ''}|${e.selected ?? ''}|${e.focused ?? ''}`;
  const was = new Map((before.elements || []).map((e) => [`${e.role}|${e.name}`, state(e)]));
  const els = after.elements || [];
  if (Math.abs(els.length - was.size) >= 2) return true;
  return els.some((e) => was.has(`${e.role}|${e.name}`) && was.get(`${e.role}|${e.name}`) !== state(e));
}

/* A press whose only sign is its own app's window retitled (a mail row opened: "Inbox (3)" became "Inbox (2)") says
   what was pressed opened, never the window's new title (the owner-calls "first email about lunch" case). */
function clickSeen(before, after, label) {
  const shown = seenChange(before, after);
  const retitled = after.window && after.window !== before.window && same(after.app, before.app) && shown === `${quote(after.window)} is in front.`;
  if (retitled && label) return `Opened ${quote(label)}.`;
  return shown || `Pressed ${quote(label || 'it')}.`;
}

function seenChange(before, after) {
  const idOf = (w) => w.id ?? `${w.app}|${w.title}`;
  const ids = (s) => (s.windows || []).map(idOf);
  const opened = (after.windows || []).find((w) => !ids(before).includes(idOf(w)));
  if (opened) return `${quote(opened.title)} opened.`;
  if (before.dialog && !after.dialog) return 'The dialog closed.';
  if (after.dialog && JSON.stringify(after.dialog) !== JSON.stringify(before.dialog)) return `A dialog is open: ${quote(after.dialog.text || '')}.`;
  // The first heading now that wasn't there before: a page keeps its own headings (a mail app's "Inbox") above the
  // one an open names (the message's subject).
  const heads = (x) => (x.elements || []).filter((e) => e.role === 'heading' && e.name).map((e) => String(e.name).replace(/^#\s*/, '#'));
  const newHead = heads(after).find((h) => !heads(before).includes(h));
  if (newHead) return `${quote(newHead)} is open${after.window !== before.window && after.app ? ` in ${after.app}` : ''}.`;
  if (after.window !== before.window && after.window) return `${quote(after.window)} is in front.`;
  const sel = (s) => (s.elements || []).filter((e) => e.selected).map((e) => e.name).join(', ');
  if (sel(after) && sel(after) !== sel(before)) return `${quote(sel(after))} is selected.`;
  return '';
}

export function check(macro, params, ran, before, after, ctx) {
  if (!ok(ran)) {
    const why = firstError(ran);
    // Main pressed it, then clicked it with the pointer, and nothing on screen changed: said as that.
    if ((ran?.results || []).some((x) => x.code === 'unchanged')) return { ok: false, line: `I pressed ${quote(params?.label || params?.name || 'it')}, but nothing on screen changed.`, checked: 'unchanged' };
    // What the person hears is plain: a step that found nothing to act on says so, never the executor's words.
    if (/missing what it acts on/i.test(why || '')) return { ok: false, line: params?.label || params?.name ? `I couldn't find ${quote(params.label || params.name)} on the screen.` : "I couldn't find that on the screen.", checked: 'failed' };
    return { ok: false, line: why ? `That didn't work: ${why}` : "That didn't work.", checked: 'failed' };
  }
  const els = after.elements || [];
  // The field: the focused one when the read says, else the text field whose value changed.
  const TEXTY = /text|search|combo|field|area|address/;
  const was = new Map((before.elements || []).map((e) => [e.n ?? e.name, e.value]));
  const focused = after.focused || els.find((e) => e.focused) || els.find((e) => TEXTY.test(lower(e.role)) && String(e.value ?? '') !== String(was.get(e.n ?? e.name) ?? '')) || null;
  const fieldValue = String(focused?.value ?? '');
  const app = after.app || ctx.app;
  if (macro === 'submit') {
    // Return in a search box: what it found. In a message box: whether the message left it.
    const typedIn = (before.elements || []).find((e) => e.focused && typeof e.value === 'string');
    if (typedIn && /search/.test(lower(typedIn.role) + lower(typedIn.name)) && String(typedIn.value || '').trim()) {
      // The count the app shows ("3 results"), else its result rows.
      const shown = els.map((e) => /^(\d+)\s+results?$/i.exec(String(e.name || '').trim())?.[1]).find((n) => n !== undefined);
      const found = shown !== undefined ? Number(shown) : els.filter((e) => e.area === 'results' || /result/.test(lower(e.role))).length;
      if (shown !== undefined || found) return { ok: true, line: `Searched ${quote(typedIn.value)}: ${found ? `${found} result${found === 1 ? '' : 's'}` : 'no results'}.`, checked: 'results' };
    }
    if (typedIn && /textarea|composer|message/.test(lower(typedIn.role) + lower(typedIn.name)) && String(typedIn.value || '').trim()) {
      const now = els.find((e) => e.name === typedIn.name);
      const posted = els.some((e) => (e.area === 'messages' || /message/.test(lower(e.role))) && lower(e.name) === lower(String(typedIn.value).trim()));
      if (now && !String(now.value || '').trim()) return { ok: true, line: posted ? `Sent "${quote(typedIn.value)}".` : `Sent "${quote(typedIn.value)}"; the message box is empty now.`, checked: 'posted' };
      if (now && String(now.value || '').trim()) return { ok: false, line: `It didn't send; the message box still says "${quote(now.value)}".`, checked: 'posted' };
    }
  }
  switch (macro) {
    case 'app_open': case 'window_pick':
      return same(after.app, params.app || ctx.app) ? { ok: true, line: `${after.app} is in front${after.window ? `: ${quote(after.window)}` : ''}.`, checked: 'front' } : { ok: false, line: `${after.app || 'Something else'} is in front, not ${params.app || ctx.app}.`, checked: 'front' };
    case 'go_back':
      return !same(after.app, before.app) || after.window !== before.window ? { ok: true, line: `Back in ${after.app}.`, checked: 'front' } : { ok: false, line: `${after.app} is still in front.`, checked: 'front' };
    case 'type_text': {
      const want = String(params.text);
      // A cell said by its reference: what the formula bar shows for it, back on that cell.
      const ref = /^(?:cell\s+)?([a-z]{1,3}\d{1,6})$/i.exec(String(params.field || '').trim())?.[1];
      const bar = ref && (before.elements || []).some((e) => /^name box$/i.test(String(e.name || '').trim())) ? els.find((e) => /^formula bar$/i.test(String(e.name || '').trim())) : null;
      if (bar) return String(bar.value ?? '').trim() === want.trim() ? { ok: true, line: `${ref.toUpperCase()} says "${quote(want)}".`, checked: 'field', field: ref.toUpperCase() } : { ok: false, line: `${ref.toUpperCase()} shows "${quote(bar.value || '')}", not ${quote(want)}.`, checked: 'field' };
      if (fieldValue.toLowerCase().includes(want.toLowerCase())) return { ok: true, line: `${focused?.name ? `${focused.name} says` : 'It says'} "${quote(fieldValue)}".`, checked: 'field', field: focused?.name || '' };
      // A terminal shows no focused text field (the owner's 05:33 call): its text area, or its last line, says it.
      // Keys that went out were typed, whatever can be read back: never "nothing was typed" after them, and never
      // typed a second time (an unverifiable type isn't a failed one).
      if (isTerminal(app, focused?.name || '')) {
        const shows = els.some((e) => /text|area|shell|terminal/.test(lower(e.role) + lower(e.name)) && lower(String(e.value ?? e.name ?? '')).includes(lower(want)));
        return shows ? { ok: true, line: `Typed "${quote(want)}" in the terminal.`, checked: 'terminal' } : { ok: true, line: `I typed "${quote(want)}" in the terminal, but I couldn't check it on screen.`, checked: 'unverified' };
      }
      if (!focused) return { ok: true, line: `I typed "${quote(want)}", but I couldn't see a text field to check it in.`, checked: 'unverified' };
      return { ok: false, line: `${focused.name || 'The field'} shows "${quote(fieldValue)}", not ${quote(want)}.`, checked: 'field', typed: true };
    }
    case 'replace_text':
      if (fieldValue === String(params.text || '')) return { ok: true, line: params.text ? `It says ${quote(params.text)} now.` : `Cleared${focused?.name ? ` ${focused.name}` : ''}.`, checked: 'field', field: focused?.name || '' };
      return { ok: false, line: `The field shows "${quote(fieldValue)}".`, checked: 'field' };
    case 'search': {
      // The count the app shows ("3 results"), else the result rows that hold the words.
      const shownCount = els.map((e) => /^(\d+)\s+results?$/i.exec(String(e.name || '').trim())?.[1]).find((n) => n !== undefined);
      const results = shownCount !== undefined ? Number(shownCount) : els.filter((e) => /row|result|link|cell/.test(lower(e.role)) && lower(e.name).includes(lower(params.text))).length;
      // The box typed in: a search field (the focused one first), not a list that is labelled with the word.
      const fields = els.filter((e) => /search|address/.test(lower(e.role) + lower(e.name)) && /field|text|search|combo/.test(lower(e.role)));
      const box = fields.find((e) => e.focused) || fields[0] || els.find((e) => /search|address/.test(lower(e.role) + lower(e.name)));
      // The app says it found none: said so (never "the box is empty").
      if (shownCount !== undefined && results === 0) return { ok: true, line: `Searched ${quote(params.text)}: no results.`, checked: 'results' };
      if (results) return { ok: true, line: `Searched ${quote(params.text)}: ${results} result${results === 1 ? '' : 's'}.`, checked: 'results' };
      if (box && lower(box.value).includes(lower(params.text))) return { ok: true, line: `Searched ${quote(params.text)}; no results show yet.`, checked: 'results' };
      return { ok: false, line: box ? `The search box is open but shows "${quote(box.value || '')}".` : "I couldn't find the search box.", checked: 'results' };
    }
    case 'clipboard': {
      if (params.op === 'paste') {
        const seen = pasteSeen(before, after);
        return seen ? { ok: true, line: seen, checked: 'field' } : { ok: false, line: "I pasted, but I can't see it in a field.", checked: 'field' };
      }
      // Main gives a read's length and digest ({clip: {chars, sig}}), never its text.
      const got = (id) => (ran.results || []).find((r) => r.id === id)?.clip;
      const was = got('clip_before')?.sig;
      const nowClip = got('clip_after');
      const now = nowClip?.sig;
      if (typeof now !== 'string') return { ok: true, line: params.op === 'copy_link' ? `I copied the address of ${quote(after.window || 'the page')}, but couldn't read the clipboard to be sure.` : "I copied, but couldn't read the clipboard to be sure.", checked: 'clipboard' };
      if (now === was || !nowClip.chars) return { ok: false, line: params.op === 'copy_link' ? "The clipboard didn't change; the address wasn't copied." : "The clipboard didn't change; nothing seems to be selected.", checked: 'clipboard' };
      const n = nowClip.chars;
      return { ok: true, line: params.op === 'copy_link' ? `Copied the address of ${quote(after.window || 'the page')} (${n} characters).` : `${params.op === 'cut' ? 'Cut' : 'Copied'} ${n} character${n === 1 ? '' : 's'} to the clipboard.`, checked: 'clipboard' };
    }
    case 'close': {
      const g = goneOf(before, after);
      const appGone = params.what === 'app' && !(after.windows || []).some((w) => same(w.app, params.app || app));
      if (params.what === 'app') return appGone ? { ok: true, line: `${params.app || app} has quit.`, checked: 'gone' } : { ok: false, line: `${params.app || app} is still open.`, checked: 'gone' };
      const name = g.tabs[0] || g.wins[0]?.title;
      if (name) return { ok: true, line: `${quote(name)} is closed.`, checked: 'gone' };
      return { ok: false, line: `Nothing closed; ${quote(after.window || 'the window')} is still open.`, checked: 'gone' };
    }
    case 'window_state': {
      const title = params.window || before.front_window || before.window;
      const w = (after.windows || []).find((x) => same(x.title, title));
      if (params.state === 'minimize') return w?.minimized ? { ok: true, line: `Minimized ${w.app || app}'s window, ${quote(title)}.`, checked: 'state' } : { ok: false, line: `${quote(title)} is still open.`, checked: 'state' };
      if (params.state === 'restore') return w && !w.minimized ? { ok: true, line: `${quote(title)} is back on screen.`, checked: 'state' } : { ok: false, line: `${quote(title)} is still minimized.`, checked: 'state' };
      const st = after.state;
      const want = { fullscreen: 'fullscreen', exit_fullscreen: 'normal', maximize: null }[params.state];
      if (want && st && st !== want) return { ok: false, line: `${quote(after.window)} is ${st === 'normal' ? 'not full screen' : 'still full screen'}.`, checked: 'state' };
      return after.frame !== before.frame || st !== before.state ? { ok: true, line: st === 'fullscreen' ? `${quote(after.window)} is full screen.` : `${quote(after.window)} is ${params.state === 'maximize' ? 'maximized' : 'out of full screen'}.`, checked: 'state' } : { ok: false, line: `${quote(after.window)} didn't change size.`, checked: 'state' };
    }
    case 'find_on_page': {
      const counter = els.map((e) => String(e.name || e.value || '')).find((t) => /^\d+ of \d+$|^0$|no (?:matches|results)/i.test(t.trim()));
      const field = els.find((e) => /^find$/i.test(String(e.name)));
      if (!field) return { ok: false, line: "The find bar didn't open.", checked: 'find' };
      if (!counter) return { ok: true, line: `The find bar has "${quote(field.value || '')}"; I can't see a match count.`, checked: 'find' };
      return /^0(?: of 0)?$|no /i.test(counter.trim()) ? { ok: false, line: `No matches for "${quote(field.value || params.text)}" on this page.`, checked: 'find' } : { ok: true, line: `"${quote(field.value || params.text)}": match ${counter}.`, checked: 'find' };
    }
    case 'open_place':
      {
        // The heading, or (a web page's heading can read as plain text) text that came with the step and names it.
        const had = new Set((before.elements || []).map((e) => `${e.role}|${e.name}`));
        // One name however it's joined ("AcmeHub Daily Stats" is acmehub_daily_stats): the shared name key.
        const want = nameJoined(params.name);
        const head = (after.elements || []).find((e) => e.role === 'heading')?.name
          || (after.elements || []).find((e) => /statictext|^text$/.test(lower(e.role)) && !had.has(`${e.role}|${e.name}`) && nameJoined(e.name) === want)?.name || '';
        if (head && nameJoined(head) === want) return { ok: true, line: `${head.replace(/^#\s*/, '#')} is open.`, checked: 'title' };
        if (want && nameJoined(after.window).includes(want)) return { ok: true, line: `${quote(params.name)} is open.`, checked: 'title' };
        // A list's display name for a channel whose title shows its handle ("AcmeHub Daily Stats" is acmehub-daily-stats).
        if (placeShown(after, params.name)) return { ok: true, line: `${quote(params.name)} is open.`, checked: 'title' };
        return { ok: false, line: `It shows ${quote(head || after.window || 'something else')}, not ${quote(params.name)}.`, checked: 'title' };
      }
    case 'scroll': case 'widget_scroll':
      // With positions on screen, they say it; else the scroll the view reports, or the elements that came and went.
      return (movedOnScreen(before, after, params.dir === 'up' || params.amount === 'top' ? 'up' : 'down') ?? (after.scroll !== before.scroll || JSON.stringify(els.map((e) => e.name)) !== JSON.stringify((before.elements || []).map((e) => e.name))))
        ? { ok: true, line: nowShowing(before, after) || `It moved ${params.amount === 'top' || params.amount === 'bottom' ? `to the ${params.amount}` : params.dir || 'down'}${params.area ? ` in ${params.area}` : ''}.`, checked: 'view' }
        : { ok: false, line: `Nothing moved; it may already be at the ${params.dir === 'up' || params.amount === 'top' ? 'top' : 'bottom'}.`, checked: 'view' };
    case 'scroll_find': {
      const hit = foundOnScreen(els, params.text, before.elements);
      return hit ? { ok: true, line: `${quote(hit.name)} is on screen now.`, checked: 'visible', found: hit.name } : { ok: false, line: `I scrolled 10 pages and didn't see ${quote(params.text)}.`, checked: 'visible' };
    }
    case 'set_value': {
      // The control's value after, as the window shows it.
      if (/^(?:volume|sound)$/i.test(params.label || '') && (ran.results || []).some((r) => r.system)) return check('system', { op: 'volume_set', level: params.value }, ran, before, after, ctx);
      // A page's zoom shows nowhere to read: said as the keys pressed.
      if (/^zoom/i.test(params.label || '')) return { ok: true, line: `Pressed ${params.value === 100 ? 'actual size' : `zoom ${params.step === 'down' ? 'out' : 'in'}`}; the page doesn't show its zoom level.`, checked: 'keys' };
      // The control itself, not the text that labels it (a form shows both under the one name).
      const ctl = (list) => list.find((e) => same(e.name, params.label) && !/statictext|^text$|heading/i.test(e.role || '')) || list.find((e) => same(e.name, params.label));
      const was = ctl(before.elements || []);
      const now = ctl(els);
      if (!now) return { ok: false, line: `I can't see ${quote(params.label || 'that control')} any more.`, checked: 'value' };
      if (String(now.value ?? '') === String(was?.value ?? '')) return { ok: false, line: `${now.name} is still ${now.value}.`, checked: 'value' };
      if (typeof params.value === 'number' && Number(now.value) !== params.value) return { ok: false, line: `${now.name} is at ${now.value}, not ${params.value}.`, checked: 'value' };
      return { ok: true, line: `${now.name} is at ${now.value} now.`, checked: 'value' };
    }
    case 'system': {
      // Main reads it back after the step: the level and mute, or the file saved.
      const got = (ran.results || []).map((r) => r.system).find(Boolean);
      if (params.op === 'screenshot') {
        return got?.saved ? { ok: true, line: `Saved a screenshot to ${String(got.folder || '').split(/[\\/]/).filter(Boolean).pop() || 'the screenshots folder'} as "${got.saved}".`, checked: 'system' }
          : { ok: false, line: "I took the screenshot, but I can't see where it was saved.", checked: 'system' };
      }
      if (typeof got?.volume !== 'number') return { ok: false, line: "I changed the volume, but couldn't read it back.", checked: 'system' };
      const level = `${got.volume}%`;
      if (params.op === 'mute') return got.muted ? { ok: true, line: `Muted (the volume stays at ${level}).`, checked: 'system' } : { ok: false, line: `It isn't muted; the volume is at ${level}.`, checked: 'system' };
      if (params.op === 'unmute') return !got.muted ? { ok: true, line: `Unmuted; the volume is at ${level}.`, checked: 'system' } : { ok: false, line: 'It is still muted.', checked: 'system' };
      if (params.op === 'volume_set' && typeof params.level === 'number' && Math.abs(got.volume - params.level) > 1) return { ok: false, line: `The volume is at ${level}, not ${params.level}%.`, checked: 'system' };
      return { ok: true, line: `The volume is at ${level} now${got.muted ? ', and muted' : ''}.`, checked: 'system' };
    }
    case 'look': {
      const q = params.question || 'overview';
      const target = params.target;
      const named = (re) => els.filter((e) => re.test(lower(e.role)) && e.name);
      // An open dialog is what "it" is, unless the thing discussed is itself on screen.
      const discussed = lower(ctx.memory?.last_object?.name);
      if (after.dialog && (target === 'dialog' || (target === 'last_object' && !(discussed && els.some((e) => lower(e.name).includes(discussed)))))) return { ok: true, line: `The dialog ${/\?\s*$/.test(String(after.dialog.text || '')) ? 'asks' : 'says'} "${quote(String(after.dialog.text || '').replace(/\?\s*$/, ''))}"${after.dialog.buttons?.length ? `; its buttons are ${after.dialog.buttons.join(', ')}` : ''}.`, checked: 'read' };
      if (target === 'last_object' || target === 'last_message') {
        const want = target === 'last_object' ? lower(ctx.memory?.last_object?.name) : '';
        const msgs = els.filter((e) => e.area === 'messages' || /message/.test(lower(e.role)));
        const pool = [...els.filter((e) => e.area === 'results' || /result/.test(lower(e.role))), ...msgs];
        const hit = (want && pool.find((e) => lower(e.name).includes(want))) || (target === 'last_message' ? msgs[msgs.length - 1] : pool[0]);
        // A message that is a question is said as one asked, so the line itself never reads as our question.
        const said = String(hit?.name ?? '').slice(0, 200);
        if (hit) return { ok: true, line: /\?\s*$/.test(said) ? `It asks "${said.replace(/\?\s*$/, '')}".` : `It says "${said}".`, checked: 'read' };
      }
      if (q === 'count') {
        // Rows, else cells: a row's cells are not more results (live eval counted 15 for 5 rows).
        const outside = (re) => named(re).filter((e) => e.area !== 'sidebar').length;
        const rows = named(/result/).length || outside(/row|item/) || outside(/cell/);
        return { ok: true, line: `There ${rows === 1 ? 'is 1 result' : `are ${rows} results`} on screen.`, checked: 'read' };
      }
      if (q === 'loading') {
        const busy = els.some((e) => /stop loading|loading…|loading\.\.\./i.test(String(e.name || '')) || /progress|busy/.test(lower(e.role)));
        return { ok: true, line: busy ? `${quote(after.window)} is still loading.` : `${quote(after.window)} has finished loading.`, checked: 'read' };
      }
      if (q === 'which_window') return { ok: true, line: `${app}: ${quote(after.window)}.`, checked: 'read' };
      const read = (ran.results || []).map((r) => r.read).filter(Boolean).join('\n');
      // What's on the screen, said: the app and its window, then the newest few lines (a window's text read out
      // whole is too long to say; live eval read twenty lines of history and never named the app).
      if (q === 'overview' && read) {
        const lines = read.split('\n').map((l) => l.trim()).filter(Boolean);
        const newest = lines.slice(-3).join('; ').slice(0, 220);
        // Its first line when short (a channel's or page's heading), unless it is among the newest.
        const head = lines.length > 3 && lines[0].length <= 40 ? `, ${lines[0]}` : '';
        const said = `${app}, ${quote(after.window)}${head}${newest ? `. The newest: ${newest}` : ''}`;
        return { ok: true, line: /[.?!]$/.test(said) ? said : `${said}.`, checked: 'read' };
      }
      return { ok: true, line: read.slice(0, 400) || `${app}: ${quote(after.window)}.`, checked: 'read' };
    }
    case 'pick_option': {
      // The control shows the option after (a radio button: it is the one on), else nothing is claimed.
      const radio = radioFor(before.elements || [], params);
      if (radio) {
        const now = els.find((e) => same(e.name, radio.name) && /radio/i.test(e.role || ''));
        return now?.checked ? { ok: true, line: `Chose ${quote(radio.name)}.`, checked: 'value' } : { ok: false, line: `${quote(radio.name)} isn't selected.`, checked: 'value' };
      }
      const ctl = els.find((e) => same(e.name, params.menu) && e.value !== undefined && !/statictext|^text$/i.test(e.role || ''));
      // A field the option was typed into (no suggestion pressed, no menu chosen from): what it says, never "Chose",
      // since the name typed is not the choice a suggestion makes (the address).
      const typed = (ran?.results || []).length && (params.option && (before.elements || []).some((e) => same(e.name, params.menu) && /text\s*field|search/i.test(e.role || '')));
      if (ctl && params.option && typed && !(before.elements || []).some((e) => /option/i.test(e.role || '') || /<[^<>@\s]+@[^<>\s]+>/.test(String(e.name || '')))) {
        return { ok: true, line: `${quote(ctl.name)} says "${quote(String(ctl.value))}".`, checked: 'value' };
      }
      if (ctl && params.option) {
        return same(String(ctl.value), params.option) || lower(String(ctl.value)).startsWith(lower(params.option))
          ? { ok: true, line: `Chose ${quote(String(ctl.value))}.`, checked: 'value' }
          : { ok: false, line: `${ctl.name} still shows ${quote(String(ctl.value))}.`, checked: 'value' };
      }
    }
    // falls through: the rest is said as what changed
    case 'window_to_desktop':
    // Where the window is after, as the desktops list it: moved only when it is on that desktop now.
    if (macro === 'window_to_desktop') {
      const title = before.front_window || before.window;
      const w = (after.windows || []).find((x) => same(x.app, app) && same(x.title, title));
      if (!ok(ran)) return { ok: false, line: firstError(ran) || `I couldn't move it to desktop ${params.n}.`, checked: 'desktop' };
      if (w && typeof w.desktop === 'number') return w.desktop === params.n ? { ok: true, line: `Moved ${quote(title || app)} to desktop ${params.n}.`, checked: 'desktop' } : { ok: false, line: `${quote(title || app)} is still on desktop ${w.desktop}.`, checked: 'desktop' };
      return { ok: true, line: `Moved it to desktop ${params.n}.`, checked: 'action' };
    }
    // falls through: the rest is said as what changed
    case 'window_place':
      // A window moved or sized reads back by its frame; one that didn't change is not claimed.
      if (macro === 'window_place' && before.frame && after.frame && before.frame === after.frame) return { ok: false, line: `${quote(after.window || app)} didn't move or change size.`, checked: 'frame' };
    // falls through: the rest is said as what changed
    case 'browse': {
      if (macro === 'browse' && params.op === 'url' && params.url) {
      // The address went in when the address bar (or the window's title) shows its site; an unreadable bar is said
      // as what was typed, never as a page that opened.
      const host = lower(String(params.url).replace(/^https?:\/\//i, '').split(/[/?#]/)[0]).replace(/^www\./, '');
      const bar = els.find((e) => ADDRESS_BAR.test(e.name || '') && typeof e.value === 'string');
      const shows = (t) => lower(t).replace(/^https?:\/\//, '').replace(/^www\./, '').includes(host);
      if (bar && shows(bar.value)) return { ok: true, line: `Opened ${host}.`, checked: 'address' };
      if (after.window && shows(after.window)) return { ok: true, line: `Opened ${host}.`, checked: 'title' };
      if (bar) return { ok: false, line: `The address bar shows ${quote(String(bar.value || 'nothing').slice(0, 80))}, not ${host}.`, checked: 'address' };
      return { ok: true, line: `Typed ${host} in the address bar and pressed Return.`, checked: 'keys' };
      }
    }
    // falls through: back, forward, refresh and a link are said as what changed
    default: {
      const changed = JSON.stringify(after.windows) !== JSON.stringify(before.windows) || after.overview !== before.overview || JSON.stringify(after.dialog) !== JSON.stringify(before.dialog) || after.app !== before.app || after.window !== before.window || after.state !== before.state || JSON.stringify(els) !== JSON.stringify(before.elements || []) || after.desktop !== before.desktop || after.frame !== before.frame;
      const what = {
        click: clickSeen(before, after, params.row || params.label), window_state: { minimize: 'Minimized it.', maximize: 'Maximized it.', fullscreen: 'Full screen.', exit_fullscreen: 'Out of full screen.', restore: 'Brought it back.' }[params.state],
        window_place: `Moved ${app} ${params.where === 'other_display' ? 'to the other screen' : params.where === 'bigger' || params.where === 'smaller' ? params.where : `to the ${params.where}`}.`,
        desktop_switch: after.desktop ? `On desktop ${after.desktop} now.` : params.n ? `On desktop ${params.n}.` : `On the ${params.dir || 'next'} desktop.`, overview: 'Showing the windows.', window_to_desktop: params.all ? 'On every desktop.' : `Moved it to desktop ${params.n}.`,
        close: params.what === 'app' ? `Quit ${params.app || app}.` : `Closed the ${params.what}.`, edit_text: { undo: 'Undone.', redo: 'Redone.', select_all: 'Selected all.', new_line: 'New line.', delete_word: 'Deleted the last word.', delete_char: 'Deleted a character.', capitalize: 'Capitalized it.', select_word: 'Selected the word.', cut: 'Cut.', copy: 'Copied.', paste: 'Pasted.' }[params.op],
        submit: seenChange(before, after) || 'Pressed Enter.', press_keys: keysSeen(before, after) || `Pressed ${params.combo}${(params.repeat || 1) > 1 ? ` ${params.repeat} times` : ''}.`, pick_option: `Chose ${quote(params.option || optionNow(before, after, params) || `option ${params.nth}`)}.`,
        toggle: `${params.label} is ${params.on === false ? 'off' : 'on'} now.`, set_value: `Set ${params.label || 'it'} to ${params.value ?? params.step}.`, menu: params.settings ? 'Settings are open.' : `Opened ${(params.path || []).join(' > ')}.`,
        tab: { new: 'New tab.', close: 'Closed the tab.', next: 'Next tab.', prev: 'Previous tab.', reopen: 'Reopened the tab.', index: `On tab ${params.index}.`, title: `On the ${params.title} tab.` }[params.op],
        browse: { url: `Opened ${params.url}.`, back: 'Went back.', forward: 'Went forward.', refresh: 'Reloaded.', open_link: 'Opened the link.' }[params.op],
        find_on_page: params.next ? 'Next match.' : `Found ${quote(params.text)}.`, list_rows: { select: `Selected ${params.label}.`, select_many: `Selected ${andList(params.labels || [])}.`, sort: `Sorted by ${params.column}.`, expand: `Expanded ${params.label}.`, collapse: `Collapsed ${params.label}.` }[params.op],
        drag: dragsAWay(params) ? `Moved the ${String(params.what).replace(/^the\s+/i, '')} ${params.to}.` : `Moved ${params.what} to ${params.to}.`, context_menu: `Chose ${params.item} for ${params.target}.`, dialog: seenChange(before, after) || 'The dialog is gone.', files: { open_folder: `${params.name} is open.`, open_file: `Opened ${params.name}.`, new_folder: 'Made a new folder.' }[params.op],
        clipboard: { copy: 'Copied the selection.', cut: 'Cut the selection.', paste: pasteSeen(before, after) || 'Pasted.', copy_link: `Copied the address of ${quote(after.window || 'the page')}.` }[params.op], system: 'Done on the system.',
      }[macro] || 'It changed.';
      // Keys that change nothing visible (copy, select all, the system) pass on the action's result alone.
      const quiet = ['clipboard', 'system', 'press_keys'].includes(macro) || (macro === 'edit_text' && ['copy', 'select_all'].includes(params.op));
      // A text edit says what the field holds now.
      if (macro === 'edit_text' && !['copy', 'select_all', 'select_word'].includes(params.op)) {
        const was = new Map((before.elements || []).map((e) => [e.name, e.value]));
        const f = els.find((e) => typeof e.value === 'string' && e.focused && was.get(e.name) !== e.value) || els.find((e) => typeof e.value === 'string' && was.has(e.name) && was.get(e.name) !== e.value && /text|field|composer/.test(lower(e.role)));
        if (f) return { ok: true, line: `It says "${quote(f.value)}" now.`, checked: 'field' };
        // A field the screen shows, and none changed: the edit is not claimed (live: a deletion said done in a
        // window that wasn't the one in front).
        if (['delete_word', 'delete_char', 'delete_line'].includes(params.op) && els.some((e) => typeof e.value === 'string' && /text|area|field/.test(lower(e.role)))) {
          return { ok: false, line: 'No text changed, so nothing was deleted.', checked: 'field' };
        }
      }
      // A press main saw change the screen (its one verified path) is said as pressed; any other click is said only
      // from what changed in its window, never from the list of names alone (the 04:35 call: "Pressed …" for nothing).
      if (macro === 'click') {
        // "In a new tab": said only from the browser's tabs, which grew by one, never as a press.
        if (params.new_tab && !params.there) {
          const tabs = (x) => (x?.elements || []).filter((e) => /^tab$/i.test(e.role || '')).length;
          const name = quote(params.label || 'it');
          if (tabs(after) > tabs(before)) {
            // The new tab said by what it shows: an error page or another page is never "opened" as the one asked for.
            const had = new Set((before.elements || []).filter((e) => /^tab$/i.test(e.role || '')).map((e) => lower(e.name)));
            const fresh = (after.elements || []).find((e) => /^tab$/i.test(e.role || '') && !had.has(lower(e.name)));
            const title = String(fresh?.name || '');
            if (!title || !params.label || lower(title).includes(lower(params.label)) || lower(params.label).includes(lower(title))) return { ok: true, line: `Opened ${name} in a new tab.`, checked: 'changed' };
            return { ok: false, line: `A new tab opened, but it shows "${quote(title)}", not ${name}.`, checked: 'changed' };
          }
          if (tabs(before)) return { ok: false, line: `I clicked ${name} to open it in a new tab, but no new tab opened.`, checked: 'changed' };
          return { ok: true, line: `I clicked ${name} to open it in a new tab, but I couldn't check it on screen.`, checked: 'action', unverified: true };
        }
        if ((ran?.results || []).some((x) => x.verified === true)) return { ok: true, line: what, checked: 'verified' };
        const shown = seenChange(before, after);
        if (shown) return { ok: true, line: clickSeen(before, after, params.row || params.label), checked: 'changed' };
        if (pressSeen(before, after)) return { ok: true, line: what, checked: 'changed' };
        if (params.hover || params.button === 'right' || params.new_tab || params.there) return { ok: true, line: what, checked: 'action' };
        return { ok: false, line: `I pressed ${quote(params.label || 'it')}, but nothing on screen changed${after.window ? ` in ${quote(after.window)}` : ''}.`, checked: 'changed' };
      }
      if (macro === 'dialog' && after.dialog && before.dialog && after.dialog.text === before.dialog.text) return { ok: false, line: `The dialog is still open: ${quote(after.dialog.text || '')}.`, checked: 'changed' };
      if (changed || quiet) return { ok: true, line: what, checked: 'changed' };
      return { ok: false, line: `I did it, but nothing on screen changed${after.window ? ` in ${quote(after.window)}` : ''}.`, checked: 'changed' };
    }
  }
}
