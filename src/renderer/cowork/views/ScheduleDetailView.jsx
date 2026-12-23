// `<ScheduleDetailView>` — one scheduled task.
//
// Header: the task's name under the trail, one line of facts (its state when it
// isn't simply on, the schedule in words, the next run, the project, then only
// what was changed from the default), and its controls: Run now (Stop run while
// one is going, Resume while paused) and the overflow menu, which has Edit.
// Instructions: the prompt, cut short so the runs stay in view.
// Runs: the collection kit's list, newest first; each row opens the run's
// conversation. A run that went fine shows only when it ran.

import { useEffect, useState } from 'react';
import { projectLabel } from '../lib/projectLabel';
import Ico from '../components/Icons';
import { Fact, Facts, ListGroup, ListItem, ListNotice, PageHeader, StatusDot } from '../components/collection';
import { Button, Tooltip } from '../components/ui';
import { useToastManager } from '../components/ui/Toast';
import OverflowMenu from '../components/OverflowMenu';
import PromptBlock from '../components/PromptBlock';
import { ConfirmModal } from '../components/ConfirmModal';
import { fetchScheduleRuns } from '../api';
import ScheduleTaskModal from '../components/schedule/ScheduleTaskModal';
import { scheduleStatusBadge } from '../components/schedule/ScheduleStatusBadge';
import { scheduleStatus } from '../lib/scheduleStatus';
import { absoluteTime, scheduleSentence } from '../components/schedule/ScheduleRow';
import ScheduleRunAlert from '../components/schedule/ScheduleRunAlert';
import { lateRunText, missedRunText, ranLate } from '../lib/scheduleCopy';
import { dateLocale } from '../lib/scheduleWhen';
import { matchesScheduleExclusion } from '../lib/scheduleConnectionExclusions';
import { useTranslation } from '../../lib/i18n';
import { relativeTime } from '../lib/formatTime';

/** The database connections a run had in its last run but not in this one,
    by their latest names; none when the run could not learn what it may use. */
export function lostConnectionNames(run) {
  const lost = Array.isArray(run?.datasourceLost) ? run.datasourceLost : [];
  return lost.map((entry) => (typeof entry?.name === 'string' ? entry.name.trim() : '')).filter(Boolean);
}

// How many runs show before "Show older runs".
const RUNS_SHOWN = 20;

// When a run started: "Today, 7:00 AM", "Yesterday, …", else its date.
export function runDay(iso, now = new Date()) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return '—';
  const midnight = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const daysAgo = Math.round((midnight(now) - midnight(d)) / 86_400_000);
  if (daysAgo !== 0 && daysAgo !== 1) return absoluteTime(iso);
  const day = new Intl.RelativeTimeFormat(dateLocale(), { numeric: 'auto' }).format(-daysAgo, 'day');
  const time = d.toLocaleTimeString(dateLocale(), { hour: 'numeric', minute: '2-digit' });
  return `${day.charAt(0).toLocaleUpperCase(dateLocale())}${day.slice(1)}, ${time}`;
}

// Labels are scheduleDetail.runStatus.<key>.
const RUN_STATUS = {
  running:   { tone: 'accent',  key: 'running' },
  success:   { tone: 'success', key: 'success' },
  failed:    { tone: 'danger',  key: 'failed' },
  cancelled: { tone: 'muted',   key: 'cancelled' },
};
// A run that stopped at a limit is failed on the server, but did its work up
// to there: it reads as a warning, and its reason names the limit.
// Runs that ended short on purpose, by their outcome: failed on the server,
// but they did their work up to there, so they read as a warning.
const STOPPED_SHORT = {
  stopped_at_limit: { tone: 'warning', key: 'stoppedAtLimit' },
  waiting_for_user: { tone: 'warning', key: 'waitingForUser' },
  writes_refused: { tone: 'warning', key: 'writesRefused' },
};
// How posting a run's result to the owner's Teams chat went (scheduleDetail.teamsDelivery.*).
const TEAMS_DELIVERY = ['sending', 'delivered', 'failed', 'unknown'];
const TEAMS_POLL_MS = 3000;
const TEAMS_SETTLE_MS = 60_000;

