/*
 * A work item's kind of work. A fixed kind shows alone. Any other kind shows
 * with Change, which picks another: a draft's kind as it is, and a started
 * work item's kind as Start work's pick, which holds until the agent after
 * Start work starts. A work item with no kind shows Change alone. Change on a
 * started work item fixes the kind at once, and offers no PR review, which
 * only a work item's first agent runs. A closed work item's kind shows alone.
 * The work item's project follows the kind, and Change follows both.
 */
import { useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { WORK_KIND_FIXED, WORK_KINDS, type WorkKind } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Menu from '../../components/ui/Menu';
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
  return <span className="inline-flex flex-wrap items-center gap-1.5">
    {label && <span>{changeable && started ? t('kind.pickedByStartWork', { kind: label }) : label}</span>}
    {label && project && ' '}
    {project && <span>{label ? '· ' + project : project}</span>}
    {(label || project) && changeable && ' '}
    {changeable && <Menu ariaLabel={t('kind.menu')} align="start"
      trigger={<Button size="sm" disabled={busy}>{t('kind.change')}<ChevronDown aria-hidden size={14} /></Button>}
      items={choices.map(entry => ({
        id: entry,
        label: t('workKinds.' + entry),
        aria: { role: 'menuitemradio', 'aria-checked': entry === kind },
        onClick: () => { void pick(entry); },
      }))} />}
    {failed && <span role="alert" className="inline-flex items-center gap-1.5">
      {failed.refused ? t('kind.fixed') : t('selection.failed', { titles: item.title })}
      {!failed.refused && <Button size="xxs" disabled={busy} onClick={() => { void pick(failed.kind); }}>{t('selection.retry')}</Button>}
    </span>}
  </span>;
}
