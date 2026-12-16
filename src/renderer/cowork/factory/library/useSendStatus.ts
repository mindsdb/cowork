import type { TraySendRow } from '../../../../shared/factory-contract';
import type { SendHoldReason } from '../../../../shared/factory-send-queue';
import type { FactoryCliVersions } from '../../../../shared/factory-cli';
import { useTranslation } from '../../../lib/i18n';
import { duration } from '../inbox/inboxLabels';
import { holderNames } from '../agents/agentNames';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { useNow } from '../inbox/useNow';
import { useReasonWords } from '../queue/QueuedItem';
import { isHoldReason, REASON_LINES, reasonLine } from '../queue/queueModel';
import { findItem, useSendQueue } from '../queue/sendQueueStore';
import { harnessNotInstalled } from '../useCliVersions';
import { trayAgentName, writerSession, writerWatchCause } from './trayModel';
import { retryable } from './useLibraryTray';
import { stalledLine } from './sendStateWords';

/* The hold reasons the tray's Queued line words as a short continuation
   (tray.sent.states.queuedReasons). */
const PLAIN_REASONS = ['needs_you', 'no_input_state', 'stopped', 'writer_paused'] as const;
function isPlainReason(reason: SendHoldReason): reason is typeof PLAIN_REASONS[number] {
  return (PLAIN_REASONS as readonly SendHoldReason[]).includes(reason);
}

/* Why a queued send waits: desktop main's queue's reason, or the sends
   list's while the queue's snapshot doesn't hold it. */
export function queuedReason(send: TraySendRow, item: ReturnType<typeof findItem>): SendHoldReason | null {
  return item?.reason ?? (isHoldReason(send.reason) ? send.reason : null);
}

/* A send reads the same in its thread and in Sent, including a queue
   hold desktop main sees before the sidecar lists it. */
export function useSendStatus(send: TraySendRow, cli: FactoryCliVersions | null, returned: string | null = null) {
  const { t } = useTranslation('factory');
  const { t: tInbox } = useTranslation('factoryInbox');
  const { t: library } = useTranslation('factoryLibrary');
  const now = useNow();
  const snapshot = useInboxSnapshot();
  const { state: queue } = useSendQueue();
  const agent = trayAgentName(t, snapshot, send.session_id, send.agent_name);
  const session = writerSession(snapshot, send.session_id);
  const item = findItem(queue.snapshot, send.send_id);
  const typing = !returned && item?.typing === true;
  const waits = !returned && !typing && (send.state === 'queued' || (send.state === 'sending' && item !== null));
  const shownState = typing ? 'sending' : waits ? 'queued' : send.state;
  const reason = waits ? queuedReason(send, item) : null;
  const watchCause = writerWatchCause(session);
  const sentence = useReasonWords(reason, agent, watchCause, item?.screen ?? null, item?.cause ?? null, item?.sendNowOff ?? null);
  /* A plain reason continues the board's "Queued: waits for your answer in
     Build"; a reason that tells the user what to do keeps its sentences. */
  const why = reason && isPlainReason(reason) && reasonLine(reason, watchCause, item?.screen ?? null) === REASON_LINES[reason]
    ? t('tray.sent.states.queuedReasons.' + reason, { agent }) : sentence;
  const stalled = !returned && retryable(send);
  const proposed = !returned && send.state === 'proposed' ? send.reopen ?? null : null;
  const sidecarOff = proposed?.off ?? null;
  const off = proposed && proposed.go !== 'used' && (sidecarOff === null || sidecarOff === 'transcript_missing')
    && harnessNotInstalled(send.harness, cli) ? 'harness_missing' : sidecarOff;
  const reopenBlocked = off !== null && off !== 'transcript_missing';
  const state = returned ? t(returned, { agent })
    : stalled ? stalledLine(library, send, agent)
    : proposed?.go === 'used' ? library('traySent.reopening', { agent })
    : send.state === 'next_step' && send.reason === 'needs_you' ? library('trayDelivery.waitingAnswer', { agent })
    : send.state === 'typed' && send.harness === 'anton' ? library('trayDelivery.typedChat')
    : why ? t('tray.sent.states.queuedWhy', { reason: why })
    : send.state === 'read' && session?.group === 'working'
      ? t('tray.sent.states.working', { agent, time: duration(tInbox, send.read_at ?? send.updated_at, now) })
      : t('tray.sent.states.' + shownState, { agent });
  /* The agents that hold the branch a Reopen needs. */
  const holder = proposed?.held_by && holderNames(t, snapshot, proposed.held_by);
  return { holder, agent, now, proposed, off, reopenBlocked, stalled, typing, waits, shownState, reason, why, state };
}
