/*
 * The row under a work item's title: its priority and its due date as two
 * outlined chips that edit them, then its kind of work and its project as one
 * gray line, where WorkItemKind changes the kind. The chips edit this one
 * work item with the same write the selection bar's Priority menu and due
 * form use.
 */
import { useEffect, useRef, useState } from 'react';
import { Calendar, ChevronDown } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Input from '../../components/ui/Input';
import Menu from '../../components/ui/Menu';
import { patchWorkItem, type WorkItem } from '../workItems';
import { PRIORITIES, usePageAction } from '../keys/workItemActions';
import { PriorityMark } from './PriorityMark';
import { priorityLabel } from './inboxLabels';
import { WorkItemKind } from './WorkItemKind';

type Patch = { priority: WorkItem['priority'] } | { due: string | null };

function dueDate(due: string, locale: string): string {
  return new Date(due + 'T00:00:00').toLocaleDateString(locale, { month: 'short', day: 'numeric' });
}

export function WorkItemChips({ item, projectName, navigationActive }: { item: WorkItem; projectName?: string; navigationActive?: boolean }) {
  const { t, i18n } = useTranslation('factoryInbox');
  const [dateOpen, setDateOpen] = useState(false);
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [failed, setFailed] = useState<Patch | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  function openDate(open: boolean) {
    setDate(item.due ?? '');
    setDateOpen(open);
  }
  usePageAction('priority', item.id, navigationActive, () => { if (!busy) setMenuOpen(true); });
  usePageAction('due', item.id, navigationActive, () => { if (!busy) openDate(true); });

  async function apply(patch: Patch) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setDateOpen(false);
    try {
      await patchWorkItem(item.id, patch);
      setFailed(null);
    } catch {
      setFailed(patch);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  /* While the Priority menu is open, a level's digit picks it, as the menu's
     hints say: 1 to 4 for Urgent to Low, 0 for No priority. */
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const level = PRIORITIES.find(candidate => String(candidate) === event.key);
      if (level === undefined) return;
      event.preventDefault();
      setMenuOpen(false);
      void apply({ priority: level });
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  });

  const priority = priorityLabel(t, item.priority) ?? t('selection.noPriority');
  const due = item.due ? t('row.due', { date: dueDate(item.due, i18n.language) }) : t('selection.setDue');
  const project = projectName ?? item.project_id;
  return <div className="grid gap-2">
    <div className="flex flex-wrap items-center gap-2">
      <Menu ariaLabel={t('selection.priority')} align="start" open={menuOpen} onOpenChange={setMenuOpen}
        trigger={<Button size="sm" disabled={busy} title={t('selection.setPriority') + ' (P)'} aria-keyshortcuts="P">
          <PriorityMark priority={item.priority} />{priority}<ChevronDown aria-hidden size={14} />
        </Button>}
        items={PRIORITIES.map(level => ({
          id: String(level),
          icon: <PriorityMark priority={level} />,
          label: level === 0 ? t('selection.noPriority') : t('priority.' + level),
          hint: String(level),
          aria: { role: 'menuitemradio', 'aria-checked': level === item.priority },
          onClick: () => { void apply({ priority: level }); },
        }))} />
      <Button size="sm" disabled={busy} title={t('selection.setDue') + ' (D)'} aria-keyshortcuts="D" aria-expanded={dateOpen}
        onClick={() => openDate(!dateOpen)}>
        <Calendar aria-hidden size={13} className="text-ink-3" />{due}<ChevronDown aria-hidden size={14} />
      </Button>
      {/* With no kind, the project comes first and Change follows it. */}
      <span className="inline-flex flex-wrap items-center gap-1.5 text-[12.5px] text-ink-3" data-work-item-line="">
        {item.work_kind ? <><WorkItemKind item={item} />{project && <>{' '}<span>· {project}</span></>}</>
          : <>{project && <><span>{project}</span>{' '}</>}<WorkItemKind item={item} /></>}
      </span>
    </div>
    {dateOpen && <form className="flex flex-wrap items-center gap-2" onSubmit={event => {
      event.preventDefault();
      if (date) void apply({ due: date });
    }}>
      <Input type="date" size="sm" className="w-44" value={date} onChange={setDate} aria-label={t('selection.due')} />
      <Button type="submit" size="sm" disabled={!date}>{t('selection.apply')}</Button>
      {item.due && <Button size="sm" variant="subtle" onClick={() => { void apply({ due: null }); }}>{t('selection.clearDue')}</Button>}
    </form>}
    {failed && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
      {t('priority' in failed ? 'selection.priority' : 'selection.due')} · {t('selection.failed', { titles: item.title })}
      <Button size="sm" disabled={busy} onClick={() => { void apply(failed); }}>{t('selection.retry')}</Button>
    </div>}
  </div>;
}
