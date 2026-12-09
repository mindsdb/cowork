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
  const copy = 'the same slides in the same order, the same text, colours, fonts, layout and images, '
    + 'and its speaker notes. Do not redesign it, and do not add or cut anything.';
  if (format === 'google-slides') {
    return `Make a Google Slides copy of the web presentation ${deck} in my Google Drive: ${copy} `
      + 'Make it as an editable PowerPoint (.pptx) first, then put it in my Drive as Google Slides and give me the link.';
  }
  return `Make an editable PowerPoint (.pptx) copy of the web presentation ${deck}: ${copy}`;
}

const SLIDES_LINK = /https:\/\/docs\.google\.com\/presentation\/d\/([A-Za-z0-9_-]{20,})/;

/** Server and client clocks differ: a file made this long before the click still counts. */
const CLOCK_SLACK_MS = 2 * 60_000;

/**
 * How a copy the viewer asked for is going, read from its own chat: the turn
 * after the prompt's newest copy (`before` copies of it were already in the
 * chat). The copy is `pending` until its prompt is in the chat (a busy chat
 * queues it) and that turn has replied and stopped. Then `ready` carries the
 * last .pptx the turn produced, `failed` is a turn that ended on an error, and
 * `done` a turn that ended with no .pptx (an answer instead of a file).
 * `slidesUrl` is the Google Slides file the turn's replies link to, rebuilt
 * from its id, so only a docs.google.com presentation is ever offered.
 * `running` marks a pending copy whose prompt is in the chat and whose turn
 * hasn't ended.
 *
 * A .pptx the turn shows from before `since` (ms, the click) belongs to an
 * earlier copy with the same prompt, read when the chat wasn't loaded yet, so
 * that turn is not this copy's and the copy stays pending.
 *
 * @param {Array<{ role?: string, content?: unknown, steps?: Array<{ badge?: string, completedAt?: number, data?: { ext?: string } }> }> | null | undefined} messages
 * @param {string} prompt
 * @param {number} before
 * @param {number} [since]
 * @returns {{ status: 'pending' | 'ready' | 'failed' | 'done', running?: boolean, card?: object, slidesUrl?: string }}
 */
export function deckCopyOutcome(messages, prompt, before, since = 0) {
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
  let card = null;
  let older = false;
  let failed = false;
  let replied = false;
  let slidesUrl = '';
  for (const message of list.slice(start + 1)) {
    if (message?.role === 'user') break;
    if (message?.role === '_streaming') return { status: 'pending', running: true };
    if (message?.role === 'error') failed = true;
    if (message?.role === 'assistant') {
      replied = true;
      const id = SLIDES_LINK.exec(textOf(message))?.[1];
      if (id) slidesUrl = `https://docs.google.com/presentation/d/${id}/edit`;
    }
    for (const step of message?.steps || []) {
      const ext = String(step?.data?.ext || '').replace(/^\./, '').toLowerCase();
      if (step?.badge !== 'Artifact' || ext !== 'pptx') continue;
      const made = Number(step?.completedAt);
      if (since && Number.isFinite(made) && made < since - CLOCK_SLACK_MS) older = true;
      else card = step.data;
    }
  }
  if (!replied && !failed) return { status: 'pending', running: true };
  if (older && !card) return { status: 'pending' };
  const link = slidesUrl ? { slidesUrl } : {};
  if (card) return { status: 'ready', card, ...link };
  return { status: failed ? 'failed' : 'done', ...link };
}
