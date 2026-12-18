/*
 * A slide deck's own Export: PDF, PowerPoint and Google Slides.
 *
 * None of them goes through the export route. PDF opens the browser's print
 * dialog on the deck in the preview frame (the preview shim's `print`), which
 * the deck styles one slide per page. PowerPoint and Google Slides ask the
 * agent, in the deck's own chat, for an editable copy. The formats come from
 * the server's `deckExports`, so an older server, which sends none, shows the
 * usual Export.
 */
import { textOf } from './quickEditPrompt';

/** @typedef {'pdf' | 'pptx' | 'google-slides'} DeckExportFormat */

/** Label keys in the `artifacts` namespace, in menu order. @type {ReadonlyMap<DeckExportFormat, string>} */
export const DECK_EXPORT_LABEL_KEYS = new Map([
  ['pdf', 'deckExport.pdf'],
  ['pptx', 'deckExport.pptx'],
  ['google-slides', 'deckExport.googleSlides'],
]);

/**
 * The deck formats Export lists, in the server's order. The workspace's list
 * wins, as for `exportFormats`: it rechecks who may run a turn. A value this
 * build has no label for is left out.
 *
 * @param {{ capabilities?: { deckExports?: unknown } | null } | null | undefined} workspace
 * @param {{ capabilities?: { deckExports?: unknown } | null } | null | undefined} artifact
 * @returns {DeckExportFormat[]}
 */
export function artifactDeckExports(workspace, artifact) {
  const formats = workspace?.capabilities?.deckExports ?? artifact?.capabilities?.deckExports;
  return Array.isArray(formats) ? formats.filter((format) => DECK_EXPORT_LABEL_KEYS.has(format)) : [];
}

/**
 * Whether Google Drive can't be connected on this deployment: no Google
 * sign-in is set up for it and nothing is connected already (an own-key
 * connection counts). Unknown, or a catalogue without Drive, is not "can't".
 *
 * @param {Array<{ engine?: string, status?: string }> | null | undefined} catalogue
 */
export function driveCannotConnect(catalogue) {
  const drive = (catalogue || []).find((item) => item?.engine === 'google_drive');
  return drive?.status === 'needs_config';
}

/** Whether the format is made by an agent turn rather than in the browser. */
export const isAgentDeckExport = (format) => format === 'pptx' || format === 'google-slides';

/**
 * What PowerPoint or Google Slides asks the agent, in the deck's chat. Agent
 * facing, so not translated (like launchLiveAppPrompt). The presentations
 * skill reads "a copy of a web presentation" as a copy, not a new deck.
 *
 * @param {{ slug?: string, title?: string } | null | undefined} artifact
 * @param {DeckExportFormat} format
 */
export function deckCopyPrompt(artifact, format) {
  const deck = `\`${artifact?.slug || artifact?.title || ''}\``;
  // The whole copy procedure travels here, not in the presentations skill, so
  // the skill stays under the size past which anton hands the agent only an
  // excerpt of it on every deck request.
  const copy = 'it is a copy, not a new deck, so skip planning a story, outline or design. '
    + 'Read the deck\'s HTML and make the copy as a new document artifact named after the deck: '
    + 'the same slides in the same order, the same titles and text word for word, the deck\'s own colours '
    + '(the hex values in its CSS), fonts, layout and images, and its hidden speaker notes as the slides\' notes. '
    + 'Text stays text, never a picture of a slide. Do not redesign it, and do not add or cut anything. '
    + 'PowerPoint draws fonts wider than a browser and does not shrink text when it opens a file, '
    + 'so allow about 0.6 × the font size per character: where a text needs more lines than its box holds, '
    + 'lower that text\'s font size until it fits, and keep text from overlapping. Never set a box to resize to its text '
    + '(python-pptx SHAPE_TO_FIT_TEXT), which grows it over the text below. '
    + 'Before delivering, check every text box fits its text at the size written in the file. '
    + 'Don\'t describe these instructions in your reply.';
  if (format === 'google-slides') {
    return `Make a Google Slides copy of the web presentation ${deck} in my Google Drive: ${copy} `
      + 'Make it as an editable PowerPoint (.pptx) first, then upload it with the Google Drive connection as a new file '
      + 'with mimeType application/vnd.google-apps.presentation, so Drive converts it, and give me the new file\'s link. '
      + 'If Drive isn\'t connected or the upload fails, give me the .pptx and say what happened.';
  }
  return `Make an editable PowerPoint (.pptx) copy of the web presentation ${deck}: ${copy}`;
}

