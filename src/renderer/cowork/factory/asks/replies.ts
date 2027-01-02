/*
 * The replies the user types on a work item's page to agents that wait for
 * one (ReplyRow), for the whole window: the text in each agent's box, whether
 * it is on its way, and what its last send came to. Window-wide, so leaving
 * the page loses neither the text nor a send's outcome. An account switch
 * reloads the window, which empties the store.
 *
 * Once a reply goes, the store holds which question it answered, and
 * withoutSentReplies takes that question out of every snapshot the lists
 * read, so the row, the stage and the group clear at the click rather than
 * at the sidecar's next snapshot.
 */
import { useSyncExternalStore } from 'react';
import type { InboxSnapshot, ReplyWait } from '../inbox/inboxModel';
import type { SendFootLine } from '../queue/queueModel';

/** Why a reply didn't go. `went_on`: the agent no longer waited on the
 * question the box stood under. `send`: desktop main refused or failed the
 * send, in the Chat's words. `turn`: the turn of an agent with no terminal
 * didn't start, with the error's own words. */
export type ReplyFailure =
  | { readonly kind: 'went_on' }
  | { readonly kind: 'send'; readonly line: Extract<SendFootLine, { kind: 'refused' | 'failed' }> }
  | { readonly kind: 'turn'; readonly message: string };

/** A delivery's outcome: a failure, or gone, with the queue's item when
 * desktop main holds the text for later. */
export type ReplyOutcome = { readonly failure: ReplyFailure } | { readonly failure: null; readonly queuedId: string | null };

export interface ReplyDraft {
  /* The question the box stood under as the user last typed or sent. */
  readonly wait: ReplyWait;
  readonly text: string;
  readonly sending: boolean;
  readonly failure: ReplyFailure | null;
}

export interface Replies {
  /* Each agent's unsent text, by its session. */
  readonly drafts: ReadonlyMap<string, ReplyDraft>;
  /* The question each agent's last reply answered, by its session. */
  readonly sent: ReadonlyMap<string, ReplyWait>;
  /* The queue's item of each agent's last reply, where desktop main held it. */
  readonly queued: ReadonlyMap<string, string>;
}

/* How long a sent reply keeps its question out of the lists. The sidecar
   drops the question once it reads the agent's new turn or the text on its
   way, so one it still sends after this got no answer, as when the text
   came back, and it shows again. */
export const SENT_REPLY_HOLDS_MS = 30_000;

const NONE: Replies = { drafts: new Map(), sent: new Map(), queued: new Map() };
let replies: Replies = NONE;
const listeners = new Set<() => void>();

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

function update(next: Partial<Replies>): void {
  replies = { ...replies, ...next };
  listeners.forEach(notify => notify());
}

function withEntry<T>(map: ReadonlyMap<string, T>, key: string, value: T | undefined): ReadonlyMap<string, T> {
  const next = new Map(map);
  if (value === undefined) next.delete(key);
  else next.set(key, value);
  return next;
}

/** Whether both are one question: the same turn's, or for a turn the sidecar
 * can't number, the one that began to wait at the same time. */
export function sameReplyWait(a: ReplyWait, b: ReplyWait): boolean {
  return a.turn_index === b.turn_index && (a.turn_index !== null || a.since === b.since);
}

/** Keeps the box's text for the agent, or drops its draft once it is empty. */
export function writeReply(sessionId: string, wait: ReplyWait, text: string): void {
  if (replies.drafts.get(sessionId)?.sending) return;
  update({ drafts: withEntry(replies.drafts, sessionId, text ? { wait, text, sending: false, failure: null } : undefined) });
}

/** Drops the agent's unsent text. */
export function dropReply(sessionId: string): void {
  update({ drafts: withEntry(replies.drafts, sessionId, undefined) });
}

/** Sends `text` as the reply to `wait` with `deliver`, while `latest`, the
 * newest snapshot's question of that agent, is still that one. Otherwise the
 * text stays, now under the newer question where the agent asks one, so a
 * second Send is the user's answer to that. One reply of an agent goes at a
 * time. The text stays in the box until it went. */
export async function sendReply(sessionId: string, { wait, text, latest, deliver }: {
  wait: ReplyWait; text: string; latest: ReplyWait | undefined; deliver: () => Promise<ReplyOutcome>;
}): Promise<void> {
  if (!text.trim() || replies.drafts.get(sessionId)?.sending) return;
  const keep = (draft: Pick<ReplyDraft, 'sending' | 'failure'> & { wait?: ReplyWait }) =>
    update({ drafts: withEntry(replies.drafts, sessionId, { wait, text, ...draft }) });
  if (!latest || !sameReplyWait(latest, wait)) {
    keep({ wait: latest ?? wait, sending: false, failure: { kind: 'went_on' } });
    return;
  }
  keep({ sending: true, failure: null });
  const outcome = await deliver();
  if (outcome.failure) {
    keep({ sending: false, failure: outcome.failure });
    return;
  }
  update({
    drafts: withEntry(replies.drafts, sessionId, undefined), sent: withEntry(replies.sent, sessionId, wait),
    queued: withEntry(replies.queued, sessionId, outcome.queuedId ?? undefined),
  });
  setTimeout(() => {
    if (replies.sent.get(sessionId) === wait) update({ sent: withEntry(replies.sent, sessionId, undefined) });
  }, SENT_REPLY_HOLDS_MS);
}

/** Every agent's reply, as each view reads them. */
export function useReplies(): Replies {
  return useSyncExternalStore(subscribe, () => replies);
}

/** The snapshot without the questions this window's replies answered. */
export function withoutSentReplies(snapshot: InboxSnapshot, sent: Replies['sent']): InboxSnapshot {
  if (!sent.size) return snapshot;
  return { ...snapshot, sessions: snapshot.sessions.map(agent => {
    const answered = sent.get(agent.session_id);
    return answered && agent.reply_wait && sameReplyWait(agent.reply_wait, answered) ? { ...agent, reply_wait: undefined } : agent;
  }) };
}

/** Forgets every reply, so each test starts with none. */
export function forgetReplies(): void {
  replies = NONE;
}
