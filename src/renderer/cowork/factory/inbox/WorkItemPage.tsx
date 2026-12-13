/*
 * A work item's page, opened from a row in the side bar or in Work items. It
 * runs across the main area: the title, a chip row that edits the priority and
 * the due date, the open asks and errors as rows, the description in its box,
 * the rest of the asks, the agents, and then
 * Details, folded, with the rest of the Inbox design's Appendix A.2 fields in
 * their order, each shown only when it holds a value.
 */
import { useState, type ReactNode } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { shortWorkItemId } from '../../../../shared/factory-worktree';
import { PageHeader } from '../../components/collection';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { Collapsible } from '../../components/ui/Collapsible';
import { copyText } from '../../lib/clipboard';
import { WorkItemDescription, type OpenLibraryTab } from '../library/LibraryPage';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import type { InboxEntry } from './inboxModel';
import type { InboxLoad } from './useFactoryInbox';
import { dayLabel, sideBarTime, stateLabel, stepLabel } from './inboxLabels';
import { WorkItemAgents } from './WorkItemAgents';
import { useWorkItemActions } from '../keys/workItemActions';
import { WorkItemTitle } from './WorkItemTitle';
import { WorkItemChips } from './WorkItemChips';
import { useNow } from './useNow';
import { SafeCodeExternalLink } from '../../code/SafeCodeExternalLink';

const LINK_FOCUS_CLASS = 'underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm';
const LINK_CLASS = 'text-accent ' + LINK_FOCUS_CLASS;
/* A value that copies itself: the row's own text, with no button frame,
   underlined on hover and focus as the links are, in the code font. */
const COPY_VALUE_CLASS = 'border-0 bg-transparent p-0 cursor-pointer text-start select-text font-mono text-[12px] text-ink-2 ' + LINK_FOCUS_CLASS;

export interface WorkItemPageProps {
  entry: InboxEntry | undefined;
  /* The Inbox's load, for a page opened before the Inbox has loaded. */
  load?: Pick<InboxLoad, 'loading' | 'failed' | 'snapshot' | 'fileRead' | 'retry'>;
  /* Titles of other work items, for Combined from. */
  titleOf: (id: string) => string | undefined;
  projectName?: (id: string) => string | undefined;
  onOpenPage?: OpenLibraryTab;
  navigationActive?: boolean;
  visible?: boolean;
  connected?: boolean;
  /* Cowork's composer catalog, which names an Anton agent's model
     (WorkItemAgents), or undefined when the host has none. */
  models: readonly ModelPickerSource[] | undefined;
  /* The open asks and errors, one row each, under the chips. */
  asks?: ReactNode;
  children?: ReactNode;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="grid grid-cols-[10rem_1fr] gap-3 py-1.5">
    <dt className="text-ink-3">{label}</dt>
    <dd className="m-0 min-w-0 break-words text-ink">{children}</dd>
  </div>;
}

function Lines({ items }: { items: ReactNode[] }) {
  return <ul className="m-0 p-0 list-none grid gap-1">{items.map((item, index) => <li key={index}>{item}</li>)}</ul>;
}

/* A value that a click copies, followed by "Copied" or the failure, as a
   hand-off's start line Copy says it. Keyed by its value where it is used,
   so a new value drops the old line. */
function CopyValue({ value }: { value: string }) {
  const { t } = useTranslation('chat');
  const [status, setStatus] = useState<'' | 'copied' | 'copyFailed'>('');
  return <>
    <button type="button" className={COPY_VALUE_CLASS} title={t('turnActions.copy')}
      onClick={async () => setStatus(await copyText(value) ? 'copied' : 'copyFailed')}>{value}</button>
    {status && <span role="status" className="ms-2 text-ink-3">{t('turnActions.' + status)}</span>}
  </>;
}

