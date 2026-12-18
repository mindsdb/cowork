/*
 * A work item's page, opened from a row in the side bar or in Work items, in
 * Linear's layout. A title row names the work item, its ticket, its agent
 * count and its state once, with the Manual / Auto switch (WorkItemMode),
 * the Remind me later bell and More at its end (Rename, sign-off by hand,
 * Remind me later, Combine, Close and Drop). Under it, Auto's note and a
 * failed switch's line, then a reminded work item's chip and Clear
 * reminder.
 * Under them, the Overview, Activity and History view pills, with the cards'
 * toggle at the row's end, and a stale load's line, which every view shows.
 *
 * Under those rows the page is two halves of 50% each, with no maximum, and
 * each scrolls on its own. The views change the left half only: Overview
 * shows the Description card, with a label over each block an agent added
 * and an Edit or Done link on its head, whose editor fills the half, or a
 * muted line when the work item has no Description; Activity shows the
 * timeline, with the work item's past events and comments, a to-do's
 * included (useWorkItemHistory); History lists the work item's closed asks
 * and your answers, from every agent, newest first, as the agent page's
 * History tab does. Overview stays mounted on the other views, so an edit
 * in the Description survives the switch.
 *
 * The right half shows, on every view, what waits on you (the account line,
 * the sign-off's line, the open asks, then the Start card or a Draft's "No
 * agent yet." frame from WorkItemControls), then the agents under a group bar
 * per state, then the Findings card and the cards Properties, Steps, Time and
 * cost and Activity, in columns of at least 360px, then Details, folded,
 * with the fields the cards don't show. The Activity view drops the Activity
 * card, and the toggle hides those four cards alone. P and D open Priority
 * and Due, showing the cards and the Properties card first when either is
 * hidden. A page under 900px wide is one column: what waits on you, the
 * left half, the agents, the cards, then Details (work-item-page.css). The
 * page holds its parts in that order, so focus and a screen reader meet them
 * as the narrow page draws them; the wide page places what waits on you at
 * the top of the right half.
 */
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import { Bell, Info } from 'lucide-react';
import type { MenuItem } from '../../components/ui/Menu';
import { useTranslation } from '../../../lib/i18n';
import { AnswerHistoryList } from '../asks/AnswerHistory';
import type { FactoryAsk } from '../asks/types';
import { useAnswerHistory } from '../asks/useAnswerHistory';
import { agentTitle } from '../agents/agentsLabels';
import type { StartCatalog } from '../start/StartPicks';
import { shortWorkItemId } from '../../../../shared/factory-worktree';
import { PageHeader } from '../../components/collection';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { Collapsible } from '../../components/ui/Collapsible';
import { Icon } from '../../components/ui/Icon';
import { copyText } from '../../lib/clipboard';
import { accountInitials } from '../../lib/accountUser';
import { useAccountUser } from '../../hooks/useAccountUser';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import { usePageAction, useWorkItemActions } from '../keys/workItemActions';
import { useWorkItemFrameCounts } from '../asks/workItemChanges';
import { WorkItemDescription, type DescriptionFrame, type OpenLibraryTab } from '../library/LibraryPage';
import { PanelCard, PillsRow, standingWordsKey, StateDot, ViewPill, type DotState } from '../parts';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import {
  canMoveWorkItem, canRemindWorkItem, isOpenWorkItem, type EntryStanding, type InboxAgent, type InboxEntry,
} from './inboxModel';
import { duration, remindedWhen, retainedLabel } from './inboxLabels';
import { REMIND_ANCHOR_ATTRIBUTE } from './WorkItemRemindHost';
import { workItemFileRead, workItemPagesRead, type InboxLoad } from './useFactoryInbox';
import { WorkItemAgents, type OpenAgent } from './WorkItemAgents';
import { WorkItemFindings, type OpenFinding } from './WorkItemFindings';
import { ActivityList, ActivityView, agentName } from './WorkItemActivity';
import {
  AccountLine, CloseCard, DraftStartFrame, NoticeLine, RemindLaterButton, StartCard, TicketDueLine, WorkItemMoreMenu, startSubject,
  useWorkItemControlCalls,
  type WorkItemControl,
} from './WorkItemControls';
import { CostCard, StepsCard } from './WorkItemPanel';
import { WorkItemModeLine, WorkItemModeSwitch, useWorkItemMode } from './WorkItemMode';
import { WorkItemProperties, type PropertyRequest } from './WorkItemProperties';
import { WorkItemTitle, type WorkItemTitleHandle } from './WorkItemTitle';
import { createSavedStartOpeners, SavedStartFrameContext, type SavedStartFrame } from './savedStartFrame';
import { useAccountLine } from './useAccountLine';
import { useNow } from './useNow';
import { useDescriptionChanges, useWorkItemPages } from './useWorkItemReads';
import { useHeldWhileHidden } from '../workspace/workspaceViewContext';
import { useWorkItemHistory } from './useWorkItemHistory';
import { closeCard, currentAgent, showsDraftFrame, signOffAgent, startCard, waitsForTicket } from './workItemControlView';
import { WorkItemPlanLine } from './WorkItemPlanLine';
import {
  activityEntries, agentGroups, costSummary, creatorAgent, stepRows, ticketSource, versionAgent, workItemFindings, type ActivityFilter,
  type BlockLabel, type DescriptionChange,
} from './workItemView';
import { SafeCodeExternalLink } from '../../code/SafeCodeExternalLink';
import './work-item-page.css';
import './new-and-reminded.css';