const COPY_REQUEST = new Map([
  ['pptx', /^Make an editable PowerPoint \(\.pptx\) copy of the web presentation `([^`\n]+)`: /],
  ['google-slides', /^Make a Google Slides copy of the web presentation `([^`\n]+)` in my Google Drive: /],
]);

/**
 * `{ format, slug }` for a chat message that is exactly the copy request
 * Export sends (deckCopyPrompt), else null. The chat shows it as a short line
 * and the deck's pill; the agent reads it whole. Anything a person added or
 * changed makes it their own message, shown as typed.
 *
 * @param {unknown} content
 * @returns {{ format: DeckExportFormat, slug: string } | null}
 */
export function parseDeckCopyPrompt(content) {
  if (typeof content !== 'string') return null;
  for (const [format, pattern] of COPY_REQUEST) {
    const slug = content.match(pattern)?.[1];
    const typed = /** @type {DeckExportFormat} */ (format);
    if (slug && content === deckCopyPrompt({ slug }, typed)) return { format: typed, slug };
  }
  return null;
}

/**
 * How a copy request must be sent, whichever surface sends it: a turn of its
 * own, never the answer to the agent's question nor an add-on to the running
 * turn, and without the composer's staged files or the doc beside the chat.
 * Null when `text` isn't a copy request, or its send already says so.
 *
 * @param {unknown} text
 * @param {unknown[] | null | undefined} attachments
 * @param {{ skipPendingAnswer?: boolean, docContext?: unknown }} opts
 * @returns {{ attachments: unknown[], opts: object } | null}
 */
export function deckCopySend(text, attachments, opts) {
  if (!parseDeckCopyPrompt(text)) return null;
  if (attachments != null && opts.skipPendingAnswer && opts.docContext !== undefined) return null;
  return {
    attachments: attachments ?? [],
    opts: { ...opts, skipPendingAnswer: true, docContext: opts.docContext === undefined ? null : opts.docContext },
  };
}

/**
 * The chat-namespace key of the short line a copy request shows as, in its
 * turn and as the title of a chat it starts.
 *
 * @param {DeckExportFormat} format
 */
export function deckCopyLineKey(format) {
  return format === 'google-slides' ? 'chatView.turn.deckCopyGoogleSlides' : 'chatView.turn.deckCopyPptx';
}

const SLIDES_LINK = /https:\/\/docs\.google\.com\/presentation\/d\/([A-Za-z0-9_-]{20,})/;

/**
 * How a copy the viewer asked for is going, read from its own chat: the turn
 * after the prompt's newest copy (`before` copies of it were already in the
 * chat). The copy is `pending` until its prompt is in the chat (a busy chat
 * queues it) and that turn has replied and stopped. Then `ready` carries the
 * last .pptx the turn produced or changed (an update to an earlier copy shows
 * as a card too), `failed` a turn that ended with no .pptx on an error or a
 * Stop, and `done` one that ended with no .pptx otherwise: an answer instead
 * of a file, or a copy the agent judged already up to date. A `done` turn that isn't waiting on a question
 * carries `earlier`, the file an earlier request for this deck made, for the
 * caller to offer only if it is still current (currentEarlierCopy).
 * `slidesUrl` is the Google Slides file the turn's replies link to, rebuilt
 * from its id, so only a docs.google.com presentation is ever offered.
 * `running` marks a pending copy whose prompt is in the chat and whose turn
 * hasn't ended.
 *
 * The turn read may be an earlier copy's with the same prompt, when the chat
 * wasn't loaded at the click: the caller accepts an ending only after it has
 * seen this copy's turn `running`, which a finished turn never is.
 *
 * @param {Array<{ role?: string, content?: unknown, steps?: Array<{ badge?: string, data?: { ext?: string } }> }> | null | undefined} messages
 * @param {string} prompt
 * @param {number} before
 * @returns {{ status: 'pending' | 'ready' | 'failed' | 'done', running?: boolean, card?: object, earlier?: object, slidesUrl?: string }}
 */
