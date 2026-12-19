/*
 * What became of a box's text sends after their typing, under Chat's queue
 * and in the coordinator's panel: one row per message still in view, as the
 * tray's Sent tab draws a send (TrayPanel's SentRow). A row quotes the
 * user's words and says where the message stands: "{agent} is working on
 * your message · 3 min" while the agent's turn reads it, "Needs attention:
 * {reason}" in amber with the attention border when it stalled, with Retry
 * then Resolve, and "{agent} finished without answering" when the turn
 * ended with no answer, with Ask again then Resolve. An answered message
 * leaves the list, since its reply shows where the box shows replies.
 * Retry and Ask again type the same words again through desktop main's
 * send queue, and Resolve closes the record; neither needs the sidecar's
 * stream, so both stay while it reconnects.
 */
import { useState } from 'react';
import type { SendBox, SendRecordRow } from '../../../../shared/factory-contract';
import type { SendQueueActionOutcome } from '../../../../shared/factory-send-queue';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { unfollowQueuedNote } from '../asks/untypedNotes';
import { duration } from '../inbox/inboxLabels';
import { useNow } from '../inbox/useNow';
import { STATE_LINE, STATE_TONE, stalledLine } from '../library/TrayPanel';
import { clockTime } from '../library/versionLabels';
import { StaleBar } from '../StaleBar';
import { FAILURE_LINES, REFUSAL_LINES } from './queueModel';
import { useSendQueue } from './sendQueueStore';
import { useSendRecords } from './useSendRecords';
import '../library/tray.css';

/* Why a row's last action did nothing: the record left the states Retry
   and Resolve take (`closed`), as when desktop main no longer keeps its
   words after a restart, or desktop main refused or couldn't take the
   action. */
type RowProblem =
  | { readonly kind: 'closed' }
  | { readonly kind: 'resolve_failed' }
  | Extract<SendQueueActionOutcome, { kind: 'refused' | 'failed' }>;

interface SendRecordListProps {
  sessionId: string | null;
  box: SendBox;
  /* The agent's name as the box names it, such as "Coordinator" or "Build". */
  agent: string;
  className?: string;
}

export function SendRecordList({ sessionId, box, agent, className }: SendRecordListProps) {
  const { t } = useTranslation('factory');
  const { records, loadedAt, live, reread } = useSendRecords(sessionId, box);
  /* Records the user resolved here, hidden before the list reads them resolved. */
  const [resolved, setResolved] = useState<ReadonlySet<string>>(new Set());
  const shown = records.filter(row => !resolved.has(row.record_id));
  if (shown.length === 0) return null;
  return <section className={className ? `grid gap-1.5 ${className}` : 'grid gap-1.5'} data-send-records={box}>
    {!live && loadedAt !== null && <StaleBar>{t('sendRecord.reconnecting', { time: clockTime(loadedAt) })}</StaleBar>}
    <ol aria-label={t('sendRecord.list', { agent })} className="m-0 grid list-none gap-1.5 p-0">
      {shown.map(row => <SendRecordItem key={row.record_id} row={row} agent={agent} reread={reread}
        onResolved={() => setResolved(ids => new Set(ids).add(row.record_id))} />)}
    </ol>
  </section>;
}

function SendRecordItem({ row, agent, reread, onResolved }: {
  row: SendRecordRow; agent: string; reread: () => void; onResolved: () => void;
}) {
  const { t } = useTranslation('factory');
  const { t: library } = useTranslation('factoryLibrary');
  const { t: inbox } = useTranslation('factoryInbox');
  const now = useNow();
  const { store, state } = useSendQueue();
  const [problem, setProblem] = useState<RowProblem | null>(null);
  const busy = state.busy.has(row.record_id);
  const stalled = row.state === 'needs_attention' || row.state === 'finished_unanswered';
  const line = stalled ? stalledLine(library, row, agent)
    : t('sendRecord.working', { agent, time: duration(inbox, row.read_at ?? row.updated_at, now) });
  const tone = row.state === 'read' ? STATE_TONE.read : row.state === 'needs_attention' ? STATE_TONE.needs_attention : 'text-ink-2';

  async function retry() {
    setProblem(null);
    /* An approved plan's input sends from Chat's box or the coordinator's, so
       its plan card follows the record until the queue gives it back. A Retry
       or Ask again sends words that already typed, which belong to the box
       if the queue gives them back now. */
    unfollowQueuedNote(row.record_id);
    const outcome = await store.act({ action: 'retry_record', id: row.record_id, sessionId: row.session_id });
    if (outcome.kind === 'not_open') {
      setProblem({ kind: 'closed' });
      reread();
    } else if (outcome.kind === 'refused' || outcome.kind === 'failed') {
      setProblem(outcome);
    }
  }

  async function resolve() {
    setProblem(null);
    const outcome = await store.act({ action: 'resolve_record', id: row.record_id });
    if (outcome.kind === 'resolved') onResolved();
    else if (outcome.kind === 'not_open') reread();
    else setProblem({ kind: 'resolve_failed' });
  }

  return <li className="library-tray-sent" data-record-id={row.record_id} data-state={row.state}
    data-attention={row.state === 'needs_attention' ? '' : undefined}>
    {row.text && <p className="m-0 line-clamp-3 whitespace-pre-wrap font-body text-[12.5px] text-ink-2 [overflow-wrap:anywhere]">
      <q className="text-ink">{row.text}</q>
    </p>}
    <p className={`${STATE_LINE} ${tone}`} data-reason={row.reason ?? undefined}>{line}</p>
    {problem && <p role="alert" className="m-0 font-body text-[12.5px] font-medium text-danger">{problemText(t, library, problem, agent)}</p>}
    {stalled && <div className="flex flex-wrap gap-1.5">
      {problem?.kind !== 'closed' && <Button size="sm" data-retry="" disabled={busy} onClick={() => { void retry(); }}>
        {library(row.state === 'finished_unanswered' ? 'traySent.askAgain' : 'traySent.retry')}
      </Button>}
      <Button size="sm" data-resolve="" disabled={busy} onClick={() => { void resolve(); }}>{t('tray.sent.resolve')}</Button>
    </div>}
  </li>;
}

type Translate = (key: string, vars?: Record<string, unknown>) => string;

function problemText(t: Translate, library: Translate, problem: RowProblem, agent: string): string {
  switch (problem.kind) {
    case 'closed': return t('sendRecord.retryClosed');
    case 'resolve_failed': return t('sendRecord.resolveFailed');
    case 'refused': return t(REFUSAL_LINES[problem.refusal], { agent });
    case 'failed': return problem.failure === 'unavailable' ? library('traySent.retryFailed') : t(FAILURE_LINES[problem.failure], { agent });
  }
}
