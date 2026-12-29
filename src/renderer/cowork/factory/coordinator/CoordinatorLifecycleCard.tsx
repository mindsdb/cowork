import { useId, useRef, useState } from 'react';
import type { CoordinatorLifecycle, HostedHarness } from '../../../../shared/factory-contract';
import { isHeldResume, type ContinueResult, type ResumeHold, type ResumeNote, type ResumePreview } from '../../../../shared/factory-resume';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { factoryLaunch } from '../../../platform/host';
import { clearDraft, getDraft, setDraft } from '../../lib/draftStore';
import Button from '../../components/ui/Button';
import { MoreMenu } from '../../components/ui/MoreMenu';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import type { ReplaceReason } from '../asks/types';
import { HostedStartNotes, useHostedStart } from '../start/HostedStartComposer';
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

export type LifecycleAction = 'restart' | 'replace' | 'cancel';

/* A Restart, Replace or Cancel on one Restart or Replace card. Cancel is
   Keep this one on a Replace, and Leave it stopped or Leave it paused on a
   Restart, and closes the offer. One runs at a time, a click while one runs does nothing, and
   one that fails sets `error` until the next: `failed`, or why the
   coordinator's Terminal took nothing. Restart restarts from the note
   the card shows: a newer note fails it (matchesNote). Each place that
   offers Restart or Replace acts through it. */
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
  storeKey: string;
  disabled: boolean;
  onOpenPage?: OpenLibraryTab;
  onChanged: () => void;
}

export function CoordinatorLifecycleCard({ card, projectId, replaceReason, agentName, harness, storeKey, disabled, onOpenPage, onChanged }: Props) {
  const { t } = useTranslation('factory');
  const { t: agents } = useTranslation('factoryAgents');
  const now = useNow();
  const title = useId();
  const { busy, error, act } = useLifecycleAction(card, projectId, disabled, onChanged);
  const restart = card.kind === 'coordinator_restart';
  const inactive = disabled || busy;
  const note = card.note;
  const paused = usePausedAgent(card.session_id);
  /* The Terminal took nothing, so Open Terminal takes Leave it stopped's
     place, and that goes in the ⋯ menu. Only a reconnect turns it off there:
     another click clears the error, which brings it back beside Restart. */
  const held = error !== null && error !== 'failed';
  const leave = { label: t(paused ? 'coordinator.leavePaused' : 'coordinator.leaveStopped'), disabled: inactive,
    offReason: t('asks.reconnecting'), onClick: () => { void act('cancel'); } };
  return <section aria-labelledby={title} className="flex flex-col gap-1.5 rounded-card border border-solid border-line-2 bg-surface px-3.5 py-3">
    <span className="text-[11px] font-semibold text-ink-3">{restart ? t(paused ? 'coordinator.afterPaused' : 'coordinator.afterStopped') : replaceReasonText(t, replaceReason)}</span>
    <h3 id={title} className="m-0 text-[13.5px] font-semibold text-ink">{t(restart ? 'coordinator.restartTitle' : 'coordinator.replaceTitle')}</h3>
    {restart && card.stopped_at
      ? <p className="m-0 text-[12.5px] leading-normal text-ink-2" title={dateTitle(card.stopped_at, currentLocale())}>
        {t(paused ? 'coordinator.restartBodyPaused' : 'coordinator.restartBody', { time: dayLabel(card.stopped_at, now, currentLocale()) })}
      </p>
      : <p className="m-0 text-[12.5px] leading-normal text-ink-2">{t(card.stage === 'writing' ? 'coordinator.writing' : 'coordinator.replaceBody')}</p>}
    {/* A Restart's note may be older than the stop, or edited since, so the
        card says who wrote it and when before the user restarts from it. */}
    {restart && note && <CoordinatorNoteByline note={note} projectId={projectId} agentName={agentName} />}
    {card.stage === 'review' && !restart && note && <ReplacementReview card={card} note={note} projectId={projectId}
      agentName={agentName} harness={harness} storeKey={storeKey} disabled={inactive} onChanged={onChanged} />}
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
        <Button type="button" size="sm" variant="primary" disabled={inactive} onClick={() => { void act('replace'); }}>{t('coordinator.replace')}</Button>
        <Button type="button" size="sm" disabled={inactive} onClick={() => { void act('cancel'); }}>{t('coordinator.keepThisOne')}</Button>
      </>}
    </div>
  </section>;
}

