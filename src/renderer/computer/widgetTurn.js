// The widget's turns (ENG-5748): each request goes to POST /api/v1/responses
// with `computer: true`, into one "Computer" conversation kept across turns
// (its id lives in this device's storage). The first turn starts it in the
// default project, as the home composer's first message does; the server
// names it. Models come from the providers Cowork already has configured: the
// request names none, so the account's settings decide.

import { cancelResponse, streamNewSession } from '../cowork/api';
import { llmViaMindsHub } from '../cowork/lib/voice/voicePrefs';
import { voiceServed } from '../cowork/lib/voice/zdrVoice';

export const CONVERSATION_KEY = 'cowork.computer.conversation';

export function readConversation(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(CONVERSATION_KEY) || null;
  } catch {
    return null;
  }
}

export function rememberConversation(id, storage = globalThis.localStorage) {
  try {
    if (id) storage?.setItem(CONVERSATION_KEY, id);
    else storage?.removeItem(CONVERSATION_KEY);
  } catch { /* private storage: the next turn starts a new conversation */ }
}

/* A conversation the server no longer has: start a new one. */
const GONE = new Set(['conversation_not_found', 'not_found']);

/**
 * Posts one turn and streams its answer. Returns `{ abort }`, which stops the
 * stream and asks the server to cancel the turn.
 */
export function postComputerTurn(text, { onChunk, onDone, onError, stream = streamNewSession, cancel = cancelResponse, storage } = {}) {
  let conversationId = readConversation(storage);
  let retried = false;
  let ctrl = null;
  const run = () => {
    ctrl = stream(text, {
      conversationId,
      computer: true,
      onChunk: (delta, cid) => {
        if (cid && cid !== conversationId) {
          conversationId = cid;
          rememberConversation(cid, storage);
        }
        onChunk?.(delta);
      },
      onDone: (cid) => {
        if (cid) rememberConversation(cid, storage);
        onDone?.();
      },
      onError: (message, event) => {
        if (!retried && conversationId && GONE.has(event?.code)) {
          retried = true;
          conversationId = null;
          rememberConversation(null, storage);
          run();
          return;
        }
        onError?.(message, event);
      },
    });
  };
  run();
  return {
    abort: () => {
      ctrl?.abort();
      if (conversationId) void cancel(conversationId, { reason: 'stopped from the widget' }).catch(() => {});
    },
  };
}

/** Whether the widget may listen: the voice call's own rule (GPT-Live through
    MindsHub, only when the LLM runs via MindsHub, never under ZDR). Elsewhere
    the widget takes typed requests only. */
export function widgetVoiceAvailable({ voiceStatus, settings }) {
  return llmViaMindsHub(settings) && voiceServed(voiceStatus?.available === true, settings?.routing);
}
