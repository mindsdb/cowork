/*
 * The notes of a Proposed tray send whose writer, an ended Codex · MindsHub
 * or Anton agent, reopens from its Chat composer. Once the tray's Reopen
 * recorded the go, it binds the send to the agent's composer here, which
 * puts the notes in that composer's draft. The composer's Send of the bound
 * text goes to the reopen send route (FACTORY_TRAY_REOPEN_PATH) through
 * desktop main in place of a normal turn, with the notes the reader found
 * again at the Reopen, and the sidecar sends the send's own message.
 * Nothing sends before the user presses Send. An edit of the text unbinds
 * it, and the text stays as a normal draft. The bindings are kept together
 * in the window's draft store beside the text, so a reload reads every one
 * back, and a read of a page's sends releases each one whose send left
 * Proposed.
 */

import { useCallback, useSyncExternalStore } from 'react';
import type { TrayRetryNote, TraySendRow } from '../../../../shared/factory-contract';
import type { TrayReopenSendOutcome } from '../../../../shared/factory-tray';
import { getDraft, setDraft } from '../../lib/draftStore';
import { readComposerDraft, writeComposerDraft } from '../../code/composerDrafts';
import { factoryTray } from '../../../platform/host';
import { trayMarkdown } from './trayMarkdown';

export interface TrayReopenDraft {
  readonly sessionId: string;
  readonly sendId: string;
  readonly pageId: string;
  readonly noteCount: number;
  readonly harness: 'codex_engine' | 'anton';
  /* What the composer shows: the message the Send would deliver. */
  readonly text: string;
  /* The send's notes the reader found again on the version it showed at
     the Reopen, which the Send carries (TrayReopenRequest.notes). */
  readonly notes: readonly TrayRetryNote[];
  /* Counts the bindings, so a composer that is already open takes the
     text of a new one (Composer's `prefill.bump`). */
  readonly serial: number;
}

/* A binding as the window's draft store keeps it. */
type StoredTrayReopenDraft = Omit<TrayReopenDraft, 'serial'>;

/* The draft store's key for every binding, kept as one list. */
const STORE_KEY = 'trayReopenDrafts';

/* The bindings by writer, read back from the draft store at first use
   (bindings). */
let drafts: Map<string, TrayReopenDraft> | null = null;
/* The writers whose bound notes left their reopen while bound (release), so
   an ended Anton writer's composer that showed them goes. A new binding
   clears the mark. */
const released = new Set<string>();
const listeners = new Set<() => void>();
let serial = 0;

function changed(): void {
  for (const listener of listeners) listener();
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isRetryNote(value: unknown): value is TrayRetryNote {
  if (typeof value !== 'object' || value === null) return false;
  const note = value as Record<string, unknown>;
  return typeof note.note_id === 'string' && note.note_id !== '' && positiveInteger(note.resolved_version) && positiveInteger(note.line);
}

function isStoredTrayReopenDraft(value: unknown): value is StoredTrayReopenDraft {
  if (typeof value !== 'object' || value === null) return false;
  const stored = value as Record<string, unknown>;
  return typeof stored.sessionId === 'string' && stored.sessionId !== ''
    && typeof stored.sendId === 'string' && stored.sendId !== '' && typeof stored.pageId === 'string' && stored.pageId !== ''
    && positiveInteger(stored.noteCount) && (stored.harness === 'codex_engine' || stored.harness === 'anton')
    && typeof stored.text === 'string' && Array.isArray(stored.notes) && stored.notes.every(isRetryNote);
}

function storedOf(draft: StoredTrayReopenDraft): StoredTrayReopenDraft {
  const { sessionId, sendId, pageId, noteCount, harness, text, notes } = draft;
  return { sessionId, sendId, pageId, noteCount, harness, text, notes };
}

/* The bindings this window holds. The first use reads back the ones the
   draft store kept, as after a reload, and skips any it can't read. */
function bindings(): Map<string, TrayReopenDraft> {
  if (drafts) return drafts;
  const held = new Map<string, TrayReopenDraft>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(getDraft(STORE_KEY) || 'null');
  } catch {
    parsed = null;
  }
  if (Array.isArray(parsed)) {
    for (const stored of parsed) {
      if (isStoredTrayReopenDraft(stored)) held.set(stored.sessionId, { ...storedOf(stored), serial: ++serial });
    }
  }
  drafts = held;
  return held;
}

