import { useEffect, useMemo } from 'react';
import type { ComponentProps } from 'react';
import { useTranslation } from '../../../lib/i18n';
import type { FactoryAgentInfo } from '../../../../shared/factory-launch';
import type { ArtifactViewerArtifact } from '../../components/artifact';
import { FactoryInboxMain, InboxEntriesProvider, InboxSnapshotProvider, WorkItemOpenerProvider } from '../inbox/FactoryInbox';
import type { FactoryInbox, InboxView } from '../inbox/useFactoryInbox';
import type { WorkItemOpen } from '../inbox/workItemOpener';
import { FactoryAgentsView } from '../agents/FactoryAgentsView';
import { FactoryAgentTab } from '../agent/FactoryAgentTab';
import { CoordinatorNoProject, CoordinatorPage } from '../coordinator/CoordinatorPage';
import { FactoryLibraryWindow } from '../library/FactoryLibrary';
import { FactoryLibraryTab } from '../library/FactoryLibraryTab';
import type { OpenLibraryTab } from '../library/LibraryPage';
import { FactoryStartBox } from '../start/FactoryStartBox';
import { StartCatalogProvider } from '../start/startCatalog';
import { NewSessionProvider } from '../subSessions/NewSessionBox';
import { FactoryStartColumn } from './FactoryStartColumn';
import { scopeLoad, type ProjectScope } from './projectScope';
import type { FactoryWorkspaceProps } from './types';
import type { Outcome, Report } from './useRestoredTabs';
import { opensOnTerminal } from './useWorkspaceItems';
import type { WorkspaceRoute } from './workspaceModel';

export function inboxViewFor(route: WorkspaceRoute | undefined, list: InboxView, epoch?: number): InboxView {
  const target = route?.notification;
  const current = target?.kind === 'inbox' || target?.storeEpoch === undefined || target.storeEpoch === epoch;
  if (target && !current && epoch !== undefined) return { kind: 'list', tab: 'open' };
  if (route?.kind === 'workItem' && route.id) {
    /* The route doesn't say that Capture just added the to-do, so the Inbox's own view of it does. */
    const justAdded = list.kind === 'item' && list.id === route.id && list.justAdded;
    return { kind: 'item', id: route.id, notification: current && (target?.kind === 'agent' || target?.kind === 'work-item') ? target : undefined,
      ...(justAdded && { justAdded }) };
  }
  return { kind: 'list', tab: route?.listTab ?? (list.kind === 'list' ? list.tab : 'open'), notification: target?.kind === 'inbox' ? target : undefined };
}

type LocationContext = Parameters<FactoryWorkspaceProps['renderRoute']>[1];
type StartProps = ComponentProps<typeof FactoryStartBox>;
type LibraryProps = ComponentProps<typeof FactoryLibraryWindow>;

interface Props {
  route: WorkspaceRoute;
  context: LocationContext;
  /* The Inbox as the lists show it: its rows for the window's project alone,
     with `latest` and `load` whole for the pages that show one item (scopeInbox). */
  inbox: FactoryInbox;
  /* The window's project scope, which the Agents list shows alone (windowScope). Null shows every project. */
  projectScope?: ProjectScope | null;
  keysActive: boolean;
  storeKey: string;
  serverOnline: boolean;
  requests: NonNullable<LibraryProps['requests']>;
  loadProjects: LibraryProps['loadProjects'];
  models: StartProps['models'];
  modelMeta: StartProps['modelMeta'];
  projectName: (id: string) => string | undefined;
  startProps: StartProps;
  /* An agent's launch from a card on this view. */
  onStarted: (workItemId: string, agent: FactoryAgentInfo) => void;
  onOpenMemories: () => void;
  canOpenCoordinator?: (projectId: string) => boolean;
  /* Opens an artifact in Cowork's Artifacts view, from an Anton agent's row. */
  onOpenArtifact: (artifact: ArtifactViewerArtifact) => void;
  onOutcome: (route: WorkspaceRoute, report: Report) => void;
  receipt?: ComponentProps<typeof FactoryAgentTab>['receipt'];
}

