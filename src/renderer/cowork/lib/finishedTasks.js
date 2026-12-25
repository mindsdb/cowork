/*
 * Finished tasks on Home (ENG-5106): tasks that finished since the person
 * last had them open, listed with the running ones and in the same rows, and
 * gone once the person has seen them.
 *
 * Which tasks are read from the task list the app already holds and the seen
 * marks this device keeps (hooks/useSeenMarks); what each row says comes from the
 * transcript the app already warms, never from the agent's own words.
 */

import { madeArtifactOf } from './nextSteps';
import { openQuestionOf } from './turnSegments';
import { shownStopReason } from './stopReasons';

/** Where Home keeps when the person last had each task open. */
export const FINISHED_SEEN_KEY = 'cowork:home-task-seen:v1';
/** A task last touched longer ago than this is not listed. */
export const FINISHED_MAX_AGE_DAYS = 14;
/** At most this many finished tasks are listed, newest first. */
export const FINISHED_MAX = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

export const FINISHED_STATE = Object.freeze({
  ARTIFACT: 'artifact',
  ANSWER: 'answer',
  QUESTION: 'question',
  STOPPED: 'stopped',
  FAILED: 'failed',
});

function timeOf(task) {
  const t = Date.parse(task?.updatedAt || '');
  return Number.isFinite(t) ? t : null;
}

/**
 * `task` with its last change moved to the end of its turn. Sending already
 * stamps the task, and it is marked seen up to then, so without this a turn
 * that ends after the person leaves reads as seen. Always later than the
 * previous stamp, which may carry a server clock ahead of this device's.
 */
export function touchedAtTurnEnd(task, now = Date.now()) {
  const at = Math.max(now, (timeOf(task) ?? 0) + 1);
  return { ...task, updatedAt: new Date(at).toISOString() };
}

/**
 * The finished tasks to list, newest first: tasks the person started
 * (scheduled runs and Code tasks don't count) that aren't running, were
 * touched in the last `maxAgeDays` (FINISHED_MAX_AGE_DAYS by default), and
 * changed since the person last had them open (`isUnseen`). The sidebar
 * passes Infinity so its unread marks do not expire with Home's rows.
 */
export function pickFinishedTasks(tasks, { now = Date.now(), inFlight = null, isUnseen = () => true, max = FINISHED_MAX, maxAgeDays = FINISHED_MAX_AGE_DAYS } = {}) {
  const picked = [];
  for (const task of tasks || []) {
    if (!task?.id || task.scheduledId || task.harness === 'claude-code') continue;
    if (task.status === 'active' || inFlight?.has?.(task.id)) continue;
    const at = timeOf(task);
    if (at === null || now - at > maxAgeDays * DAY_MS) continue;
    if (!isUnseen(task)) continue;
    picked.push({ task, at });
  }
  return picked.sort((a, b) => b.at - a.at).slice(0, max).map(({ task }) => task);
}

function messageText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('');
  return '';
}

/** The start of an answer as one plain line: Markdown marks, links, code
 *  fences and table rows dropped, whitespace folded. A table read as a line
 *  runs its cells together, so the excerpt is the prose around it. */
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

/**
 * How a finished task ended, for its row, or null while its transcript
 * hasn't loaded (the row then shows the task's own subtitle).
 *
 * @returns {null | { state: string, artifactTitle: string, excerpt: string }}
 */
export function finishedSummary(task) {
  if (!task || task.messagesStatus !== 'loaded') return null;
  const rows = (task.messages || []).filter((m) => m && m.role !== '_streaming');
  if (!rows.length) return null;
  let a = rows.length - 1;
  while (a >= 0 && rows[a].role !== 'assistant') a -= 1;
  const answer = a >= 0 ? rows[a] : null;
  const after = rows.slice(a + 1);
  const failedAfter = after.some((row) => row.role === 'error' || row.role === 'provider_required');
  const unanswered = after.some((row) => row.role === 'user');
  const base = { artifactTitle: '', excerpt: '' };

  const question = answer ? openQuestionOf(answer.steps) : null;
  if (question && !failedAfter && !unanswered) {
    return { ...base, state: FINISHED_STATE.QUESTION, excerpt: question.data?.prompt || '' };
  }
  // A stop reason that stays internal reads as a finished answer here too, but
  // only when there is an answer to show: a hand-back can end with no text.
  // So can a turn that registered a file and never made it.
  const stop = shownStopReason(answer?.incompleteReason);
  const made = madeArtifactOf(answer);
  const registeredFile = !!answer?.artifact || !!answer?.steps?.some((s) => s?.badge === 'Artifact');
  const nothingToShow = !stop && !made && (!!answer?.incompleteReason || registeredFile)
    && !messageText(answer?.content).trim();
  if (!answer || failedAfter || unanswered || nothingToShow || (stop && stop !== 'user_stopped')) {
    return { ...base, state: FINISHED_STATE.FAILED };
  }
  if (stop === 'user_stopped') return { ...base, state: FINISHED_STATE.STOPPED };
  if (made) return { ...base, state: FINISHED_STATE.ARTIFACT, artifactTitle: made.title };
  return { ...base, state: FINISHED_STATE.ANSWER, excerpt: answerExcerpt(answer.content) };
}

/**
 * The sidebar's mark for each unseen finished task: 'failed' when its
 * transcript shows the turn failed, otherwise 'finished'. A turn the person
 * stopped gets no mark, since stopping it was their own doing. A transcript
 * not loaded yet gets a neutral 'unseen' mark, since its outcome is unknown.
 */
export function sidebarFinishedMarks(unseenTasks) {
  const marks = new Map();
  for (const task of unseenTasks || []) {
    const state = finishedSummary(task)?.state;
    if (state === FINISHED_STATE.STOPPED) continue;
    if (!state) {
      marks.set(task.id, 'unseen');
      continue;
    }
    marks.set(task.id, state === FINISHED_STATE.FAILED ? 'failed' : 'finished');
  }
  return marks;
}

/* The Continue card this list replaced kept the task it was dismissed for
   under this key; nothing reads it now. */
const RETIRED_DISMISSED_KEY = 'anton.home.continueDismissed';

/** Drops what the Continue card left in storage. Safe to call on every start. */
export function forgetContinueCard() {
  try {
    window.localStorage.removeItem(RETIRED_DISMISSED_KEY);
  } catch {
    // Storage blocked: nothing was written there either.
  }
}

/** Whole days between the task's last activity and now, for analytics. */
export function ageInDays(task, now = Date.now()) {
  const at = timeOf(task);
  return at === null ? null : Math.max(0, Math.floor((now - at) / DAY_MS));
}

/** What a finished task's sidebar hint says (with `t` from the shell
 * namespace): what it made, the start of its answer, or how it ended. Null
 * until its transcript has loaded and the ending is known. */
export function finishedLine(t, summary) {
  if (!summary) return null;
  switch (summary.state) {
    case FINISHED_STATE.ARTIFACT:
      return summary.artifactTitle ? t('home.finished.made', { title: summary.artifactTitle }) : t('home.finished.done');
    case FINISHED_STATE.ANSWER: return summary.excerpt || t('home.finished.done');
    case FINISHED_STATE.QUESTION: return t('home.finished.waiting');
    case FINISHED_STATE.STOPPED: return t('home.finished.stopped');
    default: return t('home.finished.failed');
  }
}