export function deckCopyOutcome(messages, prompt, before) {
  const list = Array.isArray(messages) ? messages : [];
  let seen = 0;
  let start = -1;
  list.forEach((message, index) => {
    if (message?.role === 'user' && textOf(message) === prompt) {
      seen += 1;
      if (seen > before) start = index;
    }
  });
  if (start < 0) return { status: 'pending' };
  // The file an earlier request for this deck made, in any wording. Asked
  // again, the agent may find that copy up to date and change nothing; the
  // caller offers it only once the server says it is newer than the deck.
  const deck = copyRequestDeck(prompt);
  let earlier = null;
  let inRequest = false;
  for (const message of list.slice(0, start)) {
    if (message?.role === 'user') inRequest = !!deck && copyRequestDeck(textOf(message)) === deck;
    else if (inRequest) earlier = lastPptxCard(message) || earlier;
  }
  let asking = false;
  let card = null;
  let failed = false;
  let stopped = false;
  let replied = false;
  let slidesUrl = '';
  const after = list.slice(start + 1);
  const next = after.findIndex((message) => message?.role === 'user');
  const turn = next < 0 ? after : after.slice(0, next);
  for (const message of turn) {
    if (message?.role === '_streaming') return { status: 'pending', running: true };
    // The chat ends a turn with provider_required instead of a reply when no model is set up.
    if (message?.role === 'error' || message?.role === 'provider_required') failed = true;
    if (message?.role === 'assistant') {
      replied = true;
      if (message.incompleteReason === 'user_stopped') stopped = true;
      const id = SLIDES_LINK.exec(textOf(message))?.[1];
      if (id) slidesUrl = `https://docs.google.com/presentation/d/${id}/edit`;
    }
    card = lastPptxCard(message) || card;
    asking = asking || (message?.steps || []).some((step) => step?.badge === 'AskUser' && step.data?.answer == null && step.status !== 'completed');
  }
  // No reply yet: still running, unless a later message shows the turn ended
  // without one (stopped before its first word).
  if (!replied && !failed) return next >= 0 ? { status: 'failed' } : { status: 'pending', running: true };
  const link = slidesUrl ? { slidesUrl } : {};
  // A Stop that came after the file was written still leaves a usable copy.
  if (card) return { status: 'ready', card, ...link };
  if (failed || stopped) return { status: 'failed', ...link };
  return { status: 'done', ...link, ...(earlier && !asking ? { earlier } : {}) };
}

/**
 * `<format>:<slug>` for a message that opens as Export's copy request, whatever
 * follows; used only to find the file an earlier request made.
 *
 * @param {unknown} text
 */
function copyRequestDeck(text) {
  if (typeof text !== 'string') return null;
  for (const [format, pattern] of COPY_REQUEST) {
    const slug = text.match(pattern)?.[1];
    if (slug) return `${format}:${slug}`;
  }
  return null;
}

/**
 * The earlier copy as the server lists it now, when it was written after the
 * deck's last change; else null (the deck changed since or in the same second,
 * or either is missing or has no time). Both are the server's file times, in
 * whole seconds.
 *
 * @param {Array<{ slug?: string, mtime?: unknown }> | null | undefined} artifacts
 * @param {string} deckSlug
 * @param {string} copySlug
 */
export function currentEarlierCopy(artifacts, deckSlug, copySlug) {
  const list = Array.isArray(artifacts) ? artifacts : [];
  const deck = list.find((item) => item?.slug === deckSlug);
  const copy = list.find((item) => item?.slug === copySlug);
  const deckAt = Number(deck?.mtime);
  const copyAt = Number(copy?.mtime);
  if (!Number.isFinite(deckAt) || !Number.isFinite(copyAt) || deckAt <= 0 || copyAt <= deckAt) return null;
  return copy;
}

/** The last .pptx file card a message's steps show, else null. */
function lastPptxCard(message) {
  let card = null;
  for (const step of message?.steps || []) {
    const ext = String(step?.data?.ext || '').replace(/^\./, '').toLowerCase();
    if (step?.badge === 'Artifact' && ext === 'pptx') card = step.data;
  }
  return card;
}

/** The formats an agent makes, in menu order. @type {DeckExportFormat[]} */
export const AGENT_DECK_EXPORTS = ['pptx', 'google-slides'];

