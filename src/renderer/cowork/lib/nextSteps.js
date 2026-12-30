/*
 * The next steps offered under a finished answer: two or three buttons chosen
 * by what the turn made, so a second turn needs no typing.
 *
 * An artifact's own card already offers Preview and Share, so they are never
 * repeated here; a turn whose only next steps those are gets no row at all.
 *
 * The result kinds are read from what the client holds, never from the
 * agent's own words: an example start (the first message is a known example
 * prompt), files attached to the message the turn answered, an artifact, and
 * in the reply a Markdown table or two or more distinct web links.
 */

import { classifyStart } from '../components/onboarding/completion';
import { exampleForMessage, exampleTakesOwnData } from '../components/taskmodes/taskModes';
import { stoppedUnfinished } from './stopReasons';

export const NEXT_STEP = Object.freeze({
  OWN_DATA: 'own_data',
  ANOTHER_FILE: 'another_file',
  MAKE_PAGE: 'make_page',
  SCHEDULE: 'schedule',
  KEEP_UPDATED: 'keep_updated',
  ANOTHER_TOPIC: 'another_topic',
  FOR_WHAT_I_SELL: 'for_what_i_sell',
  FOR_MY_PRODUCT: 'for_my_product',
  WITH_MY_EMAIL: 'with_my_email',
  SAVE_DRAFTS: 'save_drafts',
  NEW_LEADS: 'new_leads',
  FOLLOW_UPS_WEEKDAYS: 'follow_ups_weekdays',
});

export const RESULT_KIND = Object.freeze({
  EXAMPLE: 'example',
  FILE: 'file',
  ARTIFACT: 'artifact',
  TABLE: 'table',
  RESEARCH: 'research',
  OTHER: 'other',
});

const MAX_STEPS = 3;

/* The message text a step sends. It is the agent's input, so it stays in
   English like the checklist and example prompts. */
export const NEXT_STEP_PROMPTS = Object.freeze({
  [NEXT_STEP.OWN_DATA]: 'Do the same with my own data. I attached it.',
  [NEXT_STEP.ANOTHER_FILE]: 'Do the same with this file.',
  [NEXT_STEP.MAKE_PAGE]: 'Turn this into a web page I can share.',
  // Put in the box for the person to finish, not sent.
  [NEXT_STEP.ANOTHER_TOPIC]: 'Make a report like this one, from public data, about ',
  [NEXT_STEP.FOR_WHAT_I_SELL]: 'Do the same for what I sell, from public news. I sell ',
  [NEXT_STEP.FOR_MY_PRODUCT]: 'Write a launch sequence like this one for my product. My product is ',
  [NEXT_STEP.WITH_MY_EMAIL]: "Now do the same with my own email instead of the sample: look at my email threads from the last three weeks, find the ones where I wrote last and have heard nothing for five days or more, and write a follow-up for each the same way. Save each follow-up as a draft reply in its own thread. Don't send, delete or change anything else.",
  [NEXT_STEP.SAVE_DRAFTS]: "Save each of these emails as its own draft in my email, with its subject line. Leave the recipient empty unless you know the exact address, and never guess one. Don't send anything.",
});

/** Steps put in the box for the person to finish, not sent. */
export const COMPOSE_STEPS = new Set([NEXT_STEP.ANOTHER_TOPIC, NEXT_STEP.FOR_WHAT_I_SELL, NEXT_STEP.FOR_MY_PRODUCT]);

/** Steps that work in the person's own email, so they need one connected. */
export const EMAIL_STEPS = new Set([NEXT_STEP.WITH_MY_EMAIL, NEXT_STEP.SAVE_DRAFTS]);

// The connectors that hold a person's email.
const EMAIL_ENGINES = new Set(['gmail', 'outlook']);

/** Whether one of the person's connections is their email. */
export function hasEmailConnection(connections) {
  // One someone else shares with them, or the operator provides, is `managed`
  // and not theirs to save drafts in. Their own one that they shared is
  // `shared` without `managed`, and still theirs. One whose grant is gone
  // can't hold drafts until it is signed in again.
  return (connections || []).some((c) => EMAIL_ENGINES.has(c?.engine) && !c.managed
    && c.status !== 'needs_reconnect' && c.status !== 'missing');
}

