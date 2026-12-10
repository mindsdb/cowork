import { useEffect } from 'react';
import type { ComponentProps } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { FactoryInboxMain, InboxSnapshotProvider, WorkItemOpenerProvider } from '../inbox/FactoryInbox';
import type { FactoryInbox, InboxView } from '../inbox/useFactoryInbox';
import { FactoryAgentsView } from '../agents/FactoryAgentsView';
import { FactoryAgentTab } from '../agent/FactoryAgentTab';
import { FactoryLibraryWindow } from '../library/FactoryLibrary';
import { FactoryLibraryTab } from '../library/FactoryLibraryTab';
import type { OpenLibraryTab } from '../library/LibraryPage';
import { FactoryStartBox } from '../start/FactoryStartBox';
import { FactoryStartColumn } from './FactoryStartColumn';
import type { FactoryWorkspaceProps } from './types';
import type { WorkspaceRoute } from './workspaceModel';

export function inboxViewFor(route: WorkspaceRoute | undefined, list: InboxView, epoch?: number): InboxView {
  const target = route?.notification;
  const current = target?.kind === 'inbox' || target?.storeEpoch === undefined || target.storeEpoch === epoch;
  if (target && !current && epoch !== undefined) return { kind: 'list', tab: 'open' };
  if (route?.kind === 'workItem' && route.id) {
    return { kind: 'item', id: route.id, notification: current && (target?.kind === 'agent' || target?.kind === 'work-item') ? target : undefined };
  }
  if (current && target?.kind === 'coordinator') return { kind: 'coordinator', notification: target };
  return { kind: 'list', tab: route?.listTab ?? (list.kind === 'list' ? list.tab : 'open'), notification: target?.kind === 'inbox' ? target : undefined };
}

type LocationContext = Parameters<FactoryWorkspaceProps['renderRoute']>[1];
type StartProps = ComponentProps<typeof FactoryStartBox>;
type LibraryProps = ComponentProps<typeof FactoryLibraryWindow>;
type Outcome = 'ready' | 'missing' | 'error';

interface Props {
  route: WorkspaceRoute;
  context: LocationContext;
  inbox: FactoryInbox;
  keysActive: boolean;
  storeKey: string;
  serverOnline: boolean;
  requests: NonNullable<LibraryProps['requests']>;
  loadProjects: LibraryProps['loadProjects'];
  models: StartProps['models'];
  modelMeta: StartProps['modelMeta'];
  projectName: (id: string) => string | undefined;
  startProps: StartProps;
  onOpenMemories: () => void;
  onOpenCoordinator?: (sessionId: string) => void;
  canOpenCoordinator?: (projectId: string) => boolean;
  onOutcome: (key: string, route: WorkspaceRoute, outcome: Outcome, title?: string) => void;
  receipt?: ComponentProps<typeof FactoryAgentTab>['receipt'];
}

export function FactoryTabContent({ route, context, inbox, keysActive, storeKey, serverOnline, requests, loadProjects,
  models, modelMeta, projectName, startProps, onOpenMemories, onOpenCoordinator, canOpenCoordinator, onOutcome, receipt }: Props) {
  const { t } = useTranslation('factory');
  const { tabKey, visible, close, open } = context;
  const isItem = route.kind === 'workItem';
  const item = isItem && inbox.latest.find(entry => entry.item.id === route.id);
  const load = inbox.load;
  const itemOutcome = item ? 'ready' : load.failed ? 'error' : load.snapshot && !load.stale ? 'missing' : null;
  useEffect(() => {
    if (isItem && itemOutcome) onOutcome(tabKey, route, itemOutcome);
  }, [isItem, itemOutcome, onOutcome, route, tabKey]);
  const onPage: OpenLibraryTab = (target, otherPane, detail) => {
    const next = { ...target, kind: 'page' as const };
    if (detail) requests.seedPage(next, detail, load.snapshot?.epoch);
    open(next, { otherPane, inPlace: !otherPane && tabKey.startsWith('workItem:') });
  };
  const onAgent = (id: string, terminalOnly = false) => open({ kind: 'agent', id, ...(terminalOnly && { section: 'terminal' as const }) },
    { inPlace: isItem });
  const onItem = (id: string) => open({ kind: 'workItem', id });
  const onList = (projectId?: string) => open({ kind: 'library', ...(projectId && { projectId }) });
  const report = (result: Outcome, title?: string) => onOutcome(tabKey, route, result, title);
  switch (route.kind) {
    case 'inbox':
    case 'workItem':
      return <><FactoryInboxMain inbox={{ ...inbox, view: inboxViewFor(route, inbox.view, load.snapshot?.epoch), showItem: onItem,
        showList: inbox.showList,
        showTab: tab => open({ kind: 'inbox', listTab: tab }, { atRoot: true }) }}
        models={models} modelMeta={modelMeta} onStarted={startProps.onStarted} onOpenPage={onPage} navigationActive={context.active && keysActive}
        projectName={projectName} storeKey={storeKey} onOpenMemories={onOpenMemories}
        visible={visible && keysActive} connected={serverOnline && !load.stale && !load.failed} />
        {isItem && (itemOutcome === 'missing' || itemOutcome === 'error') &&
          <Button size="sm" variant="subtle" onClick={close}>{t('workspace.closeTab')}</Button>}
      </>;
    case 'agents':
      return <FactoryAgentsView load={load} storeKey={storeKey} serverOnline={serverOnline} projectName={projectName} onOpenAgent={onAgent}
        models={models} onOpenCoordinator={onOpenCoordinator} canOpenCoordinator={canOpenCoordinator} revealAgent={context.active && keysActive ? route.revealAgent : undefined} />;
    case 'agent':
      return route.id && <FactoryAgentTab sessionId={route.id} navigation={route} section={route.section} notification={route.notification} active={visible && keysActive} focused={context.active && keysActive}
        inbox={{ ...inbox, showItem: onItem }} receipt={receipt} models={models} modelMeta={modelMeta}
        onStarted={startProps.onStarted} onOutcome={report} onClose={close} onOpenPage={onPage} />;
    // A Library page's tray reads its writer's state from the Inbox snapshot.
    case 'library':
      return <WorkItemOpenerProvider value={onItem}><InboxSnapshotProvider value={load.snapshot}>
        <FactoryLibraryWindow key={route.projectId} initialProjectId={route.projectId ?? null} requests={requests} loadProjects={loadProjects}
          serverOnline={serverOnline} onOpenPage={onPage} onRemoved={context.removePage} />
      </InboxSnapshotProvider></WorkItemOpenerProvider>;
    case 'page':
      return route.id && <WorkItemOpenerProvider value={onItem}><InboxSnapshotProvider value={load.snapshot}>
        <FactoryLibraryTab pageId={route.id} navigation={route} readVisit={context.pageOpen} line={route.line} heading={route.heading}
          active={visible && keysActive} focused={context.active && keysActive} requests={requests} serverOnline={serverOnline} onOpenPage={onPage} onList={onList}
          epoch={load.snapshot?.epoch} onRemoved={context.removePage} onClose={close} onOutcome={report} />
      </InboxSnapshotProvider></WorkItemOpenerProvider>;
    case 'start':
      return <FactoryStartColumn title={t('workspace.startWork')} lead={t('workspace.welcomeLead')}>
        <FactoryStartBox key={route.projectId} {...startProps} standalone />
      </FactoryStartColumn>;
    default:
      return null;
  }
}
