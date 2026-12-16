import { useId, useRef, useState } from 'react';
import type { CoordinatorLifecycle, HostedHarness } from '../../../../shared/factory-contract';
import type { ContinueResult, ResumeNote, ResumePreview } from '../../../../shared/factory-resume';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { factoryLaunch } from '../../../platform/host';
import { clearDraft, getDraft, setDraft } from '../../lib/draftStore';
import Button from '../../components/ui/Button';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import { HostedStartNotes, useHostedStart } from '../start/HostedStartComposer';
import { DEFAULT_START_PICK } from '../start/StartPicks';
import { dateTitle, dayLabel } from '../inbox/inboxLabels';
import { agentNameOf } from '../agents/agentNames';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { useNow } from '../inbox/useNow';
import type { OpenLibraryTab } from '../library/LibraryPage';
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

/** Restart and a direct message both continue the stopped conversation. */
export async function restartCoordinator(id: string, projectId: string, note: ResumeNote | null, prompt?: string): Promise<'sent' | 'opened' | 'failed'> {
  const preview = await factoryLaunch.previewStoppedAgent?.(id);
  if (!matchesNote(preview, projectId, id, note) || preview.agent.replacement) return 'failed';
  const result = prompt === undefined ? await factoryLaunch.continueStoppedAgent?.(id, preview.revision, [])
    : await factoryLaunch.promptStoppedCoordinator?.(id, preview.revision, prompt);
  if (openManual(result, id)) return 'opened';
  return result?.ok ? 'sent' : 'failed';
}

interface Props {
  card: CoordinatorLifecycle;
  projectId: string;
  agentName: string;
  harness: HostedHarness | null;
  storeKey: string;
  disabled: boolean;
  onOpenPage?: OpenLibraryTab;
  onChanged: () => void;
}

export function CoordinatorLifecycleCard({ card, projectId, agentName, harness, storeKey, disabled, onOpenPage, onChanged }: Props) {
  const { t } = useTranslation('factory');
  const { t: agents } = useTranslation('factoryAgents');
  const now = useNow();
  const title = useId();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const restart = card.kind === 'coordinator_restart';
  const inactive = disabled || busy;
  const note = card.note;
  async function act(action: 'restart' | 'replace' | 'cancel') {
    if (pending.current || disabled) return;
    pending.current = true;
    setBusy(true);
    setError(false);
    try {
      let ok: boolean | undefined;
      if (action === 'restart') {
        ok = (await restartCoordinator(card.session_id, projectId, note)) !== 'failed';
      } else {
        ok = await factoryLaunch.coordinatorLifecycle?.({ project_id: projectId, session_id: card.session_id, ask_id: card.ask_id, action });
      }
      setError(!ok);
    } catch { setError(true); }
    finally {
      pending.current = false;
      setBusy(false);
      onChanged();
    }
  }
  return <section aria-labelledby={title} className="flex flex-col gap-1.5 rounded-card border border-solid border-line-2 bg-surface px-3.5 py-3">
    <span className="text-[11px] font-semibold text-ink-3">{t(restart ? 'coordinator.afterStopped' : 'coordinator.contextFull')}</span>
    <h3 id={title} className="m-0 text-[13.5px] font-semibold text-ink">{t(restart ? 'coordinator.restartTitle' : 'coordinator.replaceTitle')}</h3>
    {restart && card.stopped_at
      ? <p className="m-0 text-[12.5px] leading-normal text-ink-2" title={dateTitle(card.stopped_at, currentLocale())}>
        {t('coordinator.restartBody', { time: dayLabel(card.stopped_at, now, currentLocale()) })}
      </p>
      : <p className="m-0 text-[12.5px] leading-normal text-ink-2">{t(card.stage === 'writing' ? 'coordinator.writing' : 'coordinator.replaceBody')}</p>}
    {card.stage === 'review' && !restart && note && <ReplacementReview card={card} note={note} projectId={projectId}
      agentName={agentName} harness={harness} storeKey={storeKey} disabled={inactive} onChanged={onChanged} />}
    {error && <p role="alert" className="m-0 text-sm text-danger">{t('coordinator.actionFailed')}</p>}
    <div className="flex flex-wrap items-center justify-end gap-2 empty:hidden">
      {restart && <>
        <Button type="button" size="sm" variant="primary" disabled={inactive} onClick={() => { void act('restart'); }}>{t('userTerminal.restart')}</Button>
        <Button type="button" size="sm" disabled={!note || !onOpenPage} onClick={() => {
          if (note) onOpenPage?.({ id: note.page_id, projectId, title: agents('resumeNote.note') }, false);
        }}>{t('coordinator.openNote')}</Button>
      </>}
      {!restart && card.stage === 'offer' && <>
        <Button type="button" size="sm" variant="primary" disabled={inactive} onClick={() => { void act('replace'); }}>{t('coordinator.replace')}</Button>
        <Button type="button" size="sm" disabled={inactive} onClick={() => { void act('cancel'); }}>{agents('resumeNote.cancel')}</Button>
      </>}
    </div>
  </section>;
}

function ReplacementReview({ card, note, projectId, agentName, harness, storeKey, disabled, onChanged }:
  Omit<Props, 'onOpenPage'> & { note: ResumeNote }) {
  const { t } = useTranslation('factory');
  const { t: agents } = useTranslation('factoryAgents');
  const snapshot = useInboxSnapshot();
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
    <p className="m-0 text-xs text-ink-3">{note.writer_kind === 'external' ? agents('resumeNote.outside')
      : note.writer_kind === 'user' ? agents('resumeNote.byYou') : agents('resumeNote.writtenBy', { writer: note.writer_name
        ? agentNameOf(agents, snapshot?.sessions ?? [], { name: note.writer_name, projectId }) : agentName })}
      {' · '}<time dateTime={note.written_at}>{new Date(note.written_at).toLocaleString(currentLocale())}</time></p>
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
    <HostedStartNotes start={start} agent={agentName} />
    <Button type="button" size="sm" variant="primary" className="self-end" disabled={!start.canStart}
      onClick={() => { void start.submit(); }}>{start.gate === 'warned' ? t('launch.startAnyway') : agents('resumeNote.start')}</Button>
  </>;
}
