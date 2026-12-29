import { useId, useRef, useState } from 'react';
import { isOneOf, LAUNCH_FAILED_REASONS, REPLACE_HOLD_CHECKS, type AcceptedChecks, type CoordinatorLifecycle, type HostedHarness,
  type ReplaceHold } from '../../../../shared/factory-contract';
import type { CodexCheckout } from '../../../../shared/factory-launch';
import { isHeldResume, type ContinueResult, type ResumeHold, type ResumeNote, type ResumePreview } from '../../../../shared/factory-resume';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { factoryLaunch } from '../../../platform/host';
import Button from '../../components/ui/Button';
import { MoreMenu } from '../../components/ui/MoreMenu';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import type { ReplaceReason } from '../asks/types';
import { failedReason } from '../launch/LaunchChecks';
import { HostedStartNotes, useHostedStart } from '../start/HostedStartComposer';
import type { ShownChecks } from '../start/useHostedPreflight';
import { DEFAULT_START_PICK } from '../start/StartPicks';
import { dateTitle, dayLabel, type Translate } from '../inbox/inboxLabels';
import { agentNameOf } from '../agents/agentNames';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { useNow } from '../inbox/useNow';
import type { OpenLibraryTab } from '../library/LibraryPage';
import { NoteByline } from '../resume/NoteByline';
import { usePausedAgent } from '../resume/pausedAgents';
import '../resume/resume-note.css';

function matchesNote(preview: ResumePreview | null | undefined, projectId: string, sessionId: string, note: ResumeNote | null): preview is ResumePreview {
  return !!preview && preview.coordinator === null && preview.agent.project_id === projectId && preview.agent.session_id === sessionId
    && preview.agent.flow_agent === 'coordinator' && preview.agent.state === 'stopped'
    && preview.agent.note?.page_id === note?.page_id && preview.agent.note?.version === note?.version;
}

function openManual(result: ContinueResult | undefined, sessionId: string): boolean {
  if (!result || result.ok) return false;
  if (result.reason === 'open_terminal') openFactoryAgentTerminal(result.session_id ?? sessionId);
  else if (result.reason === 'open_agent') openFactoryAgentPage(result.session_id ?? sessionId);
  else return false;
  return true;
}

/** Restart and a direct message both continue the stopped conversation. A
 * hold names why the coordinator's Terminal took nothing. */
export async function restartCoordinator(id: string, projectId: string, note: ResumeNote | null, prompt?: string): Promise<'sent' | 'opened' | 'failed' | ResumeHold> {
  const preview = await factoryLaunch.previewStoppedAgent?.(id);
  if (!matchesNote(preview, projectId, id, note) || preview.agent.replacement) return 'failed';
  const result = prompt === undefined ? await factoryLaunch.continueStoppedAgent?.(id, preview.revision, [])
    : await factoryLaunch.promptStoppedCoordinator?.(id, preview.revision, prompt);
  if (openManual(result, id)) return 'opened';
  if (isHeldResume(result)) return result.reason;
  return result?.ok ? 'sent' : 'failed';
}

export type LifecycleAction = 'restart' | 'cancel' | 'retry';

/* A Restart, a Cancel or a Retry on one Restart or Replace card. Cancel is
   Keep this one on a Replace, and Leave it stopped or Leave it paused on a
   Restart, and closes the offer. Retry tries a held Replace's start again
   from the same note. One runs at a time, a click while one runs does
   nothing, and one that fails sets `error` until the next: `failed`, or why
   the coordinator's Terminal took nothing. Restart restarts from the note
   the card shows: a newer note fails it (matchesNote). Each place that
   offers these acts through it. Replace acts through useReplaceStart. */
