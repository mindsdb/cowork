import './factory-workspace-bridge';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FACTORY_START_PREFILL_PATH, type StartPrefill } from '../../shared/factory-contract';

import '../cowork/styles/globals.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import QuitConfirmHost from '../QuitConfirmHost';
import Sidebar from '../cowork/components/Sidebar';
import { ToastProvider } from '../cowork/components/ui/Toast';
import { WorkspaceModeSwitch, type WorkspaceMode } from '../cowork/components/WorkspaceModeSwitch';
import { InboxSidebarSection, useFactoryInbox, useIgnoredEnvLines } from '../cowork/factory/inbox/FactoryInbox';
import { agent, fourGroups, snapshot } from '../cowork/factory/inbox/inboxFixtures';
import { FactoryStartBox } from '../cowork/factory/start/FactoryStartBox';
import { FactoryProjectSettingsProvider } from '../cowork/factory/projectSettings/FactoryProjectSettings';
import { FactoryRail } from '../cowork/factory/workspace/FactoryRail';
import { factoryCountsOf, hasCount } from '../cowork/factory/workspace/counts';
import { FactorySideBar, START_WORK_SHORTCUT } from '../cowork/factory/workspace/FactorySideBar';
import { useLibraryRequests } from '../cowork/factory/library/libraryRequests';
import { defaultPreferences } from '../cowork/factory/library/pages';
import { useWorkspaceItems } from '../cowork/factory/workspace/useWorkspaceItems';
import { useWorkspaceRestore } from '../cowork/factory/workspace/useWorkspaceRestore';
import { FactoryTabContent } from '../cowork/factory/workspace/FactoryTabContent';
import { useTranslation } from '../lib/i18n';
import { agentsSnapshot, type AgentsCase } from './factory-agents-snapshot';
import { boardLayout, samplePages, workspaceSample } from './factory-workspace-samples';
import { useWorkspaceTabs } from '../cowork/factory/workspace/useWorkspaceTabs';
import { FactoryWorkspace } from '../cowork/factory/workspace/FactoryWorkspace';
import type { FactorySideBarProps, FactoryView } from '../cowork/factory/workspace/types';

/* Factory on Cowork's switch: the side bar, its rail, the Welcome tab with the
   Start box, and the Inbox.
   Open with `npm run dev:renderer` at /factory-workspace-fixture.html;
   ?case=cowork shows Cowork with Factory on the switch, ?collapsed the rail,
   ?dot the amber dot of an open ask, ?items an Inbox with work items in its
   groups, ?view=inbox the Inbox's list in the pane, ?before Cowork with
   Factory off the switch, ?draft a Start box draft with Feature picked,
   ?hosted the picks as they read signed in, ?ask=tab with ?items the open
   ask left to its Terminal only, ?ask=still the same ask after Claude Code
   kept asking in its Terminal past an Inbox allow, ?view=agents an empty
   Agents view in the pane, ?agents=list the Agents list with R9-Agents' rows,
   ?agents=deleted D-Delete's rows, one of them with its records deleted,
   ?restore the Inbox's list with the card after an unexpected close at 9:41
   PM with three agents open (add ?items for rows under it), ?quit the quit
   dialog for three running agents a moment after the page loads (add
   ?stopped for one agent that stays stopped), ?folder the coordinator kept
   back by a missing extra folder (alone, as after a quit and a reopen, or on
   the card with ?restore), and ?theme=dark the dark pass. The bridge
   supplies the card, the notice and the quit ask. */

const params = new URLSearchParams(window.location.search);
document.body.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';
document.body.classList.add(document.body.dataset.theme === 'dark' ? 'gf-theme-dark' : 'gf-theme-light');

const collapsed = params.has('collapsed');
// ?before draws Cowork as it was, with Factory off the switch.
const before = params.has('before');
const openAsks = params.has('dot') ? 2 : null;
const agentsParam = params.get('agents');
const agentsCase: AgentsCase | null = agentsParam === 'list' || agentsParam === 'deleted' ? agentsParam : null;
const viewParam = agentsCase ? 'agents' : params.get('view');
const restoreCard = params.has('restore');
const folderNotice = params.has('folder');
const quitAsk = params.has('quit');
// ?restore opens on the Inbox's list, where the card shows.
const startView: FactoryView = viewParam === 'inbox' || viewParam === 'agents' ? viewParam : restoreCard || folderNotice ? 'inbox' : 'welcome';
// ?draft fills the Start box as the canvas's first-open board draws it.
if (params.has('draft')) {
  sessionStorage.setItem('factory.startBox.fixture', JSON.stringify({
    projectId: 'p1', text: 'Fix the flaky login test', kind: 'feature',
    pick: { model: null, effort: null, ultracode: false }, request: null, receipt: null,
  }));
} else {
  sessionStorage.removeItem('factory.startBox.fixture');
}

