import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Popover } from '@base-ui/react/popover';
import { ChevronDown, X } from 'lucide-react';
import type { ResumeEdit, ResumeHold, ResumePreview, ResumeTarget } from '../../../../shared/factory-resume';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { useNativeOverlay } from '../../lib/nativeOverlay';
import { agentNameOf } from '../agents/agentNames';
import { AskText } from '../asks/AskText';
import { agentTitle } from '../agents/agentsLabels';
import { dateTitle, dayLabel } from '../inbox/inboxLabels';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { useNow } from '../inbox/useNow';
import { NoteByline } from './NoteByline';
import { editedMarkdown, noteFields } from './resumeNoteFields';
import './resume-note.css';
import { popupPadding } from '../../components/ui/popupPadding';

export type Notice = 'stale' | 'unavailable' | 'wrongWriter';
/* Why the last Resume typed nothing, and whose Terminal held it: the agent's, or its coordinator's. */
export interface Held {
  readonly reason: ResumeHold;
  readonly target: ResumeTarget;
}
interface Props {
  anchor: HTMLElement | null;
  /* The agent's title from the button that opened the note, while no preview names it. */
  agentName?: string;
  preview: ResumePreview | null;
  /* The sessions that rest after a pause (pausedSessions). */
  paused: ReadonlySet<string>;
  notice?: Notice;
  held?: Held;
  busy: boolean;
  onClose: () => void;
  onOpenTerminal: (sessionId: string) => void;
  onConfirm: (edits: ResumeEdit[]) => void;
}

/* A note's text as its readers see it, under the note's own heading. A note
   taller than the fold shows its start with the cut edge faded, and Details
   under it shows the rest in place, since the popover's body scrolls. The
   wrapper stays in every state, so a field's editor inside it keeps focus
   when the fold comes or goes. While the note is edited, it never folds. */
function NoteFold({ headingId, editing, text, children }: {
  headingId: string; editing: boolean; text: string; children: ReactNode;
}) {
  const { t } = useTranslation('factoryAgents');
  const box = useRef<HTMLDivElement>(null);
  const buttonId = useId();
  const textId = useId();
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const folded = !editing && !open;
  useEffect(() => {
    const node = box.current;
    if (!node || !folded) return undefined;
    const measure = () => setCut(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    return () => observer.disconnect();
  }, [folded, text]);
  const foldable = !editing && (open || cut);
  return <>
    <div ref={box} id={textId} className={'resume-note__fold' + (folded ? ' is-folded' : '') + (folded && cut ? ' is-cut' : '')}>
      {children}
    </div>
    {foldable && <button type="button" id={buttonId} className="resume-note__details" aria-expanded={open} aria-controls={textId}
      aria-labelledby={`${buttonId} ${headingId}`} onClick={() => setOpen(value => !value)}>
      {t('resumeNote.details')}<ChevronDown size={13} aria-hidden="true" />
    </button>}
  </>;
}

/* The `resumeNote` key of a target's title: how it came to rest, and when. */
function restTitle(state: ResumeTarget['state'], coordinator: boolean, paused: boolean): string {
  if (state === 'interrupted') return 'interrupted';
  if (state === 'done') return 'ended';
  if (coordinator) return paused ? 'coordinatorPaused' : 'coordinatorStopped';
  return paused ? 'paused' : 'stopped';
}

function TargetNote({ target, first, paused, markdown, staged, editing, canEdit, busy, onEdit, onFinish }: {
  target: ResumeTarget; first: boolean; paused: boolean; markdown: string; staged: boolean;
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
  const title = restTitle(target.state, first, paused);
  const closeEdit = (value?: string) => {
    onFinish(value);
    requestAnimationFrame(() => editButton.current?.focus());
  };
  return <section className="resume-note__section" aria-labelledby={heading}>
    <div className="resume-note__top">
      <h3 id={heading} title={dateTitle(target.stopped_at, i18n.language)}>{t('resumeNote.' + title, { agent: name, time })}</h3>
      {note && canEdit && <Button ref={editButton} variant="link"
        aria-label={t('resumeNote.editLabel', { agent: name })} onClick={() => { setValues(fields.map(f => f.value)); onEdit(); }}>
        {t('resumeNote.edit')}
      </Button>}
    </div>
    {note ? <>
      <NoteByline note={note} version writer={!note.writer_name || note.writer_name === target.name ? name
        : agentNameOf(t, snapshot?.sessions ?? [], { name: note.writer_name })} />
      {target.replacement && <p className="resume-note__explain">{t('resumeNote.replacement')}</p>}
      {start && <p className="resume-note__byline">{t('resumeNote.startLine')}</p>}
      <NoteFold headingId={heading} editing={editing} text={markdown}><dl className="resume-note__fields">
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
              : <div className="resume-note__text"><AskText text={field.value} headingShift={3} /></div>}</dd>
          </div>;
        })}
      </dl></NoteFold>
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

export function ResumeNotePopover({ anchor, agentName, preview, paused, notice, held, busy, onClose, onOpenTerminal, onConfirm }: Props) {
  const { t } = useTranslation('factoryAgents');
  const headingId = useId();
  const closeButton = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  useNativeOverlay(true);
  const name = preview ? agentTitle(t, preview.agent) : agentName;
  const heading = name ? t('agent.resumeAgent', { ns: 'factory', agent: name }) : t('agent.resume', { ns: 'factory' });
  const status = held ? t('resumeNote.held.' + held.reason, { agent: agentTitle(t, held.target) }) : notice && t('resumeNote.' + notice);
  const targets = preview?.coordinator ? [preview.coordinator, preview.agent] : preview ? [preview.agent] : [];
  const missingStartLine = targets.some(target => !target.note && (target.replacement || target.state === 'done') && !edits[target.session_id]?.trim());
  return <Popover.Root open onOpenChange={(open, details) => {
    if (!open && !busy && (preview || status || details.reason === 'escape-key')) onClose();
  }}>
    <Popover.Portal>
      <Popover.Positioner anchor={anchor ?? document.body} side="bottom" align="end" sideOffset={5} collisionPadding={popupPadding(12)}
        className="resume-note__positioner">
        <Popover.Popup className="resume-note" aria-labelledby={headingId} role="dialog" initialFocus={closeButton}
          finalFocus={() => anchor?.isConnected ? anchor : true}>
          <header className="resume-note__head"><h2 id={headingId}>{heading}</h2>
            <button ref={closeButton} className="resume-note__close" type="button" aria-label={t('resumeNote.close')}
              disabled={busy} onClick={onClose}><X size={16} /></button>
          </header>
          <div className="resume-note__body">
            {status && <p className="resume-note__status" role="alert">{status}</p>}
            {!preview && !status && <p className="resume-note__status" role="status">{t('resumeNote.loading')}</p>}
            {targets.map(target => <TargetNote key={target.session_id} target={target} first={target === preview?.coordinator} paused={paused.has(target.session_id)}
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
          {(preview || held) && <footer className="resume-note__foot">
            {held && <Button size="sm" disabled={busy} onClick={() => onOpenTerminal(held.target.session_id)}>
              {t('asks.openTerminal', { ns: 'factory' })}</Button>}
            {preview && <Button variant="primary" size="sm" disabled={busy || !!editing || missingStartLine}
              onClick={() => onConfirm(Object.entries(edits).map(([session_id, markdown]) => ({ session_id, markdown })))}>
              {preview.coordinator ? t('resumeNote.resumePair') : preview.agent.replacement ? t('resumeNote.start') : t('agent.resume', { ns: 'factory' })}
            </Button>}
          </footer>}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}