const LINK_FOCUS_CLASS = 'underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm';
const LINK_CLASS = 'text-accent ' + LINK_FOCUS_CLASS;
/* A value that copies itself: the row's own text, with no button frame,
   underlined on hover and focus as the links are, in the code font. */
const COPY_VALUE_CLASS = 'border-0 bg-transparent p-0 cursor-pointer text-start select-text font-mono text-[12px] text-ink-2 ' + LINK_FOCUS_CLASS;

/* How many of the newest Activity entries the Activity card shows. */
export const ACTIVITY_CARD_ENTRIES = 3;

/* The title row's state: the entry's standing, with its dot. */
const STANDING_DOTS: Readonly<Record<EntryStanding, DotState>> = {
  needs_you: 'needs_you', in_progress: 'working', idle: 'idle', todos: 'idle', done: 'done', dropped: 'stopped', combined: 'stopped',
};

export interface WorkItemPageProps {
  entry: InboxEntry | undefined;
  /* The Inbox's load, for a page opened before the Inbox has loaded, and the
     stream's state that the timeline's reads follow. */
  load?: Pick<InboxLoad, 'loading' | 'failed' | 'snapshot' | 'fileRead' | 'retry'> & Partial<Pick<InboxLoad, 'live' | 'workItemChanges' | 'libraryWrites'>>;
  /* Titles of other work items, for Combined from. */
  titleOf: (id: string) => string | undefined;
  projectName?: (id: string) => string | undefined;
  onOpenPage?: OpenLibraryTab;
  /* Opens an agent's page in this pane, or with `otherPane` in the other,
     on its Terminal with `terminal`. Absent: the agent opens in the active
     pane through the workspace's agent event. */
  onOpenAgent?: (sessionId: string, options: { terminal: boolean; otherPane: boolean }) => void;
  /* Goes back a step, from a page whose work item didn't load or is missing. */
  onBack?: () => void;
  navigationActive?: boolean;
  visible?: boolean;
  connected?: boolean;
  /* Cowork's composer catalog, which names an Anton agent's model, or
     undefined when the host has none. */
  models: readonly ModelPickerSource[] | undefined;
  /* The open asks' cards, which lead the right half. */
  asks?: ReactNode;
  /* A line every view shows over the halves, such as a stale load's. */
  notice?: ReactNode;
  /* The rest of the cards the Inbox shows under the asks. */
  children?: ReactNode;
  /* The work item's asks in this window, open and closed. History lists the
     ones that closed before the sidecar's page has them, and leaves out an
     ask that opened again. */
  windowAsks?: readonly FactoryAsk[];
  /* The model catalog that names a Start's pick in History. */
  modelMeta?: StartCatalog['modelMeta'];
}

