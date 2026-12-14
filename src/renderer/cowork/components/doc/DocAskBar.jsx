// The doc preview's "Ask for a change" bar: the artifact viewer's quick edit
// bar (QuickEditBar), with every message going to the doc's chat. A doc is
// changed by the agent's doc tools, not by the quick edit route, so the bar
// sends the message the way "Edit with agent" does (`onAskAgent`), with the
// tab on screen as its context.
//
// A host that keeps the preview open while the turn runs (the library) names
// the chat it sent to (`onChat`); the bar then follows that chat and shows
// the agent's reply above the input, as the artifact viewer does outside a
// chat. "Edit with agent" on the page and a comment's "Address with agent"
// go through the bar too (`ask`), so their replies show there as well.
import { useCallback, useState } from 'react';
import { QuickEditBar } from '../artifact/quickEdit/QuickEditBar';
import { useQuickEdit } from '../artifact/quickEdit/useQuickEdit';
import { countUserPrompts } from '../../lib/quickEditPrompt';
import { docAskMessage } from '../../lib/docViewContext';
import { useConversationTranscript } from '../../lib/chatTranscriptContext';
import '../artifact/artifactWorkspace.css';

/**
 * @param {{
 *   artifact: object,
 *   enabled: boolean,
 *   tabId?: string | null,
 *   onAskAgent?: (ask: object) => unknown,
 * }} params
 * @returns {{
 *   controller: object,
 *   chatMessages: object[] | null,
 *   chatId: string | null,
 *   ask: (ask: object) => Promise<boolean>,
 * }} `ask` sends an "Edit with agent" ask (`{ request, blockIds, quote,
 *   tabId, mode, attachments }`) as a bar message.
 */
export function useDocAsk({ artifact, enabled, tabId = null, onAskAgent }) {
  const [chatId, setChatId] = useState(null);
  const transcript = useConversationTranscript(chatId);
  const chatMessages = transcript?.messages || null;
  const controller = useQuickEdit(artifact, {
    enabled,
    direct: false,
    headRevisionId: null,
    resolveConversation: async () => null,
    // The chat shows the message as askAgentAbout builds it, a quoted
    // passage first when the ask has one.
    chatPrompt: (message, context) => docAskMessage({ ...context, request: message }),
    countInChat: (prompt) => countUserPrompts(chatMessages, prompt),
    continueInChat: async (chatPrompt, images, { recount, message, context } = {}) => {
      if (!onAskAgent) return false;
      const started = await onAskAgent({
        blockIds: [],
        ...context,
        request: message,
        tabId: context?.tabId ?? tabId,
        attachments: images,
        // `messages`: the chat's transcript before this message, where
        // earlier copies of it are counted.
        onChat: (id, messages) => {
          setChatId(id ? String(id) : null);
          recount?.(countUserPrompts(messages, chatPrompt));
        },
      });
      return started !== false;
    },
    onApplied: () => {},
  });
  const { send } = controller;
  const ask = useCallback(
    ({ request, attachments, ...context }) => send(request, { images: attachments || [], context }),
    [send],
  );
  return { controller, chatMessages, chatId: transcript?.conversationId || chatId, ask };
}

/**
 * @param {{
 *   controller: object,
 *   chatMessages?: object[] | null,
 *   onOpenChat?: () => void,
 * }} props
 */
export default function DocAskBar({ controller, chatMessages = null, onOpenChat }) {
  return <QuickEditBar controller={controller} chatMessages={chatMessages} onOpenChat={onOpenChat} />;
}
