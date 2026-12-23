/*
 * Answers a schedule was saved from this app run, by answer key, so their
 * "Run this on a schedule" step shows as done instead of offering a second,
 * duplicate schedule. Held in memory only: a reload offers the step again.
 */

// Answer key -> the id of the schedule saved from it.
type AnswerKey = string | null | undefined;
const scheduled = new Map<string, string | null>();
const listeners = new Set<() => void>();

export function markAnswerScheduled(answerKey: AnswerKey, scheduleId: string | null = null) {
  if (!answerKey || scheduled.has(answerKey)) return;
  scheduled.set(answerKey, scheduleId);
  listeners.forEach((listener) => listener());
}

/** Offers the step again once the schedule saved from it is deleted. */
export function forgetSchedule(scheduleId: string | null | undefined) {
  if (!scheduleId) return;
  for (const [answerKey, id] of scheduled) if (id === scheduleId) scheduled.delete(answerKey);
  listeners.forEach((listener) => listener());
}

export function isAnswerScheduled(answerKey: AnswerKey) {
  return !!answerKey && scheduled.has(answerKey);
}

export function subscribeScheduledAnswers(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Saves a schedule made from an answer's next step and, once the save
 * succeeded, marks that answer scheduled. A failed save leaves the step
 * offered, so the person can try again.
 */
export async function createScheduleForAnswer<P, S extends { id?: string } | null | undefined>(
  create: (payload: P) => Promise<S>,
  payload: P,
  answerKey: AnswerKey,
) {
  const created = await create(payload);
  markAnswerScheduled(answerKey, created?.id);
  return created;
}

/** Tests only: forget every answer marked so far. */
export function resetScheduledAnswersForTests() {
  scheduled.clear();
  listeners.forEach((listener) => listener());
}