export function WorkItemPage({ entry, load, titleOf, projectName, onOpenPage, navigationActive, visible, connected, models, asks, children }: WorkItemPageProps) {
  const { t, i18n } = useTranslation('factoryInbox');
  const lifecycle = useWorkItemActions();
  const now = useNow();
  const locale = i18n.language;
  if (!entry) {
    const failed = load?.failed && !load.snapshot;
    const title = load?.loading ? t('load.loading') : failed ? t('load.error') : t('page.missing');
    return <div className="w-full">
      <PageHeader title={title} />
      {failed && <div className="px-8"><Alert variant="danger" role="alert"
        actions={<Button size="sm" variant="subtle" onClick={load.retry}>{t('load.retry')}</Button>}>{t('load.error')}</Alert></div>}
    </div>;
  }
  const { item } = entry;
  const step = stepLabel(t, entry);
  const time = sideBarTime(t, entry, now, locale);
  const doneParts = item.parts.filter(part => part.state === 'done' || part.state === 'merged').length;
  const fields: [string, ReactNode][] = [
    [t('fields.id'), <CopyValue key={item.id} value={item.id} />],
    [t('fields.kind'), item.item_type === 'todo' ? t('fields.todo') : t('fields.workItem')],
    [t('fields.state'), stateLabel(t, entry, now, locale)],
    [t('fields.flowStep'), step && [step, time].filter(Boolean).join(' · ')],
    [t('fields.sources'), item.sources.length > 0 && <Lines items={item.sources.map(source =>
      <SafeCodeExternalLink value={source.url} className={LINK_CLASS}>{source.ref}</SafeCodeExternalLink>)} />],
    [t('fields.repositories'), item.repositories.length > 0 && <Lines items={item.repositories.map(repo =>
      t('fields.repoFrom', { repo: repo.repo, branch: repo.base_branch }))} />],
    [t('fields.branch'), item.branch && <CopyValue key={item.branch} value={item.branch} />],
    [t('fields.parts'), item.parts.length > 0 && <>
      <p className="m-0">{t('fields.partsDone', { done: doneParts, total: item.parts.length })}</p>
      <Lines items={item.parts.map(part => [part.label, part.behavior, t('partStates.' + part.state), part.ticket_ref]
        .filter(Boolean).join(' · '))} />
    </>],
    [t('fields.prs'), item.prs.length > 0 && <Lines items={item.prs.map(pr =>
      t('fields.prLine', { repo: pr.repo, number: pr.number, state: t('prStates.' + pr.state), ci: t('ciStates.' + pr.ci) }))} />],
    [t('fields.openAsks'), entry.asks.length > 0 && String(entry.asks.length)],
    [t('fields.combinedFrom'), item.combined_from.length > 0 && <Lines items={item.combined_from.map(id => titleOf(id) ?? shortWorkItemId(id))} />],
    [t('fields.created'), <Lines items={[
      t('fields.createdUpdated', { created: dayLabel(item.created_at, now, locale), updated: dayLabel(item.updated_at, now, locale) }),
      ...(item.origin?.url ? [<>{t('fields.capturedFrom')} <SafeCodeExternalLink value={item.origin.url} className={LINK_CLASS}>{item.origin.url}</SafeCodeExternalLink></>] : []),
    ]} />],
    [t('fields.mode'), t('modes.' + item.mode)],
  ];
  return <article className="w-full min-h-0 flex-1 flex flex-col">
    <WorkItemTitle item={item} navigationActive={navigationActive} onSaved={load?.retry} />
    <div className="px-8 pb-8 flex flex-col gap-6 min-h-0 flex-1 overflow-y-auto select-text">
      <div className="flex flex-col gap-3">
        <WorkItemChips item={item} navigationActive={navigationActive} projectName={projectName?.(item.project_id)} />
        {item.pending_close && <div><Button size="sm" onClick={() => {
          const act = item.state === 'dropped' ? lifecycle.drop : lifecycle.close;
          act?.([item.id]);
        }}>{t(item.pending_close === 'merge' ? 'lifecycle.reviewChecks' : 'lifecycle.reviewCleanup')}</Button></div>}
        {asks}
        {item.notes_page_id && <WorkItemDescription notesPageId={item.notes_page_id} fileRead={load?.fileRead} onOpenPage={onOpenPage} navigationActive={navigationActive} visible={visible} connected={connected} />}
      </div>
      {children}
      <WorkItemAgents agents={entry.agents} models={models} />
      <Collapsible title={<>{t('page.details')}<span className="ms-2 text-ink-4">{t('page.detailsSummary')}</span></>}>
        <dl className="m-0 text-sm">
          {fields.filter(([, value]) => value !== null && value !== undefined && value !== false && value !== '')
            .map(([label, value]) => <Field key={label} label={label}>{value}</Field>)}
        </dl>
      </Collapsible>
    </div>
  </article>;
}
