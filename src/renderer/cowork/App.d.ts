declare const CoworkRoot: () => JSX.Element;

export default CoworkRoot;

/** A step of a live stream as the chat mirror holds it; only what these helpers read is named. */
interface StreamStep {
  badge?: string;
  data?: { question_id?: string; answer?: unknown; allow_custom?: boolean; [key: string]: unknown } | null;
  [key: string]: unknown;
}

/** A file a queued message carries. */
interface QueuedAttachment {
  id?: string;
  [key: string]: unknown;
}

/** A message waiting in a task's queue. */
interface QueuedMessage {
  id?: string;
  text?: string;
  attachments?: Array<QueuedAttachment | null | undefined> | null;
  /** An add-on whose request is still out; it stays in the queue. */
  addonPending?: boolean;
  [key: string]: unknown;
}

export interface PendingQuestion {
  question_id: string;
  /** False only when the question takes no typed answer. */
  allow_custom: boolean;
}

/** The question a turn is currently blocked on, or null. */
export function pendingQuestionFor(steps: StreamStep[] | null | undefined): PendingQuestion | null;

/** The queued messages' text, joined by newlines, to put back in the composer. */
export function drainQueueToInput(queued: QueuedMessage[] | null | undefined): string;

/** The files those same queued messages were carrying, deduped by id. */
export function drainQueueAttachments(queued: QueuedMessage[] | null | undefined): QueuedAttachment[];

/** The live steps with one question removed; no `questionId` clears them all. */
export function retireQuestionFromSteps<T extends StreamStep>(
  steps: T[] | null | undefined,
  questionId?: string | null,
): T[];

export interface QueueDrainPlan {
  /** The id the task has now (`taskIds[0]`). */
  taskId: string;
  /** The id the queued messages are filed under. */
  queueTaskId: string;
  questionId: string;
  text: string;
  attachments: QueuedAttachment[];
  itemIds: Array<string | undefined>;
}

/**
 * Whether a freshly-appeared question should hand a task's queued messages
 * back to the composer. Null when nothing should happen.
 */
export function planQueueDrain(
  steps: StreamStep[] | null | undefined,
  taskIds: Array<string | null | undefined> | null | undefined,
  queues: Record<string, QueuedMessage[]> | null | undefined,
  drainedQuestionIds?: { has(id: string): boolean } | null,
): QueueDrainPlan | null;

/** What a composer send should do when a question may be pending. */
export type PendingAnswerResolution =
  | { action: 'send'; release?: true; questionId?: string }
  | { action: 'consumed' }
  | { action: 'fail' | 'blocked'; message: string };

export function resolvePendingAnswer(args: {
  steps: StreamStep[] | null | undefined;
  conversationId: string;
  text: string;
  /** `submitAnswer`: never throws, maps every failure onto a `status`. */
  submit: (conversationId: string, questionId: string, payload: { text: string }) => unknown;
}): Promise<PendingAnswerResolution>;

/**
 * The trailing questions the server refused with `turn_in_progress`, each
 * with the error row under it, or [] when the transcript does not end with one.
 */
export function unsavedRefusedQuestions<T>(messages: T[] | null | undefined): T[];

/** Monotonic token guarding project-detail resolution against stale responses. */
export function makeProjectDetailToken(): {
  begin: () => number;
  leave: () => void;
  isCurrent: (captured: number) => boolean;
};

/** The picks a send to `task` resets to the default: `model`, `reasoning_effort`. */
export function turnResetPicks(
  task: { model?: string | null; reasoningEffort?: string | null } | null | undefined,
  overrides?: { modelOverride?: unknown; effortOverride?: unknown },
): Array<'model' | 'reasoning_effort'>;

export interface SearchRecent {
  type: 'task' | 'project';
  id: string;
  title: string;
  /** A task's project label, when it has one. */
  subtitle?: string;
}

/** The five most recently updated tasks and the first three projects. */
export function searchRecents(
  tasks: ReadonlyArray<{ id?: string; title?: string; updatedAt?: string | number | null; [key: string]: unknown }>,
  projects: ReadonlyArray<{ id?: string; name?: string; [key: string]: unknown }>,
): SearchRecent[];
