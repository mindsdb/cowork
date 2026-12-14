/*
 * A hosted agent's unsent Chat text, which desktop main keeps per session
 * (src/main/factory/chat-drafts.ts), so it outlives a window reload and a
 * quit and relaunch. The window reads and writes it only through the
 * preload's `factoryChatDrafts` member.
 */

import { SEND_RECORD_TEXT_MAX_CHARS } from './factory-contract';

/* The most text kept for one session, in code points: four times what one
   send carries, so a long paste being trimmed to size is kept whole. */
export const CHAT_DRAFT_MAX_CHARS = 4 * SEND_RECORD_TEXT_MAX_CHARS;

/* What a read answered. `failed` means desktop main couldn't read the text,
   or the caller isn't the main window's top frame on a document of the
   current store, and the window must not write over what main holds. */
export type ChatDraftRead =
  | { readonly kind: 'read'; readonly text: string }
  | { readonly kind: 'failed' };

/* The preload's `factoryChatDrafts` member. */
export interface FactoryChatDraftsBridge {
  read(sessionId: string): Promise<ChatDraftRead>;
  /* Keeps `text` as the session's unsent text; an empty text drops it.
     Answers whether desktop main kept it. */
  write(sessionId: string, text: string): Promise<boolean>;
}
