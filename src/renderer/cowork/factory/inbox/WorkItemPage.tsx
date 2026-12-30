/*
 * A work item's page, opened from a row in the side bar or in Work items, in
 * Linear's layout. A title row names the work item, its ticket and its state
 * once, with the Manual / Auto switch (WorkItemMode), the Remind me later
 * bell and More at its end (Rename, Remind me later, Combine and Versions of
 * the page, then the stage's End, such as "End Build", which opens that
 * agent's sign-off by hand, then Close and Drop). Under it, one quiet row of
 * chips: the priority, the kind of work and the branch. A to-do opens on the
 * same page: its chips are its priority and due date, which edit it, its More
 * holds Mark done in place of Close, its first agent's card starts it, and its
 * Activity takes comments. Then Auto's note and a failed switch's line, then
 * a reminded work item's chip and Clear reminder.
 *
 * Under them, the tabs Overview, Terminal, Chat, Details, Activity and
 * Messages (view pills), Overview first and open by default. A page opens on
 * the tab its workspace step keeps, and keeps the tab it shows there, so a
 * relaunch brings it back on that tab. Under the tabs,
 * the stage row (WorkItemStageRow), with the open asks as its answers, and a
 * stale load's line, which every tab shows in the same place. The stage row
 * sits outside the tabs' panels, so a tab switch never draws it again.
 *
 * The page keeps one session window (WorkItemSession, the current stage's
 * terminal, or its chat for a stage with no terminal) mounted on every tab,
 * and the tab moves it by layout (work-item-page.css, keyed by the page's
 * data-tab), so the terminal never starts over on a switch. With no agent
 * yet, the window's place holds the Start card or a Draft's "No agent yet."
 * frame (WorkItemControls), or a muted line.
 *
 * - Overview: the session window on the left and the work item's document on
 *   the right, each scrolling on its own. The document is the Description
 *   bare, as Linear draws a description, which takes typing in place, or a
 *   muted line when the work item has none. Under the document's end the
 *   right side goes on with what needs you (the account line, the
 *   sign-off's line, the Start card once an agent ran, the Close card, the
 *   plan's line), the agents under a group bar per state, the Findings card
 *   and the cards Properties, Steps, Time and cost and Activity, in columns
 *   of at least 360px, then Details, folded, with the fields the cards don't
 *   show. The document stays mounted on the other tabs, so an edit in it
 *   survives a switch.
 * - Terminal and Chat: the session window alone, across the page, as the
 *   terminal or as the chat.
 * - Details: two halves, the Description card with its Edit or Done
 *   link on the left, whose editor fills the half, and the right side's cards
 *   on the right. The card is a second Description of the same note, drawn
 *   only while Details shows. The Library keeps the two to one edit, as it
 *   does for two panes of one page: an edit that opens in one finishes the
 *   other's (PageEditor's finishPageEdit).
 *   More's Versions of the page opens this tab with the card's Versions
 *   panel open.
 * - Activity: the work item's answer history above the timeline on the left,
 *   with the work item's past events and
 *   comments, a to-do's included (useWorkItemHistory), and the right side's
 *   cards, less the Activity card, on the right.
 * - Messages: the current agent's messages (AgentMessages) on the left, or a
 *   muted line with no agent, and the right side's cards on the right.
 *
 * The Details tab's Description labels each block an agent added with that
 * agent and its age. The Overview's document is its open editor, which
 * labels no block, as the boards draw it. An agent's row opens its own page or Terminal, an earlier session's
 * included, on every tab that shows the agents. P and D open Priority and
 * Due, unfolding the Properties card first, and leave Terminal and Chat for
 * Overview, where the cards show. A page under 900px wide is one column: the
 * session window or the tab's body, then the right side. The page holds its
 * parts in that order, so focus and a screen reader meet them as the narrow
 * page draws them.
 */