export function useLifecycleAction(card: CoordinatorLifecycle, projectId: string, disabled: boolean, onChanged: () => void) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'failed' | ResumeHold | null>(null);
  async function act(action: LifecycleAction) {
    if (pending.current || disabled) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      if (action === 'restart') {
        const restarted = await restartCoordinator(card.session_id, projectId, card.note);
        setError(restarted === 'sent' || restarted === 'opened' ? null : restarted);
      } else {
        const ok = await factoryLaunch.coordinatorLifecycle?.({ project_id: projectId, session_id: card.session_id, ask_id: card.ask_id, action });
        setError(ok ? null : 'failed');
      }
    } catch { setError('failed'); }
    finally {
      pending.current = false;
      setBusy(false);
      onChanged();
    }
  }
  return { busy, error, act };
}

/* The checks a Replace click showed, as the sidecar stores them on the
   Replace (AcceptedChecks): desktop main starts the successor with exactly
   these. */
export function acceptedChecks(shown: ShownChecks, checkouts?: readonly CodexCheckout[]): AcceptedChecks {
  return {
    acknowledged_warnings: (shown.acknowledgedWarnings ?? []).map(check => ({ code: check.code, level: check.level,
      ...('detail' in check && check.detail !== undefined && { detail: check.detail }) })),
    skill_warning_revision: shown.skillWarningRevision ?? null,
    codex_checkouts: (checkouts ?? []).map(checkout => ({ path: checkout.path, base_ref: checkout.baseRef, include_copy: checkout.includeCopy })),
  };
}

/* Whether a Replace card asks for the click that accepts the checks: its
   offer, and a start that the launch checks held. */
function takesReplaceClick(card: CoordinatorLifecycle): boolean {
  return card.kind === 'coordinator_replace'
    && (card.stage === 'offer' || (card.stage === 'held' && card.hold?.code === REPLACE_HOLD_CHECKS));
}

/* Replace on an offer, and Replace anyway on a start a new warning held: the
   launch checks the successor would meet, read for the coordinator's harness
   as a start reads them, and one click that sends the checks it showed, on
   `replace` or `accept`. Desktop main then starts the successor from the
   note the old coordinator writes, with no other click. A shell that can't
   start one (`startsReplacements`) runs no checks, and the click stays off. */
export function useReplaceStart(card: CoordinatorLifecycle, projectId: string, harness: HostedHarness | null, disabled: boolean,
  onChanged: () => void) {
  const { t } = useTranslation('factory');
  const startsReplacements = factoryLaunch.startsReplacements?.() === true;
  const startable = takesReplaceClick(card) && startsReplacements && harness !== null;
  const action = card.stage === 'held' ? 'accept' : 'replace';
  const start = useHostedStart({
    projectId, flowAgent: 'coordinator', includeCopy: false, pick: { ...DEFAULT_START_PICK, harness: harness ?? 'claude_code' },
    ready: startable && !disabled, startable, failureMessage: t('coordinator.actionFailed'),
    onStart: async (_pick, _memory, _signal, _action, shown, checkouts) => {
      try {
        const ok = await factoryLaunch.coordinatorLifecycle?.({ project_id: projectId, session_id: card.session_id, ask_id: card.ask_id, action,
          accepted: acceptedChecks(shown, checkouts) });
        if (!ok) throw new Error('coordinator_lifecycle_refused');
        return null;
      } finally { onChanged(); }
    },
  });
  return { start, startsReplacements, label: t(start.gate === 'warned' ? 'coordinator.replaceAnyway' : 'coordinator.replace') };
}

/* Why a held Replace started nothing, when the launch checks didn't hold it:
   a failed launch's reason, when the hold names one this window knows. */
export function heldReplaceText(t: Translate, hold: ReplaceHold, harness: HostedHarness | null): string {
  return hold.code === 'launch_failed' && isOneOf(LAUNCH_FAILED_REASONS, hold.reason)
    ? t('coordinator.heldFailedReason', { reason: failedReason(hold.reason, harness ?? 'claude_code', t) })
    : t('coordinator.heldFailed');
}