/** Steps that ask for files before anything is sent. */
export const FILE_STEPS = new Set([NEXT_STEP.OWN_DATA, NEXT_STEP.ANOTHER_FILE]);

// History replays can prefix a message with its send time.
const TIMESTAMP_PREFIX = /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}\]\s*/;

function messageText(content) {
  if (typeof content === 'string') return content.replace(TIMESTAMP_PREFIX, '');
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('').replace(TIMESTAMP_PREFIX, '');
  }
  return '';
}

const LINK_RE = /https?:\/\/[^\s)\]>"']+/g;

/*
 * A table the chat renders, by GitHub-flavored Markdown's rule (remark-gfm,
 * which MarkdownContent uses): a header row, then a delimiter row of `-`
 * cells (`:` for alignment) with the same number of cells. Outer pipes are
 * optional on both, and the header needs none, but the delimiter row needs at
 * least one pipe, so a `---` rule under a line of prose is not a table. Rows
 * indented as code or inside a fenced block don't count.
 */
const DELIMITER_CELL = /^\s*:?-+:?\s*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

function tableCells(line) {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1);
  return row.split(/(?<!\\)\|/);
}

function isDelimiterRow(line) {
  if (/^ {4,}/.test(line) || !/(?<!\\)\|/.test(line)) return false;
  return tableCells(line).every((cell) => DELIMITER_CELL.test(cell));
}

function isHeaderRow(line) {
  return !/^ {4,}/.test(line) && line.trim() !== '';
}

export function hasMarkdownTable(text) {
  if (typeof text !== 'string') return false;
  const lines = text.split(/\r?\n/);
  let fence = null;
  for (let i = 0; i < lines.length; i += 1) {
    const open = lines[i].match(FENCE);
    if (fence) {
      if (open && open[1][0] === fence[0] && open[1].length >= fence.length) fence = null;
      continue;
    }
    if (open) {
      fence = open[1];
      continue;
    }
    const next = lines[i + 1];
    if (next !== undefined && isHeaderRow(lines[i]) && isDelimiterRow(next)
      && tableCells(lines[i]).length === tableCells(next).length) {
      return true;
    }
  }
  return false;
}

export function distinctLinkCount(text) {
  if (typeof text !== 'string') return 0;
  const urls = new Set((text.match(LINK_RE) || []).map((u) => u.replace(/[.,;:!?]+$/, '')));
  return urls.size;
}

// The agent registers an artifact before writing it, so a card can name a file
// that was never made. A card with no count is from before the server sent one.
const holdsFiles = (card) => card?.fileCount !== 0;

/** The artifact a turn made, the latest if several, or null. */
export function madeArtifactOf(message) {
  const own = message?.artifact;
  if (own && holdsFiles(own)) return { title: own.title || own.name || '', slug: own.slug || '' };
  const step = [...(message?.steps || [])].reverse().find((s) => s?.badge === 'Artifact' && holdsFiles(s.data));
  return step ? { title: step.data?.title || step.label || '', slug: step.data?.slug || '' } : null;
}

const madeReport = (message, slug) => message?.artifact?.slug === slug
  || (message?.steps || []).some((s) => s?.badge === 'Artifact' && s.data?.slug === slug);

// A message that asks for a report from public data that moves on: the example
// that does, or another like it.
function asksForRefreshableReport(message) {
  const text = messageText(message?.content).trim();
  return Boolean(exampleForMessage(text)?.refreshes)
    || text.startsWith(NEXT_STEP_PROMPTS[NEXT_STEP.ANOTHER_TOPIC].trim());
}

// Whether an answer asks the person something before the work is done.
const asksBack = (message) => (message?.steps || []).some((s) => s?.badge === 'AskUser')
  || messageText(message?.content).trim().endsWith('?');

/**
 * The request the turn's report was made from, where that report can be kept
 * updated, or ''. A chat can make several reports, and a later request can
 * turn one into another, so it is the latest such request that led to this
 * report, past any question the agent asked first. A report the person may
 * have changed with their own file has none: a run can't fetch that data.
 *
 * Later changes are left out on purpose: the report already has them, and a
 * run that read "email it to my manager" could do that again every week.
 */
