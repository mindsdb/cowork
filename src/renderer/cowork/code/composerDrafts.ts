import { useCallback, useSyncExternalStore } from 'react';
import { __resetDraftsForTests, getDraft, setDraft } from '../lib/draftStore';
import { getDraftAttachments, setDraftAttachments } from '../lib/draftAttachments';
import type { InputReference, TaskMode } from './api';


export interface ComposerDraft {
  prompt: string;
  attachments: InputReference[];
  taskMode?: TaskMode;
}

// Selecting another task remounts the composer (it is keyed by task id), so
// an unsent instruction would otherwise vanish while the user compares tasks.
// The full draft lives here for the life of the renderer; the text and
// attachments also go to chat's draft stores so they survive a reload. The mode
// pick doesn't: a stale mode could send a turn the reader didn't mean.
const drafts = new Map<string, ComposerDraft>();
const listeners = new Map<string, Set<() => void>>();
const empty: ComposerDraft = { prompt: '', attachments: [] };
type DraftChange = Partial<ComposerDraft> | ((draft: ComposerDraft) => Partial<ComposerDraft>);

const storeKey = (sessionId: string) => `code:${sessionId}`;


export function readComposerDraft(sessionId: string): ComposerDraft | undefined {
  const draft = drafts.get(sessionId);
  if (draft) return draft;
  const prompt = getDraft(storeKey(sessionId));
  const attachments = getDraftAttachments(storeKey(sessionId)) as InputReference[];
  if (!prompt && !attachments.length) return undefined;
  const restored = { prompt, attachments: [...attachments] };
  drafts.set(sessionId, restored);
  return restored;
}


export function writeComposerDraft(sessionId: string, draft: ComposerDraft): void {
  setDraft(storeKey(sessionId), draft.prompt);
  setDraftAttachments(storeKey(sessionId), draft.attachments);
  if (!draft.prompt && !draft.attachments.length && !draft.taskMode) {
    drafts.delete(sessionId);
  } else {
    drafts.set(sessionId, draft);
  }
  listeners.get(sessionId)?.forEach(notify => notify());
}

export function useComposerDraft(sessionId: string) {
  const subscribe = useCallback((notify: () => void) => {
    const sessionListeners = listeners.get(sessionId) ?? new Set<() => void>();
    listeners.set(sessionId, sessionListeners);
    sessionListeners.add(notify);
    return () => {
      sessionListeners.delete(notify);
      if (!sessionListeners.size) listeners.delete(sessionId);
    };
  }, [sessionId]);
  const getSnapshot = useCallback(() => readComposerDraft(sessionId) ?? empty, [sessionId]);
  const draft = useSyncExternalStore(subscribe, getSnapshot);
  const updateDraft = useCallback((change: DraftChange) => {
    const current = getSnapshot();
    const patch = typeof change === 'function' ? change(current) : change;
    writeComposerDraft(sessionId, { ...current, ...patch });
  }, [sessionId, getSnapshot]);
  return [draft, updateDraft] as const;
}


// Test-only: both halves are module-level state.
export function resetComposerDrafts(): void {
  drafts.clear();
  __resetDraftsForTests();
}