/* The line of a Replace past its offer: what it does now, and what comes next. */
export function replaceStageText(t: Translate, card: CoordinatorLifecycle, harness: HostedHarness | null, now: number): { title: string; body: string | null } {
  if (card.stage === 'writing') return { title: t('coordinator.writingTitle'), body: t('coordinator.writing') };
  if (card.stage === 'starting') {
    return { title: t('coordinator.startingTitle'),
      body: card.note ? t('coordinator.startingBody', { time: dayLabel(card.note.written_at, now, currentLocale()) }) : null };
  }
  if (card.stage === 'held' && card.hold && card.hold.code !== REPLACE_HOLD_CHECKS) {
    return { title: heldReplaceText(t, card.hold, harness), body: t('coordinator.heldFailedBody') };
  }
  if (card.stage === 'held') return { title: t('coordinator.heldChecks'), body: null };
  return { title: t('coordinator.replaceTitle'), body: t('coordinator.replaceBody') };
}

/* Why Replace is offered, as its ask's proposal names it, or the general
   line when it names none. */
export function replaceReasonText(t: Translate, reason: ReplaceReason | null): string {
  return reason ? t('coordinator.replaceReasons.' + reason) : t('coordinator.contextFull');
}

/* Who wrote the coordinator's note and when: the agent the note names, as
   the snapshot names it in the project, or the coordinator. The card shows
   its two lines under each other; the Inbox's row draws them `inline`, in
   its line of text, with its own classes. */
export function CoordinatorNoteByline({ note, projectId, agentName, inline = false, className = 'm-0 text-xs text-ink-3',
  changedClassName = 'm-0 text-xs text-warning-text' }:
  { note: ResumeNote; projectId: string; agentName: string; inline?: boolean; className?: string; changedClassName?: string }) {
  const { t: agents } = useTranslation('factoryAgents');
  const snapshot = useInboxSnapshot();
  return <NoteByline note={note} inline={inline} className={className} changedClassName={changedClassName}
    writer={note.writer_name ? agentNameOf(agents, snapshot?.sessions ?? [], { name: note.writer_name, projectId }) : agentName} />;
}

/* Open its note: the coordinator's note in the Library, from the card or the Inbox's row. */
export function openCoordinatorNote(onOpenPage: OpenLibraryTab | undefined, note: ResumeNote | null, projectId: string, title: string) {
  if (note) onOpenPage?.({ id: note.page_id, projectId, title });
}

/* Open Terminal, beside why the coordinator's Terminal took nothing: on the
   card and on the Inbox's row. */