import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react';
import type { WorkItemTab } from '../../../../shared/factory-workspace';
import { Bell } from 'lucide-react';
import type { MenuItem } from '../../components/ui/Menu';
import { useTranslation } from '../../../lib/i18n';
import { agentTitle } from '../agents/agentsLabels';
import { answeredSkillStops } from '../agentSteps';
import { AgentMessages } from '../agent/AgentMessages';
import type { StartCatalog } from '../start/StartPicks';
import { shortWorkItemId } from '../../../../shared/factory-worktree';
import { PageHeader } from '../../components/collection';
import Alert from '../../components/ui/Alert';
import { badgeVariants } from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import { Collapsible } from '../../components/ui/Collapsible';
import { Icon } from '../../components/ui/Icon';
import { Tabs, TabPanel } from '../../components/ui/Tabs';
import { copyText } from '../../lib/clipboard';
import { cn } from '../../lib/cn';
import { accountInitials } from '../../lib/accountUser';
import { useAccountUser } from '../../hooks/useAccountUser';
import { useOrgMode } from '../../../lib/orgMode';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import { usePageAction, useWorkItemActions } from '../keys/workItemActions';
import { AnswerHistoryList } from '../asks/AnswerHistory';
import { useAnswerHistory } from '../asks/useAnswerHistory';
import type { FactoryAsk } from '../asks/types';
import { useWorkItemFrameCounts } from '../asks/workItemChanges';
import { WorkItemDescription, type DescriptionFrame, type OpenLibraryTab } from '../library/LibraryPage';
import { Chip, PanelCard, PillsRow, standingWordsKey, StateDot, ViewPill, WorkKindChip, type DotState } from '../parts';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import {
  askWorkItemId, canMoveWorkItem, canRemindWorkItem, everyAsk, isDraftTodo, isOpenWorkItem, type EntryStanding, type InboxAgent, type InboxEntry, type InboxWorkItem,
} from './inboxModel';
import { dueDayLabel, duration, priorityLabel, remindedWhen, retainedLabel } from './inboxLabels';
import { PriorityMark } from './PriorityMark';
import { workDot, workWordKey } from './stageState';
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
import { CostCard, StagesCard } from './WorkItemPanel';
import { WorkItemModeLine, WorkItemModeSwitch, useWorkItemMode } from './WorkItemMode';
import { DueEditor, PriorityEditor, PropertyEditorFailure, usePropertyEditor, WorkItemProperties, type PropertyRequest } from './WorkItemProperties';
import { StartingTerminal } from '../agent/TerminalStatus';
import { useStartingAgent } from './useStartingAgent';
import { WorkItemSession, type SessionInbox } from './WorkItemSession';
import { useTerminalKeyboard } from '../agent/terminalKeyboard';
import { WorkItemStageRow, type WorkItemNotification } from './WorkItemStageRow';
import { WorkItemTitle, type WorkItemTitleHandle } from './WorkItemTitle';
import { TodoCommentField, useTodoComment } from './TodoCommentField';
import { createSavedStartOpeners, SavedStartFrameContext, type SavedStartFrame } from './savedStartFrame';
import { useAccountLine } from './useAccountLine';
import { useNow } from './useNow';
import { useDescriptionChanges, useWorkItemPages } from './useWorkItemReads';
import { useHeldWhileHidden } from '../workspace/workspaceViewContext';
import { useWorkItemHistory } from './useWorkItemHistory';
import { awaitsNextAgent, closeCard, currentAgent, showsDraftFrame, signOffAgent, startCard, waitsForTicket } from './workItemControlView';
import { WorkItemPlanLine } from './WorkItemPlanLine';
import {
  activityEntries, agentGroups, costSummary, creatorAgent, stageCardRows, ticketSource, versionAgent, workItemFindings, type ActivityFilter,
  type BlockLabel, type DescriptionChange,
} from './workItemView';
import { SafeCodeExternalLink } from '../../code/SafeCodeExternalLink';
import './work-item-page.css';
import './new-and-reminded.css';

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
  /* Opens an agent's page in its work item's tab. */
  onOpenAgent?: (sessionId: string, options: { terminal: boolean }) => void;
  /* Capture just added this to-do, so the page waits for the read that lists it. */
  justAdded?: boolean;
  /* Goes back a step, from a page whose work item didn't load or is missing. */
  onBack?: () => void;
  navigationActive?: boolean;
  visible?: boolean;
  connected?: boolean;
  /* Cowork's composer catalog, which names an Anton agent's model, or
     undefined when the host has none. */
  models: readonly ModelPickerSource[] | undefined;
  /* The open asks' cards, which the stage row holds as its answers. */
  asks?: ReactNode;
  /* A line every tab shows under the stage row, such as a stale load's. */
  notice?: ReactNode;
  /* The rest of the cards the Inbox shows, which close what needs you. */
  children?: ReactNode;
  /* The model catalog that names a session's pick. */
  modelMeta?: StartCatalog['modelMeta'];
  /* The Inbox's asks and answer, for a session window whose chat shows its own
     questions, as an engine agent's does. */
  inbox?: SessionInbox;
  /* The notification that opened the page, which opens the stage row's
     answers on the ask it names. */
  notification?: WorkItemNotification;
  /* The tab the page's step keeps (WorkspaceLocation's tab), which the page opens on. Absent: Overview. */
  routeTab?: WorkItemTab;
  /* Keeps the tab the page shows on its step, so a relaunch opens the page on it. */
  onTabChange?: (tab: WorkItemTab) => void;
}

