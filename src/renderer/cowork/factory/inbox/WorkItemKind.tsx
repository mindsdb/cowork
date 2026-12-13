/*
 * A work item's kind of work. A fixed kind shows alone. Any other kind shows
 * with Change, which picks another: a draft's kind as it is, and a started
 * work item's kind as Start work's pick, which holds until the agent after
 * Start work starts. A work item with no kind shows Change alone. Change on a
 * started work item fixes the kind at once, and offers no PR review, which
 * only a work item's first agent runs. A closed work item's kind shows alone.
 * It fills the Properties card's Kind row, so Change is the kind itself, as
 * Priority's level is: it opens the kinds, and the project follows it.
 */
import { useRef, useState } from 'react';
import { WORK_KIND_FIXED, WORK_KINDS, type WorkKind } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Menu from '../../components/ui/Menu';
import { Icon } from '../../components/ui/Icon';
import { WORK_KIND_ICONS } from '../parts/kindIcons';
import { patchWorkItem, WorkItemPatchError, type WorkItem } from '../workItems';

export interface WorkItemKindProps {
  item: WorkItem;
  project?: string;
}

/* The last pick that failed: one the sidecar refused because the kind can no
   longer change, or one a retry can send again. */
type KindFailure = { refused: true } | { refused: false; kind: WorkKind };

export function WorkItemKind({ item, project }: WorkItemKindProps) {
  const { t } = useTranslation('factoryInbox');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [failed, setFailed] = useState<KindFailure | null>(null);

  async function pick(kind: WorkKind) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await patchWorkItem(item.id, { work_kind: kind });
      setFailed(null);
    } catch (error) {
      const refused = error instanceof WorkItemPatchError && error.status === 409 && error.code === WORK_KIND_FIXED;
      setFailed(refused ? { refused: true } : { refused: false, kind });
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  const kind = item.work_kind;
  const started = item.state !== 'draft';
  const label = kind ? t('workKinds.' + kind) : null;
  const open = item.state === 'draft' || item.state === 'in_progress';
  const changeable = open && (!kind || !item.work_kind_fixed);
  const choices = started ? WORK_KINDS.filter(entry => entry !== 'pr_review') : WORK_KINDS;
  const icon = kind && <Icon of={WORK_KIND_ICONS[kind]} size={14} className="factory-wi-props__icon" />;
  if (!changeable) {
    return <>{icon}<span className="factory-wi-props__text">{[label, project].filter(Boolean).join(' · ')}</span></>;
  }
  const shown = label ? (started ? t('kind.pickedByStartWork', { kind: label }) : label) : t('kind.change');
  return <>
    <Menu ariaLabel={t('kind.menu')} align="start"
      trigger={<button type="button" className="factory-wi-props__edit factory-wi-kind" disabled={busy}
        title={t('kind.change')} aria-label={t('fields.kind') + ': ' + shown}>
        {icon}<span className="factory-wi-props__text">{shown}</span>
      </button>}
      items={choices.map(entry => ({
        id: entry,
        label: t('workKinds.' + entry),
        aria: { role: 'menuitemradio', 'aria-checked': entry === kind },
        onClick: () => { void pick(entry); },
      }))} />
    {project && <span className="factory-wi-props__text factory-wi-kind__project">· {project}</span>}
    {failed && <span role="alert" className="inline-flex items-center gap-1.5">
      {failed.refused ? t('kind.fixed') : t('selection.failed', { titles: item.title })}
      {!failed.refused && <Button size="xxs" disabled={busy} onClick={() => { void pick(failed.kind); }}>{t('selection.retry')}</Button>}
    </span>}
  </>;
}
