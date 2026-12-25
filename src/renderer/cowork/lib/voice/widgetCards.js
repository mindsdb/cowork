// ENG-5836 Phase 7: a widget the call's work made, as the card main shows in a floating window
// (src/main/voice-widgets.ts, nav op `widget_show`). Only the task's latest live piece the chat shows
// inline: `display: "widget"`, or an HTML `display: "inline"` one (the summaries and diagrams Anton
// makes are these: the owner's smoke test, ENG-5836). Never a deliverable or a document.

import { isHtmlArtifact, isInlineArtifact, isWidgetArtifact } from '../artifactKinds';

/** A piece the chat shows live: a widget, or an inline HTML app. */
const floats = (card) => isWidgetArtifact(card) || (isInlineArtifact(card) && isHtmlArtifact(card));
import { latestInlineArtifactByKey, MESSAGE_CARD_SLOT } from '../inlineArtifactCards';

/** Whether the widget's name says diagram, else summary, else widget (the name first, then the request). */
function kindOf(text) {
  const s = String(text || '').toLowerCase();
  if (/\b(diagram|graph|chart|map)\b/.test(s)) return 'diagram';
  if (/\bsummar/.test(s)) return 'summary';
  return 'widget';
}

/**
 * The floating-widget card for a task's latest widget artifact, or null when it made none.
 * @param {{ id: string, title?: string, project_id?: string, messages?: Array }} task
 * @param {{ request?: string }} work
 */
export function widgetCardFor(task, work = {}) {
  const messages = task?.messages || [];
  let found = null;
  for (const { index, slot } of latestInlineArtifactByKey(messages).values()) {
    const m = messages[index];
    const card = slot === MESSAGE_CARD_SLOT ? m?.artifact : (m?.steps || []).find((s) => s?.id === slot)?.data;
    if (card && floats(card) && (!found || index >= found.index)) found = { index, card };
  }
  if (!found) return null;
  const { card, index } = found;
  const path = card.canonicalPath || card.file_path || card.path || '';
  if (!path) return null;
  const title = card.title || card.name || '';
  return {
    card_id: `${task.id}:${path}`,
    goal_id: String(task.id),
    // The task list's `project_id`, or a fetched session's `projectId`.
    ...(task.project_id || task.projectId ? { project: String(task.project_id || task.projectId) } : {}),
    kind: kindOf(title) !== 'widget' ? kindOf(title) : kindOf(work.request),
    title,
    artifact: { path, ...(typeof card.mtime === 'number' ? { mtime: card.mtime } : {}), ...(card.draftUrl ? { draftUrl: card.draftUrl } : {}) },
    // Which version: the message it came in and its mtime. A later turn that rewrites it is a new version.
    version: `${index}:${typeof card.mtime === 'number' ? card.mtime : ''}`,
  };
}

/**
 * Floats the widget a call's work made: from the task as listed, else from its session read fresh
 * (a task the call made may not have its messages in the list when its turn ends). Never throws.
 * @returns {Promise<object|null>} the card shown, or null
 */
export async function floatWorkWidget(work, { listed = null, read = null, show }) {
  let card = widgetCardFor(listed, work);
  if (!card && work?.taskId && read) card = widgetCardFor(await Promise.resolve(read(work.taskId)).catch(() => null), work);
  if (!card) return null;
  await Promise.resolve(show(card)).catch(() => {});
  return card;
}

/* W4 (ENG-5836, the owner's 03:50 smoke test): a request that will make a widget opens its window at once, a
   "generating" HUD that streams the task's progress until the widget swaps in. */
const MAKES = /\b(?:make|create|build|generate|draw|design|put together|give me|show me|plot|chart|visuali[sz]e)\b[\s\S]*\b(?:widget|chart|graph|plot|dashboard|infographic|visuali[sz]ation|heat ?map)s?\b/i;
const WIDGET_COMMAND = /^\W*(?:(?:hey|ok|okay|so|also)[,\s]+)*(?:(?:can|could|would) you\s+|please\s+)?(?:close|hide|dismiss|remove|move|pin|re-?open|open|show(?: me)?|bring)\s+(?:all\s+)?(?:the|that|this|my|those|these)\b/i;
/** Whether a request to Anton will make a widget (the server's `produces` says so first; these words, without one). */
export function makesWidget(request, produces = null) {
  if (produces && typeof produces === 'object') return produces.kind === 'widget';
  const said = String(request || '').split('\n\n')[0];
  return MAKES.test(said) && !WIDGET_COMMAND.test(said);
}