export function refreshRequestOf(messages, answer) {
  const slug = madeArtifactOf(answer)?.slug;
  if (!slug) return '';
  let request = '';
  let asked = '';
  let withFiles = false;
  for (const message of messages || []) {
    if (message?.role === 'user') {
      const hasFiles = (message.attachments || []).length > 0;
      if (asksForRefreshableReport(message)) {
        asked = messageText(message.content).trim();
        withFiles = hasFiles;
      } else if (hasFiles) withFiles = true;
    } else if (message?.role === 'assistant') {
      if (madeReport(message, slug)) {
        if (withFiles) request = '';
        else if (asked) request = asked;
      }
      if (turnHasArtifact(message) || !asksBack(message)) asked = '';
    }
  }
  return request;
}

// Whether a message is the follow-ups example redone on the person's email.
const asksForOwnFollowUps = (message) => messageText(message?.content).trim()
  .startsWith(NEXT_STEP_PROMPTS[NEXT_STEP.WITH_MY_EMAIL].trim());

// The person's own version of an email example: a message that starts from
// the step's words, 'leads' or 'campaign', or null.
function ownEmailRequestOf(message) {
  const text = messageText(message?.content).trim();
  if (text.startsWith(NEXT_STEP_PROMPTS[NEXT_STEP.FOR_WHAT_I_SELL].trim())) return 'leads';
  if (text.startsWith(NEXT_STEP_PROMPTS[NEXT_STEP.FOR_MY_PRODUCT].trim())) return 'campaign';
  return null;
}

export function turnHasArtifact(message) {
  return madeArtifactOf(message) !== null;
}

export function hasOpenQuestion(steps) {
  return (steps || []).some((s) => s?.badge === 'AskUser' && !s.data?.answer);
}

/**
 * Which result kinds a turn is, in order of priority. The first is the one
 * analytics reports as `result_kind`.
 *
 * @param {object} turn
 * @param {string} turn.firstUserText The conversation's first message.
 * @param {object | null} turn.userMessage The message this turn answered.
 * @param {boolean} turn.isFirstTurn Whether that message is the first one.
 * @param {object} turn.answer The finished assistant message.
 * @param {string} [turn.refreshRequest] See refreshRequestOf.
 */
export function resultKinds({ firstUserText = '', userMessage = null, isFirstTurn = false, answer = {} } = {}) {
  const kinds = [];
  if (isFirstTurn && classifyStart(messageText(firstUserText)).start_kind === 'example') kinds.push(RESULT_KIND.EXAMPLE);
  if ((userMessage?.attachments || []).length > 0) kinds.push(RESULT_KIND.FILE);
  if (turnHasArtifact(answer)) kinds.push(RESULT_KIND.ARTIFACT);
  const reply = messageText(answer?.content);
  if (hasMarkdownTable(reply)) kinds.push(RESULT_KIND.TABLE);
  if (distinctLinkCount(reply) >= 2) kinds.push(RESULT_KIND.RESEARCH);
  if (kinds.length === 0) kinds.push(RESULT_KIND.OTHER);
  return kinds;
}

/**
 * The next steps for a finished turn, at most three, or none.
 *
 * @param {object} turn See resultKinds.
 * @param {{ canSchedule?: boolean, canAttach?: boolean, canEmail?: boolean }} [can] What
 *   this surface can do: open the schedule form, send files, and work in the
 *   person's email (one is connected, or it can ask them to connect one).
 * @returns {{ resultKind: string, steps: string[] }}
 */
