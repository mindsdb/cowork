import { useTranslation } from '../../../lib/i18n';
import { Input, Textarea } from '../../components/ui/Input';
import { priorityLabel } from '../inbox/inboxLabels';
import type { LinearTicketDraft, LinearWrite } from './types';

/** Show exactly what the window is being asked to write, including the unsaved edits shared by its copies of the card. */
export function LinearWritePreview({ write, draft, edit, disabled }: {
  write: LinearWrite;
  draft?: LinearTicketDraft;
  edit: (draft: LinearTicketDraft) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation('factory');
  const { t: inbox } = useTranslation('factoryInbox');
  const keepLines = 'm-0 whitespace-pre-wrap break-words';
  return <>
    <div className="factory-ask__linear-preview grid min-w-0 gap-2">
      {write.kind === 'ticket' && <>
        <p className="factory-ask__quiet">{t('asks.linear.teamPriority', { team: write.team,
          priority: priorityLabel(inbox, write.priority) ?? inbox('selection.noPriority') })}</p>
        {draft ? <>
          <label className="grid gap-1">{t('asks.linear.title')}
            <Input value={draft.title} onChange={title => edit({ ...draft, title })} disabled={disabled} />
          </label>
          <label className="grid gap-1">{t('asks.linear.description')}
            <Textarea rows={7} value={draft.description} onChange={description => edit({ ...draft, description })} disabled={disabled} />
          </label>
        </> : <>
          <strong className={keepLines}>{write.title}</strong>
          <p className={keepLines}>{write.description}</p>
        </>}
      </>}
      {write.kind === 'sub_issues' && <>
        <p className="factory-ask__quiet">{t('asks.linear.target', { team: write.team, issue: write.parent })}</p>
        <ul className="grid gap-2">{write.parts.map(part => <li key={part.label}>
          <strong className={keepLines}>{part.label} · {part.title}</strong>
          <p className={keepLines}>{part.description}</p>
        </li>)}</ul>
      </>}
      {write.kind === 'update' && <>
        <p className="factory-ask__quiet">{t('asks.linear.target', { team: write.team, issue: write.issue })}</p>
        <ul className="grid gap-2">{write.changes.map((change, index) => <li key={index}>
          <strong>{t('asks.linear.' + change.label)}</strong>
          <dl className="grid grid-cols-[auto_1fr] gap-x-2">
            <dt>{t('asks.linear.before')}</dt><dd className={keepLines}>{change.before || t('asks.linear.empty')}</dd>
            <dt>{t('asks.linear.after')}</dt><dd className={keepLines}>{change.after || t('asks.linear.empty')}</dd>
          </dl>
        </li>)}</ul>
      </>}
    </div>
    {write.kind === 'ticket' && <p className="factory-ask__quiet">{t('asks.linear.waits')}</p>}
  </>;
}
