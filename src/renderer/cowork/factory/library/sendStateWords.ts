import { isOneOf, TRAY_ATTENTION_REASONS, type TrayReason } from '../../../../shared/factory-contract';

/* A stalled send's state line: "Needs attention: …" with its reason's
   words, or "… finished without answering". The Sent tab's rows, a send's
   thread card (SendThreads) and Chat's and the coordinator panel's send
   records (SendRecordList) read the same words. */
export function stalledLine(library: (key: string, vars?: Record<string, unknown>) => string,
  send: { readonly state: string; readonly reason: TrayReason | null }, agent: string): string {
  if (send.state === 'finished_unanswered') return library('traySent.finishedUnanswered', { agent });
  return isOneOf(TRAY_ATTENTION_REASONS, send.reason)
    ? library('traySent.needsAttention', { reason: library(`traySent.attention.${send.reason}`, { agent }) })
    : library('traySent.needsAttentionPlain');
}
