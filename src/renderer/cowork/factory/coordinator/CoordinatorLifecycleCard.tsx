import { useId, useRef, useState } from 'react';
import type { CoordinatorLifecycle } from '../../../../shared/factory-contract';
import type { ResumeNote, ResumePreview } from '../../../../shared/factory-resume';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { factoryLaunch } from '../../../platform/host';
import Button from '../../components/ui/Button';
import { clockTime } from '../inbox/inboxLabels';
import type { OpenLibraryTab } from '../library/LibraryPage';
import '../resume/resume-note.css';

function matchesNote(preview: ResumePreview | null | undefined, projectId: string, sessionId: string, note: ResumeNote | null): preview is ResumePreview {
  return !!preview && preview.coordinator === null && preview.agent.project_id === projectId && preview.agent.session_id === sessionId
    && preview.agent.flow_agent === 'coordinator' && preview.agent.state === 'stopped'
    && preview.agent.note?.page_id === note?.page_id && preview.agent.note?.version === note?.version;
}

/** Restart and a direct message both continue the stopped conversation. */
export async function restartCoordinator(id: string, projectId: string, note: ResumeNote | null, prompt?: string) {
  const preview = await factoryLaunch.previewStoppedAgent?.(id);
  if (!matchesNote(preview, projectId, id, note) || preview.agent.replacement) return false;
  const result = prompt === undefined ? await factoryLaunch.continueStoppedAgent?.(id, preview.revision, [])
    : await factoryLaunch.promptStoppedCoordinator?.(id, preview.revision, prompt);
  return result?.ok === true;
}

interface Props {
  card: CoordinatorLifecycle;
  projectId: string;
  agentName: string;
  disabled: boolean;
  onOpenPage?: OpenLibraryTab;
  onChanged: () => void;
}

export function CoordinatorLifecycleCard({ card, projectId, agentName, disabled, onOpenPage, onChanged }: Props) {
  const { t } = useTranslation('factory');
  const { t: agents } = useTranslation('factoryAgents');
  const title = useId();
  const [markdown, setMarkdown] = useState(card.note?.markdown ?? '');
  const [startLine, setStartLine] = useState(markdown);
  const [customStart, setCustomStart] = useState(false);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const restart = card.kind === 'coordinator_restart';
  const inactive = disabled || busy;
  const note = card.note;
  async function act(action: 'restart' | 'start' | 'replace' | 'cancel') {
    if (pending.current || disabled) return;
    pending.current = true;
    setBusy(true);
    setError(false);
    try {
      let ok: boolean | undefined;
      if (action === 'restart') {
        ok = await restartCoordinator(card.session_id, projectId, note);
      } else if (action === 'start') {
        const preview = await factoryLaunch.previewStoppedAgent?.(card.session_id);
        if (note && matchesNote(preview, projectId, card.session_id, note)) {
          const edits = note.markdown === markdown ? [] : [{ session_id: card.session_id, markdown }];
          const result = await factoryLaunch.replaceCoordinator?.(card.session_id, preview.revision, edits,
            { project_id: projectId, ask_id: card.ask_id, start_line: startLine });
          ok = result?.ok;
        }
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
      ? <p className="m-0 text-[12.5px] leading-normal text-ink-2">{t('coordinator.restartBody', { time: clockTime(card.stopped_at, currentLocale()) })}</p>
      : <p className="m-0 text-[12.5px] leading-normal text-ink-2">{t(card.stage === 'writing' ? 'coordinator.writing' : 'coordinator.replaceBody')}</p>}
    {card.stage === 'review' && !restart && note && <>
      <p className="m-0 text-xs text-ink-3">{note.writer_kind === 'external' ? agents('resumeNote.outside')
        : note.writer_kind === 'user' ? agents('resumeNote.byYou') : agents('resumeNote.writtenBy', { writer: note.writer_name ?? agentName })}
        {' · '}<time dateTime={note.written_at}>{new Date(note.written_at).toLocaleString(currentLocale())}</time></p>
      <label className="flex flex-col gap-1 text-xs">{agents('resumeNote.note')}
        <textarea className="resume-note__textarea" value={markdown} rows={4} disabled={inactive} onChange={event => {
          setMarkdown(event.target.value);
          if (!customStart) setStartLine(event.target.value);
        }} /></label>
      <label className="flex flex-col gap-1 text-xs">{agents('resumeNote.startLine')}
        <textarea className="resume-note__textarea" value={startLine} rows={3} disabled={inactive} onChange={event => {
          setCustomStart(true);
          setStartLine(event.target.value);
        }} /></label>
    </>}
    {error && <p role="alert" className="m-0 text-sm text-danger">{t('coordinator.actionFailed')}</p>}
    <div className="flex flex-wrap items-center justify-end gap-2">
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
      {!restart && card.stage === 'review' &&
        <Button type="button" size="sm" variant="primary" disabled={inactive || !note || !markdown.trim() || !startLine.trim()} onClick={() => { void act('start'); }}>{agents('resumeNote.start')}</Button>}
    </div>
  </section>;
}
