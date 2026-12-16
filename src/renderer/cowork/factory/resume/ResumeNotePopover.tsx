import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { X } from 'lucide-react';
import type { ResumeEdit, ResumePreview, ResumeTarget } from '../../../../shared/factory-resume';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { useNativeOverlay } from '../../lib/nativeOverlay';
import { agentNameOf } from '../agents/agentNames';
import { agentTitle } from '../agents/agentsLabels';
import { dateTitle, dayLabel } from '../inbox/inboxLabels';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { useNow } from '../inbox/useNow';
import { editedMarkdown, noteFields } from './resumeNoteFields';
import './resume-note.css';

export type Notice = 'stale' | 'unavailable' | 'wrongWriter';
interface Props {
  anchor: HTMLElement | null;
  preview: ResumePreview | null;
  notice?: Notice;
  busy: boolean;
  onClose: () => void;
  onConfirm: (edits: ResumeEdit[]) => void;
}

function TargetNote({ target, first, markdown, staged, editing, canEdit, busy, onEdit, onFinish }: {
  target: ResumeTarget; first: boolean; markdown: string; staged: boolean;
  editing: boolean; canEdit: boolean; busy: boolean; onEdit: () => void; onFinish: (value?: string) => void;
}) {
  const { t, i18n } = useTranslation('factoryAgents');
  const now = useNow();
  const snapshot = useInboxSnapshot();
  const name = agentTitle(t, target);
  const note = target.note;
  const heading = useId();
  const editButton = useRef<HTMLButtonElement>(null);
  const firstInput = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (editing) firstInput.current?.focus(); }, [editing]);
  const fields = useMemo(() => noteFields(markdown), [markdown]);
  const [values, setValues] = useState<string[]>([]);
  const start = target.replacement || target.state === 'done';
  const time = dayLabel(target.stopped_at, now, i18n.language);
  const title = target.state === 'interrupted' ? 'interrupted' : target.state === 'done' ? 'ended' : first ? 'coordinatorStopped' : 'stopped';
  const closeEdit = (value?: string) => {
    onFinish(value);
    requestAnimationFrame(() => editButton.current?.focus());
  };
  return <section className="resume-note__section" aria-labelledby={heading}>
    <div className="resume-note__top">
      <h3 id={heading} title={dateTitle(target.stopped_at, i18n.language)}>{t('resumeNote.' + title, { agent: name, time })}</h3>
      {note && canEdit && <button ref={editButton} type="button" className="resume-note__edit"
        aria-label={t('resumeNote.editLabel', { agent: name })} onClick={() => { setValues(fields.map(f => f.value)); onEdit(); }}>
        {t('resumeNote.edit')}
      </button>}
    </div>
    {note ? <>
      <p className="resume-note__byline" title={note.writer_kind === 'session' ? note.writer_name ?? undefined : undefined}>
        {note.writer_kind === 'external' ? t('resumeNote.outside') : note.writer_kind === 'user' ? t('resumeNote.byYou')
          : t('resumeNote.writtenBy', { writer: !note.writer_name || note.writer_name === target.name ? name
            : agentNameOf(t, snapshot?.sessions ?? [], { name: note.writer_name }) })}
        {' · '}<time dateTime={note.written_at} title={dateTitle(note.written_at, i18n.language)}>
          {dayLabel(note.written_at, now, i18n.language)}
        </time>{' · '}{t('resumeNote.version', { version: note.version })}
      </p>
      {note.changed_since_stop && <p className="resume-note__changed">{t('resumeNote.changed')}</p>}
      {target.replacement && <p className="resume-note__explain">{t('resumeNote.replacement')}</p>}
      {start && <p className="resume-note__byline">{t('resumeNote.startLine')}</p>}
      <dl className="resume-note__fields">
        {fields.map((field, index) => {
          const label = heading + '-' + field.key;
          if (!editing && !field.value.trim()) return null;
          return <div className={field.key === 'note' ? 'resume-note__raw' : undefined} key={field.key}>
            <dt className={field.key === 'note' ? 'sr-only' : undefined} id={label}>{t('resumeNote.' + field.key)}</dt>
            <dd>{editing
              ? <textarea aria-labelledby={label} rows={field.key === 'note' ? 5 : 2}
                  ref={index === 0 ? firstInput : undefined}
                  value={values[index] ?? ''} onChange={e => {
                    const value = e.target.value;
                    setValues(previous => previous.map((entry, i) => i === index ? value : entry));
                  }} />
              : field.value}</dd>
          </div>;
        })}
      </dl>
      {editing && <div className="resume-note__actions">
        <Button size="xs" onClick={() => closeEdit()}>{t('resumeNote.cancel')}</Button>
        <Button size="xs" disabled={values.every(value => !value.trim())}
          onClick={() => closeEdit(editedMarkdown(markdown, fields, values))}>{t('resumeNote.save')}</Button>
      </div>}
      {staged && !editing && <p className="resume-note__byline">{t('resumeNote.staged')}</p>}
    </> : <>
      <p className="resume-note__byline">{t('resumeNote.noNote')}</p>
      {start && <label className="resume-note__byline">{t('resumeNote.startLine')}
        <textarea rows={3} value={markdown} disabled={busy} onChange={event => onFinish(event.target.value)} />
      </label>}
    </>}
  </section>;
}

