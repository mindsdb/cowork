import './factory-work-items-bridge';
import { StrictMode, useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import Sidebar from '../cowork/components/Sidebar';
import { ToastProvider } from '../cowork/components/ui/Toast';
import type { ConnectorConnection } from '../cowork/api';
import type { CodeProject } from '../cowork/code/api';
import { InboxSidebarSection, useFactoryInbox, useIgnoredEnvLines } from '../cowork/factory/inbox/FactoryInbox';
import { WorkItemLifecycleHost } from '../cowork/factory/inbox/WorkItemLifecycleHost';
import { WorkItemRemindHost } from '../cowork/factory/inbox/WorkItemRemindHost';
import {
  FactoryWorkItemActions, useWorkItemActions, WorkItemActionsProvider,
} from '../cowork/factory/keys/workItemActions';
import { useLibraryRequests } from '../cowork/factory/library/libraryRequests';
import { defaultPreferences } from '../cowork/factory/library/pages';
import { FactoryProjectSettingsProvider, useOpenFactoryProjectSettings } from '../cowork/factory/projectSettings/FactoryProjectSettings';
import { FactoryStartBox } from '../cowork/factory/start/FactoryStartBox';
import { FactoryRail } from '../cowork/factory/workspace/FactoryRail';
import { factoryCountsOf, hasCount } from '../cowork/factory/workspace/counts';
import { FactorySideBar, START_WORK_SHORTCUT } from '../cowork/factory/workspace/FactorySideBar';
import { FactoryViewContent } from '../cowork/factory/workspace/FactoryViewContent';
import { FactoryWorkspace } from '../cowork/factory/workspace/FactoryWorkspace';
import type { FactorySideBarProps } from '../cowork/factory/workspace/types';
import { useWorkspaceItems } from '../cowork/factory/workspace/useWorkspaceItems';
import { useWorkspacePanes } from '../cowork/factory/workspace/useWorkspacePanes';
import { useWorkspaceRestore } from '../cowork/factory/workspace/useWorkspaceRestore';
import { activeView, initialWorkspace, workspaceReducer } from '../cowork/factory/workspace/workspaceModel';
import { useTranslation } from '../lib/i18n';
import {
  FACTORY_START_PREFILL_PATH, FACTORY_TRAY_NOTES_PATH, FACTORY_TRAY_SENDS_PATH, type StartPrefill, type TraySendList, type WorkItemEventsPage,
} from '../../shared/factory-contract';
import { SYNC_JOB_ID } from './factory-sample-ids';
import { FINDING_ID, isScene, LOGIN_ID, PROJECT_ID, SCENE_REPOSITORY, sceneOf } from './factory-work-item-scenes';

/* ENG-4813's work item page boards, drawn by the app's own parts in the
   Normal style in Dark: the side bar, its rail, and the sync job's page in
   Linear's layout, or the work items list behind Project settings.
   ?scene names the board (factory-work-item-scenes.ts): start, draft, more,
   due, account, activity, project, rerun, or library for ENG-5501's
   Library page, where &page=long draws R8-Reader-UltraWide's longer page
   and &comment=none leaves out the comment whose thread takes a margin.
   On findings, &chips=full gives Plan, Build and Review all four chips.
   Remind me later comes from the app's own host (WorkItemRemindHost), and
   ?actions=later adds the Combine action that the app's providers don't
   offer yet.
   Open with `npm run dev:renderer` at
   /visual-fixtures/factory-work-items.html?scene=start. Times read at the
   board's clock only when the page's clock is fixed at 11:02 AM on Tue
   1 Dec 2026 (11:14 AM for rerun, and 11:02 AM on Tue 15 Dec 2026 for
   library). The capture opens the More menu, the Due calendar and the
   Activity view, and folds the side bar's groups the board folds. */

const params = new URLSearchParams(window.location.search);
const sceneName = params.get('scene');
if (!isScene(sceneName)) throw new Error(`?scene must name a board's scene, not ${sceneName}`);
const scene = sceneOf(sceneName, { longPage: params.get('page') === 'long', noComment: params.get('comment') === 'none',
  fullChips: params.get('chips') === 'full' });
document.body.dataset.theme = 'dark';
document.body.dataset.skin = 'normal';
document.body.classList.add('gf-theme-dark');

const projectRow = { id: PROJECT_ID, name: sceneName === 'project' ? 'beta' : 'general', resources: [] };
/* The coding projects read that R12's dialog fills its fields from. */
const codeProject: CodeProject = {
  schema_version: 1, id: PROJECT_ID, name: 'beta', folders: [], connections: [
    { provider: 'github', name: 'Northwind work', label: 'Northwind work' },
    { provider: 'github', name: 'Personal', label: 'Personal' },
    { provider: 'linear', name: 'Northwind', label: 'Northwind' },
  ],
  resources: [{ id: SCENE_REPOSITORY.resource_id, name: SCENE_REPOSITORY.repo, kind: 'repository', commands: [],
    source_url: 'https://github.com/mindsdb/cowork.git', provider: 'github', repository: SCENE_REPOSITORY.repo, connector_name: null,
    default_branch: 'staging', checkout_strategy: 'worktree' }],
  environment: { variables: {}, port_names: [] }, default_engine_id: '', default_model: '', permission_mode: 'supervised',
  created_at: '2026-11-30T13:38:00.000Z', updated_at: '2026-11-30T13:38:00.000Z',
};
/* The account's connections, as Connect Apps and Data lists them. */
const CONNECTIONS: ConnectorConnection[] = [
  { engine: 'github', name: 'Northwind work', display_name: 'Northwind work', status: 'connected' },
  { engine: 'github', name: 'Personal', display_name: 'Personal', status: 'connected' },
  { engine: 'linear', name: 'Northwind', display_name: 'Northwind', status: 'connected' },
];

const answer = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const unanswered = new Set<string>();
window.fetch = (input: RequestInfo | URL) => {
  const url = new URL(input instanceof Request ? input.url : input, window.location.href);
  const path = url.pathname;
  if (sceneName === 'plan-handoff') {
    if (path === '/api/v1/coding/projects/' + PROJECT_ID) return answer({ ...codeProject,
      resources: codeProject.resources?.map(repo => ({ ...repo, local_path: '/Users/alex/Projects/mindsdb/cowork' })) });
    if (path.endsWith('/factory/version')) {
      return answer({ factory_api_version: '0123456789ab', factory_api_markers: ['skill-dependencies'] });
    }
    if (path.endsWith('/factory/skill-dependencies')) {
      const roots = ['small-fix', 'kickoff-ticket'];
      return answer({ roots, skills: roots.map(name => ({ name, layer: 'built_in', source_name: 'Built-in',
        version: '1', replaced: [], requires: [] })), warnings: [], refusal: null });
    }
  }
  if (path.endsWith('/factory/state')) return answer(scene.snapshot);
  if (path.endsWith(`/factory/work-items/${SYNC_JOB_ID}/events`)) {
    const after = Number(url.searchParams.get('after') ?? 0);
    const events: WorkItemEventsPage = { items: scene.events.filter(row => row.seq > after), as_of_seq: 40, epoch: scene.snapshot.epoch,
      more: false };
    return answer(events);
  }
  if (/\/factory\/work-items\/[^/]+\/events$/.test(path)) {
    return answer({ items: [], as_of_seq: 40, epoch: scene.snapshot.epoch, more: false } satisfies WorkItemEventsPage);
  }
  if (path === FACTORY_TRAY_SENDS_PATH && url.searchParams.has('work_item_id')) {
    return answer({ sends: url.searchParams.get('work_item_id') === SYNC_JOB_ID ? scene.sends : [] } satisfies TraySendList);
  }
  /* The tray of the Library page the scene opens: its notes and its sends. */
  if (path === FACTORY_TRAY_NOTES_PATH && scene.tray) return answer(scene.tray);
  if (path === FACTORY_TRAY_SENDS_PATH && scene.tray && url.searchParams.has('page_id')) {
    return answer({ sends: scene.sends.filter(send => send.page_id === url.searchParams.get('page_id')) } satisfies TraySendList);
  }
  /* No work item was a to-do with comments. */
  if (/\/factory\/work-items\/[^/]+\/comments$/.test(path)) return answer({ comments: [] });
  if (path.endsWith('/factory/library/pages')) return answer({ pages: scene.pages });
  if (path.endsWith('/factory/library/preferences')) return answer(defaultPreferences);
  const page = scene.pages.find(candidate => path.endsWith('/factory/library/pages/' + candidate.page_id));
  if (page) return answer(page);
  if (/\/factory\/library\/pages\/[^/]+\/read$/.test(path)) return answer({});
  /* The versions of the page the scene's versions name: the sync job's description, or the library scene's finding. */
  const versions = /\/factory\/library\/pages\/([^/]+)\/versions(?:\/(\d+))?$/.exec(path);
  const pageVersions = versions ? scene.versions.filter(row => row.page_id === versions[1]) : [];
  if (versions && pageVersions.length > 0) {
    if (versions[2] === undefined) return answer({ versions: pageVersions });
    const row = pageVersions.find(candidate => candidate.version === Number(versions[2]));
    return row ? answer({ ...row, body_markdown: scene.versionBody(row.version) }) : answer({ detail: 'not_found' }, 404);
  }
  if (path.endsWith(`/factory/projects/${PROJECT_ID}/connections`)) {
    return scene.connections ? answer(scene.connections) : answer({ detail: 'not_found' }, 404);
  }
  if (path.endsWith('/api/v1/coding/projects')) return answer({ items: [codeProject], unified_projects: true });
  if (path.endsWith(`/projects/${PROJECT_ID}`)) return answer(projectRow);
  if (path === FACTORY_START_PREFILL_PATH) {
    return answer({
      prefill: { harness: 'claude_code', launch_mode: 'own_login', mode: 'manual', ultracode: false, model: null, effort: null },
      prefill_source: 'harness_default',
    } satisfies StartPrefill);
  }
  if (path.endsWith('/factory/agents/preferences')) return answer({ work_item_id: null, harness: null, show_cost: false });
  if (path.endsWith('/factory/answers')) return answer({ asks: [], next_before: null });
  if (path.endsWith('/security/events')) return answer({ events: [] });
  /* Each read the scene doesn't answer, once, so a capture can name it. */
  if (!unanswered.has(path)) {
    unanswered.add(path);
    console.info('[fixture] unanswered', path);
  }
  return answer({ detail: 'not_found' }, 404);
};
window.EventSource = class extends EventTarget {
  onopen?: () => void;
  private timer: ReturnType<typeof setTimeout>;
  constructor() {
    super();
    this.timer = setTimeout(() => this.onopen?.(), 10);
  }
  close() { clearTimeout(this.timer); }
} as unknown as typeof EventSource;

/* The sync job's page, the work items list for R12, or the finding for ENG-5501. */
function sceneLayout() {
  const route = sceneName === 'project' ? { kind: 'inbox' as const }
    : sceneName === 'library' ? { kind: 'page' as const, id: FINDING_ID, workItemId: LOGIN_ID }
    : { kind: 'workItem' as const, id: SYNC_JOB_ID, title: 'Add retry to the sync job' };
  return workspaceReducer(initialWorkspace(), { type: 'open', route, options: {} });
}

/* R12 opens Project settings as the account line's link does, on
   mindsdb/cowork's picker, once the Inbox is live and the page gets the
   window event `fixture:open-project-settings`, so a capture can fold the
   side bar's groups before the dialog covers them. */
function OpenProjectSettings({ ready }: { ready: boolean }) {
  const open = useOpenFactoryProjectSettings();
  const [asked, setAsked] = useState(false);
  const opened = useRef(false);
  useEffect(() => {
    const ask = () => setAsked(true);
    window.addEventListener('fixture:open-project-settings', ask);
    return () => window.removeEventListener('fixture:open-project-settings', ask);
  }, []);
  useEffect(() => {
    if (!ready || !asked || opened.current || sceneName !== 'project') return;
    opened.current = true;
    open(PROJECT_ID, { repositoryId: SCENE_REPOSITORY.resource_id });
  }, [ready, asked, open]);
  return null;
}

/* ?actions=later: Combine, which no provider in the app offers yet, so the
   More menu can be seen with it. */
function LaterActions({ children }: { children: ReactNode }) {
  const actions = useWorkItemActions();
  if (params.get('actions') !== 'later') return <>{children}</>;
  return <WorkItemActionsProvider value={{ ...actions, combine: () => {} }}>{children}</WorkItemActionsProvider>;
}

function Fixture() {
  const panes = useWorkspacePanes('fixture');
  const { replaceLayout, open } = panes;
  const restore = useWorkspaceRestore({ scopeKey: 'fixture', enabled: false, layout: panes.layout, replaceLayout });
  useEffect(() => { replaceLayout(sceneLayout()); }, [replaceLayout]);
  const route = panes.route;
  const view = route.kind === 'workItem' ? 'inbox'
    : route.kind === 'inbox' || route.kind === 'library' || route.kind === 'agents' ? route.kind : 'welcome';
  const inbox = useFactoryInbox({ enabled: true, storeKey: 'fixture',
    onOpen: next => open(next.kind === 'item' ? { kind: 'workItem', id: next.id } : { kind: 'inbox' }) });
  const { t } = useTranslation('factory');
  const requests = useLibraryRequests('fixture');
  const items = useWorkspaceItems('fixture', panes, inbox, restore.restoredPanes, true, true, () => {});
  const selection = { workItemId: items.describe(activeView(panes.layout)).workItem?.id,
    agentId: route.kind === 'agent' ? route.id : undefined, pageId: route.kind === 'page' ? route.id : undefined };
  const envLines = useIgnoredEnvLines(true, true);
  const counts = factoryCountsOf(inbox);
  const sideBar: FactorySideBarProps = {
    view,
    views: { inbox: true, agents: true, library: true },
    counts,
    onOpen: next => (next === 'inbox' ? inbox.showList() : open({ kind: next })),
    rowActive: { inbox: view === 'inbox' && inbox.view.kind === 'list' },
    onOpenCoordinator: () => {},
    onStartWork: () => open({ kind: 'start' }),
    groups: <InboxSidebarSection inbox={inbox} active={view === 'inbox'} keysActive envLines={envLines} startShortcut={START_WORK_SHORTCUT}
      selection={selection} onOpen={open} />,
  };
  const startProps = (sourceKey: string) => ({ embedded: true, projects: [projectRow], storeKey: 'fixture',
    initialProjectId: projectRow.id, focusRequest: null, onStarted: items.started.bind(null, sourceKey) });
  return (
    <div style={{ display: 'flex', overflow: 'hidden', padding: 9, gap: 9, width: '100vw', height: '100vh' }} data-shot="window">
      <Sidebar
        tasks={[]}
        onNavigate={() => {}}
        showWorkspaceSwitch
        activeWorkspace="factory"
        onWorkspaceChange={() => {}}
        showFactory
        serverOnline
        factoryDot={hasCount(counts.openAsks)}
        factoryFooterNotice={inbox.load.stale ? t('workspace.reconnecting') : null}
        factoryBody={<FactorySideBar {...sideBar} />}
        factoryRail={<FactoryRail {...sideBar} onOpenSearch={() => {}} />}
        collapsed={false}
        onToggleCollapsed={() => {}}
        onOpenSearch={() => {}}
      />
      <main style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <FactoryWorkspace panes={panes} describeRoute={items.describe}
          renderRoute={(shown, context) => <FactoryViewContent route={shown} context={context} inbox={inbox} keysActive
            storeKey="fixture" serverOnline={!inbox.load.stale} requests={requests} loadProjects={async () => [projectRow]}
            startProps={startProps(context.viewKey)} models={undefined} modelMeta={undefined} projectName={() => projectRow.name}
            onOpenMemories={() => {}} onOpenArtifact={() => {}} onOutcome={items.report} />}
          modeSwitch={null} startBox={<FactoryStartBox {...startProps('welcome')} />} onStartWork={sideBar.onStartWork} keysActive />
      </main>
      <WorkItemLifecycleHost storeKey={JSON.stringify([sceneName, inbox.load.snapshot?.epoch])} inbox={inbox} showPending />
      {inbox.load.snapshot && <WorkItemRemindHost key={JSON.stringify([sceneName, inbox.load.snapshot.epoch])} inbox={inbox} />}
      <OpenProjectSettings ready={inbox.load.live} />
    </div>
  );
}

/* A render error names its component stack, so a capture can say where it broke. */
createRoot(document.getElementById('root')!, {
  onUncaughtError: (error, info) => console.error('[fixture] render error', String(error), info.componentStack),
}).render(
  <StrictMode>
    <ToastProvider>
      <FactoryProjectSettingsProvider connections={CONNECTIONS} defaultEngineId="" defaultModel="" models={[]} modelMeta={{}}
        skillScopeKey="fixture" onOpenConnectors={() => {}} onOpenSkills={() => {}}>
        <FactoryWorkItemActions>
          <LaterActions><Fixture /></LaterActions>
        </FactoryWorkItemActions>
      </FactoryProjectSettingsProvider>
    </ToastProvider>
  </StrictMode>,
);