export default function ScheduleDetailView({
  task,
  projects = [],
  models = [],
  modelMeta,
  connectors = [],
  onBack,                   // → setRoute('scheduled')
  onOpenRunSession,         // (sessionId) → navigate to that conversation
  onUpdate,                 // (id, payload) → server PUT
  onDelete,                 // (id) → server DELETE; should also navigate back
  onPause,                  // (id)
  onResume,                 // (id)
  onRunNow,                 // (id)
  // (task) — this page counts as reviewing an auto-pause it shows.
  onReviewedAutoPause,
  // (scheduleId) — stops the run in flight, as the chat's Stop does.
  onStopRun,
  // (section) — opens Settings, where a run's limits are raised.
  onOpenSettings,
  agentLabel,
}) {
  const { t } = useTranslation('projects');
  const [runs, setRuns] = useState([]);
  const [loadingRuns, setLoadingRuns] = useState(Boolean(task?.id));
  const [busy, setBusy] = useState(false);
  const toastManager = useToastManager();
  const [editOpen, setEditOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const modelName = (id) => models.find((m) => m.id === id)?.name || id;

  const taskId = task?.id;
  const autoPausedAt = task?.autoPausedAt;

  useEffect(() => {
    if (task && autoPausedAt) onReviewedAutoPause?.(task);
    // Once per pause shown, not on every poll's new task object.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId, autoPausedAt]);

  const lastRunAt = task?.lastRunAt;
  const running = task?.running;
  // Each read of the runs shows as loading from the render that asks for it.
  const [seenRead, setSeenRead] = useState({ taskId, lastRunAt, running });
  if (seenRead.taskId !== taskId || seenRead.lastRunAt !== lastRunAt || seenRead.running !== running) {
    setSeenRead({ taskId, lastRunAt, running });
    if (taskId) setLoadingRuns(true);
  }
  useEffect(() => {
    if (!taskId) return;
    fetchScheduleRuns(taskId, { limit: 100 })
      .then((data) => setRuns(Array.isArray(data?.runs) ? data.runs : []))
      .catch(() => setRuns([]))
      .finally(() => setLoadingRuns(false));
  }, [taskId, lastRunAt, running]);  // refresh when a run starts or reaches a terminal state

  // The server posts a run's result to Teams after the run ends, so its delivery
  // settles later: re-read quietly until it does, for a minute at most.
  useEffect(() => {
    if (!taskId) return undefined;
    const newest = runs.find((r) => r.status !== 'running');
    const ended = newest && new Date(newest.finishedAt || newest.startedAt).getTime();
    const settling = runs.some((r) => r.teamsDelivery === 'sending')
      || (task?.deliverToTeams && newest?.status === 'success' && !newest.trial && !newest.teamsDelivery
        && Date.now() - ended < TEAMS_SETTLE_MS);
    if (!settling) return undefined;
    const timer = setTimeout(() => {
      fetchScheduleRuns(taskId, { limit: 100 })
        .then((data) => { if (Array.isArray(data?.runs)) setRuns(data.runs); })
        .catch(() => {});
    }, TEAMS_POLL_MS);
    return () => clearTimeout(timer);
  }, [taskId, runs, task?.deliverToTeams]);

  const [showAll, setShowAll] = useState(false);

  if (!task) {
    return (
      <div className="scroll-clean flex-1 flex items-center justify-center">
        <div className="font-[family-name:var(--font-body)] text-ink-3">
          {t('scheduleDetail.notFound')}{' '}
          <button onClick={onBack} className="bg-transparent border-0 text-accent cursor-pointer">{t('scheduleDetail.backToList')}</button>
        </div>
      </div>
    );
  }

  async function withBusy(fn) {
    setBusy(true);
    try { await fn(); }
    catch (err) { toastManager.add({ type: 'danger', title: err?.message || t('scheduleDetail.actionFailed') }); }
    finally     { setBusy(false); }
  }

  const { state, canPause, canResume, canRun } = scheduleStatus(task);

  // Resolve the project name from the stored id (ENG-1255) — the schedule
  // response keys the project by id (a UUID), not a name.
  // The label, resolved by id -- named for what it holds (ENG-1676).
  const projectDisplay = projectLabel(projects.find((p) => p.id === task.projectId)) || '';

  const status = scheduleStatusBadge(task, t('scheduleStatus.lastRunFailed'));
  const next = state === 'active' && !task.running ? relativeTime(task.nextRunAt) : null;
  // "default" is the account's configured model, not a model id.
  const pinnedModel = task.model && task.model !== 'default' ? modelName(task.model) : null;
  const excluded = task.disabledConnections || [];
  const used = connectors.filter((c) => !excluded.some((d) => matchesScheduleExclusion(d, c, connectors)));
  // An auto-pause's alert offers Resume; a pause of the user's own has no alert.
  const resumeFirst = state === 'paused' && canResume && !task.running;
  const shown = showAll ? runs : runs.slice(0, RUNS_SHOWN);

  return (
    <div className="scroll-clean titlebar-fade titlebar-fade--page flex-1 overflow-y-auto flex flex-col font-[family-name:var(--font-body)]">
      <PageHeader
        crumbs={[{ label: t('scheduleCommon.breadcrumb'), onClick: onBack, title: t('scheduleDetail.allScheduledTasks') }]}
        title={task.title || t('scheduleCommon.untitled')}
        subtitle={(
          <Facts label={t('scheduleDetail.scheduleAriaLabel')}>
            {/* On is the normal state, and the alert says how a run went. */}
            {(task.running || state !== 'active') && <Fact><StatusDot tone={status.variant}>{status.label}</StatusDot></Fact>}
            <Fact>{scheduleSentence(task)}</Fact>
            {next && (
              <Fact>
                {/* A button, so the tooltip reaches a keyboard too. */}
                <Tooltip content={`${absoluteTime(task.nextRunAt)}. ${missedRunText(task.cadence)}`}>
                  <button type="button" className="cursor-help border-0 bg-transparent p-0 text-inherit [font:inherit]">
                    {t('scheduleDetail.nextRun', { when: next })}
                  </button>
                </Tooltip>
              </Fact>
            )}
            {projectDisplay && <Fact label={t('scheduleTaskModal.project')}>{projectDisplay}</Fact>}
            {pinnedModel && <Fact label={t('scheduleTaskModal.model')}>{pinnedModel}</Fact>}
            {used.length < connectors.length && <Fact>{t('scheduleTaskModal.connectionsSome', { used: used.length, total: connectors.length })}</Fact>}
            {task.deliverToTeams && <Fact>{t('scheduleDetail.sendsToTeams')}</Fact>}
          </Facts>
        )}
        actions={(
          <>
            {/* One run at a time: while one is going, this stops it. A one-off
                with no time left offers Run now, or Edit for a new time. */}
            {task.running ? (
              <Button onClick={() => withBusy(() => onStopRun?.(task.id))} disabled={busy}>
                {Ico.stop(12)}
                {busy ? t('scheduleDetail.stopping') : t('scheduleDetail.stopRun')}
              </Button>
            ) : resumeFirst ? (
              <Button variant="primary" onClick={() => withBusy(() => onResume?.(task.id))} disabled={busy}>{t('scheduleRow.resume')}</Button>
            ) : canRun && (
              <Button variant="primary" onClick={() => withBusy(() => onRunNow?.(task.id))} disabled={busy}>
                {Ico.play(12)}
                {busy ? t('scheduleDetail.running') : t('scheduleDetail.runNow')}
              </Button>
            )}
            {/* Delete opens a confirm, and never sits inside the edit form. */}
            <OverflowMenu
              disabled={busy}
              icon={Ico.moreVert(16)}
              size="md"
              items={[
                { id: 'edit', label: t('scheduleCommon.edit'), icon: Ico.edit(14), onClick: () => setEditOpen(true) },
                resumeFirst && canRun && { id: 'run', label: t('scheduleDetail.runNow'), icon: Ico.play(14), onClick: () => withBusy(() => onRunNow?.(task.id)) },
                canPause && { id: 'pause', label: t('scheduleRow.pause'), icon: Ico.pause(14), onClick: () => withBusy(() => onPause?.(task.id)) },
                canResume && !resumeFirst && { id: 'resume', label: t('scheduleRow.resume'), icon: Ico.power(14), onClick: () => withBusy(() => onResume?.(task.id)) },
                { separator: true },
                { id: 'delete', label: t('scheduleCommon.delete'), icon: Ico.trash(14), danger: true, onClick: () => setConfirmDeleteOpen(true) },
              ].filter(Boolean)}
            />
          </>
        )}
      />

      <div className="px-8 pb-14 flex flex-col gap-6 max-sm:px-3.5 max-sm:gap-4">
        {/* How the last run went, when there is something to act on: an
            auto-pause, or a failed run, with its output to review first. */}
        <ScheduleRunAlert
          task={task}
          busy={busy}
          onResume={(id) => withBusy(() => onResume?.(id))}
          onRunNow={(id) => withBusy(() => onRunNow?.(id))}
          onReviewRun={(conversationId) => onOpenRunSession?.(conversationId)}
          onOpenSettings={onOpenSettings}
        />

        <PromptBlock title={t('scheduleDetail.instructions')} text={task.prompt} softBreaks collapsible />

        <ListGroup title={<h2>{t('scheduleDetail.runs')}</h2>}>
          {runs.length === 0 && loadingRuns && <ListNotice className="text-sm text-ink-3">{t('scheduleDetail.loading')}</ListNotice>}
          {runs.length === 0 && !loadingRuns && (
            <ListNotice>{t('scheduleDetail.noRuns')}</ListNotice>
          )}
          {shown.map((run) => {
            const status = (run.status === 'failed' && STOPPED_SHORT[run.outcome])
              || RUN_STATUS[run.status] || RUN_STATUS.cancelled;
            const refusal = run.outcome === 'partial_refusal' ? 'partialRefusal'
              : run.outcome === 'task_refused' ? 'taskRefused' : null;
            const look = refusal
              ? { tone: 'warning', label: t(`scheduleStatus.${refusal}`) }
              : { tone: status.tone, label: t(`scheduleDetail.runStatus.${status.key}`) };
            const reason = run.status === 'failed' ? (run.error || null) : null;
            const when = absoluteTime(run.startedAt);
            // Why it ended as it did, or how when it gave no reason.
            const ending = reason || (look.tone === 'success' ? null : look.label);
            const hasNotes = ending || run.isManual || ranLate(run) || TEAMS_DELIVERY.includes(run.teamsDelivery)
              || lostConnectionNames(run).length > 0 || run.unavailableModel;
            return (
              <ListItem
                key={run.id || run.startedAt}
                title={runDay(run.startedAt)}
                leading={Ico.check(14)}
                // A run that went fine shows nothing; any other ending is the
                // row's state, its reason in the tooltip.
                state={look.tone === 'success' ? undefined : {
                  tone: look.tone,
                  label: reason ? t('scheduleDetail.statusWithReason', { status: look.label, reason }) : look.label,
                }}
                // Notes about how it ran, kept on the one line.
                context={hasNotes && (
                  <span className="inline-flex max-w-full items-center gap-3">
                    {ending && <span className="min-w-0 truncate">{ending}</span>}
                    {run.isManual && <span>{t('scheduleDetail.manual')}</span>}
                    {ranLate(run) && (
                      <Tooltip content={lateRunText(absoluteTime(run.slotAt))}>
                        <span tabIndex={0} className="relative z-10 cursor-help">{t('scheduleDetail.ranLate')}</span>
                      </Tooltip>
                    )}
                    {TEAMS_DELIVERY.includes(run.teamsDelivery) && (
                      <span>{t(`scheduleDetail.teamsDelivery.${run.teamsDelivery}`)}</span>
                    )}
                    {lostConnectionNames(run).length > 0 && (
                      <Tooltip content={t('scheduleDetail.connectionsLost', {
                        names: lostConnectionNames(run).join(', '), count: lostConnectionNames(run).length,
                      })}>
                        {/* A button, so the note's names reach a keyboard too. */}
                        <button
                          type="button"
                          className="relative z-10 cursor-help border-0 bg-transparent p-0 text-inherit [font:inherit]"
                          data-testid="connections-lost"
                        >
                          {t('scheduleDetail.connectionsLostShort', { count: lostConnectionNames(run).length })}
                        </button>
                      </Tooltip>
                    )}
                    {run.unavailableModel && (
                      <Tooltip content={t('scheduleDetail.modelUnavailable', { model: modelName(run.unavailableModel) })}>
                        <span tabIndex={0} className="relative z-10 cursor-help">{t('scheduleDetail.ranOnDefaultModel')}</span>
                      </Tooltip>
                    )}
                  </span>
                )}
                onActivate={run.conversationId ? () => onOpenRunSession?.(run.conversationId) : undefined}
                activateLabel={reason ? t('scheduleDetail.openFailedRun', { when, reason }) : t('scheduleDetail.openRun', { when })}
              />
            );
          })}
          {!showAll && runs.length > RUNS_SHOWN && (
            <ListNotice>
              <Button variant="subtle" size="sm" onClick={() => setShowAll(true)}>{t('scheduleDetail.showOlder')}</Button>
            </ListNotice>
          )}
        </ListGroup>
      </div>

      <ScheduleTaskModal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        onSubmit={async (payload, id) => onUpdate?.(id, payload)}
        task={task}
        projects={projects}
        models={models}
        modelMeta={modelMeta}
        connectors={connectors}
        agentLabel={agentLabel}
      />

      <ConfirmModal
        open={confirmDeleteOpen}
        title={t('scheduleCommon.deleteTitle')}
        message={t('scheduleCommon.deleteMessage', { title: task.title || t('scheduleCommon.untitled') })}
        confirmLabel={t('scheduleCommon.delete')}
        cancelLabel={t('scheduleCommon.keep')}
        destructive
        busy={busy}
        busyLabel={t('scheduleCommon.deleting')}
        onConfirm={() => withBusy(async () => {
          await onDelete?.(task.id);
          // Close on success rather than relying on the host to unmount this
          // view via navigation (onDelete → setRoute); if a future onDelete
          // resolves without navigating away, the modal still dismisses and
          // can't linger over an already-deleted task.
          setConfirmDeleteOpen(false);
        })}
        onClose={() => { if (!busy) setConfirmDeleteOpen(false); }}
      />
    </div>
  );
}