/** The view a tab shows for one step of its history. Every view reads the
    Inbox snapshot: an agent named only by its session gets its kind there. */
export function FactoryViewContent(props: Props) {
  const { context, models, modelMeta } = props;
  /* A session the person started opens on its own page, with this view one step back. */
  const onSession = (agent: FactoryAgentInfo) => context.open({ kind: 'agent', id: agent.sessionId,
    ...(agent.workItemId && { workItemId: agent.workItemId }), ...(opensOnTerminal(agent) && { section: 'terminal' as const }) });
  return <InboxSnapshotProvider value={props.inbox.load.snapshot}>
    <NewSessionProvider active={context.visible} models={models} modelMeta={modelMeta} onStarted={onSession}><RouteView {...props} /></NewSessionProvider>
  </InboxSnapshotProvider>;
}

function RouteView({ route, context, inbox, projectScope = null, keysActive, storeKey, serverOnline, requests, loadProjects,
  models, modelMeta, projectName, startProps, onStarted, onOpenMemories, canOpenCoordinator, onOpenArtifact, onOutcome, receipt }: Props) {
  const { t } = useTranslation('factory');
  const { visible, back, open } = context;
  const isItem = route.kind === 'workItem';
  const item = isItem && inbox.latest.find(entry => entry.item.id === route.id);
  const load = inbox.load;
  /* A Library page's Send starts a coordinator that isn't running on the
     menus the Start box offers. */
  const catalog = useMemo(() => ({ models, modelMeta }), [models, modelMeta]);
  /* A snapshot that left the dropped items out (followPart) can't say the
     item is gone: the page asks for them, and the next read says. */
  const itemOutcome = item ? 'ready' : load.failed ? 'error'
    : load.snapshot && !load.stale && !load.snapshot.left_out.includes('dropped') ? 'missing' : null;
  useEffect(() => {
    if (isItem && itemOutcome) onOutcome(route, { outcome: itemOutcome });
  }, [isItem, itemOutcome, onOutcome, route]);
  const onPage: OpenLibraryTab = (target, detail) => {
    const next = { ...target, kind: 'page' as const, ...(detail?.work_item_id && { workItemId: detail.work_item_id }),
      ...(detail?.work_item_title && { workItemTitle: detail.work_item_title }) };
    if (detail) requests.seedPage(next, detail, load.snapshot?.epoch);
    open(next);
  };
  const onAgent = (id: string, terminalOnly = false) => open({ kind: 'agent', id, ...(terminalOnly && { section: 'terminal' as const }) });
  /* With an ask, the page opens with it in view, as a notification's click
     opens it: the Agents list's "+" opens its new Start ask this way. */
  const onItem = (id: string, askId?: string) =>
    open({ kind: 'workItem', id, ...(askId && { notification: { kind: 'work-item' as const, workItemId: id, askId } }) });
  /* The Library names a work item the window's list can leave out, so the tab takes its name from there. */
  const onLibraryItem: WorkItemOpen = (id, title) => open({ kind: 'workItem', id, ...(title && { title }) });
  /* A coordinator row's Open shows its project's coordinator page. */
  const onCoordinator = (sessionId: string) => {
    const row = load.snapshot?.sessions.find(agent => agent.session_id === sessionId);
    if (row && canOpenCoordinator?.(row.project_id) !== false) open({ kind: 'coordinator', projectId: row.project_id });
  };
  const onList = (projectId?: string) => open({ kind: 'library', ...(projectId && { projectId }) });
  /* An agent's or the coordinator's view reports its outcome and its title. */
  const report = (outcome: Outcome, title?: string) => onOutcome(route, { outcome, title });
  /* A Library page reports its own outcome, its project included. */
  const reportPage = (next: Report) => onOutcome(route, next);
  switch (route.kind) {
    case 'inbox':
    case 'workItem':
      return <FactoryInboxMain inbox={{ ...inbox, view: inboxViewFor(route, inbox.view, load.snapshot?.epoch),
        showTab: tab => open({ kind: 'inbox', listTab: tab }) }}
        models={models} modelMeta={modelMeta} onStarted={onStarted} onOpenPage={onPage} navigationActive={context.active && keysActive}
        onOpenAgent={(id, { terminal }) => open({ kind: 'agent', id, workItemId: route.id, ...(terminal && { section: 'terminal' as const }) })}
        projectName={projectName} storeKey={storeKey} onOpenMemories={onOpenMemories} onBack={back}
        visible={visible && keysActive} connected={serverOnline && !load.stale && !load.failed}
        workItemTab={route.tab} onWorkItemTab={context.workItemTab} />;
    case 'agents':
      return <FactoryAgentsView load={scopeLoad(load, projectScope)} pendingMoves={inbox.pendingMoves} storeKey={storeKey} serverOnline={serverOnline} projectName={projectName} onOpenAgent={onAgent}
        onOpenPage={onPage} onOpenArtifact={onOpenArtifact} onOpenWorkItem={onItem} models={models} onOpenCoordinator={onCoordinator} canOpenCoordinator={canOpenCoordinator} revealAgent={context.active && keysActive ? route.revealAgent : undefined}
        harnessFilter={route.harnessFilter} />;
    case 'coordinator':
      if (!route.projectId || canOpenCoordinator?.(route.projectId) === false) {
        return <CoordinatorNoProject />;
      }
      return <CoordinatorPage route={route} projectId={route.projectId} projectName={projectName?.(route.projectId)}
        storeKey={storeKey} serverOnline={serverOnline} inbox={{ ...inbox, showItem: onItem }} models={models} modelMeta={modelMeta}
        onOpenPage={onPage} onOpenMemories={onOpenMemories} active={visible && keysActive} focused={context.active && keysActive} onBack={back} onOutcome={report}
        onOpenHarness={harness => open({ kind: 'agents', harnessFilter: { harness } })} />;
    case 'agent':
      return route.id && <FactoryAgentTab sessionId={route.id} navigation={route} section={route.section} notification={route.notification} active={visible && keysActive} focused={context.active && keysActive}
        inbox={{ ...inbox, showItem: onItem }} receipt={receipt} models={models} modelMeta={modelMeta}
        onStarted={onStarted} onOutcome={report} onBack={back} onOpenPage={onPage} />;
    // A Library page's tray reads its writer's state from the Inbox snapshot,
    // and the list's group bars each work item's standing from its entries.
    case 'library':
      return <WorkItemOpenerProvider value={onLibraryItem}><InboxEntriesProvider value={inbox.latest}><StartCatalogProvider value={catalog}>
        <FactoryLibraryWindow key={JSON.stringify([route.projectId, route.workItemId])} initialProjectId={route.projectId ?? null}
          initialWorkItemId={route.workItemId} requests={requests} loadProjects={loadProjects}
          serverOnline={serverOnline} onOpenPage={onPage} onRemoved={context.removePage} onOpenSearch={context.openSearch} />
      </StartCatalogProvider></InboxEntriesProvider></WorkItemOpenerProvider>;
    case 'page':
      return route.id && <WorkItemOpenerProvider value={onLibraryItem}><StartCatalogProvider value={catalog}>
        <FactoryLibraryTab pageId={route.id} title={route.title} navigation={route} readVisit={context.pageOpen} line={route.line} heading={route.heading}
          fallbackHeading={route.fallbackHeading} sendId={route.sendId}
          active={visible && keysActive} focused={context.active && keysActive} requests={requests} serverOnline={serverOnline} onOpenPage={onPage} onList={onList}
          epoch={load.snapshot?.epoch} onRemoved={context.removePage} onBack={back} onOutcome={reportPage} />
      </StartCatalogProvider></WorkItemOpenerProvider>;
    case 'start':
      return <FactoryStartColumn title={t('startBox.title')}><FactoryStartBox key={route.projectId} {...startProps} /></FactoryStartColumn>;
    default:
      return null;
  }
}