export function nextStepsFor(turn, { canSchedule = true, canAttach = true, canEmail = true } = {}) {
  const kinds = resultKinds(turn);
  const has = (kind) => kinds.includes(kind);
  const hasFiles = has(RESULT_KIND.FILE);
  const steps = [];
  // Only an example that worked on made-up data or a document has something
  // of the person's to swap in; a game or an app does not.
  const example = exampleForMessage(messageText(turn?.firstUserText));
  const ownData = has(RESULT_KIND.EXAMPLE) && exampleTakesOwnData(example);
  // An email example leads to the person's own version, and that to their
  // own email: drafts there, and for leads, new ones on weekdays.
  if (has(RESULT_KIND.EXAMPLE) && example?.next) steps.push(example.next);
  const own = ownEmailRequestOf(turn?.userMessage);
  if (own) steps.push(NEXT_STEP.SAVE_DRAFTS);
  if (own === 'leads' && canSchedule && turnHasArtifact(turn?.answer)) steps.push(NEXT_STEP.NEW_LEADS);
  // Follow-ups done on their own email: the same check every weekday morning.
  if (canSchedule && asksForOwnFollowUps(turn?.userMessage)) steps.push(NEXT_STEP.FOLLOW_UPS_WEEKDAYS);
  // A report made from public data that moves on can be kept current at its
  // own link, after a follow-up that changed it too.
  if (turn?.refreshRequest) {
    if (canSchedule) steps.push(NEXT_STEP.KEEP_UPDATED);
    steps.push(NEXT_STEP.ANOTHER_TOPIC);
  }
  if (canAttach && ownData) steps.push(NEXT_STEP.OWN_DATA);
  if (canAttach && hasFiles && !has(RESULT_KIND.EXAMPLE)) steps.push(NEXT_STEP.ANOTHER_FILE);
  // A page or a schedule follows from findings written in the reply. When the
  // turn already made an artifact, that artifact is the page.
  if ((has(RESULT_KIND.TABLE) || has(RESULT_KIND.RESEARCH)) && !has(RESULT_KIND.ARTIFACT)) {
    steps.push(NEXT_STEP.MAKE_PAGE);
    // A schedule re-runs the message on its own: it has to be the
    // conversation's first, so it needs no earlier turns, and carry no files,
    // which a schedule cannot attach again.
    if (canSchedule && turn?.isFirstTurn && !hasFiles) steps.push(NEXT_STEP.SCHEDULE);
  }
  const offered = canEmail ? steps : steps.filter((step) => !EMAIL_STEPS.has(step));
  return { resultKind: kinds[0], steps: offered.slice(0, MAX_STEPS) };
}

/**
 * Whether a finished assistant message gets next steps at all: the latest
 * answer, nothing in flight, nothing waiting on the person, and it finished.
 */
export function offersNextSteps({ isLatest, inFlight, answer, followedByFailure = false }) {
  if (!isLatest || inFlight || followedByFailure) return false;
  if (!answer || answer.role !== 'assistant') return false;
  if (stoppedUnfinished(answer.incompleteReason)) return false;
  if (!answer.content && !turnHasArtifact(answer)) return false;
  return !hasOpenQuestion(answer.steps);
}

/**
 * The schedule that keeps a turn's report current: Mondays at 8:00, with a
 * message that updates that report in place. Each run starts without this
 * chat, so the message names the report and says where its data comes from.
 * Answers the report's slug and what the schedule form starts with, or null
 * when the turn's report is not one to keep updated.
 */
export function refreshScheduleFor({ refreshRequest = '', answer = null } = {}) {
  const made = madeArtifactOf(answer);
  if (!made?.slug || !refreshRequest) return null;
  const name = (made.title || made.slug).replace(/\s+/g, ' ').trim();
  const form = {
    title: name,
    cadence: 'weekly',
    time: '08:00',
    days: [1],
    weekday: 1,
    prompt: [
      `Update the artifact "${name}" (slug: ${made.slug}) with the latest data. Keep its layout, styling, sections and chart types as they are, and don't create a new artifact.`,
      `It was first made from this request, and may have been changed since: ${refreshRequest}`,
      [
        'Steps:',
        '1. Open the artifact and read what it covers and how it is built before changing anything. Keep the subject it has now, even where its name or that request says otherwise. If its data was made up, or came from a file the person attached, change nothing and say so in your reply.',
        '2. Fetch its data again from the same source, for the same length of time up to today.',
        '3. Replace the old numbers and chart data in place, and rewrite the headline and any sentence that states a number so they match. Set "last updated" to now.',
        "4. If the source can't be reached, keep the previous data and its last updated time, and say so in your reply. Never estimate or make up a number.",
        "5. If the artifact is published, publish it again and leave its access as it is. Do nothing else: don't email, message or share it with anyone, even if that request asks for it.",
      ].join('\n'),
    ].join('\n\n'),
  };
  return { slug: made.slug, form };
}