/* A change's words, as the widget's title while it updates: "can you redo the widget and make it y equals sine of x"
   -> "Y = SIN(X) // UPDATING". Spoken math reads as math. */
const CHANGE_LEAD = /^\W*(?:(?:hey|ok|okay|so|also|and)[,\s]+)*(?:(?:can|could|would) you\s+|please\s+)?(?:(?:redo|update|change|edit|fix|make)\s+(?:the|this|that|my)\s+(?:widget|chart|graph|plot)\s+(?:and\s+|so\s+|to\s+)?)?(?:(?:make|change|turn|set|redo)\s+(?:it|them|this|that)\s+(?:to\s+|into\s+|show\s+|be\s+)?)?/i;
const SPOKEN_MATH = [[/\b(sine|cosine|tangent|sin|cos|tan|log|square root)\s+of\s+([a-z0-9]+)\b/gi, (_m, f, x) => `${{ sine: 'sin', cosine: 'cos', tangent: 'tan', 'square root': 'sqrt' }[f.toLowerCase()] || f}(${x})`], [/\s+equals?\s+/gi, ' = '], [/\s+plus\s+/gi, ' + '], [/\s+minus\s+/gi, ' − '], [/\s+times\s+/gi, ' × '], [/\s+squared\b/gi, '²']];
export function updatingTitle(change) {
  let said = String(change || '').split('\n\n')[0].trim().replace(CHANGE_LEAD, '');
  for (const [re, to] of SPOKEN_MATH) said = said.replace(re, to);
  said = said.replace(/[.?!]+$/, '').trim() || 'WIDGET';
  return `${said.slice(0, 40).trim()} // UPDATING`.toUpperCase();
}

const NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12 };
const FILLER = new Set(['can', 'could', 'would', 'you', 'please', 'make', 'create', 'build', 'generate', 'draw', 'design', 'put', 'together', 'give', 'show', 'me', 'a', 'an', 'the', 'of', 'for', 'about', 'on', 'with', 'that', 'shows', 'showing', 'over', 'in', 'to', 'and', 'my', 'our', 'us', 'widget', 'chart', 'graph', 'plot', 'dashboard', 'infographic', 'visualization', 'visualisation', 'new', 'quick', 'little', 'nice', 'simple', 'hey', 'ok', 'okay', 'so', 'also', 'i', 'want', 'need', 'some', 'how', 'what', 'did', 'does', 'is', 'are', 'was']);
/**
 * The generating window's title: short and futuristic, from the server's `produces.title` or the request:
 * "Create a widget about Acme's stock performance over the past two weeks" → "ACME · 2-WEEK PERFORMANCE // COMPILING".
 */
export function generatingTitle(request, produces = null) {
  const given = produces && typeof produces === 'object' && typeof produces.title === 'string' ? produces.title.trim() : '';
  const said = String(request || '').split('\n\n')[0].replace(/[\u2019]/g, "'");
  let span = '';
  const m = /\b(?:over |for |in |during )?(?:the )?(?:past|last|previous)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|twelve)?\s*(day|week|month|quarter|year)s?\b/i.exec(said);
  if (m) span = m[1] ? `${/^\d+$/.test(m[1]) ? m[1] : NUMBERS[m[1].toLowerCase()]}-${m[2]}` : `LAST ${m[2]}`;
  else if (/\bthis (week|month|quarter|year)\b/i.test(said)) span = `THIS ${/\bthis (week|month|quarter|year)\b/i.exec(said)[1]}`;
  const rest = (m ? said.replace(m[0], ' ') : said).replace(/\bthis (?:week|month|quarter|year)\b/i, ' ');
  const words = (given || rest).split(/[^\p{L}\p{N}'&.-]+/u).map((w) => w.replace(/'s$/i, '').replace(/^[.'-]+|[.'-]+$/g, '')).filter((w) => w && !FILLER.has(w.toLowerCase()));
  const head = words[0] || 'WIDGET';
  const tail = given ? words.slice(1, 3).join(' ') : words.length > 1 ? words.at(-1) : '';
  const right = [span, tail].filter(Boolean).join(' ');
  return `${[head, right].filter(Boolean).join(' · ')} // COMPILING`.toUpperCase().slice(0, 56);
}