type PageTab = WorkItemTab;
/* The tabs that show the session window. */
const SESSION_TABS: ReadonlySet<PageTab> = new Set<PageTab>(['overview', 'terminal', 'chat']);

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
    {until && clearReminder && <Button variant="link" className="factory-reminder__clear"
      onClick={() => clearReminder(entry.item.id)}>{t('reminder.clear')}</Button>}
  </div>;
}

/* The quiet row under the title: the priority with its mark, the kind of
   work and the branch, each where the work item has one. A screen reader
   hears each chip's field before its value. */
function WorkItemChips({ item }: { item: InboxWorkItem }) {
  const { t } = useTranslation('factoryInbox');
  const priority = priorityLabel(t, item.priority);
  return <div className="factory-wi-chips">
    {priority && <Chip lead={<PriorityMark priority={item.priority} />}>
      <span className="sr-only">{t('fields.priority')}: </span>{priority}
    </Chip>}
    {item.work_kind && <WorkKindChip kind={item.work_kind} />}
    {item.branch && <Chip className="factory-wi-chips__branch" title={item.branch}>
      <span className="sr-only">{t('fields.branch')}: </span><code>{item.branch}</code>
    </Chip>}
  </div>;
}

/* Badge's chip on a button. */
const EDIT_CHIP_CLASS = cn(badgeVariants({ shape: 'chip' }), 'factory-wi-chips__edit');

/* A to-do's row: its priority and due date, which edit it with the
   Properties card's editors, "Set due date" while it has none. */
function TodoChips({ item }: { item: InboxWorkItem }) {
  const { t, i18n } = useTranslation('factoryInbox');
  const now = useNow();
  const editor = usePropertyEditor(item);
  const due = item.due ? t('row.due', { date: dueDayLabel(t, item.due, now, i18n.language) }) : t('selection.setDue');
  return <>
    <div className="factory-wi-chips">
      <PriorityEditor editor={editor} className={EDIT_CHIP_CLASS} />
      <DueEditor editor={editor} className={EDIT_CHIP_CLASS} label={due} icon={false} />
    </div>
    <PropertyEditorFailure editor={editor} />
  </>;
}

function Lines({ items }: { items: ReactNode[] }) {
  return <ul className="m-0 p-0 list-none grid gap-1">{items.map((item, index) => <li key={index}>{item}</li>)}</ul>;
}

/* A value in the code font that a click copies, followed by "Copied" or the failure, as a
   hand-off's start line Copy says it. Keyed by its value where it is used,
   so a new value drops the old line. */
function CopyValue({ value }: { value: string }) {
  const { t } = useTranslation('chat');
  const [status, setStatus] = useState<'' | 'copied' | 'copyFailed'>('');
  return <>
    <Button variant="link" className="select-text" title={t('turnActions.copy')}
      onClick={async () => setStatus(await copyText(value) ? 'copied' : 'copyFailed')}><span className="font-mono">{value}</span></Button>
    {status && <span role="status" className="ms-2 text-ink-3">{t('turnActions.' + status)}</span>}
  </>;
}

/* Opens an agent as the page's row does: a Claude Code agent on its
   Terminal, a Codex engine agent on its chat with its receipt, any other
   on its page. */
