import { useState, type ReactNode } from 'react';
import type { CancelQueuedStartResult, QueuedStart } from '../../../../shared/factory-queued-start';
import type { WorktreePreview } from '../../../../shared/factory-worktree';
import { useTranslation } from '../../../lib/i18n';
import { factoryLaunch } from '../../../platform/host';
import Button from '../../components/ui/Button';
import { holderNames } from '../agents/agentNames';
import { agentTitle } from '../agents/agentsLabels';
import type { FactoryAsk } from '../asks/types';
import type { Translate } from '../inbox/inboxLabels';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import type { LaunchHarness } from '../launch/LaunchChecks';
import { queueHoldLine } from './startEndWords';
import { queueChanged, queueHolder, useQueuedStartServed } from './queuedStart';
import { keepQueuedStart } from './startRecord';
import { EndHolder } from './WorktreeCheck';

/*
 * What a Start behind a busy folder does, and what a queued one waits on, as
 * its ask's row and card say them, and Cancel.
 */

export interface QueueWords {
  /* The row's line. */
  readonly text: string;
  /* What the person can do about it, on the line under it. */
  readonly detail: ReactNode;
}

/** The words of `queue`, whose Start starts `agent`. A launch that desktop
 * main held takes the words of its refusal, unless the folder first needs the
 * person's End agent. A queue that names no holder says what a busy folder
 * says. */
export function queueWords(queue: QueuedStart, agent: string, harness: LaunchHarness, t: Translate): QueueWords {
  if (queue.hold && queue.waits_on !== 'end_agent') return { text: queueHoldLine(queue.hold, agent, harness, t), detail: null };
  /* Nothing holds the folder, so desktop main starts the agent now. */
  if (queue.waits_on === 'ready' && !queue.holder) return { text: t('agent.terminalStarting', { agent }), detail: null };
  if (!queue.holder) return { text: t(queue.needs_you ? 'launch.refusals.worktree_busy' : 'agentStart.waiting.folder', { agent }), detail: null };
  const holder = agentTitle(t, queue.holder);
  switch (queue.waits_on) {
    case 'turn':
    case 'ready': return { text: t('queuedStart.waits', { holder }), detail: null };
    case 'background': return { text: t('queuedStart.background', { holder }), detail: queue.task ? taskLine(queue.task, t) : t('queuedStart.aTaskRuns') };
    case 'cut': return { text: t('queuedStart.cut', { holder }), detail: t('queuedStart.cutNext', { agent }) };
    case 'end_agent': return { text: t('worktree.codexHolder', { holder, agent }), detail: null };
    case 'other_agent': return { text: t('queuedStart.otherAgent', { holder }), detail: t('queuedStart.otherAgentNext', { agent, holder }) };
  }
}

/** What a Start of `agent` does while another agent works in the folder that
 * `preview` read, or null where its click can't queue. `offered`: the card's
 * Start is one that queues. */
export function useQueueOffer(preview: WorktreePreview | null, agent: string, offered = true): string | null {
  const { t } = useTranslation('factory');
  const snapshot = useInboxSnapshot();
  const served = useQueuedStartServed();
  return offered && served && queueHolder(preview) ? t('queuedStart.offer', { holder: holderNames(t, snapshot, preview?.held_by ?? ''), agent }) : null;
}

/* The task in code, wherever the sentence holds it. */
function taskLine(task: string, t: Translate): ReactNode {
  const [before, after] = t('queuedStart.taskRuns', { task: '\u0001' }).split('\u0001');
  return <>{before}<code>{task}</code>{after}</>;
}

export interface QueueCancel {
  readonly cancel: () => void;
  /* Cancel is on its way, or came after the start began. */
  readonly off: boolean;
  /* Why the queue still stands, or null. */
  readonly line: string | null;
}

/** Cancel on the ask's queued Start. After a yes, Cancel stays off until the
 * sidecar's row drops the queue, since a second one would read as a start
 * that began. A start that began shows as running, as one a click meets. */
export function useCancelQueuedStart(ask: FactoryAsk, agent: string): QueueCancel {
  const { t } = useTranslation('factory');
  const [last, setLast] = useState<{ queuedAt: string; outcome: 'canceling' | 'began' | 'failed' } | null>(null);
  const queuedAt = ask.queued_start?.queued_at;
  const outcome = last !== null && last.queuedAt === queuedAt ? last.outcome : null;
  const off = outcome === 'canceling' || outcome === 'began';
  async function cancel() {
    if (!queuedAt || off) return;
    setLast({ queuedAt, outcome: 'canceling' });
    let result: CancelQueuedStartResult | undefined;
    try { result = await factoryLaunch.cancelQueuedStart?.(ask.ask_id, queuedAt); } catch { /* No answer leaves the queue standing. */ }
    result ??= { ok: false, reason: 'failed' };
    if (!result.ok) {
      setLast({ queuedAt, outcome: result.reason });
      if (result.reason === 'failed') return;
      keepQueuedStart(ask, null);
    }
    queueChanged();
  }
  return {
    cancel: () => { void cancel(); }, off,
    line: outcome === 'began' ? t('launch.refusals.launch_running', { agent }) : outcome === 'failed' ? t('queuedStart.cancelFailed') : null,
  };
}

/** Cancel, as the row draws it beside Details or Start. */
export function CancelQueuedStart({ queued }: { queued: QueueCancel }) {
  const { t } = useTranslation('shell');
  return <Button size="sm" disabled={queued.off} focusableWhenDisabled onClick={queued.cancel}>{t('common.cancel')}</Button>;
}

/** End agent on the Codex tab that holds the folder, which alone frees it.
 * The queue then starts its agent by itself. */
export function EndQueueHolder({ queue, onEnded }: { queue: QueuedStart; onEnded?: () => void }) {
  if (queue.waits_on !== 'end_agent' || !queue.holder) return null;
  return <EndHolder holder={{ holder_session_id: queue.holder.session_id, held_by: queue.holder.name }}
    onEnded={() => { queueChanged(); onEnded?.(); }} />;
}

/** The queue as the ask's card and its Details say it, among the checks.
 * `onHolderEnded` reads the folder again after End agent on its holder. */
export function QueueLine({ ask, queue, agent, harness, onHolderEnded }: {
  ask: FactoryAsk; queue: QueuedStart; agent: string; harness: LaunchHarness; onHolderEnded: () => void;
}) {
  const { t } = useTranslation('factory');
  const { t: shell } = useTranslation('shell');
  const queued = useCancelQueuedStart(ask, agent);
  const { text, detail } = queueWords(queue, agent, harness, t);
  return <div className="factory-launch-checks [overflow-wrap:anywhere]" aria-live="polite">
    <p className="factory-launch-checks__check" data-level={queue.needs_you ? 'warning' : undefined}>
      {text}
      <EndQueueHolder queue={queue} onEnded={onHolderEnded} />
      <Button variant="link" className="factory-launch-checks__action" disabled={queued.off} focusableWhenDisabled onClick={queued.cancel}>{shell('common.cancel')}</Button>
    </p>
    {detail && <p className="factory-launch-checks__check">{detail}</p>}
    {queued.line && <p className="factory-launch-checks__check" role="status">{queued.line}</p>}
  </div>;
}
