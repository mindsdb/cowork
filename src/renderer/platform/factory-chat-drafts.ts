import type { FactoryChatDraftsBridge } from '../../shared/factory-chat-drafts';

/* What a shell without the store answers: an older shell an OTA renderer
   runs on, the web build, and tests. Nothing reads, so nothing is written
   over, and the Chat's composer keeps its text for this window only. */
const NO_FACTORY_CHAT_DRAFTS: FactoryChatDraftsBridge = {
  read: async () => ({ kind: 'failed' }),
  write: async () => false,
};

/* The unsent Chat text as host.ts exposes it, from the preload's
   `factoryChatDrafts` member when this shell has one. */
export function factoryChatDraftsHost(bridge: FactoryChatDraftsBridge | undefined): FactoryChatDraftsBridge {
  return bridge && typeof bridge.read === 'function' && typeof bridge.write === 'function' ? bridge : NO_FACTORY_CHAT_DRAFTS;
}