/**
 * A copy the viewer asked for, kept per deck so a reload or a later visit
 * finds it: `running` until its turn ends, then how it ended.
 *
 * @typedef {{
 *   format: DeckExportFormat,
 *   status: 'running' | 'ready' | 'failed' | 'done',
 *   prompt: string,
 *   before: number,
 *   chatId?: string,
 *   startedAt: number,
 *   entry?: string,
 *   page?: string,
 *   started?: boolean,
 *   finishedAt?: number,
 *   card?: { slug?: string, mtime?: unknown } | null,
 *   slidesUrl?: string,
 *   result?: DeckCopyResult | null,
 * }} DeckCopyRecord
 *
 * The message a finished copy leaves, until it is used or closed: a key in
 * the `artifacts` namespace's deckExport group, its tone, and what its
 * buttons act on.
 *
 * @typedef {{
 *   text: string,
 *   tone: 'info' | 'success' | 'error',
 *   at: number,
 *   card?: object | null,
 *   slidesUrl?: string,
 *   retry?: DeckExportFormat,
 *   dismissed?: boolean,
 * }} DeckCopyResult
 */

const STORE_PREFIX = 'cowork.deckCopies.';
/** What this visit wrote where storage refused it, by deck. */
const memory = new Map();
const copyListeners = new Set();
const snapshots = new Map();
/** Records older than this are dropped when read: the chat holds them anyway. */
const RECORD_TTL_MS = 30 * 24 * 60 * 60_000;

function store() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

/**
 * The deck's kept copies by format. Anything unreadable or expired is left
 * out, so a bad entry only costs the Ready state, never the menu.
 *
 * @param {string} deckId
 * @param {number} [now]
 * @returns {Partial<Record<DeckExportFormat, DeckCopyRecord>>}
 */
export function readDeckCopies(deckId, now = Date.now()) {
  if (!deckId) return {};
  let parsed;
  try {
    parsed = JSON.parse(store()?.getItem(STORE_PREFIX + deckId) || memory.get(deckId) || '{}');
  } catch {
    try {
      parsed = JSON.parse(memory.get(deckId) || '{}');
    } catch {
      return {};
    }
  }
  /** @type {Partial<Record<DeckExportFormat, DeckCopyRecord>>} */
  const out = {};
  for (const format of AGENT_DECK_EXPORTS) {
    const record = parsed?.[format];
    if (!record || typeof record !== 'object' || typeof record.prompt !== 'string') continue;
    if (!['running', 'ready', 'failed', 'done'].includes(record.status)) continue;
    const startedAt = Number(record.startedAt);
    if (!Number.isFinite(startedAt) || now - startedAt > RECORD_TTL_MS) continue;
    out[format] = { ...record, format, startedAt, before: Number(record.before) || 0 };
  }
  return out;
}

/**
 * Keeps the deck's copies; an empty set removes the entry. Storage that
 * refuses (full, private mode) leaves the copies for this visit only.
 *
 * @param {string} deckId
 * @param {Partial<Record<DeckExportFormat, DeckCopyRecord>>} copies
 */
export function writeDeckCopies(deckId, copies) {
  if (!deckId) return;
  const keep = Object.fromEntries(Object.entries(copies || {}).filter(([, record]) => record));
  const empty = Object.keys(keep).length === 0;
  memory.delete(deckId);
  try {
    const target = store();
    if (!target) throw new Error('no storage');
    if (empty) target.removeItem(STORE_PREFIX + deckId);
    else target.setItem(STORE_PREFIX + deckId, JSON.stringify(keep));
  } catch {
    // Not kept past this visit, but still shown in it.
    if (!empty) memory.set(deckId, JSON.stringify(keep));
  }
  for (const listener of [...copyListeners]) listener();
}

/**
 * Listens for changes to every deck's kept copies, in this tab and (through the
 * storage event) in this browser's other tabs.
 *
 * @param {() => void} listener
 */
export function subscribeDeckCopies(listener) {
  copyListeners.add(listener);
  const fromOtherTab = (event) => {
    if (!event.key || event.key.startsWith(STORE_PREFIX)) listener();
  };
  if (typeof window !== 'undefined') window.addEventListener('storage', fromOtherTab);
  return () => {
    copyListeners.delete(listener);
    if (typeof window !== 'undefined') window.removeEventListener('storage', fromOtherTab);
  };
}

/**
 * The deck's kept copies as one object that stays the same while they do,
 * for useSyncExternalStore.
 *
 * @param {string} deckId
 * @returns {Partial<Record<DeckExportFormat, DeckCopyRecord>>}
 */
export function deckCopiesSnapshot(deckId) {
  let stored = '';
  try {
    stored = store()?.getItem(STORE_PREFIX + deckId) || '';
  } catch {
    // Unreadable storage: what this visit wrote, below.
  }
  const raw = stored || memory.get(deckId) || '';
  const cached = snapshots.get(deckId);
  if (cached && cached.raw === raw) return cached.copies;
  const copies = raw ? readDeckCopies(deckId) : {};
  snapshots.set(deckId, { raw, copies });
  return copies;
}