export function OpenHeldTerminal({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation('factory');
  return <Button type="button" size="sm" onClick={() => openFactoryAgentTerminal(sessionId)}>{t('asks.openTerminal')}</Button>;
}

interface Props {
  card: CoordinatorLifecycle;
  projectId: string;
  /* Why Replace is offered, from the Replace ask's proposal; null on a Restart card. */
  replaceReason: ReplaceReason | null;
  agentName: string;
  harness: HostedHarness | null;
  disabled: boolean;
  onOpenPage?: OpenLibraryTab;
  onChanged: () => void;
}

export function CoordinatorLifecycleCard({ card, projectId, replaceReason, agentName, harness, disabled, onOpenPage, onChanged }: Props) {
  const { t } = useTranslation('factory');
  const { t: agents } = useTranslation('factoryAgents');
  const now = useNow();
  const title = useId();
  const { busy, error, act } = useLifecycleAction(card, projectId, disabled, onChanged);
  const restart = card.kind === 'coordinator_restart';
  const replace = useReplaceStart(card, projectId, harness, disabled || busy, onChanged);
  const inactive = disabled || busy || replace.start.busy;
  const note = card.note;
  const paused = usePausedAgent(card.session_id);
  /* The Terminal took nothing, so Open Terminal takes Leave it stopped's
     place, and that goes in the ⋯ menu. Only a reconnect turns it off there:
     another click clears the error, which brings it back beside Restart. */
  const held = error !== null && error !== 'failed';
  const leave = { label: t(paused ? 'coordinator.leavePaused' : 'coordinator.leaveStopped'), disabled: inactive,
    offReason: t('asks.reconnecting'), onClick: () => { void act('cancel'); } };
  const stage = replaceStageText(t, card, harness, now);
  const clicks = takesReplaceClick(card);
  const openNote = onOpenPage && note && <Button type="button" size="sm" onClick={() => openCoordinatorNote(onOpenPage, note, projectId, agents('resumeNote.note'))}>
    {t('coordinator.openNote')}</Button>;
  return <section aria-labelledby={title} className="flex flex-col gap-1.5 rounded-card border border-solid border-line-2 bg-surface px-3.5 py-3">
    <span className="text-[11px] font-semibold text-ink-3">{restart ? t(paused ? 'coordinator.afterPaused' : 'coordinator.afterStopped') : replaceReasonText(t, replaceReason)}</span>
    <h3 id={title} className="m-0 text-[13.5px] font-semibold text-ink">{restart ? t('coordinator.restartTitle') : stage.title}</h3>
    {restart && card.stopped_at
      ? <p className="m-0 text-[12.5px] leading-normal text-ink-2" title={dateTitle(card.stopped_at, currentLocale())}>
        {t(paused ? 'coordinator.restartBodyPaused' : 'coordinator.restartBody', { time: dayLabel(card.stopped_at, now, currentLocale()) })}
      </p>
      : !restart && stage.body && <p className="m-0 text-[12.5px] leading-normal text-ink-2">{stage.body}</p>}
    {/* A Restart's note may be older than the stop, or edited since, so the
        card says who wrote it and when before the user restarts from it. */}
    {restart && note && <CoordinatorNoteByline note={note} projectId={projectId} agentName={agentName} />}
    {/* The Replace before this Restart started nothing, and why. */}
    {restart && card.replace_refused && <p role="status" className="m-0 text-xs text-warning-text">
      {t('coordinator.replaceRefused.' + card.replace_refused)}</p>}
    {clicks && (replace.startsReplacements ? <HostedStartNotes start={replace.start} agent={agentName} />
      : <p role="status" className="m-0 text-xs text-warning-text">{t('coordinator.replaceNeedsUpdate')}</p>)}
    {error && <p role="alert" className="m-0 text-sm text-danger">
      {error === 'failed' ? t('coordinator.actionFailed') : agents('resumeNote.held.' + error, { agent: agentName })}</p>}
    <div className="flex items-center justify-end gap-2 empty:hidden">
      {/* Leave it stopped and Keep this one close the offer: the stopped
          or paused coordinator stays as it is, and the running one goes on. */}
      {restart && <>
        <Button type="button" size="sm" variant="primary" disabled={inactive} onClick={() => { void act('restart'); }}>{t('userTerminal.restart')}</Button>
        {held ? <OpenHeldTerminal sessionId={card.session_id} />
          : <Button type="button" size="sm" disabled={leave.disabled} onClick={leave.onClick}>{leave.label}</Button>}
        <MoreMenu items={[held && leave, onOpenPage && { label: t('coordinator.openNote'), disabled: !note, offReason: t('coordinator.noNote'),
          onClick: () => openCoordinatorNote(onOpenPage, note, projectId, agents('resumeNote.note')) }]} />
      </>}
      {!restart && card.stage === 'offer' && <>
        <Button type="button" size="sm" variant="primary" disabled={inactive || !replace.start.canStart} aria-busy={replace.start.busy || undefined}
          onClick={() => { void replace.start.submit(); }}>{replace.label}</Button>
        <Button type="button" size="sm" disabled={inactive} onClick={() => { void act('cancel'); }}>{t('coordinator.keepThisOne')}</Button>
      </>}
      {/* A held start offers its note, then the one click that starts it again from that note. */}
      {!restart && card.stage === 'held' && <>
        {openNote}
        {clicks
          ? <Button type="button" size="sm" variant="primary" disabled={inactive || !replace.start.canStart} aria-busy={replace.start.busy || undefined}
            onClick={() => { void replace.start.submit(); }}>{replace.label}</Button>
          : <Button type="button" size="sm" variant="primary" disabled={inactive} aria-busy={busy || undefined}
            onClick={() => { void act('retry'); }}>{t('coordinator.retry')}</Button>}
      </>}
    </div>
  </section>;
}
