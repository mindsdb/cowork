// The doc preview's "Ask for a change" bar: the artifact viewer's quick edit
// bar (QuickEditBar), with every message going to the doc's chat. A doc is
// changed by the agent's doc tools, not by the quick edit route, so the bar
// sends the message the way "Edit with agent" does (`onAskAgent`), with the
// tab on screen as its context.
//
// A host that keeps the preview open while the turn runs (the library) names
// the chat it sent to and the text it sent (`onChat`); the bar then follows
// that chat and shows the agent's reply above the input, as the artifact
// viewer does outside a chat. "Edit with agent" on the page and a comment's
// "Address with agent" go through the bar too (`ask`), so their replies show
// there as well.
import { useCallback, useState } from 'react';
import { useQuickEdit } from '../artifact/quickEdit/useQuickEdit';
import { countUserPrompts } from '../../lib/quickEditPrompt';
import { useConversationTranscript } from '../../lib/chatTranscriptContext';

/**
 * @param {{
 *   artifact: object,
 *   enabled: boolean,
 *   tabId?: string | null,
 *   onAskAgent?: (ask: object) => unknown,
 * }} params `onAskAgent` is required while `enabled`.
 * @returns {{
 *   controller: object,
 *   chatMessages: object[] | null,
 *   chatId: string | null,
 *   ask: (ask: object) => Promise<boolean>,
 * }} `controller` and `chatMessages` are QuickEditBar's. `ask` sends an
 *   "Edit with agent" ask (`{ request, blockIds, quote, tabId, mode,
 *   attachments }`) as a bar message.
 */
export function useDocAsk({ artifact, enabled, tabId = null, onAskAgent }) {
  const [chatId, setChatId] = useState(/** @type {string | null} */ (null));
  const transcript = useConversationTranscript(chatId);
  const controller = useQuickEdit(artifact, {
    enabled,
    direct: false,
    headRevisionId: null,
    resolveConversation: async () => null,
    continueInChat: async (_prompt, images, { recount, message, context }) => {
      const before = chatId;
      const started = await onAskAgent({
        blockIds: [],
        ...context,
        request: message,
        tabId: context?.tabId ?? tabId,
        attachments: images,
        // The chat followed so far: a doc with no chat of its own sends every
        // ask from this preview to the one its first ask started.
        conversationId: chatId,
        // The chat, its messages before this one (where earlier copies of
        // the text are counted) and the text as the chat shows it.
        onChat: (id, messages, sent) => {
          setChatId(id ? String(id) : null);
          recount(countUserPrompts(messages, sent), sent);
        },
      });
      // No turn started: the bar goes back to the chat it followed before.
      if (started === false) setChatId(before);
      return started !== false;
    },
    onApplied: () => {},
  });
  const { send } = controller;
  const ask = useCallback(
    ({ request, attachments, ...context }) => send(request, { images: attachments || [], context }),
    [send],
  );
  return {
    controller,
    chatMessages: transcript?.messages || null,
    chatId: transcript?.conversationId || chatId,
    ask,
  };
}
