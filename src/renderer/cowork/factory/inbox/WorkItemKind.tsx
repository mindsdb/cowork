/*
 * A work item's kind of work. A fixed kind shows alone. Any other kind shows
 * with Change, which picks another: a draft's kind as it is, and a started
 * work item's kind as Start work's pick, which holds until the agent after
 * Start work starts. Only cowork-server's `set_agent_kind_pick`
 * (cowork/factory/work_items.py) leaves a started work item's kind unfixed,
 * so an unfixed kind on a started work item is Start work's pick. A sidecar
 * that predates `work_kind_fixed` sends none, and its kinds read as fixed.
 * A work item with no kind shows Change alone. Change never offers Fix my
 * PR, which only a Start that names a PR sets. On a started work item it
 * fixes the kind at once, and offers no PR review, which only a work item's
 * first agent runs. A closed work item's kind shows alone. It fills the
 * Properties card's Kind row, so Change is the kind itself, as Priority's
 * level is: it opens the kinds, and the project follows it.
 */
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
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

/* The last pick that failed: refused because the kind can no longer change,
   refused for another reason a resend gets again, or failed in a way a later
   try can fix, with the kind Retry sends. */
type KindFailure = { reason: 'fixed' } | { reason: 'refused' } | { reason: 'unanswered'; kind: WorkKind };

/* A pick a later try can fix: one that never got the sidecar's answer, or
   that the sidecar failed to answer. Any other answer, such as a 404 for a
   work item combined into another, comes again on a resend. */
function retryable(error: unknown): boolean {
  return !(error instanceof WorkItemPatchError) || error.status >= 500;
}

export function WorkItemKind({ item, project }: WorkItemKindProps) {
  const { t } = useTranslation('factoryInbox');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [failed, setFailed] = useState<KindFailure | null>(null);
  const text = useRef<HTMLSpanElement>(null);
  /* Whether Change held the focus as it went away: the row's text takes it,
     so a Change that fixes the kind leaves the focus in the row. */
  const changeHadFocus = useRef(false);
  const changeButton = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => { changeHadFocus.current = button.ownerDocument.activeElement === button; };
  }, []);

  async function pick(kind: WorkKind) {
    if (running.current) return;
    /* The kind the work item has already: nothing changes, so nothing is sent. */
    if (kind === item.work_kind) {
      setFailed(null);
      return;
    }
    running.current = true;
    setBusy(true);
    try {
      await patchWorkItem(item.id, { work_kind: kind });
      setFailed(null);
    } catch (error) {
      if (error instanceof WorkItemPatchError && error.status === 409 && error.code === WORK_KIND_FIXED) setFailed({ reason: 'fixed' });
      else setFailed(retryable(error) ? { reason: 'unanswered', kind } : { reason: 'refused' });
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  const kind = item.work_kind;
  const started = item.state !== 'draft';
  const label = kind ? t('workKinds.' + kind) : null;
  const open = item.state === 'draft' || item.state === 'in_progress';
  const changeable = open && (!kind || item.work_kind_fixed === false);
  useLayoutEffect(() => {
    if (changeable || !changeHadFocus.current) return;
    changeHadFocus.current = false;
    text.current?.focus();
  }, [changeable]);
  /* PR review needs a work item that hasn't started, and Fix my PR the Start
     that names its PR, so the menu offers neither where the sidecar refuses
     it. The work item's own kind stays in the list. */
  const choices = WORK_KINDS.filter(entry => entry === kind || (entry !== 'pr_fix' && (!started || entry !== 'pr_review')));
  const icon = kind && <Icon of={WORK_KIND_ICONS[kind]} size={14} className="factory-wi-props__icon" />;
  if (!changeable) {
    return <>{icon}<span ref={text} tabIndex={-1} className="factory-wi-props__text">{[label, project].filter(Boolean).join(' · ')}</span></>;
  }
  const shown = label ? (started ? t('kind.pickedByStartWork', { kind: label }) : label) : t('kind.change');
  /* While a pick is sent, Change keeps the focus: a browser drops the focus
     of a disabled button. Its menu still opens, with every kind off. */
  return <span className="factory-wi-kind">
    <span className="factory-wi-kind__line">
      <Menu ariaLabel={t('fields.workKind')} align="start"
        trigger={<button ref={changeButton} type="button" className="factory-wi-props__edit factory-wi-kind__change" aria-disabled={busy || undefined}
          title={t('kind.change')} aria-label={t('kind.named', { kind: shown })}>
          {icon}<span className="factory-wi-props__text">{shown}</span>
        </button>}
        items={choices.map(entry => ({
          id: entry,
          label: t('workKinds.' + entry),
          aria: { role: 'menuitemradio', 'aria-checked': entry === kind },
          disabled: busy,
          onClick: () => { void pick(entry); },
        }))} />
      {project && <span className="factory-wi-props__text factory-wi-kind__project">· {project}</span>}
    </span>
    {failed && <span role="alert" className="inline-flex flex-wrap items-center gap-1.5">
      {failed.reason === 'fixed' ? t('kind.fixed') : t('selection.failed', { titles: item.title })}
      {failed.reason === 'unanswered' && <Button size="xxs" disabled={busy} onClick={() => { void pick(failed.kind); }}>{t('selection.retry')}</Button>}
    </span>}
  </span>;
}