/* Keeps the bindings in the draft store, and clears its key once none is left. */
function store(held: Map<string, TrayReopenDraft>): void {
  setDraft(STORE_KEY, held.size > 0 ? JSON.stringify([...held.values()].map(storedOf)) : '');
}

function forget(sessionId: string): void {
  const held = bindings();
  held.delete(sessionId);
  store(held);
}

/* What the composer shows for a Proposed send: the message the sidecar
   says the Send would deliver now, or else its notes as Copy as Markdown
   writes them, each line link named by `lineLabel`. */
export function reopenDraftText(send: TraySendRow, lineLabel: (line: number) => string): string {
  return send.reopen_message ?? trayMarkdown(send.page_id, send.sent_notes, lineLabel);
}

/* Whether the writer's composer holds a draft of the user's own that the
   notes would replace: other text, or a Codex · MindsHub draft's files. */
export function draftToReplace(sessionId: string, harness: TrayReopenDraft['harness'], text: string): 'message' | 'files' | null {
  const differs = (held: string) => held.trim() !== '' && held.trim() !== text.trim();
  if (harness === 'anton') return differs(getDraft(sessionId)) ? 'message' : null;
  const draft = readComposerDraft(sessionId);
  if (draft?.attachments.length) return 'files';
  return draft && differs(draft.prompt) ? 'message' : null;
}

/* Binds the send to its writer's composer, in place of any earlier bound
   send of that writer, and puts the notes in the composer's draft first, so
   a composer never reads the binding beside its older text. The notes
   replace that text: a Codex · MindsHub draft's attachments too, which the
   reopen can't carry. */
export function bindTrayReopenDraft(draft: Omit<TrayReopenDraft, 'serial'>): void {
  if (draft.harness === 'codex_engine') {
    writeComposerDraft(draft.sessionId, { ...readComposerDraft(draft.sessionId), prompt: draft.text, attachments: [] });
  } else {
    setDraft(draft.sessionId, draft.text);
  }
  const held = bindings();
  held.set(draft.sessionId, { ...storedOf(draft), serial: ++serial });
  store(held);
  released.delete(draft.sessionId);
  changed();
}

/* Unbinds the writer's composer from the send, if it is still bound to it. */
export function unbindTrayReopenDraft(sessionId: string, sendId: string): void {
  if (trayReopenDraft(sessionId)?.sendId !== sendId) return;
  forget(sessionId);
  changed();
}

/* The send left its writer's reopen while bound: a Resolve, a Back to tray
   or a Send to the coordinator moved it, a sends read shows it no longer
   Proposed (releaseTrayReopenDraftsOfPage), or the composer's Send came
   back `returned`. The notes are back in the tray or gone, so the
   composer's draft drops them while it still holds them as placed, the
   binding goes, and the writer is marked released. Nothing changes unless
   the writer is bound to the send. */
export function releaseTrayReopenDraft(sessionId: string, sendId: string): void {
  const draft = trayReopenDraft(sessionId);
  if (draft?.sendId !== sendId) return;
  if (draft.harness === 'codex_engine') {
    const held = readComposerDraft(sessionId);
    if (held && holdsReopenDraft(draft, held.prompt)) writeComposerDraft(sessionId, { ...held, prompt: '' });
  } else if (holdsReopenDraft(draft, getDraft(sessionId))) {
    setDraft(sessionId, '');
  }
  forget(sessionId);
  released.add(sessionId);
  changed();
}

/* A read of the page's sends. Each binding of a send on the page that the
   read doesn't list as Proposed is released (releaseTrayReopenDraft). It
   goes by the send, not by the session a row names: a send that moved to
   the coordinator lists under the coordinator's session, and a return the
   Sent tab doesn't show, as a coordinator's `queue_full` after the move,
   isn't listed at all. */
export function releaseTrayReopenDraftsOfPage(pageId: string, sends: readonly TraySendRow[]): void {
  const proposed = new Set(sends.filter(send => send.state === 'proposed').map(send => send.send_id));
  for (const draft of [...bindings().values()]) {
    if (draft.pageId === pageId && !proposed.has(draft.sendId)) releaseTrayReopenDraft(draft.sessionId, draft.sendId);
  }
}