// The preview Project has three configured kind rows and uses the harness default for the rest.
const project = { id: 'p1', name: 'engineering', resources: [] };
const picks = new Map([
  ['feature', { model: 'claude-opus-5-5', effort: 'high' }],
  ['small_fix', { model: 'claude-sonnet-5-5', effort: 'medium' }],
  ['docs', { model: 'claude-sonnet-5-5', effort: 'low' }],
]);
const board = params.get('board');
const populated = board && board !== 'Main' && board !== 'Terminal';
const askCase = params.get('ask');
const plain = agentsCase ? agentsSnapshot(agentsCase) : populated ? workspaceSample : params.has('items') ? fourGroups() : snapshot();
// ?folder lists the auth project's coordinator, whom the notice names.
const groups = folderNotice ? { ...plain, sessions: [...plain.sessions, agent('coord-1', null, {
  name: 'coord-auth', flow_agent: 'coordinator', project_id: 'p-auth', group: 'idle', state: 'idle',
})] } : plain;
const state = askCase === 'tab' || askCase === 'still'
  ? { ...groups, open_asks: groups.open_asks.map(open => ({
    ...open, answerable_in: ['tab' as const], terminal_reason: askCase === 'still' ? 'still_asks' as const : null,
  })) }
  : groups;
const answer = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
window.fetch = (input: RequestInfo | URL) => {
  const url = new URL(input instanceof Request ? input.url : input, window.location.href);
  const path = url.pathname;
  if (path.endsWith('/factory/library/pages')) return answer({ pages: samplePages });
  if (path.endsWith('/factory/library/preferences')) return answer(defaultPreferences);
  const page = samplePages.find(candidate => path.endsWith('/factory/library/pages/' + candidate.page_id));
  if (page) return answer(page);
  if (/\/factory\/library\/pages\/[^/]+\/read$/.test(path)) return answer({});
  if (path.endsWith('/factory/library/versions') || path.endsWith('/versions')) return answer({ versions: [] });
  if (path.endsWith('/projects/p1')) return answer(project);
  if (path === FACTORY_START_PREFILL_PATH) {
    const row = picks.get(url.searchParams.get('work_kind') ?? '');
    return answer({
      prefill: { harness: 'claude_code', launch_mode: 'own_login', mode: 'manual', ultracode: false,
        model: row?.model ?? null, effort: row?.effort ?? null },
      prefill_source: row ? 'kind_of_work_table' : 'harness_default',
    } satisfies StartPrefill);
  }
  if (path.endsWith('/factory/agents/preferences')) return answer({ work_item_id: null, harness: null, show_cost: false });
  if (path.endsWith('/factory/state')) return answer(state);
  if (path.endsWith('/security/events')) return answer({ events: [] });
  return Promise.resolve(new Response('{}', { status: 404 }));
};
window.EventSource = class extends EventTarget {
  onopen?: () => void;
  onerror?: () => void;
  private timer: ReturnType<typeof setTimeout>;
  constructor() {
    super();
    this.timer = setTimeout(() => {
      this.onopen?.();
      if (board === 'W-Conn') this.timer = setTimeout(() => this.onerror?.(), 200);
    }, 10);
  }
  close() { clearTimeout(this.timer); }
} as unknown as typeof EventSource;

/* Marks the first element matching `selector` with `data-shot` once it
   renders, for a region the fixture can't wrap: the card inside the Inbox's
   own tree, or the dialog its Modal portals to the body. */
function markShot(selector: string, shot: string) {
  const mark = () => document.querySelector(selector)?.setAttribute('data-shot', shot);
  new MutationObserver(mark).observe(document.body, { childList: true, subtree: true });
}
if (restoreCard || folderNotice) markShot('.factory-restore', 'restore-card');
if (quitAsk) markShot('[role="dialog"]', 'quit-dialog');

