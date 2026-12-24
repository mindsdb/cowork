/*
 * Delete records…'s confirm: it deletes one stopped or ended agent's chat
 * view, its time and cost, and Cowork's copy of its transcript, and its work
 * item, findings, notes and PRs stay. The sidecar refuses an agent that runs
 * again since the row's menu read it, and the confirm then says so. A delete
 * whose cleanup failed after its commit says Cowork deleted the records but
 * not every copy. That failure and one the sidecar didn't name ask the user
 * to try again, since a delete that failed after its commit has removed the
 * rows, and a retry runs the cleanup again.
 *
 * The Agents list owns the deletes (useRecordsDeletes), not the confirm,
 * because a delete outlives its confirm: Cancel, the X and Escape close the
 * confirm while it runs. A confirm opened again while its agent's delete runs
 * shows that delete instead of sending another, and the list names a failure
 * that answers after the confirm closed.
 */
import { useRef, useState } from 'react';
import { RECORDS_DELETE_CLEANUP_FAILED } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { ConfirmModal } from '../../components/ConfirmModal';
import type { Translate } from '../inbox/inboxLabels';
import { deleteRecords, type DeleteRecordsFailure } from './agentsRequests';

/* The failure line for each reason Delete records… can fail. */
export function deleteRecordsFailureLine(t: Translate, reason: DeleteRecordsFailure, name: string): string {
  switch (reason) {
    case 'agent_running': return t('deleteRecords.running', { name });
    case 'unknown_agent': return t('deleteRecords.notFound', { name });
    case RECORDS_DELETE_CLEANUP_FAILED: return t('deleteRecords.cleanupFailed', { name });
    case 'failed': return t('deleteRecords.failed', { name });
  }
}

/* The deletes the Agents list sent, by the agent's session id. */
export interface RecordsDeletes {
  /* The agents whose delete runs. */
  running: ReadonlySet<string>;
  /* Why each agent's latest delete failed, until its next delete starts, or
     the user closes the confirm that showed it or dismisses it in the list. */
  failures: ReadonlyMap<string, DeleteRecordsFailure>;
  /* Deletes the agent's records once, however fast the calls come. After
     `unknown_agent` the sidecar holds no such agent of this account, so it
     sends nothing more for that agent. */
  remove: (sessionId: string) => Promise<void>;
  /* Forgets the agent's failure once the user has seen it. */
  dismiss: (sessionId: string) => void;
}

function without<V>(map: ReadonlyMap<string, V>, key: string): ReadonlyMap<string, V> {
  if (!map.has(key)) return map;
  const next = new Map(map);
  next.delete(key);
  return next;
}

/* `onDeleted` runs once the sidecar deleted an agent's records, also when the
   confirm that sent the delete has closed since. */
export function useRecordsDeletes(onDeleted: (sessionId: string) => void): RecordsDeletes {
  const [running, setRunning] = useState<ReadonlySet<string>>(() => new Set());
  const [failures, setFailures] = useState<ReadonlyMap<string, DeleteRecordsFailure>>(() => new Map());
  /* The running agents as of the call itself, so two calls in one tick,
     before the next render, send one delete. */
  const sending = useRef(new Set<string>());
  async function remove(sessionId: string) {
    if (sending.current.has(sessionId) || failures.get(sessionId) === 'unknown_agent') return;
    sending.current.add(sessionId);
    setRunning(new Set(sending.current));
    setFailures(previous => without(previous, sessionId));
    const result = await deleteRecords(sessionId);
    sending.current.delete(sessionId);
    setRunning(new Set(sending.current));
    if (result.ok) onDeleted(sessionId);
    else setFailures(previous => new Map(previous).set(sessionId, result.reason));
  }
  function dismiss(sessionId: string) {
    setFailures(previous => without(previous, sessionId));
  }
  return { running, failures, remove, dismiss };
}

export interface DeleteRecordsConfirmProps {
  sessionId: string;
  /* The agent's kind, as agentTitle names it: "Build". */
  name: string;
  /* The agent is a project's coordinator, which works on no work item. */
  coordinator?: boolean;
  /* The list's deletes: the confirm sends its agent's delete through them,
     and shows whether it runs and why it failed. */
  deletes: RecordsDeletes;
  /* Cancel, the X and Escape close it, also while the delete runs. */
  onClose: () => void;
}

/* Shown while mounted. Cancel calls nothing but onClose. The delete can take
   up to its time bound, so Cancel, the X and Escape close the confirm while
   it runs; the delete goes on, and the list reports how it ends. */
export function DeleteRecordsConfirm({ sessionId, name, coordinator = false, deletes, onClose }: DeleteRecordsConfirmProps) {
  const { t } = useTranslation('factoryAgents');
  const failure = deletes.failures.get(sessionId);
  return <ConfirmModal open title={t('deleteRecords.title', { name })}
    message={t(coordinator ? 'deleteRecords.removesCoordinator' : 'deleteRecords.removes', { name })} note={t('deleteRecords.onlyStopped')}
    confirmLabel={t('deleteRecords.confirm')} busyLabel={t('deleteRecords.deleting')} destructive
    busy={deletes.running.has(sessionId)} dismissableWhileBusy confirmDisabled={failure === 'unknown_agent'}
    error={failure ? deleteRecordsFailureLine(t, failure, name) : undefined}
    onClose={onClose} onConfirm={() => deletes.remove(sessionId)} />;
}
