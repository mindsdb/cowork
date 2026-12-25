/*
 * A hosted agent's unsent Chat text in this window. Desktop main keeps it
 * per session (src/main/factory/chat-drafts.ts), so it outlives a reload and
 * a quit and relaunch, and never in localStorage, where main's drops can't
 * reach it. The window reads a session's text once, and holds it here while
 * the composer types into it (the Composer's draftStore), writing it to main
 * CHAT_DRAFT_WRITE_DELAY_MS after the last change and at once as the page
 * hides.
 *
 * A read that fails leaves the session unread: the box works, but nothing
 * it holds goes to main, so the text main kept isn't written over. A text
 * main dropped stays dropped: a records delete this window sent that
 * committed empties the box and cancels the write on its way, and an agent
 * that ended for good keeps its box for this window only. A delete that was
 * refused or got no answer leaves the box, as main left its text.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { diagnostic } from '../../../../shared/diagnostics';
import type { ComposerDraftStore } from '../../components/Composer';
import { factoryChatDrafts } from '../../../platform/host';
import { deletesSession, onRecordsDelete } from '../records/recordsDeletes';

export const CHAT_DRAFT_WRITE_DELAY_MS = 400;

/* `loading` while the read runs; `kept` once it answered, so main keeps
   what the box holds; `unread` when it failed; `off` for an agent that ended
   for good, whose box main keeps nothing of. `generation` changes each time
   the box's text comes from here rather than from typing, so the composer
   mounts again with it. */
export interface ChatDraftState {
  readonly status: 'loading' | 'kept' | 'unread' | 'off';
  readonly generation: number;
}

const states = new Map<string, ChatDraftState>();
const texts = new Map<string, string>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();
let generations = 0;
let installed = false;

function notify(): void {
  for (const listener of [...listeners]) listener();
}

/* Sets the session's status, and its text unless `text` is null, which
   keeps the box as it is. */
function setState(sessionId: string, status: ChatDraftState['status'], text: string | null): void {
  if (text !== null) {
    generations += 1;
    texts.set(sessionId, text);
  }
  states.set(sessionId, { status, generation: text === null ? states.get(sessionId)?.generation ?? 0 : generations });
  notify();
}

function cancelWrite(sessionId: string): void {
  const timer = timers.get(sessionId);
  if (timer === undefined) return;
  clearTimeout(timer);
  timers.delete(sessionId);
}

/* Writes the box's text to desktop main, only while main keeps the
   session's text: never after a failed read, and never for an agent that
   ended for good. */
function writeNow(sessionId: string): void {
  cancelWrite(sessionId);
  if (states.get(sessionId)?.status !== 'kept') return;
  void factoryChatDrafts.write(sessionId, texts.get(sessionId) ?? '').then(kept => {
    if (!kept) diagnostic('renderer.factory.chat_drafts', 'WARNING', 'chat_draft_not_kept');
  }, error => diagnostic('renderer.factory.chat_drafts', 'WARNING', 'chat_draft_write_failed', error));
}

function flushAll(): void {
  for (const sessionId of [...timers.keys()]) writeNow(sessionId);
}

/* A records delete this window sent that committed empties each box it
   covers, as desktop main dropped their text. A box whose read failed stays
   unread. */
function dropDeleted(sessionId: string): void {
  cancelWrite(sessionId);
  const status = states.get(sessionId)?.status;
  setState(sessionId, status === 'unread' || status === 'off' ? status : 'kept', '');
}

function install(): void {
  if (installed) return;
  installed = true;
  window.addEventListener('pagehide', flushAll);
  onRecordsDelete(scope => {
    if (!scope.committed) return;
    for (const sessionId of [...states.keys()]) if (deletesSession(scope, sessionId)) dropDeleted(sessionId);
  });
}

async function read(sessionId: string): Promise<void> {
  const reading = { status: 'loading' as const, generation: generations };
  states.set(sessionId, reading);
  let answer: Awaited<ReturnType<typeof factoryChatDrafts.read>>;
  try {
    answer = await factoryChatDrafts.read(sessionId);
  } catch {
    answer = { kind: 'failed' };
  }
  /* A delete or an end while the read ran settled the box already. */
  if (states.get(sessionId) !== reading) return;
  if (answer.kind === 'read') setState(sessionId, 'kept', answer.text);
  else setState(sessionId, 'unread', '');
}

/* The Composer's draftStore for every hosted agent's Chat, keyed by session id. */
export const chatDraftStore: ComposerDraftStore = {
  get: sessionId => texts.get(sessionId) ?? '',
  set(sessionId, text) {
    texts.set(sessionId, text);
    cancelWrite(sessionId);
    timers.set(sessionId, setTimeout(() => { writeNow(sessionId); }, CHAT_DRAFT_WRITE_DELAY_MS));
  },
};

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/* The session's state, read from desktop main when this window holds none.
   `keep` false is an agent that ended for good: its box stays, for words
   the send queue returns, and main keeps nothing of it. */
export function useChatDraft(sessionId: string, keep: boolean): ChatDraftState {
  const state = useSyncExternalStore(subscribe, () => states.get(sessionId));
  useEffect(() => {
    install();
    const status = states.get(sessionId)?.status;
    if (!keep) {
      if (status !== 'off') setState(sessionId, 'off', null);
    } else if (status === undefined || status === 'off' || (status === 'unread' && !texts.get(sessionId))) {
      void read(sessionId);
      notify();
    }
  }, [sessionId, keep]);
  return state ?? { status: 'loading', generation: 0 };
}

/* Forgets every session, as a reload does, for tests. */
export function resetChatDraftsForTests(): void {
  for (const sessionId of [...timers.keys()]) cancelWrite(sessionId);
  states.clear();
  texts.clear();
  generations = 0;
}
