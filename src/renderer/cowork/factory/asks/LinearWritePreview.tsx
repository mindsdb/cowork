/*
 * What a Linear card asks to write, in full. LinearWritePreview is the text
 * to read: a ticket's text, the parts' sub-issues under their parent, or an
 * update's changes, with the lines that a description's change removes and
 * adds marked. It scrolls on its own once it runs long (ScrollBox), so no
 * part or change is cut without a sign of it. LinearTicketForm takes its
 * place while the user edits the ticket. History's Details shows the same
 * preview of a closed ask.
 */
import { useId } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { LINEAR_DESCRIPTION_MAX_CHARS, LINEAR_TITLE_MAX_CHARS } from '../../../../shared/factory-contract';
import Button from '../../components/ui/Button';
import { Input, Textarea } from '../../components/ui/Input';
import { priorityLabel } from '../inbox/inboxLabels';
import { overLimit } from './askDrafts';
import { passageDiff, type PassageSide } from './passageDiff';
import { ScrollBox } from './ScrollBox';
import type { LinearChange, LinearTicketDraft, LinearWrite } from './types';

type LinearTicketWrite = Extract<LinearWrite, { kind: 'ticket' }>;
type LinearPartsWrite = Extract<LinearWrite, { kind: 'sub_issues' }>;

/* The text's own line breaks stay. The preview's rule in ask-cards.css
   breaks a word that is longer than the line. */
const KEEP_LINES = 'm-0 whitespace-pre-wrap';

/* "Northwind · ENG", or the key alone where Linear didn't give the name. */
function teamName({ team, team_name: name }: LinearWrite): string {
  return name ? name + ' · ' + team : team;
}

function TeamPriorityLine({ write }: { write: LinearTicketWrite | LinearPartsWrite }) {
  const { t } = useTranslation('factory');
  const { t: inbox } = useTranslation('factoryInbox');
  return <p className="factory-ask__quiet m-0">{t('asks.linear.teamPriority', { team: teamName(write),
    priority: priorityLabel(inbox, write.priority) ?? inbox('selection.noPriority') })}</p>;
}

/* Each line ends in its own break, so a blank line keeps its height. */
function Lines({ lines }: { lines: readonly string[] }) {
  if (!lines.length) return null;
  return <span className="block">{lines.map(line => line + '\n').join('')}</span>;
}

/* One side of a description's change. Its own lines stand under the word
   that says what happens to them, so the mark reads without its color. */
function MarkedPassage({ side, added }: { side: PassageSide; added: boolean }) {
  const { t } = useTranslation('factory');
  const Changed = added ? 'ins' : 'del';
  return <>
    <Lines lines={side.start} />
    {side.changed.length > 0 && <Changed className="factory-ask__linear-changed">
      <span className="factory-ask__linear-mark">{t(added ? 'asks.linear.added' : 'asks.linear.removed')}</span>
      <Lines lines={side.changed} />
    </Changed>}
    <Lines lines={side.end} />
  </>;
}

/* A relation reads as a sentence under Added or Removed. A status or a
   passage reads as Before and After, where a side with no words reads None. */
function ChangeLines({ change }: { change: LinearChange }) {
  const { t } = useTranslation('factory');
  const list = 'm-0 grid grid-cols-[auto_1fr] gap-x-2';
  if (change.label === 'relation') {
    return <dl className={list}>
      <dt>{t(change.action === 'add' ? 'asks.linear.added' : 'asks.linear.removed')}</dt>
      <dd className={KEEP_LINES}>{t('asks.linear.relations.' + change.type, { left: change.left, right: change.right })}</dd>
    </dl>;
  }
  const passage = change.label === 'description' ? passageDiff(change.before, change.after) : null;
  return <dl className={list}>{(['before', 'after'] as const).map(side => <div key={side} className="contents">
    <dt>{t('asks.linear.' + side)}</dt>
    <dd className={KEEP_LINES}>{!change[side].trim() ? t('asks.linear.empty')
      : passage ? <MarkedPassage side={passage[side]} added={side === 'after'} /> : change[side]}</dd>
  </div>)}</dl>;
}

/** `label` names the scrolling box, and is the card's heading. An approved
 * ticket shows the text that was published, with the user's edits. */