/* A step's kind in the generating HUD, from the chat timeline's own icon names (responseStreamAdapter.js, the glyphs
   of components/steps/stepIcons.tsx): Anton's words, a skill, code, another tool. */
const KIND_OF_ICON = { note: 'message', question: 'message', cube: 'skill', code: 'code', command: 'code' };
const stepStatus = (s) => (s?.status === 'failed' || s?.status === 'error' ? 'failed' : !s?.status || s.status === 'in_progress' ? 'running' : 'done');

/**
 * A task's steps as entries for its generating window (the owner's HUD retest: a message that streams in is one
 * entry that grows, never a new line per chunk). Each step is keyed by its id, else its place; only the entries new
 * or changed since `sent` (a Map of key → what was sent, kept here) come back, oldest first, as upserts
 * {key, kind, icon, text, status}.
 */
export function progressLines(steps, sent) {
  const out = [];
  (steps || []).forEach((s, i) => {
    const text = String(s?.label || s?.badge || '').replace(/\s+/g, ' ').trim();
    if (!text) return;
    const key = String(s.id ?? `#${i}`);
    const icon = typeof s.icon === 'string' ? s.icon : '';
    const status = stepStatus(s);
    const entry = { key, kind: KIND_OF_ICON[icon] || (icon ? 'tool' : 'other'), icon, text: text.slice(0, 600), status };
    const sig = `${entry.text}\u0000${status}`;
    if (sent.get(key) === sig) return;
    sent.set(key, sig);
    out.push(entry);
  });
  return out;
}

const NAME_STOP = new Set(['the', 'a', 'an', 'my', 'that', 'this', 'those', 'these', 'one', 'of', 'about', 'for', 'on', 'with', 'widget', 'chart', 'graph', 'again', 'back', 'please', 'it']);
const nameWords = (text) => String(text || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !NAME_STOP.has(w));
/**
 * The tasks to look in for a widget to float again, best first (at most 6): with no name, the call's task and the
 * call's work; with one, the tasks whose title has the most of its words (3+ letter prefixes count), then those.
 */
export function widgetTaskCandidates({ name = '', callTaskId = null, workTaskIds = [], tasks = [] }) {
  const own = [callTaskId, ...[...workTaskIds].reverse()].filter(Boolean).map(String);
  const words = nameWords(name);
  if (!words.length) return [...new Set(own)].slice(0, 6);
  const score = (title) => { const have = nameWords(title); return words.filter((w) => have.some((t) => t === w || (Math.min(t.length, w.length) >= 3 && (t.startsWith(w) || w.startsWith(t))))).length; };
  const named = (tasks || []).map((t, i) => ({ id: String(t.id), s: score(t.title), i })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.id);
  return [...new Set([...named, ...own])].slice(0, 6);
}

/* The operator's view of the floating widgets (/voice/operate's `cowork`; the owner's 06:38 call: "switch tabs" went
   to widget_change with no widget open). `widgets`: the open ones by title only, never their content, or [] when none
   is open, which lets the server drop the tools that act on an open widget; `true` when the list couldn't be read
   (unknown: every tool stays). Floating off: `false`, as released servers read it. `floating_widgets`: the on/off
   switch under its own key. */
export function widgetsForOperator({ floating = false, listed = null } = {}) {
  if (!floating) return { widgets: false, floating_widgets: false };
  if (!Array.isArray(listed)) return { widgets: true, floating_widgets: true };
  const widgets = listed.slice(0, 12).map((w) => ({ title: String(w?.title ?? '').slice(0, 120) })).filter((w) => w.title);
  return { widgets, floating_widgets: true };
}
