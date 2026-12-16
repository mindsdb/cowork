/*
 * The notes of a Proposed tray send whose writer, an ended Codex · MindsHub
 * or Anton agent, reopens from its Chat composer. Once the tray's Reopen
 * recorded the go, it binds the send to the agent's composer here, which
 * puts the notes in that composer's draft. The composer's Send of the bound
 * text goes to the reopen send route (FACTORY_TRAY_REOPEN_PATH) through
 * desktop main in place of a normal turn, and the sidecar sends the send's
 * own message. Nothing sends before the user presses Send. An edit of the
 * text unbinds it, and the text stays as a normal draft.
 */

import { useCallback, useSyncExternalStore } from 'react';
import type { TraySendRow } from '../../../../shared/factory-contract';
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
  /* What the composer shows: the notes as the Sent row holds them. */
  readonly text: string;
  /* Counts the bindings, so a composer that is already open takes the
     text of a new one (Composer's `prefill.bump`). */
  readonly serial: number;
}

const drafts = new Map<string, TrayReopenDraft>();
const listeners = new Set<() => void>();
let serial = 0;

function changed(): void {
  for (const listener of listeners) listener();
}

/* What the composer shows for a Proposed send: the message it typed, when
   the row keeps it because some of its notes came back to the tray, or else
   its notes as Copy as Markdown writes them, each line link named by
   `lineLabel`. */
export function reopenDraftText(send: TraySendRow, lineLabel: (line: number) => string): string {
  return send.sent_message ?? trayMarkdown(send.page_id, send.sent_notes, lineLabel);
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
  drafts.set(draft.sessionId, { ...draft, serial: ++serial });
  changed();
}

/* Unbinds the writer's composer from the send, if it is still bound to it. */
export function unbindTrayReopenDraft(sessionId: string, sendId: string): void {
  if (drafts.get(sessionId)?.sendId !== sendId) return;
  drafts.delete(sessionId);
  changed();
}

export function trayReopenDraft(sessionId: string): TrayReopenDraft | null {
  return drafts.get(sessionId) ?? null;
}

/* The send bound to the writer's composer, or null. */
export function useTrayReopenDraft(sessionId: string): TrayReopenDraft | null {
  const subscribe = useCallback((notify: () => void) => {
    listeners.add(notify);
    return () => { listeners.delete(notify); };
  }, []);
  return useSyncExternalStore(subscribe, () => trayReopenDraft(sessionId));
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
  const draft = drafts.get(sessionId);
  if (draft && text.trim() !== '' && !holdsReopenDraft(draft, text)) unbindTrayReopenDraft(sessionId, draft.sendId);
}

/* The composer's Send of the bound notes. A send that went, or that the
   sidecar refused for good, unbinds the composer; one that didn't go keeps
   it bound for the next Send. */
export async function sendTrayReopenDraft(draft: TrayReopenDraft): Promise<TrayReopenSendOutcome> {
  let outcome: TrayReopenSendOutcome;
  try {
    outcome = await factoryTray.reopenSend({
      harness: draft.harness, sendId: draft.sendId, sessionId: draft.sessionId, pageId: draft.pageId, noteCount: draft.noteCount,
    });
  } catch {
    outcome = { kind: 'failed', failure: 'unavailable' };
  }
  if (outcome.kind !== 'failed') unbindTrayReopenDraft(draft.sessionId, draft.sendId);
  return outcome;
}

/* The words a composer shows for a Send of the bound notes that didn't
   reach the writer, or null for one that went. */
export function reopenSendFailure(outcome: TrayReopenSendOutcome): 'reopenFailed' | 'reopenRefused' | 'reopenReturned' | null {
  switch (outcome.kind) {
    case 'typed': case 'queued': case 'attention': case 'already_retried': case 'already_transferred': return null;
    case 'returned': return 'reopenReturned';
    case 'reopen_refused': case 'not_retryable': return 'reopenRefused';
    default: return 'reopenFailed';
  }
}

// Test-only: the store is module-level state.
export function resetTrayReopenDrafts(): void {
  drafts.clear();
  changed();
}
