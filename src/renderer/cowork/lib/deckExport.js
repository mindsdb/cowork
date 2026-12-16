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
 * as a card too), `failed` is a turn that ended on an error, and `done` a turn
 * that ended with no .pptx: an answer instead of a file, or a copy the agent
 * judged already up to date. A `done` turn that isn't waiting on a question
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
  let replied = false;
  let slidesUrl = '';
  for (const message of list.slice(start + 1)) {
    if (message?.role === 'user') break;
    if (message?.role === '_streaming') return { status: 'pending', running: true };
    // The chat ends a turn with provider_required instead of a reply when no model is set up.
    if (message?.role === 'error' || message?.role === 'provider_required') failed = true;
    if (message?.role === 'assistant') {
      replied = true;
      const id = SLIDES_LINK.exec(textOf(message))?.[1];
      if (id) slidesUrl = `https://docs.google.com/presentation/d/${id}/edit`;
    }
    card = lastPptxCard(message) || card;
    asking = asking || (message?.steps || []).some((step) => step?.badge === 'AskUser' && step.data?.answer == null && step.status !== 'completed');
  }
  if (!replied && !failed) return { status: 'pending', running: true };
  const link = slidesUrl ? { slidesUrl } : {};
  if (card) return { status: 'ready', card, ...link };
  if (failed) return { status: 'failed', ...link };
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
