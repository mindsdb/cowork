import type { ClaudeHookSeen } from './cowork-hook';

/*
 * The listeners for each hook the warm relay (hook-relay.ts) sees, beside the
 * input counter, which server-process.ts hands each hook itself. The
 * launcher listens for the restore watch's prompt hooks (restore-watch.ts).
 * A listener only observes, so its error reaches neither the relay nor the
 * other listeners.
 */

export type ClaudeHookListener = (sessionId: string, hook: ClaudeHookSeen) => void;

const listeners = new Set<ClaudeHookListener>();

/* Adds a listener, and answers its removal. */
export function listenToClaudeHooks(listener: ClaudeHookListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/* Hands a hook the relay saw to every listener. */
export function claudeHookSeen(sessionId: string, hook: ClaudeHookSeen): void {
  for (const listener of listeners) {
    try {
      listener(sessionId, hook);
    } catch {
      // A listener's failure leaves the hook and the other listeners as they are.
    }
  }
}
