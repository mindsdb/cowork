/* The Inbox's work items and one work item's page, the Agents list, Settings'
   Projects and the side bar's foot, with the longest words each holds. */
import { useState } from 'react';
import { Sun } from 'lucide-react';
import Sidebar from '../../src/renderer/cowork/components/Sidebar';
import { ToastProvider } from '../../src/renderer/cowork/components/ui/Toast';
import { FactoryAgentsView } from '../../src/renderer/cowork/factory/agents/FactoryAgentsView';
import { FactoryInboxMain } from '../../src/renderer/cowork/factory/inbox/FactoryInbox';
import { agent, ask, snapshot, workItem, workItemUuid } from '../../src/renderer/cowork/factory/inbox/inboxFixtures';
import { buildEntries, WORK_ITEMS_TABS } from '../../src/renderer/cowork/factory/inbox/inboxModel';
import type { FactoryInbox, PendingMoveView } from '../../src/renderer/cowork/factory/inbox/useFactoryInbox';
import { WorkItemActionsProvider } from '../../src/renderer/cowork/factory/keys/workItemActions';
import { FactoryProjectsPane } from '../../src/renderer/cowork/factory/projects/FactoryProjectsPane';

const params = new URLSearchParams(location.search);
const nothing = () => undefined;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const LONG_TITLE = 'Keep the nightly import’s place when the billing API stops answering halfway through a page of invoices';

const STATE = snapshot({
  work_items: [
    workItem(1, { title: LONG_TITLE, session_ids: ['limited', 'working'] }),
    workItem(2, { title: 'Rotate the deploy key', item_type: 'todo', state: 'draft', flow_step: null, agent_step: null, created_at: ago(20) }),
    workItem(3, { title: 'Fix the flaky login test', state: 'done', finished_at: ago(30), updated_at: ago(30) }),
    workItem(4, { title: 'Retry the sync job', state: 'done', took_hours: 1.25, first_estimate_high_hours: 12.5, finished_at: ago(90), updated_at: ago(90) }),
  ],
  sessions: [
    /* At a usage limit with no word since: the list's longest state. */
    agent('limited', workItemUuid(1), { name: 'Review', flow_agent: 'review', state: 'limit_reached', line_code: 'limit_reached', group: 'needs_you',
      state_since: ago(300), last_signal_at: ago(90) }),
    agent('working', workItemUuid(1), { state_since: ago(12), last_signal_at: ago(1) }),
  ],
});
const LOAD = { snapshot: STATE, loading: false, failed: false, stale: false, live: true, syncedAt: null, retry: nothing };
/* No Close, Drop, Reopen or Undo waits on the snapshot. */
const NO_PENDING: PendingMoveView = { moves: new Map(), stopping: new Set() };

/* The project's coordinator in Stopping, whose Stop could not ask it for its
   note because of a dialog in its terminal: the longest line a stop shows,
   with Stop now beside it. */
const STOPPING_COORDINATOR = agent('coordinator', null, {
  name: 'coordinator', flow_agent: 'coordinator', state: 'stopping', state_since: ago(3), line_code: 'stop_wrap_up_unfinished', action_code: 'stop_now',
  line_args: { exit_code: null, background_tasks: 0, recurring_crons: 0, reason: null, until: null, cause: 'dialog' },
});
const COORDINATOR_LOAD = { ...LOAD, snapshot: { ...STATE, sessions: [STOPPING_COORDINATOR, ...STATE.sessions] } };

/* Two asks of the project's coordinator, which have no work item: one longer
   than the pane, and one short. */
const COORDINATOR_ASKS = [
  ask('long', { kind: 'question', source: 'mcp', expiry_effect: 'no_answer', session_id: 'coordinator', work_item_id: null, storeEpoch: STATE.epoch, opened_seq: 1,
    summary: 'Should the nightly import keep its place when the billing API stops answering halfway through a page of invoices, or start that page again from its first invoice on the next night?' }),
  ask('short', { kind: 'question', source: 'mcp', expiry_effect: 'no_answer', session_id: 'coordinator', work_item_id: null, storeEpoch: STATE.epoch, opened_seq: 2,
    summary: 'Which milestone comes first?' }),
];

/* The list and a page read the entries, the load and the view; the rest answers nothing. */
const inbox = (view: FactoryInbox['view'], showItem: FactoryInbox['showItem'] = nothing) => ({
  load: LOAD, asks: params.has('asks') ? COORDINATOR_ASKS : [], answer: async () => undefined, undoRuleSave: async () => undefined, chips: [], setChips: nothing,
  listSnapshot: params.has('asks') ? { ...STATE, open_asks: COORDINATOR_ASKS } : STATE,
  openAskCount: 0, newAskCount: 0, markAsksSeen: nothing, showNotification: nothing,
  entries: buildEntries(STATE), latest: buildEntries(STATE), pendingUpdates: 0, applyUpdates: nothing,
  holdHandlers: () => ({}), releaseList: nothing, view, showTab: nothing, showList: nothing, showItem,
} as unknown as FactoryInbox);

/* `tab` picks the pill, and `asks` adds the coordinator's. */
export function WorkItems() {
  const [view, setView] = useState<FactoryInbox['view']>(() => ({
    kind: 'list', tab: WORK_ITEMS_TABS.find(tab => tab === params.get('tab')) ?? 'all',
  }));
  return <WorkItemActionsProvider value={{ reopen: nothing } as never}>
    <FactoryInboxMain storeKey="fixture" visible connected inbox={inbox(view, (id, itemType) => setView({ kind: 'item', id, itemType }))} />
  </WorkItemActionsProvider>;
}

export function WorkItemTitle() {
  return <FactoryInboxMain storeKey="fixture" visible connected inbox={inbox({ kind: 'item', id: workItemUuid(1) } as FactoryInbox['view'])} />;
}

/* `coordinator=stopping` adds the project's coordinator in Stopping. */
export function Agents() {
  return <FactoryAgentsView load={(params.get('coordinator') === 'stopping' ? COORDINATOR_LOAD : LOAD) as never} pendingMoves={NO_PENDING}
    storeKey="fixture" serverOnline={false} models={undefined}
    onOpenAgent={nothing} onOpenPage={nothing} onOpenArtifact={nothing} onOpenWorkItem={nothing} />;
}

export function Projects() {
  return <FactoryProjectsPane onOpenProject={nothing} projects={[{ id: 'p1', name: 'general' },
    { id: 'p2', name: 'the-warehouse-sync-service-with-the-longest-name-anyone-has-given-a-project-so-far' }]} />;
}

/* Factory's side bar while Cowork's service doesn't answer. */
/* `&offline` stops Cowork's service, which the desktop app's side bar says in a row of its own. */
export function Foot() {
  return <ToastProvider><div style={{ height: 600, display: 'flex' }}>
    <Sidebar {...{
      route: 'home', projects: [], tasks: [], activeWorkspace: 'factory', showFactory: true, serverOnline: !params.has('offline'), terminalToggle: true,
      displayToggle: { label: 'Use the light theme', icon: <Sun size={14} />, onClick: nothing },
      account: { name: 'Alexandra Morgan-Fitzgerald', email: 'alexandra.morgan@example.com', organization: 'Northwind Traders' },
      factoryFooterNotice: 'Reconnecting to Cowork’s service… Lists keep what they last loaded.',
      onNavigate: nothing, onWorkspaceChange: nothing, onNewTask: nothing, onOpenTask: nothing, onToggleCollapse: nothing,
    } as never} />
  </div></ToastProvider>;
}