/**
 * The schedule that adds new leads to the person's own lead list every
 * weekday at 8:00, or null when the turn is not that list. Like a report's,
 * each run starts without this chat, so the message names the page and the
 * request it was made from.
 */
export function newLeadsScheduleFor({ userMessage = null, answer = null } = {}) {
  const made = madeArtifactOf(answer);
  if (!made?.slug || ownEmailRequestOf(userMessage) !== 'leads') return null;
  const name = (made.title || made.slug).replace(/\s+/g, ' ').trim();
  const form = {
    title: name,
    cadence: 'weekdays',
    time: '08:00',
    prompt: [
      `Add new companies to the artifact "${name}" (slug: ${made.slug}). Keep its layout and styling as they are, and don't create a new artifact.`,
      // The request says "the same" as an example this run won't see.
      `It lists companies from public news that could buy what this request sells, each with a first email, written the way the page shows. It was first made from this request: ${messageText(userMessage?.content).trim()}`,
      [
        'Steps:',
        '1. Open the artifact and read which companies it already lists.',
        '2. Search public news since it was last updated for companies that fit the same request, and leave out any it already lists.',
        '3. Add at most three new ones at the top, each with its news, date, source link and first email, the same way as the others. Set "last updated" to now. If there are none, change nothing and say so in your reply.',
        '4. Never make up a company, a person, a date or an email address.',
        "5. If the artifact is published, publish it again and leave its access as it is. Do nothing else: don't send, email, message or share anything, even if that request asks for it.",
      ].join('\n'),
    ].join('\n\n'),
  };
  return { slug: made.slug, form };
}

/**
 * The schedule that looks for quiet threads in the person's own email every
 * weekday at 8:00 and saves a follow-up draft to each, or null when the turn
 * did not answer the follow-ups example redone on their email. Each run starts
 * without this chat, so the message says the whole job.
 */
export function followUpsScheduleFor({ userMessage = null } = {}) {
  if (!asksForOwnFollowUps(userMessage)) return null;
  return {
    slug: null,
    form: {
      title: 'Follow-ups for quiet email threads',
      cadence: 'weekdays',
      time: '08:00',
      prompt: FOLLOW_UPS_SCHEDULE_PROMPT,
    },
  };
}

export const FOLLOW_UPS_SCHEDULE_PROMPT = [
  'Look at my email threads from the last three weeks and find the ones where I wrote last and have heard nothing for five days or more.',
  'For each, write a short follow-up that picks up something said in its own thread and asks for one thing, with a greeting and a sign-off, and save it as a draft reply in that thread.',
  'Skip any thread that already has a draft reply, so a thread never gets a second one.',
  "Never send an email, and don't delete or change anything else. In your reply, list the drafts you saved, or say that there were none.",
].join(' ');

const scheduleState = (schedules, matches) => {
  const states = (schedules || []).filter((s) => matches(s?.prompt || '')).map((s) => s.state);
  if (states.includes('active')) return 'active';
  return states.some((state) => state === 'paused' || state === 'auto_paused') ? 'paused' : null;
};

/**
 * Whether a schedule already updates the report, found by the slug its message
 * names: 'active', 'paused' (there to resume, so a second one would run twice
 * once it is), or null.
 */
export function reportScheduleState(schedules, slug) {
  if (!slug) return null;
  return scheduleState(schedules, (prompt) => prompt.includes(`(slug: ${slug})`));
}

/** The same for the weekday follow-ups schedule, found by its message. */
export function followUpsScheduleState(schedules) {
  return scheduleState(schedules, (prompt) => prompt === FOLLOW_UPS_SCHEDULE_PROMPT);
}

/** The text a schedule made from this turn runs: the message it answered. */
export function scheduledPromptFor(userMessage) {
  return messageText(userMessage?.content).trim();
}
