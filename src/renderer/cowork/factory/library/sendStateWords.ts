import { isOneOf, TRAY_ATTENTION_REASONS, type SendRecordReason, type TrayReason } from '../../../../shared/factory-contract';

/* A stalled send's state line: "Needs attention: …" with its reason's
   words, or "… finished without answering". The Sent tab's rows, a send's
   thread card (SendThreads) and Chat's and the coordinator panel's send
   records (SendRecordList) read the same words. */
export function stalledLine(library: (key: string, vars?: Record<string, unknown>) => string,
  send: { readonly state: string; readonly reason: TrayReason | SendRecordReason | null }, agent: string): string {
  if (send.state === 'finished_unanswered') return library('traySent.finishedUnanswered', { agent });
  return isOneOf(TRAY_ATTENTION_REASONS, send.reason)
    ? library('traySent.needsAttention', { reason: library(`traySent.attention.${send.reason}`, { agent }) })
    : library('traySent.needsAttentionPlain');
}

export function threadReturnKey(reason: TrayReason): string {
  switch (reason) {
    case 'removed_by_user': return 'tray.thread.replyRemoved';
    case 'taken_back_by_user': return 'tray.thread.replyWithdrawn';
    case 'taken_back':
    case 'not_delivered': return 'tray.thread.replyUnconfirmed';
    case 'stopped_by_hook': return 'tray.thread.replyStopped';
    case 'stale_passage': return 'tray.thread.replyPassageChanged';
    case 'queue_full': return 'tray.thread.replyQueueFull';
    case 'needs_you': return 'tray.thread.replyNeedsYou';
    case 'message_too_long': return 'tray.thread.replyTooLong';
    case 'engine_unavailable': return 'tray.thread.replyEngineUnavailable';
    case 'input_not_clear': return 'tray.thread.replyInputNotClear';
    case 'no_input_state': return 'tray.thread.replyInputUnavailable';
    case 'writer_paused': return 'tray.thread.replyWriterPaused';
    case 'open_sends_limit': return 'tray.thread.replyOpenLimit';
    default: return 'tray.reasons.' + reason;
  }
}
