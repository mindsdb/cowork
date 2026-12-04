/*
 * The Continue card on Home: the person's last task, what it produced, and
 * one next step to pick it up with.
 *
 * Which task and what the card says are read from the task list the app
 * already holds and the transcript it already warms, never from the agent's
 * own words. The next step is the one the chat offers under that answer
 * (lib/nextSteps) when there is one, else a step for how the task ended.
 */

import { freeAllowanceState, walletCanPay } from './usageWarnings';
import { FILE_STEPS, NEXT_STEP_PROMPTS, nextStepsFor, turnHasArtifact } from './nextSteps';

/** A task last touched longer ago than this gets no card. */
export const CONTINUE_MAX_AGE_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A task touched more recently than this gets no card. */
export const CONTINUE_MIN_IDLE_MS = 60 * 60 * 1000;

export const CONTINUE_STATE = Object.freeze({
  ARTIFACT: 'artifact',
  ANSWER: 'answer',
  QUESTION: 'question',
  STOPPED: 'stopped',
  FAILED: 'failed',
});

/** Steps the card offers beyond the chat's own (lib/nextSteps). */
export const CONTINUE_STEP = Object.freeze({
  SHARE: 'share',
  KEEP_GOING: 'keep_going',
  ANSWER: 'answer',
  RESUME: 'resume',
  RETRY: 'retry',
});

/* The message a step leaves in the task's composer. It is the agent's input,
   so it stays in English like the chat's next steps. A step without one opens
   the task with the composer as the person left it. */
const STEP_PROMPTS = Object.freeze({
  ...NEXT_STEP_PROMPTS,
  [CONTINUE_STEP.RESUME]: 'Continue from where you stopped.',
  [CONTINUE_STEP.RETRY]: 'Please try that again.',
});

export function continuePromptFor(step) {
  return STEP_PROMPTS[step] || '';
}

/** The text a step adds to the task's draft: none when the draft already
 *  holds it, so clicking the step again on a later visit to Home doesn't
 *  stack a second copy (the hand-off appends to the draft). */
export function continueTextToAdd(step, draft = '') {
  const prompt = continuePromptFor(step);
  return prompt && !String(draft || '').includes(prompt) ? prompt : '';
}

export const continueStepTakesFiles = (step) => FILE_STEPS.has(step);

function timeOf(task) {
  const t = Date.parse(task?.updatedAt || '');
  return Number.isFinite(t) ? t : null;
}

/**
 * The task the card is about: the most recently active task the person
 * started (scheduled runs and Code tasks don't count), or null when there is
 * none, it is still running, it is older than CONTINUE_MAX_AGE_DAYS, it was
 * touched in the last hour, or the person dismissed the card for it. A dismissed or running task is not
 * replaced by an older one: the card is about the last task or nothing.
 */
export function pickContinueTask(tasks, { now = Date.now(), inFlight = null, dismissedId = null } = {}) {
  let latest = null;
  for (const task of tasks || []) {
    if (!task?.id || task.scheduledId || task.harness === 'claude-code') continue;
    const at = timeOf(task);
    if (at === null) continue;
    if (!latest || at > latest.at) latest = { task, at };
  }
  if (!latest) return null;
  if (now - latest.at > CONTINUE_MAX_AGE_DAYS * DAY_MS) return null;
  // The card is for coming back. A task touched in the last hour is the one
  // the person just left (say, to start a new one), not one to come back to.
  // Idle time, not app start: Desktop and a web tab stay open for days.
  if (now - latest.at < CONTINUE_MIN_IDLE_MS) return null;
  if (latest.task.status === 'active' || inFlight?.has?.(latest.task.id)) return null;
  if (dismissedId && String(dismissedId) === String(latest.task.id)) return null;
  return latest.task;
}

function messageText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('');
  return '';
}

/** The start of an answer as one plain line: Markdown marks, links, code
 *  fences and table rows dropped, whitespace folded. A table read as a line
 *  runs its cells together, so the excerpt is the prose around it. The card
 *  clamps it to two lines. */
