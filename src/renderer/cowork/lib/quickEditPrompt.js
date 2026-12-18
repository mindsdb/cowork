// The chat turn a quick edit becomes when it needs the agent (ENG-4227), and
// the chat transcript's way back from it.
//
// The bar sends the user's own words plus which artifact they were looking at,
// which the bar knew and the chat would not:
//
//   <message>\n\n(About the artifact `<slug>`.)
//
// The agent reads that text as sent. The transcript shows the message with the
// suffix turned into a pill naming the artifact (parseQuickEditPrompt), and
// the bar finds the agent's reply to it (chatReplyFor).
//
// An inline artifact's Submit (ENG-4684, `window.anton.submit` in the chat's
// live frame) sends the same turn with the page's state after the suffix, as
// a fenced JSON block the agent reads and the transcript folds away:
//
//   <message>\n\n(About the artifact `<slug>`.)\n\n```json\n<state>\n```

import { splitTurnSegments } from './turnSegments';

const SUFFIX = /\n\n\(About the artifact `([^`\n]+)`\.\)(?:\n\n```json\n([\s\S]*)\n```)?$/;

// What a Submit with no message of its own says. Agent-facing, like the suffix.
export const INLINE_SUBMIT_DEFAULT_MESSAGE = 'Submitted from the inline artifact.';

/** Agent-facing, so not translated (like launchLiveAppPrompt). */
export function quickEditChatPrompt(artifact, message) {
  const name = artifact?.slug || artifact?.title || '';
  return name ? `${message}\n\n(About the artifact \`${name}\`.)` : message;
}

/**
 * The chat turn an inline artifact's Submit sends: the bar's prompt for
 * `message` (or the default), then the page's state as a JSON block.
 */
export function inlineSubmitChatPrompt(artifact, message, state) {
  const text = typeof message === 'string' && message.trim() ? message.trim() : INLINE_SUBMIT_DEFAULT_MESSAGE;
  let json;
  try { json = JSON.stringify(state ?? null, null, 2); } catch { json = 'null'; }
  return `${quickEditChatPrompt(artifact, text)}\n\n\`\`\`json\n${json ?? 'null'}\n\`\`\``;
}

/**
 * `{ text, slug }` for a message that ends in exactly the bar's suffix, else
 * null. Only that shape, only at the end: any other text is the user's own.
 * A Submit's turn also carries `json`, the state block's text as sent (valid
 * JSON, or the message is read as the user's own).
 */
export function parseQuickEditPrompt(content) {
  if (typeof content !== 'string') return null;
  const match = content.match(SUFFIX);
  if (!match) return null;
  const text = content.slice(0, match.index);
  if (!text.trim()) return null;
  if (match[2] === undefined) return { text, slug: match[1] };
  try { JSON.parse(match[2]); } catch { return null; }
  return { text, slug: match[1], json: match[2] };
}

export const textOf = (message) => (typeof message?.content === 'string' ? message.content : '');

/** How many user messages in `messages` read exactly `prompt`. */
export function countUserPrompts(messages, prompt) {
  if (!Array.isArray(messages) || !prompt) return 0;
  return messages.filter((m) => m?.role === 'user' && textOf(m) === prompt).length;
}

const pendingQuestion = (steps) => Array.isArray(steps)
  && steps.some((s) => s?.badge === 'AskUser' && s.data && s.data.answer == null && s.status !== 'completed');

/**
 * The chat's answer to the bar's message: the reply after the user message
 * that is the (`before` + 1)th one reading `prompt`, where `before` is how many
 * there were when the bar sent it. Null until that message is in the chat.
 *
 *   { text, live, needsAnswer, failed, steps, startedAt, endedAt, active, currentThought }
 *
 * `live` while the turn streams (the `_streaming` row), `needsAnswer` while it
 * waits on a question card, `failed` when the turn ended in an error row.
 * `steps` are the turn's work as the chat's step block lists it (reading a
 * page, writing a file…), without its cards (questions, tool messages,
 * images), so the bar can show what the agent is doing (ENG-5490); `active`
 * while the model still works (the live row's stream isn't done), with its
 * `currentThought`; `startedAt` and `endedAt` time the block.
 */
export function chatReplyFor(messages, prompt, before = 0) {
  if (!Array.isArray(messages) || !prompt) return null;
  let seen = 0;
  let at = -1;
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    if (m?.role === 'user' && textOf(m) === prompt) {
      seen += 1;
      if (seen === before + 1) { at = i; break; }
    }
  }
  if (at < 0) return null;
  let text = '';
  let live = false;
  let needsAnswer = false;
  let failed = false;
  let turn = null;
  for (let i = at + 1; i < messages.length; i += 1) {
    const m = messages[i];
    if (m?.role === 'user') break;
    if (m?.role === '_streaming') {
      live = true;
      text = textOf(m) || text;
      needsAnswer = needsAnswer || pendingQuestion(m.steps);
      turn = m;
    } else if (m?.role === 'assistant') {
      text = textOf(m) || text;
      needsAnswer = needsAnswer || pendingQuestion(m.steps);
      turn = m;
    } else if (m?.role === 'error') {
      failed = true;
    }
  }
  const steps = workSteps(turn?.steps);
  return {
    text,
    live,
    needsAnswer,
    failed,
    steps,
    startedAt: turn?.startedAt ?? null,
    endedAt: turn?.endedAt ?? null,
    active: live && turn?.streamStatus !== 'done' && turn?.streamStatus !== 'error',
    currentThought: live ? turn?.currentThought ?? null : null,
  };
}

const NO_STEPS = [];

// The steps the chat's step blocks list, in order, across the turn's
// segments (a question or a tool's message splits a turn into several).
function workSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) return NO_STEPS;
  const out = splitTurnSegments(steps)
    .filter((seg) => seg.kind === 'steps')
    .flatMap((seg) => seg.steps);
  return out.length ? out : NO_STEPS;
}