function openAgentFrom(onOpenAgent: WorkItemPageProps['onOpenAgent']): OpenAgent {
  return (agent: InboxAgent) => {
    const terminal = agent.harness === 'claude_code';
    if (onOpenAgent) {
      onOpenAgent(agent.session_id, { terminal });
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
   Retry and Back under it, on the title's edge. */
function NoItemPage({ title, load, onBack }: {
  title: string; load: Pick<InboxLoad, 'loading' | 'retry'> | undefined; onBack: (() => void) | undefined;
}) {
  const { t } = useTranslation('factoryInbox');
  return <div className="w-full">
    <PageHeader title={title} className="px-8 max-sm:px-3.5" />
    {load && !load.loading && <div className="flex items-center gap-2 px-8 max-sm:px-3.5">
      <Button size="sm" onClick={load.retry}>{t('load.retry')}</Button>
      {onBack && <Button size="sm" variant="subtle" onClick={onBack}>{t('workspace.back', { ns: 'factory' })}</Button>}
    </div>}
  </div>;
}

export function WorkItemPage({ entry, load, onBack, justAdded = false, ...rest }: WorkItemPageProps) {
  const { t } = useTranslation('factoryInbox');
  /* Until a snapshot newer than the one at hand when the page opened also
     leaves out a to-do Capture just added, the page waits for it rather than
     call it missing. */
  const [openedAt] = useState(() => load?.snapshot?.as_of_seq ?? null);
  if (!entry) {
    /* A failed read says so once, in the alert, on the edges the page's title takes. */
    if (load?.failed && !load.snapshot) return <div className="box-border w-full px-8 pt-[max(28px,var(--titlebar-safe-top,0px))] max-sm:px-3.5 max-sm:pt-4">
      <Alert variant="danger" role="alert" actions={<>
        <Button size="sm" variant="subtle" onClick={load.retry}>{t('load.retry')}</Button>
        {onBack && <Button size="sm" variant="subtle" onClick={onBack}>{t('workspace.back', { ns: 'factory' })}</Button>}
      </>}>{t('workItemPage.loadError')}</Alert>
    </div>;
    /* A read that left the dropped items out can't say the item is gone, so
       the page waits for the read that asks for them (FactoryInboxMain). */
    const waiting = load?.loading || (load?.snapshot && (load.snapshot.left_out.includes('dropped') || (justAdded && openedAt !== null && load.snapshot.as_of_seq <= openedAt)));
    return <NoItemPage title={waiting ? t('load.loading') : t('page.missing')} load={load} onBack={onBack} />;
  }
  return <LoadedWorkItemPage entry={entry} load={load} {...rest} />;
}

/* Activity mounts the list only while that tab is open. A restored store can
   reuse both work item and ask IDs, so the caller keys the list by its epoch. */
function WorkItemAnswers({ entry, windowAsks, epoch, fileRead, visible, models, modelMeta, onOpenPage }: {
  entry: InboxEntry;
  windowAsks: readonly FactoryAsk[];
  epoch: number | undefined;
  fileRead: number | undefined;
  visible: boolean;
} & Pick<WorkItemPageProps, 'models' | 'modelMeta' | 'onOpenPage'>) {
  const { t } = useTranslation('factoryInbox');
  const { item } = entry;
  const agents = useMemo(() => new Map(entry.agents.map(agent => [agent.session_id, agent])), [entry.agents]);
  const itemAsks = useMemo(() => windowAsks.filter(ask => ask.project_id === item.project_id && ask.storeEpoch === epoch
    && askWorkItemId(ask, agents.get(ask.session_id ?? '')) === item.id), [windowAsks, item.project_id, item.id, epoch, agents]);
  const history = useAnswerHistory(visible ? { workItemId: item.id } : null, itemAsks, fileRead);
  const catalog = useMemo(() => models && [...models], [models]);
  return <AnswerHistoryList history={history} title={t('history.workItemTitle', { ns: 'factory' })}
    agentName={ask => agentName(t, agents.get(ask.session_id ?? ''), ask.agent_name)}
    models={catalog} modelMeta={modelMeta} onOpenPage={onOpenPage} />;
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

function LoadedWorkItemPage({ entry, load, titleOf, projectName, onOpenPage, onOpenAgent, navigationActive, visible = true, connected,
  models, asks, notice, children, modelMeta, inbox, notification, routeTab = 'overview', onTabChange }: WorkItemPageProps & { entry: InboxEntry }) {
  const { t } = useTranslation('factoryInbox');
  const lifecycle = useWorkItemActions();
  const [tab, setTab] = useState<PageTab>(routeTab);
  const keyboard = useTerminalKeyboard();
  /* While the page shows, its step keeps the tab it shows, whichever control changed it. */
  const reportTab = useEffectEvent((shown: PageTab) => onTabChange?.(shown));
  useEffect(() => {
    if (visible && tab !== routeTab) reportTab(tab);
  }, [visible, tab, routeTab]);
  /* The Chat tab's transcript end, where the stage row's asked card sits. */
  const [chatEnd, setChatEnd] = useState<HTMLDivElement | null>(null);
  /* The More menu's Versions of the page, for the Details tab's Description:
     it counts up on each ask and drops to 0 once Details hides, so the next
     visit to Details opens no panel by itself. */
  const [versionsRequest, setVersionsRequest] = useState(0);
  if (tab !== 'details' && versionsRequest !== 0) setVersionsRequest(0);
  const [propertiesOpen, setPropertiesOpen] = useState(true);
  /* The strip's slot at the top of the left pane, where the stage row draws its cards. */
  const [strip, setStrip] = useState<HTMLDivElement | null>(null);
  const [request, setRequest] = useState<PropertyRequest | null>(null);
  const [filter, setFilter] = useState<ActivityFilter>('all');
  const { item } = entry;
  const todo = item.item_type === 'todo';
  const snapshot = load?.snapshot;
  const windowSkillStops = useMemo(() => inbox?.asks.filter(ask => ask.kind === 'skill_stop' && ask.work_item_id === item.id
    && ask.project_id === item.project_id && ask.storeEpoch === snapshot?.epoch),
  [inbox?.asks, item.id, item.project_id, snapshot?.epoch]);
  /* P and D unfold the Properties card, then ask it for its editor. The
     Terminal and Chat tabs draw no cards, so the page goes to Overview,
     which keeps the session window in view. */
  const edit = (action: PropertyRequest) => {
    if (tab === 'terminal' || tab === 'chat') setTab('overview');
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
  const comment = useTodoComment(item.id, timeline.retry);
  const { events, sends, comments } = timeline;
  const findings = useMemo(() => workItemFindings(entry, pages.value), [entry, pages.value]);
  /* Before the history's first read, whether the user signed an agent off is
     not known, so the rows read no events until it has loaded. */
  const groups = useMemo(() => agentGroups(entry, snapshot ?? null, timeline.loaded ? events : null),
    [entry, snapshot, timeline.loaded, events]);
  const costs = useMemo(() => snapshot?.session_costs ?? [], [snapshot?.session_costs]);
  const cost = useMemo(() => costSummary(entry, costs), [entry, costs]);
  const creator = useMemo(() => creatorAgent(item, snapshot?.sessions ?? []), [item, snapshot?.sessions]);
  const findingsPage = findings.find(page => page.page_id === item.findings_page_id);
  const account = useAccountUser();
  /* Until the account loads, no Stop in org mode reads as the user's. */
  const reader = useOrgMode() ? account?.sub ?? '' : null;
  const activity = useMemo(() => activityEntries(entry, findings, description.value, creator, { events, sends, comments }, reader),
    [entry, findings, description.value, creator, events, sends, comments, reader]);
  /* A comment's mark is the signed-in user's initials. */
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
  /* The current stage's agent, whose session the window shows and whose
     stage the stage row draws. */
  const agent = currentAgent(entry);
  /* An ask or a waiting redo can replace the stage's Resume action. */
  const [resumeFor, setResumeFor] = useState<string | null>(null);
  /* The stops the person approved, read as the stage row reads them, so the row and the chat agree. */
  const approvedStops = useMemo(() => agent && answeredSkillStops(events, agent.session_id,
    [...entry.asks, ...(windowSkillStops ?? [])], agent.approved_stops), [agent, events, entry.asks, windowSkillStops]);
  /* The agent whose plan's line the page follows, once the history read. */
  const lineAgent = timeline.loaded ? agent : undefined;
  const draftFrame = showsDraftFrame(entry);
  /* The strip's card says what the page waits on, so no line says it has no session. */
  const awaitsStart = awaitsNextAgent(entry) || isDraftTodo(item);
  /* While a Start's launch runs, the stage row says so and the Draft's frame
     hides, so the page offers no second Start. */
  const starting = useStartingAgent(item.id, inbox?.asks, snapshot);
  /* While the Draft's frame shows, it stands in its saved Start's place, and
     the saved Start's own Start waits on the stream as the frame's does. */
  const frame = useMemo((): SavedStartFrame | null => (draftFrame ? { ...savedStarts, live } : null), [draftFrame, savedStarts, live]);
  /* Combine and the account line act only on an open work item. */
  const open = isOpenWorkItem(item);
  /* Remind me later shows where WorkItemRemindHost opens its menu: an open
     work item, once the host has registered actions.remind. */
  const remindable = Boolean(lifecycle.remind) && canRemindWorkItem(item);
  const mode = useWorkItemMode(item);
  /* The page follows the repositories (FactoryInboxMain), so they come with
     the store's next read; until then the page shows none. */
  const repositories = item.repositories ?? [];
  const accounts = useAccountLine(open && repositories.length > 0 ? item.project_id : null, repositories);
  /* A control's line shows while the control still offers the same thing. */
  const lineFor = (control: WorkItemControl, subject: string | undefined) =>
    calls.notice?.control === control && calls.notice.subject === subject ? calls.notice : null;
  const signOffLine = lineFor('signOff', agent?.session_id);
  const signOffNotice = signOffLine && <NoticeLine text={signOffLine.text}
    retry={signOffLine.retry && signOffBy ? () => calls.signOff(signOffBy) : undefined} />;
  /* Versions of the page shows the Details tab with the Description's
     Versions panel open. */
  const openVersions = () => {
    setTab('details');
    setVersionsRequest(count => count + 1);
  };
  const moreGroups: MenuItem[][] = [
    [
      { id: 'rename', label: t('keys.rename'), hint: 'F2', onClick: () => title.current?.rename() },
      ...remindable ? [{ id: 'remind', label: t('keys.remind'), hint: 'Z', title: t('selection.remind'),
        onClick: () => lifecycle.remind?.([item.id]) }] : [],
      ...open && lifecycle.combine ? [{ id: 'combine', label: t('workItemPage.more.combine'),
        onClick: () => lifecycle.combine?.([item.id]) }] : [],
      ...item.notes_page_id ? [{ id: 'versions', label: t('workItemPage.more.versions'), onClick: openVersions }] : [],
    ],
    /* Ending the stage opens its agent's sign-off by hand, the stage's own
       end, which hands the work on once the user signs it off. */
    signOffBy ? [{ id: 'end-stage', label: t('workItemPage.more.endStage', { agent: agentTitle(t, signOffBy) }),
      disabled: !live || calls.busy !== null, onClick: () => calls.signOff(signOffBy) }] : [],
    [
      ...todo && lifecycle.markDone && canMoveWorkItem(item, 'done') ? [{ id: 'mark-done', label: t('todo.markDone'), hint: 'E', disabled: !live,
        title: live ? undefined : t('todo.markDoneWaits'), onClick: () => lifecycle.markDone?.(item.id) }] : [],
      ...!todo && lifecycle.close && canMoveWorkItem(item, 'done') ? [{ id: 'close', label: t('keys.close'), hint: 'E', disabled: !live,
        title: live ? undefined : t('lifecycle.closeWaits'), onClick: () => lifecycle.close?.([item.id]) }] : [],
      ...lifecycle.drop && canMoveWorkItem(item, 'drop') ? [{ id: 'drop', label: t('keys.drop'), hint: 'X', danger: true, disabled: !live,
        title: live ? undefined : t('lifecycle.dropWaits'), onClick: () => lifecycle.drop?.([item.id]) }] : [],
    ],
  ];
  const moreItems = moreGroups.filter(group => group.length > 0)
    .flatMap((group, index): MenuItem[] => (index > 0 ? [{ id: 'separator-' + index, separator: true }, ...group] : group));
  const openAgent = openAgentFrom(onOpenAgent);
  const openFinding: OpenFinding = (page, line) =>
    onOpenPage?.({ id: page.page_id, title: page.title, projectId: page.project_id, workItemId: entry.item.id, ...(line ? { line } : {}) });
  const ticket = ticketSource(item)?.ref;
  /* A Draft to-do waits on its Start, though the lists keep it under To-dos. */
  const standing: EntryStanding = isDraftTodo(item) ? 'needs_you' : entry.standing;
  /* While an agent starts, the title's state reads as the stage row does,
     unless something else in the work item waits on the person. */
  const startRuns = starting !== null || entry.start?.end === null;
  const starts = entry.standing !== 'needs_you' && startRuns;
  const meta = <>
    {ticket && <span className="factory-wi-title__meta">{ticket}</span>}
    {starts ? <span className="factory-wi-title__state" data-standing="working">
      <StateDot state={workDot('working')} />{t(workWordKey('working'))}
    </span> : <span className="factory-wi-title__state" data-standing={standing}>
      <StateDot state={STANDING_DOTS[standing]} />{retainedLabel(t, entry) ?? t(standingWordsKey(standing))}
    </span>}
  </>;
  const openAsks = everyAsk(entry).length;
  const details: [string, ReactNode][] = [
    [t('fields.id'), <CopyValue key={item.id} value={item.id} />],
    [t('fields.sources'), item.sources.length > 0 && <Lines items={item.sources.map(source =>
      <SafeCodeExternalLink value={source.url} className="btn-link">{source.ref}</SafeCodeExternalLink>)} />],
    [t('fields.repositories'), repositories.length > 0 && <Lines items={repositories.map(repo =>
      t('fields.repoFrom', { repo: repo.repo, branch: repo.base_branch }))} />],
    /* The count alone: each part's line, its state and why it stopped show on its row under Build. */
    [t('fields.parts'), item.parts.length > 0
      && t('fields.partsDone', { done: item.parts.filter(part => part.state === 'done' || part.state === 'merged').length, total: item.parts.length })],
    [t('fields.openAsks'), openAsks > 0 && String(openAsks)],
    [t('fields.combinedFrom'), item.combined_from.length > 0 && <Lines items={item.combined_from.map(id => titleOf(id) ?? shortWorkItemId(id))} />],
  ];
  /* The Description's own props, which both of its tabs share. */
  const descriptionProps = item.notes_page_id ? {
    notesPageId: item.notes_page_id, fileRead, onOpenPage, navigationActive, visible, connected, changes: description.value, agents: entry.agents,
    agentsEdit: !todo,
  } : null;
  const noDescription = <p className="factory-wi-empty">{t('workItemPage.description.none')}</p>;
  const startKey = start ? startSubject(start) : undefined;
  /* The ask a Start answers leaves the page before the history tells of its
     go, so a start that runs holds this card itself. */
  const startNode = start && !startRuns && <StartCard key={startKey} view={start} live={live}
    busy={calls.busy === 'start' || calls.draftChoice?.subject === startKey}
    notice={lineFor('start', startKey)} onStart={note => calls.startNext(start, note)} />;
  const reviewingLocally = entry.asks.some(ask => ask.state === 'open' && ask.ask_id === calls.draftChoice?.reviewAskId);
  return <article ref={root} className="factory-wi" data-tab={tab} aria-label={item.title}>
    <Tabs className="factory-wi__col" value={tab} onValueChange={value => setTab(value as PageTab)}>
      <WorkItemTitle ref={title} item={item} navigationActive={navigationActive} onSaved={load?.retry} meta={meta}
        actions={<>
          <WorkItemModeSwitch control={mode} />
          {remindable && <RemindLaterButton onClick={() => lifecycle.remind?.([item.id])} />}
          <WorkItemMoreMenu items={moreItems} />
        </>} />
      {todo ? <TodoChips item={item} /> : <WorkItemChips item={item} />}
      <WorkItemModeLine control={mode} />
      <Reminder entry={entry} />
      <PillsRow label={t('workItemPage.views')}>
        <ViewPill value="overview">{t('workItemPage.overview')}</ViewPill>
        <ViewPill value="terminal" onPress={() => keyboard.press()}>{t('agent.terminal', { ns: 'factory' })}</ViewPill>
        <ViewPill value="chat">{t('agent.chat', { ns: 'factory' })}</ViewPill>
        <ViewPill value="details">{t('page.details')}</ViewPill>
        <ViewPill value="activity">{t('workItemPage.activity.title')}</ViewPill>
        <ViewPill value="messages">{t('agent.messages', { ns: 'factory' })}</ViewPill>
      </PillsRow>
      <SavedStartFrameContext.Provider value={frame}>
        <WorkItemStageRow entry={entry} agent={agent} starting={starting} events={events} windowSkillStops={windowSkillStops} answers={asks} live={live} cardsSlot={strip} notification={notification} answerRequest={calls.answerRequest}
          onResumeChange={setResumeFor}
          chatSlot={tab === 'chat' ? chatEnd : null} />
        {notice}
        <div className="factory-wi__body">
          {/* The left pane: the strip of what needs you, at its top on
              every tab, then the session window or the tab's body. The
              stage row draws its cards into the strip, which never moves
              between tabs, so they mount once. */}
          <div className="factory-wi__left">
            <div ref={setStrip} className="factory-wi__strip" />
            {/* The session window, on every tab: the layout shows it on
                Overview, Terminal and Chat, and keeps it mounted on the rest. */}
            <div className="factory-wi__session">
              {!agent && (starting ? <StartingTerminal agent={t('agents.' + starting)} /> : startNode)}
              {!agent && draftFrame && !starting && <DraftStartFrame workKind={item.work_kind} live={live} busy={calls.busy === 'draft'}
                notice={lineFor('draft', item.id)} onStart={() => calls.startDraft(item.work_kind)} />}
              {!agent && timeline.loaded && !start && !draftFrame && !awaitsStart && !starting && <p className="factory-wi-empty">{t('workItemPage.session.none')}</p>}
              <WorkItemSession item={item} agent={agent} canResume={resumeFor === agent?.session_id} launching={!!agent && starting === agent.flow_agent} view={tab === 'chat' ? 'chat' : 'terminal'} active={visible && SESSION_TABS.has(tab)}
                focused={navigationActive !== false} keyboard={keyboard}
                load={load} models={models} modelMeta={modelMeta} onOpenPage={onOpenPage} onViewChange={setTab} inbox={inbox} chatEnd={setChatEnd} approvedStops={approvedStops} />
            </div>
            <div className="factory-wi__main">
              <TabPanel bare value="details" className="factory-wi__panel select-text">
                {descriptionProps
                  ? <LabeledDescription {...descriptionProps} fill versionsRequest={versionsRequest} frame={parts => <DescriptionCard {...parts} />} />
                  : <div className="factory-wi-description">
                    <PanelCard title={t('workItemPage.cards.description')}>{noDescription}</PanelCard>
                  </div>}
              </TabPanel>
              <TabPanel bare value="activity" className="factory-wi__panel select-text">
                <WorkItemAnswers key={JSON.stringify([item.project_id, item.id, snapshot?.epoch])} entry={entry}
                  windowAsks={inbox?.asks ?? entry.asks} epoch={snapshot?.epoch} fileRead={load?.fileRead}
                  visible={visible} models={models} modelMeta={modelMeta} onOpenPage={onOpenPage} />
                {description.failed && <NoticeLine text={t('workItemPage.descriptionFailed')} retry={description.retry} />}
                {timeline.failed && <NoticeLine text={t('workItemPage.activityFailed')} retry={timeline.retry} />}
                {timeline.commentsFailure && <NoticeLine text={t('todo.commentsFailed')}
                  retry={timeline.commentsFailure.retry ? timeline.retry : undefined} />}
                {todo && <TodoCommentField comment={comment} />}
                <ActivityView entries={activity} filter={filter} onFilter={setFilter} models={models}
                  onOpenFinding={openFinding} userInitials={userInitials} />
              </TabPanel>
              <TabPanel bare value="messages" className="factory-wi__panel select-text">
                {agent
                  ? <AgentMessages key={JSON.stringify([item.project_id, snapshot?.epoch, agent.session_id])} sessionId={agent.session_id}
                    name={agentTitle(t, agent)} agent={agent} active={visible && tab === 'messages'} openConversation={() => setTab('chat')} />
                  : <p className="factory-wi-empty">{t('workItemPage.messages.none')}</p>}
              </TabPanel>
            </div>
          </div>
          <div className="factory-wi__side">
            {/* The document stays mounted on every tab, so an edit in it
                survives a switch. */}
            <TabPanel bare value="overview" keepMounted className="factory-wi__doc select-text">
              {descriptionProps ? <LabeledDescription {...descriptionProps} inPlace /> : noDescription}
            </TabPanel>
            <div className="factory-wi__rest">
              <section className="factory-wi__waits select-text" aria-label={t('workItemPage.waits')}>
                {accounts.length > 0 && <AccountLine projectId={item.project_id} repositories={accounts} />}
                {signOffNotice}
                {item.pending_close && <div><Button size="sm" onClick={() => lifecycle.inspect?.(item.id)}>{t(item.pending_close === 'merge' ? 'lifecycle.reviewChecks' : 'lifecycle.reviewCleanup')}</Button></div>}
                {agent && startNode}
                {reviewingLocally && <p role="status" className="factory-wi-empty">{t('workItemPage.deniedDraft.local')}</p>}
                {closeView && <CloseCard view={closeView} live={live} onClose={() => lifecycle.close?.([item.id], closeView.handoff)} />}
                {ticketWaiter && <TicketDueLine agent={ticketWaiter} />}
                {lineAgent && <WorkItemPlanLine agent={lineAgent} name={agentTitle(t, lineAgent)} events={events} openAsks={entry.asks} />}
                {children}
              </section>
              <aside className="factory-wi__right select-text" aria-label={t('workItemPage.rightHalf')}>
                <div className="factory-wi__top">
                  {/* Without the history, the rows can't say who is signed off.
                      The Activity tab says so over its own timeline. */}
                  {timeline.failed && tab !== 'activity' && <NoticeLine text={t('workItemPage.activityFailed')} retry={timeline.retry} />}
                  <WorkItemAgents groups={groups} models={models} onOpenAgent={openAgent} />
                </div>
                <div className="factory-wi__cards">
                  {pages.failed && <NoticeLine text={t('workItemPage.findingsFailed')} retry={pages.retry} />}
                  {findingsPage && <WorkItemFindings key={findingsPage.page_id} page={findingsPage} workItemId={item.id}
                    ticket={item.sources.find(source => source.provider === 'linear')?.ref} agents={entry.agents}
                    onOpenFinding={openFinding} refresh={fileRead} visible={visible} connected={connected} />}
                  <PanelCard title={t('workItemPage.cards.properties')} open={propertiesOpen} onOpenChange={setPropertiesOpen}>
                    <WorkItemProperties item={item} projectName={projectName?.(item.project_id)} creator={creator}
                      request={request} onRequestHandled={() => setRequest(null)} />
                  </PanelCard>
                  <PanelCard title={t('workItemPage.cards.stages')}><StagesCard rows={stageCardRows(entry)} /></PanelCard>
                  <PanelCard title={t('workItemPage.cards.cost')}><CostCard summary={cost} /></PanelCard>
                  {tab !== 'activity' && <PanelCard title={t('workItemPage.activity.title')} action={<Button variant="link" className="ms-auto"
                    onClick={() => setTab('activity')}>{t('workItemPage.activity.seeAll')}</Button>}>
                    <ActivityList entries={activity.slice(0, ACTIVITY_CARD_ENTRIES)} models={models} onOpenFinding={openFinding}
                      userInitials={userInitials} />
                  </PanelCard>}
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
          </div>
        </div>
      </SavedStartFrameContext.Provider>
    </Tabs>
  </article>;
}