export function answerExcerpt(content, max = 240) {
  const plain = messageText(content)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^.*\|.*$/gm, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_`|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > max ? `${plain.slice(0, max).trimEnd()}…` : plain;
}

function artifactTitleOf(answer) {
  if (answer?.artifact) return answer.artifact.title || answer.artifact.name || '';
  const step = [...(answer?.steps || [])].reverse().find((s) => s?.badge === 'Artifact');
  return step?.data?.title || step?.label || '';
}

/* The question the person can still answer, by the chat's own rule
   (lib/turnSegments): the turn's last question, an `ask:` one, unanswered or
   timed out, since an `ask:` question keeps taking a reply after the turn
   ends. Other question cards (a browser step, a limit) close with the turn. */
function openQuestionOf(steps) {
  const last = [...(steps || [])].reverse().find((s) => s?.badge === 'AskUser');
  if (!last) return null;
  const answer = last.data?.answer;
  const isAsk = String(last.data?.question_id || '').startsWith('ask:');
  return isAsk && (!answer || answer.status === 'timeout') ? last : null;
}

/**
 * What the card shows for a task whose transcript has loaded, or null when
 * there is nothing to show yet (not loaded, or no finished turn to speak of).
 *
 * @param {object} task A task from the app's list, with `messages`.
 * @param {{ canRun?: boolean | null }} [opts] Whether the person can run a
 *   next step now. When they can't, the card offers no step, only the task.
 *   Null means not known yet: the card waits rather than offer a step it may
 *   have to take back.
 * @returns {null | { state: string, resultKind: string | null, artifactTitle: string,
 *   excerpt: string, step: string | null }}
 */
export function continueCardFor(task, { canRun = true } = {}) {
  if (!task || task.messagesStatus !== 'loaded' || canRun === null) return null;
  const rows = (task.messages || []).filter((m) => m && m.role !== '_streaming');
  if (!rows.length) return null;
  let a = rows.length - 1;
  while (a >= 0 && rows[a].role !== 'assistant') a -= 1;
  const answer = a >= 0 ? rows[a] : null;
  const after = rows.slice(a + 1);
  const failedAfter = after.some((row) => row.role === 'error' || row.role === 'provider_required');
  const unanswered = after.some((row) => row.role === 'user');

  const base = { resultKind: null, artifactTitle: '', excerpt: '', step: null };
  const runnable = (step) => (canRun ? step : null);

  const question = answer ? openQuestionOf(answer.steps) : null;
  if (question && !failedAfter && !unanswered) {
    return { ...base, state: CONTINUE_STATE.QUESTION, excerpt: question.data?.prompt || '', step: runnable(CONTINUE_STEP.ANSWER) };
  }
  if (!answer || failedAfter || unanswered || (answer.incompleteReason && answer.incompleteReason !== 'user_stopped')) {
    return { ...base, state: CONTINUE_STATE.FAILED, step: runnable(CONTINUE_STEP.RETRY) };
  }
  if (answer.incompleteReason === 'user_stopped') {
    return { ...base, state: CONTINUE_STATE.STOPPED, step: runnable(CONTINUE_STEP.RESUME) };
  }
  if (!messageText(answer.content).trim() && !turnHasArtifact(answer)) return null;

  let u = a - 1;
  while (u >= 0 && rows[u].role !== 'user') u -= 1;
  const userMessage = u >= 0 ? rows[u] : null;
  const firstUserIdx = rows.findIndex((row) => row.role === 'user');
  // The card offers the chat's first step. A schedule never comes first: it
  // only follows Turn it into a page (lib/nextSteps).
  const { resultKind, steps } = nextStepsFor({
    firstUserText: firstUserIdx >= 0 ? rows[firstUserIdx].content : '',
    userMessage,
    isFirstTurn: !task.hasMoreMessages && u >= 0 && u === firstUserIdx,
    answer,
  });

  const hasArtifact = turnHasArtifact(answer);
  const fallback = hasArtifact ? CONTINUE_STEP.SHARE : CONTINUE_STEP.KEEP_GOING;
  const step = runnable(steps[0] || fallback);
  return {
    ...base,
    state: hasArtifact ? CONTINUE_STATE.ARTIFACT : CONTINUE_STATE.ANSWER,
    resultKind,
    artifactTitle: hasArtifact ? artifactTitleOf(answer) : '',
    excerpt: hasArtifact ? '' : answerExcerpt(answer.content),
    step,
  };
}

/**
 * Whether the person can start a next step now, or null while the first
 * usage read hasn't answered. Only a free allowance known to be spent, with
 * no wallet that can pay instead, says no: a figure that can't be read
 * (self-hosted, a read that failed) never hides a step.
 */
export function canRunNextStep(usage) {
  if (usage === null || usage === undefined) return null;
  if (!usage.reachable) return true;
  // walletCanPay also reads auth's own yes, which a member gets when billing
  // details (the balance) are hidden from them.
  if (walletCanPay(usage)) return true;
  return freeAllowanceState(usage).status !== 'spent';
}

/** Whole days between the task's last activity and now, for analytics. */
export function ageInDays(task, now = Date.now()) {
  const at = timeOf(task);
  return at === null ? null : Math.max(0, Math.floor((now - at) / DAY_MS));
}

const DISMISSED_KEY = 'anton.home.continueDismissed';

/** The task the card was last dismissed for, on this device. */
export function readDismissedContinueId() {
  try {
    return window.localStorage.getItem(DISMISSED_KEY) || null;
  } catch {
    return null;
  }
}

/** Dismissing keeps one id: the card comes back once a newer task is last. */
export function writeDismissedContinueId(taskId) {
  try {
    window.localStorage.setItem(DISMISSED_KEY, String(taskId));
  } catch {
    // Storage blocked: the card stays hidden for this visit only.
  }
}