const NO_ASKS: readonly FactoryAsk[] = [];
type View = 'overview' | 'activity' | 'history';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="grid grid-cols-[10rem_1fr] gap-3 py-1.5">
    <dt className="text-ink-3">{label}</dt>
    <dd className="m-0 min-w-0 break-words text-ink">{children}</dd>
  </div>;
}

/* A reminded work item's chip, "Reminded later · Tomorrow, 9 AM", and Clear
   reminder, on their own line under the title, so the title keeps its room.
   The wrapper always draws, so the menu Z opens on the page has a spot to open
   beside (WorkItemRemindHost). */
function Reminder({ entry }: { entry: InboxEntry }) {
  const { t, i18n } = useTranslation('factoryInbox');
  const { clearReminder } = useWorkItemActions();
  const now = useNow();
  const until = entry.remindedUntil;
  return <div className="factory-wi-reminder" {...{ [REMIND_ANCHOR_ATTRIBUTE]: '' }}>
    {until && <span className="factory-reminder" role="status">
      <Icon of={Bell} size={12} />{t('reminder.chip', { time: remindedWhen(t, until, now, i18n.language) })}
    </span>}
    {until && clearReminder && <button type="button" className="factory-reminder__clear"
      onClick={() => clearReminder(entry.item.id)}>{t('reminder.clear')}</button>}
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

/* Opens an agent as the page's row does: a Claude Code agent on its
   Terminal, a Codex engine agent on its chat with its receipt, any other
   on its page. */
function openAgentFrom(onOpenAgent: WorkItemPageProps['onOpenAgent']): OpenAgent {
  return (agent: InboxAgent, otherPane: boolean) => {
    const terminal = agent.harness === 'claude_code';
    if (onOpenAgent) {
      onOpenAgent(agent.session_id, { terminal, otherPane });
      return;
    }
    if (terminal) openFactoryAgentTerminal(agent.session_id);
    else openFactoryAgentPage(agent.harness === 'codex_engine' ? {
      harness: 'codex_engine', sessionId: agent.session_id, workItemId: agent.work_item_id,
      name: agent.name, flowAgent: agent.flow_agent,
    } : agent.session_id);
  };
}

/* A page with no item to show: one line as its title and, unless it loads,
   Retry and Back under it, on the title's edge. A to-do's page uses it too. */
export function NoItemPage({ title, load, onBack }: {
  title: string; load: Pick<InboxLoad, 'loading' | 'retry'> | undefined; onBack: (() => void) | undefined;
}) {
  const { t } = useTranslation('factoryInbox');
  return <div className="w-full">
    <PageHeader title={title} />
    {load && !load.loading && <div className="flex flex-wrap items-center gap-2 px-8 max-sm:px-3.5">
      <Button size="sm" onClick={load.retry}>{t('load.retry')}</Button>
      {onBack && <Button size="sm" variant="subtle" onClick={onBack}>{t('workspace.back', { ns: 'factory' })}</Button>}
    </div>}
  </div>;
}

export function WorkItemPage({ entry, load, onBack, ...rest }: WorkItemPageProps) {
  const { t } = useTranslation('factoryInbox');
  if (!entry) {
    /* A failed read says so once, in the alert, on the edges the page's title takes. */
    if (load?.failed && !load.snapshot) return <div className="box-border w-full px-8 pt-[max(28px,var(--titlebar-safe-top,0px))] max-sm:px-3.5 max-sm:pt-4">
      <Alert variant="danger" role="alert" actions={<>
        <Button size="sm" variant="subtle" onClick={load.retry}>{t('load.retry')}</Button>
        {onBack && <Button size="sm" variant="subtle" onClick={onBack}>{t('workspace.back', { ns: 'factory' })}</Button>}
      </>}>{t('workItemPage.loadError')}</Alert>
    </div>;
    return <NoItemPage title={load?.loading ? t('load.loading') : t('page.missing')} load={load} onBack={onBack} />;
  }
  return <LoadedWorkItemPage entry={entry} load={load} {...rest} />;
}

/* The description card's labels: "Build, 12 min ago:" at the spot of each
   block an agent's version added (addedBlocks), by that version's agent and
   its age, which reads in minutes, hours or days. It keeps the clock here,
   so the page doesn't render again each time the labels' ages move. */
function LabeledDescription({ changes, agents, ...props }: Parameters<typeof WorkItemDescription>[0] & {
  changes: readonly DescriptionChange[]; agents: readonly InboxAgent[];
}) {
  const { t } = useTranslation('factoryInbox');
  const now = useNow();
  const blockLabels = useMemo(() => {
    const byId = new Map(agents.map(agent => [agent.session_id, agent]));
    return changes.flatMap(({ version, blocks }): BlockLabel[] => {
      const label = t('workItemPage.description.addedBy', {
        agent: agentName(t, versionAgent(version, byId), version.actor_name ?? version.actor.name),
        time: t('workItemPage.activity.ago', { time: duration(t, version.created_at, now) }),
      });
      return blocks.map(({ spot }) => ({ ...spot, label }));
    });
  }, [changes, agents, t, now]);
  return <WorkItemDescription {...props} blockLabels={blockLabels} />;
}

/* The Description's card. The page holds its fold, so an edit that starts
   while the card is folded, from the head's Edit, unfolds it and the editor
   shows. */
function DescriptionCard({ editLink, body, editing }: DescriptionFrame) {
  const { t } = useTranslation('factoryInbox');
  const [open, setOpen] = useState(true);
  const [wasEditing, setWasEditing] = useState(editing);
  if (editing !== wasEditing) {
    setWasEditing(editing);
    if (editing) setOpen(true);
  }
  return <div className="factory-wi-description" data-editing={editing}>
    <PanelCard title={t('workItemPage.cards.description')} action={editLink} open={open} onOpenChange={setOpen}>{body}</PanelCard>
  </div>;
}

function LoadedWorkItemPage({ entry, load, titleOf, projectName, onOpenPage, onOpenAgent, navigationActive, visible, connected, models, asks,
  notice, children, windowAsks = NO_ASKS, modelMeta }: WorkItemPageProps & { entry: InboxEntry }) {
  const { t } = useTranslation('factoryInbox');
  const lifecycle = useWorkItemActions();
  const [view, setView] = useState<View>('overview');
  const history = useAnswerHistory({ workItemId: entry.item.id }, windowAsks, useHeldWhileHidden(load?.fileRead));
  const historyCount = history.status === 'ready' ? String(history.answers.length) + (history.more ? '+' : '') : undefined;
  /* Each History row names the agent that asked, as its row in Agents does,
     or by the ask's own agent name once the agent left the work item's list. */
  const historyAgent = (ask: FactoryAsk) => {
    const agent = entry.agents.find(candidate => candidate.session_id === ask.session_id);
    return agent ? agentTitle(t, agent) : ask.agent_name || undefined;
  };
  const [cards, setCards] = useState(true);
  const [propertiesOpen, setPropertiesOpen] = useState(true);
  const [request, setRequest] = useState<PropertyRequest | null>(null);
  const [filter, setFilter] = useState<ActivityFilter>('all');
  const { item } = entry;
  const snapshot = load?.snapshot;
  /* P and D work with the cards or the Properties card hidden: each shows
     both, then asks the card for its editor. */
  const edit = (action: PropertyRequest) => {
    setCards(true);
    setPropertiesOpen(true);
    setRequest(action);
  };
  usePageAction('priority', item.id, navigationActive, () => edit('priority'));
  usePageAction('due', item.id, navigationActive, () => edit('due'));
  /* The page list, the description and its versions read again for a change to any Library file, or a version saved for this work item.
     The description and its versions also read again for a version saved to its note, which the page list leaves out, and the page list for a
     version saved to a page it shows. */
  /* A kept page that another view hides reads nothing until it shows again. */
  const fileRead = useHeldWhileHidden(workItemFileRead(load, item.id, item.notes_page_id));
  const pages = useWorkItemPages(item.project_id, item.id, useHeldWhileHidden(workItemPagesRead(load, item.id)),
    useHeldWhileHidden(load?.libraryWrites?.pages));
  const description = useDescriptionChanges(item.notes_page_id, fileRead);
  const change = useWorkItemFrameCounts(load?.workItemChanges, item.id);
  const timeline = useWorkItemHistory(item.id, snapshot?.epoch, load?.live ?? false, change);
  const { events, sends, comments } = timeline;
  const findings = useMemo(() => workItemFindings(entry, pages.value), [entry, pages.value]);
  /* Before the history's first read, whether the user signed an agent off is
     not known, so the rows read no events until it has loaded. */
  const groups = useMemo(() => agentGroups(entry, snapshot ?? null, timeline.loaded ? events : null),
    [entry, snapshot, timeline.loaded, events]);
  const costs = useMemo(() => snapshot?.session_costs ?? [], [snapshot?.session_costs]);
  const cost = useMemo(() => costSummary(entry.agents, costs), [entry.agents, costs]);
  const working = (agent: InboxAgent) => costs.find(row => row.session_id === agent.session_id)?.working_seconds ?? 0;
  const creator = useMemo(() => creatorAgent(item, snapshot?.sessions ?? []), [item, snapshot?.sessions]);
  const activity = useMemo(() => activityEntries(entry, findings, description.value, creator, { events, sends, comments }),
    [entry, findings, description.value, creator, events, sends, comments]);
  /* A comment's mark is the signed-in user's initials. */
  const account = useAccountUser();
  const userInitials = account ? accountInitials(account) : '';
  /* The controls (WorkItemControls): Start, sign-off by hand and a Draft's
     Start wait on the stream, and none shows on a closed work item. */
  const root = useRef<HTMLElement>(null);
  const title = useRef<WorkItemTitleHandle>(null);
  const [savedStarts] = useState(createSavedStartOpeners);
  const live = load?.live ?? false;
  const calls = useWorkItemControlCalls({ workItemId: item.id, live, snapshot, scope: root, frame: savedStarts });
  /* Before the history's first read, its events are empty, which would read
     as an agent with no end, sign-off or Start, so the Start card waits, and
     so does the line in its place while the Linear ticket is due. */
  const start = useMemo(() => (timeline.loaded ? startCard(entry, events) : null), [timeline.loaded, entry, events]);
  const ticketWaiter = useMemo(() => (timeline.loaded ? waitsForTicket(entry, events) : null), [timeline.loaded, entry, events]);
  /* The snapshot supplies an early Close. The final agent's Close also
     needs its history. Both use the registered lifecycle host. */
  const closeView = useMemo(() => (lifecycle.close && (entry.item.close_handoff || timeline.loaded) ? closeCard(entry, events) : null),
    [timeline.loaded, lifecycle.close, entry, events]);
  const signOffBy = signOffAgent(entry, events);
  /* The agent whose plan's line the page follows, once the history read. */
  const lineAgent = timeline.loaded ? currentAgent(entry) : undefined;
  const draftFrame = showsDraftFrame(entry);
  /* While the Draft's frame shows, it stands in its saved Start's place, and
     the saved Start's own Start waits on the stream as the frame's does. */
  const frame = useMemo((): SavedStartFrame | null => (draftFrame ? { ...savedStarts, live } : null), [draftFrame, savedStarts, live]);
  /* Combine and the account line act only on an open work item. */
  const open = isOpenWorkItem(item);
  /* Remind me later shows where WorkItemRemindHost opens its menu: an open
     work item, once the host has registered actions.remind. */
  const remindable = Boolean(lifecycle.remind) && canRemindWorkItem(item);
  const mode = useWorkItemMode(item);
  const accounts = useAccountLine(open && item.repositories.length > 0 ? item.project_id : null, item.repositories);
  /* A control's line shows while the control still offers the same thing. */
  const lineFor = (control: WorkItemControl, subject: string | undefined) =>
    calls.notice?.control === control && calls.notice.subject === subject ? calls.notice : null;
  const signOffLine = lineFor('signOff', currentAgent(entry)?.session_id);
  const signOffNotice = signOffLine && <NoticeLine text={signOffLine.text}
    retry={signOffLine.retry && signOffBy ? () => calls.signOff(signOffBy) : undefined} />;
  const moreGroups: MenuItem[][] = [
    [
      { id: 'rename', label: t('keys.rename'), hint: 'F2', onClick: () => title.current?.rename() },
      ...signOffBy ? [{ id: 'sign-off', label: t('workItemPage.signOff.open', { agent: agentTitle(t, signOffBy) }),
        disabled: !live || calls.busy !== null, onClick: () => calls.signOff(signOffBy) }] : [],
    ],
    [
      ...remindable ? [{ id: 'remind', label: t('keys.remind'), hint: 'Z', title: t('selection.remind'),
        onClick: () => lifecycle.remind?.([item.id]) }] : [],
      ...open && lifecycle.combine ? [{ id: 'combine', label: t('workItemPage.more.combine'),
        onClick: () => lifecycle.combine?.([item.id]) }] : [],
    ],
    [
      ...lifecycle.close && canMoveWorkItem(item, 'done') ? [{ id: 'close', label: t('keys.close'), hint: 'E', disabled: !live,
        title: live ? undefined : t('lifecycle.closeWaits'), onClick: () => lifecycle.close?.([item.id]) }] : [],
      ...lifecycle.drop && canMoveWorkItem(item, 'drop') ? [{ id: 'drop', label: t('keys.drop'), hint: 'X', danger: true, disabled: !live,
        title: live ? undefined : t('lifecycle.dropWaits'), onClick: () => lifecycle.drop?.([item.id]) }] : [],
    ],
  ];
  const moreItems = moreGroups.filter(group => group.length > 0)
    .flatMap((group, index): MenuItem[] => (index > 0 ? [{ id: 'separator-' + index, separator: true }, ...group] : group));
  const openAgent = openAgentFrom(onOpenAgent);
  const openFinding: OpenFinding = (page, otherPane) =>
    onOpenPage?.({ id: page.page_id, title: page.title, projectId: page.project_id }, otherPane);
  const ticket = ticketSource(item)?.ref;
  const meta = <>
    <span className="factory-wi-title__meta">{[ticket, t('workItemPage.agentCount', { count: entry.agents.length })].filter(Boolean).join(' · ')}</span>
    <span className="factory-wi-title__state" data-standing={entry.standing}>
      <StateDot state={STANDING_DOTS[entry.standing]} />{retainedLabel(t, entry) ?? t(standingWordsKey(entry.standing))}
    </span>
  </>;
  const details: [string, ReactNode][] = [
    [t('fields.id'), <CopyValue key={item.id} value={item.id} />],
    [t('fields.sources'), item.sources.length > 0 && <Lines items={item.sources.map(source =>
      <SafeCodeExternalLink value={source.url} className={LINK_CLASS}>{source.ref}</SafeCodeExternalLink>)} />],
    [t('fields.repositories'), item.repositories.length > 0 && <Lines items={item.repositories.map(repo =>
      t('fields.repoFrom', { repo: repo.repo, branch: repo.base_branch }))} />],
    [t('fields.parts'), item.parts.length > 0 && <>
      <p className="m-0">{t('fields.partsDone', { done: item.parts.filter(part => part.state === 'done' || part.state === 'merged').length, total: item.parts.length })}</p>
      <Lines items={item.parts.map(part => [part.label, part.behavior, t('partStates.' + part.state), part.ticket_ref]
        .filter(Boolean).join(' · '))} />
    </>],
    [t('fields.openAsks'), entry.asks.length > 0 && String(entry.asks.length)],
    [t('fields.combinedFrom'), item.combined_from.length > 0 && <Lines items={item.combined_from.map(id => titleOf(id) ?? shortWorkItemId(id))} />],
  ];
  const cardsLabel = t('workItemPage.cardsToggle');
  return <article ref={root} className="factory-wi" aria-label={item.title}>
    <BaseTabs.Root className="factory-wi__col" value={view} onValueChange={value => setView(value as View)}>
      <WorkItemTitle ref={title} item={item} navigationActive={navigationActive} onSaved={load?.retry} meta={meta}
        actions={<>
          <WorkItemModeSwitch control={mode} />
          {remindable && <RemindLaterButton onClick={() => lifecycle.remind?.([item.id])} />}
          <WorkItemMoreMenu items={moreItems} />
        </>} />
      <WorkItemModeLine control={mode} />
      <Reminder entry={entry} />
      <PillsRow label={t('workItemPage.views')} actions={<button type="button" className="factory-panel-toggle"
        aria-pressed={cards} aria-label={cardsLabel} title={cardsLabel} onClick={() => setCards(!cards)}>
        <Icon of={Info} size={16} />
      </button>}>
        <ViewPill value="overview">{t('workItemPage.overview')}</ViewPill>
        <ViewPill value="activity">{t('workItemPage.activity.title')}</ViewPill>
        <ViewPill value="history" count={historyCount}>{t('history.tab', { ns: 'factory' })}</ViewPill>
      </PillsRow>
      {notice}
      <div className="factory-wi__halves">
        <SavedStartFrameContext.Provider value={frame}>
          <section className="factory-wi__waits select-text" aria-label={t('workItemPage.waits')}>
            {accounts.length > 0 && <AccountLine projectId={item.project_id} repositories={accounts} />}
            {signOffNotice}
            {item.pending_close && <div><Button size="sm" onClick={() => lifecycle.inspect?.(item.id)}>{t(item.pending_close === 'merge' ? 'lifecycle.reviewChecks' : 'lifecycle.reviewCleanup')}</Button></div>}
            {asks}
            {start && <StartCard view={start} live={live} busy={calls.busy === 'start'} notice={lineFor('start', startSubject(start))}
              onStart={() => calls.startNext(start)} />}
            {closeView && <CloseCard view={closeView} live={live} onClose={() => lifecycle.close?.([item.id], closeView.handoff)} />}
            {ticketWaiter && <TicketDueLine agent={ticketWaiter} />}
            {lineAgent && <WorkItemPlanLine agent={lineAgent} name={agentTitle(t, lineAgent)} events={events} openAsks={entry.asks} />}
            {draftFrame && <DraftStartFrame workKind={item.work_kind} live={live} busy={calls.busy === 'draft'} notice={lineFor('draft', item.id)}
              onStart={() => calls.startDraft(item.work_kind)} />}
            {children}
          </section>
        </SavedStartFrameContext.Provider>
        <div className="factory-wi__left">
          <BaseTabs.Panel value="overview" keepMounted className="factory-wi__main select-text">
            {item.notes_page_id
              ? <LabeledDescription notesPageId={item.notes_page_id} fileRead={fileRead} onOpenPage={onOpenPage}
                navigationActive={navigationActive} visible={visible} connected={connected} changes={description.value} agents={entry.agents}
                fill frame={parts => <DescriptionCard {...parts} />} />
              : <div className="factory-wi-description">
                <PanelCard title={t('workItemPage.cards.description')}>
                  <p className="factory-wi-empty">{t('workItemPage.description.none')}</p>
                </PanelCard>
              </div>}
          </BaseTabs.Panel>
          <BaseTabs.Panel value="activity" className="factory-wi__main select-text">
            {description.failed && <NoticeLine text={t('workItemPage.descriptionFailed')} retry={description.retry} />}
            {timeline.failed && <NoticeLine text={t('workItemPage.activityFailed')} retry={timeline.retry} />}
            {timeline.commentsFailure && <NoticeLine text={t('todoPage.commentsFailed')}
              retry={timeline.commentsFailure.retry ? timeline.retry : undefined} />}
            <ActivityView entries={activity} filter={filter} onFilter={setFilter} models={models}
              onOpenFinding={openFinding} userInitials={userInitials} />
          </BaseTabs.Panel>
          <BaseTabs.Panel value="history" className="factory-wi__main select-text">
            <AnswerHistoryList history={history} title={t('history.titleWorkItem', { ns: 'factory' })} agentName={historyAgent}
              onOpenPage={onOpenPage} models={models && [...models]} modelMeta={modelMeta} />
          </BaseTabs.Panel>
        </div>
        <aside className="factory-wi__right select-text" aria-label={t('workItemPage.rightHalf')}>
          <div className="factory-wi__top">
            {/* Without the history, the rows can't say who is signed off.
                The Activity view says so over its own timeline. */}
            {timeline.failed && view !== 'activity' && <NoticeLine text={t('workItemPage.activityFailed')} retry={timeline.retry} />}
            <WorkItemAgents groups={groups} models={models} onOpenAgent={openAgent} />
          </div>
          <div className="factory-wi__cards">
            {pages.failed && <NoticeLine text={t('workItemPage.findingsFailed')} retry={pages.retry} />}
            <WorkItemFindings pages={findings} agents={entry.agents} onOpenFinding={openFinding} />
            {cards && <>
              <PanelCard title={t('workItemPage.cards.properties')} open={propertiesOpen} onOpenChange={setPropertiesOpen}>
                <WorkItemProperties item={item} projectName={projectName?.(item.project_id)} creator={creator}
                  request={request} onRequestHandled={() => setRequest(null)} />
              </PanelCard>
              <PanelCard title={t('workItemPage.cards.steps')}><StepsCard rows={stepRows(entry)} /></PanelCard>
              <PanelCard title={t('workItemPage.cards.cost')}><CostCard summary={cost} workSeconds={working} /></PanelCard>
              {view !== 'activity' && <PanelCard title={t('workItemPage.activity.title')} action={<button type="button" className="factory-panel-card__action"
                onClick={() => setView('activity')}>{t('workItemPage.activity.seeAll')}</button>}>
                <ActivityList entries={activity.slice(0, ACTIVITY_CARD_ENTRIES)} models={models} onOpenFinding={openFinding}
                  userInitials={userInitials} />
              </PanelCard>}
            </>}
          </div>
          <div className="factory-wi__details">
            <Collapsible title={<>{t('page.details')}<span className="ms-2 text-ink-4">{t('workItemPage.detailsSummary')}</span></>}>
              <dl className="m-0 text-sm">
                {details.filter(([, value]) => value !== null && value !== undefined && value !== false && value !== '')
                  .map(([label, value]) => <Field key={label} label={label}>{value}</Field>)}
              </dl>
            </Collapsible>
          </div>
        </aside>
      </div>
    </BaseTabs.Root>
  </article>;
}