function ReplacementReview({ card, note, projectId, agentName, harness, storeKey, disabled, onChanged }:
  Omit<Props, 'onOpenPage' | 'replaceReason'> & { note: ResumeNote }) {
  const { t } = useTranslation('factory');
  const { t: agents } = useTranslation('factoryAgents');
  const [markdown, setMarkdown] = useState(note.markdown);
  const draftKey = JSON.stringify(['coordinator-replacement', storeKey, projectId, card.session_id, card.ask_id, note.page_id]);
  const [customLine, setCustomLine] = useState<string | null>(() => getDraft(draftKey) || null);
  const startLine = customLine ?? markdown;
  const [seenVersion, setSeenVersion] = useState(note.version);
  const [noteChanged, setNoteChanged] = useState(false);
  const [submitted, setSubmitted] = useState<{ version: number; markdown: string } | null>(null);
  if (seenVersion !== note.version) {
    const ownSave = note.writer_kind === 'user' && submitted?.version === note.version - 1 && submitted.markdown === note.markdown;
    setSeenVersion(note.version);
    setMarkdown(note.markdown);
    setNoteChanged(!ownSave);
  }
  const start = useHostedStart({
    projectId, flowAgent: 'coordinator', includeCopy: false, pick: { ...DEFAULT_START_PICK, harness: harness ?? 'claude_code' },
    ready: !!harness && !disabled && !!markdown.trim(), startable: !!harness, startLine, failureMessage: t('coordinator.actionFailed'),
    onStart: async (_pick, _memory, _signal, _action, checks, codexCheckouts) => {
      setNoteChanged(false);
      try {
        const preview = await factoryLaunch.previewStoppedAgent?.(card.session_id);
        if (!harness || !matchesNote(preview, projectId, card.session_id, note) || preview.agent.harness !== harness) throw new Error();
        const edits = note.markdown === markdown ? [] : [{ session_id: card.session_id, markdown }];
        setSubmitted(edits.length ? { version: note.version, markdown } : null);
        const result = await factoryLaunch.replaceCoordinator?.(card.session_id, preview.revision, edits, {
          project_id: projectId, ask_id: card.ask_id, start_line: startLine,
          launch: { harness, ...(checks.acknowledgedWarnings && { acknowledgedWarnings: checks.acknowledgedWarnings }),
            ...(checks.skillWarningRevision && { skillWarningRevision: checks.skillWarningRevision }),
            ...(codexCheckouts && { codexCheckouts }) },
        });
        if (result?.ok) { clearDraft(draftKey); return null; }
        if (openManual(result, card.session_id)) return null;
        if (result?.reason === 'launch_refused') return { ok: false, refusal: result.refusal };
        throw new Error();
      } finally { onChanged(); }
    },
  });
  const inactive = disabled || start.busy;
  return <>
    <CoordinatorNoteByline note={note} projectId={projectId} agentName={agentName} />
    {noteChanged && <p role="status" className="m-0 text-xs text-warning-text">{agents('resumeNote.stale')}</p>}
    <label className="flex flex-col gap-1 text-xs">{agents('resumeNote.note')}
      <textarea className="resume-note__textarea" value={markdown} rows={4} disabled={inactive}
        onChange={event => setMarkdown(event.target.value)} /></label>
    <label className="flex flex-col gap-1 text-xs">{agents('resumeNote.startLine')}
      <textarea className="resume-note__textarea" value={startLine} rows={3} disabled={inactive}
        onChange={event => {
          setCustomLine(event.target.value);
          setDraft(draftKey, event.target.value);
        }} /></label>
    <HostedStartNotes start={start} agent={agentName} servicePicks={false} />
    <Button type="button" size="sm" variant="primary" className="self-end" disabled={!start.canStart}
      onClick={() => { void start.submit(); }}>{start.gate === 'warned' ? t('launch.startAnyway') : agents('resumeNote.start')}</Button>
  </>;
}