/**
 * Changes the deck's kept copies from what is kept now.
 *
 * @param {string} deckId
 * @param {(copies: Partial<Record<DeckExportFormat, DeckCopyRecord>>) => Partial<Record<DeckExportFormat, DeckCopyRecord>>} change
 */
export function updateDeckCopies(deckId, change) {
  writeDeckCopies(deckId, change(deckCopiesSnapshot(deckId)));
}

/**
 * Whether a finished copy is newer than the deck's last change, from the
 * server's list (both file times in whole seconds). A copy the list doesn't
 * hold falls back to when its turn ended. Unknown deck time is not current:
 * Ready must never offer a copy of an older deck.
 *
 * @param {DeckCopyRecord} record
 * @param {Array<{ slug?: string, mtime?: unknown }> | null | undefined} artifacts
 * @param {string} deckSlug
 */
export function deckCopyIsCurrent(record, artifacts, deckSlug) {
  const list = Array.isArray(artifacts) ? artifacts : [];
  const deckAt = Number(list.find((item) => item?.slug === deckSlug)?.mtime);
  if (!Number.isFinite(deckAt) || deckAt <= 0) return false;
  const slug = record?.card?.slug;
  const listed = slug ? list.find((item) => item?.slug === slug) : null;
  if (slug && !listed) return false;
  const copyAt = listed ? Number(listed.mtime) : Number(record?.finishedAt) / 1000;
  return Number.isFinite(copyAt) && copyAt > deckAt;
}

/**
 * What one PowerPoint or Google Slides row says and does, in menu order of
 * precedence: the copy being made, the other format waiting behind it, a
 * current copy, one that didn't finish, Drive to connect, a busy chat, or
 * Make.
 *
 * @param {{
 *   format: DeckExportFormat,
 *   making: DeckExportFormat | null,
 *   record?: DeckCopyRecord | null,
 *   current: boolean,
 *   driveConnected: boolean,
 *   chatBusy: boolean,
 * }} input
 * @returns {'making' | 'waiting' | 'ready' | 'failed' | 'nodrive' | 'busy' | 'new'}
 */
export function deckRowState({ format, making, record, current, driveConnected, chatBusy }) {
  if (making === format) return 'making';
  if (making) return 'waiting';
  if (record?.status === 'ready' && current && (format === 'pptx' ? record.card : record.slidesUrl)) {
    return 'ready';
  }
  if (record?.status === 'failed') return 'failed';
  if (format === 'google-slides' && !driveConnected) return 'nodrive';
  if (chatBusy) return 'busy';
  return 'new';
}

/**
 * How a finished copy is kept, from its turn's outcome: the records to
 * change and the message it leaves. Google Slides that ended without a link
 * reached no Drive, and the skill delivered the PowerPoint instead, which is
 * kept as the PowerPoint's copy.
 *
 * @param {DeckCopyRecord} record
 * @param {{ status: string, card?: object | null, slidesUrl?: string }} outcome
 * @param {number} now
 * @returns {Partial<Record<DeckExportFormat, DeckCopyRecord>>}
 */
export function settleDeckCopy(record, outcome, now) {
  const base = { ...record, finishedAt: now };
  const card = outcome.card || null;
  if (record.format === 'google-slides' && outcome.slidesUrl) {
    return {
      'google-slides': {
        ...base, status: 'ready', card, slidesUrl: outcome.slidesUrl,
        result: { text: 'readyGoogleSlides', tone: 'success', at: now, card, slidesUrl: outcome.slidesUrl },
      },
    };
  }
  if (outcome.status === 'ready') {
    if (record.format === 'google-slides') {
      return {
        'google-slides': { ...base, status: 'failed', result: { text: 'slidesNotMade', tone: 'success', at: now, card } },
        pptx: { ...base, format: 'pptx', status: 'ready', card, result: null },
      };
    }
    return { pptx: { ...base, status: 'ready', card, result: { text: 'readyPptx', tone: 'success', at: now, card } } };
  }
  if (outcome.status === 'failed') {
    return { [record.format]: { ...base, status: 'failed', result: { text: 'failed', tone: 'error', at: now, retry: record.format } } };
  }
  return { [record.format]: { ...base, status: 'done', result: { text: 'inChat', tone: 'info', at: now } } };
}