export function trayReopenDraft(sessionId: string): TrayReopenDraft | null {
  return bindings().get(sessionId) ?? null;
}

function useTrayReopenStore<T>(read: () => T): T {
  const subscribe = useCallback((notify: () => void) => {
    listeners.add(notify);
    return () => { listeners.delete(notify); };
  }, []);
  return useSyncExternalStore(subscribe, read);
}

/* The send bound to the writer's composer, or null. */
export function useTrayReopenDraft(sessionId: string): TrayReopenDraft | null {
  return useTrayReopenStore(() => trayReopenDraft(sessionId));
}

/* Whether the writer's bound notes left its reopen since its last binding
   (releaseTrayReopenDraft). */
export function useTrayReopenReleased(sessionId: string): boolean {
  return useTrayReopenStore(() => released.has(sessionId));
}

/* Whether the composer's text is the bound notes as placed, which only
   the space around them may change. */
export function holdsReopenDraft(draft: TrayReopenDraft, text: string): boolean {
  return draft.text.trim() === text.trim();
}

/* The composer's text changed: text that is no longer the bound notes
   unbinds them, since the user edited them into a normal draft. An empty
   composer keeps the binding, as while a Send clears it. */
export function composerTextChanged(sessionId: string, text: string): void {
  const draft = trayReopenDraft(sessionId);
  if (draft && text.trim() !== '' && !holdsReopenDraft(draft, text)) unbindTrayReopenDraft(sessionId, draft.sendId);
}

/* The composer's Send of the bound notes. A send that went, or that the
   sidecar refused for good, unbinds the composer, and one the sidecar
   returned to the tray releases it, since its notes are back there. One
   that didn't go keeps it bound for the next Send, and so does a skill
   refusal, which leaves the go unused until the user fixes the skill. */
export async function sendTrayReopenDraft(draft: TrayReopenDraft): Promise<TrayReopenSendOutcome> {
  let outcome: TrayReopenSendOutcome;
  try {
    outcome = await factoryTray.reopenSend({
      harness: draft.harness, sendId: draft.sendId, sessionId: draft.sessionId, pageId: draft.pageId, noteCount: draft.noteCount,
      notes: draft.notes,
    });
  } catch {
    outcome = { kind: 'failed', failure: 'unavailable' };
  }
  const skillRefused = outcome.kind === 'reopen_refused'
    && (outcome.reason === 'skill_unavailable' || outcome.reason === 'team_sources_unreadable');
  if (outcome.kind === 'returned' || (outcome.kind === 'reopen_refused' && outcome.reason === 'checkout_unavailable')) {
    releaseTrayReopenDraft(draft.sessionId, draft.sendId);
  } else if (outcome.kind !== 'failed' && !skillRefused) unbindTrayReopenDraft(draft.sessionId, draft.sendId);
  return outcome;
}

/* The words a composer shows for a Send of the bound notes that didn't
   reach the writer, or null for one that went. A skill refusal names what
   to fix before the next Send. */
export function reopenSendFailure(
  outcome: TrayReopenSendOutcome,
): 'reopenFailed' | 'reopenRefused' | 'reopenReturned' | 'reopenSkillUnavailable' | 'reopenTeamSourcesUnreadable' | 'reopenOffAlone.checkout_unavailable' | null {
  switch (outcome.kind) {
    case 'typed': case 'queued': case 'attention': case 'already_retried': case 'already_transferred': return null;
    case 'returned': return 'reopenReturned';
    case 'reopen_refused':
      if (outcome.reason === 'checkout_unavailable') return 'reopenOffAlone.checkout_unavailable';
      if (outcome.reason === 'skill_unavailable') return 'reopenSkillUnavailable';
      if (outcome.reason === 'team_sources_unreadable') return 'reopenTeamSourcesUnreadable';
      return 'reopenRefused';
    case 'not_retryable': return 'reopenRefused';
    default: return 'reopenFailed';
  }
}

// Test-only: the store is module-level state, kept in the draft store too.
export function resetTrayReopenDrafts(): void {
  setDraft(STORE_KEY, '');
  drafts = null;
  released.clear();
  changed();
}

// Test-only: drops what this window holds in memory and keeps the draft
// store, as a reload does.
export function forgetTrayReopenDraftsInMemory(): void {
  drafts = null;
  released.clear();
}
