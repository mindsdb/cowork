import type { ResumeNote } from '../../../../shared/factory-resume';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { Tooltip } from '../../components/ui/Tooltip';
import { dateTitle, dayLabel } from '../inbox/inboxLabels';
import { useNow } from '../inbox/useNow';

interface Props {
  note: ResumeNote;
  /* The agent "Written by" names for a note its session wrote, as the screen names that agent. */
  writer: string;
  /* Adds the note's version, as the resume popover does. */
  version?: boolean;
  /* Draws both lines as spans inside a line of text, as the Inbox's Restart row does. */
  inline?: boolean;
  /* The two lines' classes; the resume popover's by default. */
  className?: string;
  changedClassName?: string;
}

/*
 * Who last wrote a resume note and when, "Written by Coordinator · today,
 * 11:05 AM", with the full date and time on hover, and "Changed since the
 * stop" under it when someone edited the note after its agent stopped. The
 * resume popover and the coordinator's Restart and Replace cards show it, so
 * a changed note reads the same in each. Its hover hints are the app's own,
 * beside the words, as macOS can draw a native title at the window's top
 * left.
 */
export function NoteByline({ note, writer, version = false, inline = false, className = 'resume-note__byline',
  changedClassName = 'resume-note__changed' }: Props) {
  const { t } = useTranslation('factoryAgents');
  const now = useNow();
  const locale = currentLocale();
  const Line = inline ? 'span' : 'p';
  /* The session that wrote it, by its own name, where the line names its agent. */
  return <>
    <Tooltip content={note.writer_kind === 'session' ? note.writer_name : null} side="top" align="start"><Line className={className}>
      {note.writer_kind === 'external' ? t('resumeNote.outside') : note.writer_kind === 'user' ? t('resumeNote.byYou')
        : t('resumeNote.writtenBy', { writer })}
      {' · '}<Tooltip content={dateTitle(note.written_at, locale)} side="top" align="start">
        <time dateTime={note.written_at}>{dayLabel(note.written_at, now, locale)}</time>
      </Tooltip>
      {version && <>{' · '}{t('resumeNote.version', { version: note.version })}</>}
    </Line></Tooltip>
    {note.changed_since_stop && <Line className={changedClassName}>{t('resumeNote.changed')}</Line>}
  </>;
}