function Fixture() {
  const [workspace, setWorkspace] = useState<WorkspaceMode>(params.get('case') === 'cowork' || before ? 'cowork' : 'factory');
  const tabs = useWorkspaceTabs('fixture');
  // Start work gives the Start tab's box the caret, as the app does.
  const [startFocus, setStartFocus] = useState<object | null>(null);
  const { open, replaceLayout } = tabs;
  const restore = useWorkspaceRestore({ scopeKey: 'fixture', enabled: board === 'R14-Relaunch',
    layout: tabs.layout, replaceLayout });
  useEffect(() => {
    if (board && board !== 'R14-Relaunch') replaceLayout(boardLayout(board));
    else if (startView !== 'welcome') open({ kind: startView });
  }, [open, replaceLayout]);
  const view = tabs.route?.kind === 'workItem' ? 'inbox'
    : tabs.route?.kind === 'inbox' || tabs.route?.kind === 'library' || tabs.route?.kind === 'agents' ? tabs.route.kind : 'welcome';
  const inbox = useFactoryInbox({ enabled: !before, storeKey: 'fixture',
    onOpen: next => open(next.kind === 'item' ? { kind: 'workItem', id: next.id } : { kind: 'inbox' }) });
  const { t } = useTranslation('factory');
  const requests = useLibraryRequests('fixture');
  const items = useWorkspaceItems('fixture', tabs, inbox, restore.restoredKeys, workspace === 'factory', !before, () => setWorkspace('factory'));
  const envLines = useIgnoredEnvLines(!before, true);
  const counts = populated ? factoryCountsOf(inbox) : { openAsks };
  const sideBar: FactorySideBarProps = {
    view,
    views: { inbox: true, agents: true, library: true },
    counts,
    onOpen: (next) => (next === 'inbox' ? inbox.showList() : open({ kind: next })),
    rowActive: { inbox: view === 'inbox' && inbox.view.kind === 'list' },
    onStartWork: () => { setStartFocus({}); open({ kind: 'start' }); },
    groups: <InboxSidebarSection inbox={inbox} active={view === 'inbox'} keysActive envLines={envLines} startShortcut={START_WORK_SHORTCUT} />,
  };
  const startProps = (sourceKey: string, focusRequest: object | null = null) => ({ embedded: true, projects: [project], storeKey: 'fixture',
    initialProjectId: project.id, focusRequest, onStarted: items.started.bind(null, sourceKey) });
  const startBox = <FactoryStartBox {...startProps('welcome')} />;
  const modeSwitch = collapsed ? (
    <WorkspaceModeSwitch iconOnly withFactory factoryDot={hasCount(counts.openAsks)} value="factory" onChange={setWorkspace} />
  ) : null;
  return (
    <div style={{ display: 'flex', width: 'calc(100vw - 32px)', height: 'calc(100vh - 32px)', margin: 16, padding: 9, gap: 9, overflow: 'hidden' }} data-shot="window">
      <Sidebar
        tasks={[]}
        onNavigate={() => {}}
        showWorkspaceSwitch
        activeWorkspace={workspace}
        onWorkspaceChange={setWorkspace}
        showFactory={!before}
        factoryDot={hasCount(counts.openAsks)}
        factoryFooterNotice={inbox.load.stale ? t('workspace.reconnecting') : null}
        factoryBody={<FactorySideBar {...sideBar} />}
        factoryRail={<FactoryRail {...sideBar} />}
        collapsed={collapsed}
        onToggleCollapsed={() => {}}
      />
      <main style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        {workspace === 'factory' && (
          <FactoryWorkspace tabs={tabs} describeRoute={items.describe}
            renderRoute={(route, context) => <FactoryTabContent route={route} context={context} inbox={inbox} keysActive
              storeKey="fixture" serverOnline={!inbox.load.stale} requests={requests} loadProjects={async () => [project]}
              startProps={startProps(context.tabKey, route.kind === 'start' ? startFocus : null)} models={undefined} modelMeta={undefined} projectName={id => (id === 'p-auth' ? 'auth' : project.name)}
              onOpenMemories={() => {}} onOutcome={items.report} />}
            modeSwitch={modeSwitch} startBox={startBox} onStartWork={sideBar.onStartWork} keysActive />
        )}
      </main>
      {quitAsk && <QuitConfirmHost />}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      {folderNotice ? (
        <FactoryProjectSettingsProvider connections={[]} defaultEngineId="" defaultModel="" models={[]} modelMeta={{}}
          skillScopeKey="fixture" onOpenConnectors={() => {}} onOpenSkills={() => {}}>
          <Fixture />
        </FactoryProjectSettingsProvider>
      ) : <Fixture />}
    </ToastProvider>
  </StrictMode>,
);