export function ResumeNotePopover({ anchor, preview, notice, busy, onClose, onConfirm }: Props) {
  const { t } = useTranslation('factoryAgents');
  const headingId = useId();
  const closeButton = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  useNativeOverlay(true);
  const heading = preview ? t('agent.resumeAgent', { ns: 'factory', agent: agentTitle(t, preview.agent) })
    : t('agent.resume', { ns: 'factory' });
  const targets = preview?.coordinator ? [preview.coordinator, preview.agent] : preview ? [preview.agent] : [];
  const missingStartLine = targets.some(target => !target.note && (target.replacement || target.state === 'done') && !edits[target.session_id]?.trim());
  return <Popover.Root open onOpenChange={(open, details) => {
    if (!open && !busy && (preview || notice || details.reason === 'escape-key')) onClose();
  }}>
    <Popover.Portal>
      <Popover.Positioner anchor={anchor ?? document.body} side="bottom" align="end" sideOffset={5} collisionPadding={12}
        className="resume-note__positioner">
        <Popover.Popup className="resume-note" aria-labelledby={headingId} role="dialog" initialFocus={closeButton}
          finalFocus={() => anchor?.isConnected ? anchor : true}>
          <header className="resume-note__head"><h2 id={headingId}>{heading}</h2>
            <button ref={closeButton} className="resume-note__close" type="button" aria-label={t('resumeNote.close')}
              disabled={busy} onClick={onClose}><X size={16} /></button>
          </header>
          <div className="resume-note__body">
            {notice && <p className="resume-note__status" role="alert">{t('resumeNote.' + notice)}</p>}
            {!preview && !notice && <p className="resume-note__status" role="status">{t('resumeNote.loading')}</p>}
            {targets.map(target => <TargetNote key={target.session_id} target={target} first={target === preview?.coordinator}
              markdown={edits[target.session_id] ?? target.note?.markdown ?? ''} staged={target.session_id in edits}
              editing={editing === target.session_id} busy={busy || !!editing} canEdit={!editing && !busy} onEdit={() => setEditing(target.session_id)}
              onFinish={value => {
                if (value !== undefined) setEdits(previous => {
                  const next = { ...previous };
                  if (value === target.note?.markdown) delete next[target.session_id];
                  else next[target.session_id] = value;
                  return next;
                });
                setEditing(null);
              }} />)}
          </div>
          {preview && <footer className="resume-note__foot">
            <Button variant="primary" size="sm" disabled={busy || !!editing || missingStartLine}
              onClick={() => onConfirm(Object.entries(edits).map(([session_id, markdown]) => ({ session_id, markdown })))}>
              {preview.coordinator ? t('resumeNote.resumePair') : preview.agent.replacement ? t('resumeNote.start') : t('agent.resume', { ns: 'factory' })}
            </Button>
          </footer>}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}