export function LinearWritePreview({ write, label, workItem }: { write: LinearWrite; label: string; workItem?: string }) {
  const { t } = useTranslation('factory');
  const shown = write.kind === 'ticket' ? write.published ?? write : null;
  return <ScrollBox label={label} className="factory-ask__linear-preview" frameClassName="factory-ask__linear-frame" text={JSON.stringify(write)}>
    <div className="grid min-w-0 gap-2">
      {write.kind === 'ticket' && shown && <>
        <TeamPriorityLine write={write} />
        <strong className={KEEP_LINES}>{shown.title}</strong>
        <p className={KEEP_LINES}>{shown.description}</p>
      </>}
      {write.kind === 'sub_issues' && <>
        <strong>{t('asks.linear.subIssuesOf', { issue: write.parent })}{workItem && ' · ' + workItem}</strong>
        <TeamPriorityLine write={write} />
        <ul className="factory-ask__sub-issues grid gap-2">{write.parts.map(part => <li key={part.label} className={KEEP_LINES}>
          <strong>{part.label} · {part.title}{/\p{Sentence_Terminal}$/u.test(part.title.trimEnd()) ? '' : '.'}</strong>{' '}{part.description}
        </li>)}</ul>
      </>}
      {write.kind === 'update' && <>
        <p className="factory-ask__quiet m-0">{t('asks.linear.target', { team: teamName(write), issue: write.issue })}</p>
        <ul className="grid gap-2">{write.changes.map((change, index) => <li key={index}>
          <strong>{t('asks.linear.' + change.label)}</strong>
          <ChangeLines change={change} />
        </li>)}</ul>
      </>}
    </div>
  </ScrollBox>;
}

export function linearTicketLimits(draft: LinearTicketDraft | null) {
  return {
    titleTooLong: draft !== null && overLimit(draft.title, LINEAR_TITLE_MAX_CHARS),
    descriptionTooLong: draft !== null && overLimit(draft.description, LINEAR_DESCRIPTION_MAX_CHARS),
  };
}

/** The line of a ticket's card whose User story changed under the user's own
 * text. Create waits until the user keeps their text or takes the User
 * story's, so the ticket never drops that change unseen. */
export function TicketBehindNotice({ disabled, onKeep, onTakeStory }: { disabled: boolean; onKeep: () => void; onTakeStory: () => void }) {
  const { t } = useTranslation('factory');
  return <div role="alert" className="factory-ask__ticket-behind">
    <p>{t('asks.linear.behind')}</p>
    <Button size="sm" disabled={disabled} onClick={onKeep}>{t('asks.linear.keepMine')}</Button>
    <Button size="sm" disabled={disabled} onClick={onTakeStory}>{t('asks.linear.storyText')}</Button>
  </div>;
}

/** The ticket's two fields, whose unsaved text every copy of the card shares.
 * While an answer sends, they keep the focus and take no edits. */
export function LinearTicketForm({ write, draft, edit, disabled, sending, titleTooLong, descriptionTooLong, descriptionRequired }: {
  write: LinearTicketWrite;
  draft: LinearTicketDraft;
  edit: (draft: LinearTicketDraft) => void;
  disabled: boolean;
  sending: boolean;
  titleTooLong: boolean;
  descriptionTooLong: boolean;
  descriptionRequired?: boolean;
}) {
  const { t } = useTranslation('factory');
  const id = useId();
  const field = (tooLong: boolean, limitId: string) => ({
    disabled, readOnly: sending, 'aria-busy': sending || undefined,
    'aria-invalid': tooLong || undefined, 'aria-describedby': tooLong ? limitId : undefined,
  });
  return <div className="factory-ask__linear-preview grid min-w-0 gap-2">
    <TeamPriorityLine write={write} />
    <label className="grid gap-1">{t('asks.linear.title')}
      <Input value={draft.title} onChange={title => edit({ title, description: draft.description })} {...field(titleTooLong, id + '-title-limit')} />
    </label>
    {titleTooLong && <p role="alert" id={id + '-title-limit'}>{t('asks.linear.titleLimit', { limit: LINEAR_TITLE_MAX_CHARS })}</p>}
    <label className="grid gap-1">{t('asks.linear.description')}
      <Textarea rows={7} value={draft.description} onChange={description => edit({ title: draft.title, description })}
        {...field(descriptionTooLong, id + '-description-limit')} required={descriptionRequired}
        aria-invalid={descriptionTooLong || (descriptionRequired && !draft.description.trim()) || undefined} />
    </label>
    {descriptionTooLong && <p role="alert" id={id + '-description-limit'}>
      {t('asks.linear.descriptionLimit', { limit: LINEAR_DESCRIPTION_MAX_CHARS })}</p>}
  </div>;
}
