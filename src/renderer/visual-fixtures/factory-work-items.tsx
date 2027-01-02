import './factory-work-items-bridge';
import { StrictMode, useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../cowork/styles/skin-8bit.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import AppTitlebar from '../cowork/components/AppTitlebar';
import { AppHeaderProvider } from '../cowork/components/appHeader';
import Sidebar from '../cowork/components/Sidebar';
import { ToastProvider } from '../cowork/components/ui/Toast';
import type { ConnectorConnection } from '../cowork/api';
import type { CodeProject } from '../cowork/code/api';
import { InboxReconnectingLine, InboxSidebarSection, useIgnoredEnvLines } from '../cowork/factory/inbox/FactoryInbox';
import { WorkItemLifecycleHost } from '../cowork/factory/inbox/WorkItemLifecycleHost';
import { WorkItemRemindHost } from '../cowork/factory/inbox/WorkItemRemindHost';
import {
  FactoryWorkItemActions, useWorkItemActions, WorkItemActionsProvider,
} from '../cowork/factory/keys/workItemActions';
import { useLibraryRequests } from '../cowork/factory/library/libraryRequests';
import { defaultPreferences } from '../cowork/factory/library/pages';
import { FactoryProjectSettingsProvider, useOpenFactoryProjectSettings } from '../cowork/factory/projectSettings/FactoryProjectSettings';
import { FactoryRail } from '../cowork/factory/workspace/FactoryRail';
import { factoryCountsOf, hasCount } from '../cowork/factory/workspace/counts';
import { FactorySideBar, START_WORK_SHORTCUT } from '../cowork/factory/workspace/FactorySideBar';
import { FactoryViewContent } from '../cowork/factory/workspace/FactoryViewContent';
import { FactoryWorkspace } from '../cowork/factory/workspace/FactoryWorkspace';
import type { FactorySideBarProps } from '../cowork/factory/workspace/types';
import { useFactoryWindow } from '../cowork/factory/workspace/useFactoryWindow';
import { FactoryKeysHost } from '../cowork/factory/keys/FactoryKeysHost';
import { terminalPanel } from '../cowork/terminal/panelState';
import { UserTerminalDock } from '../cowork/terminal/UserTerminalPanel';
import { initialWorkspace, workspaceReducer } from '../cowork/factory/workspace/workspaceModel';
import { closeResponse } from './factory-close';
import { startRepositoriesResponse } from './factory-start-repositories';
import { boardLayout, boardSample, WORK_ITEM_TAB_BOARDS } from './factory-workspace-samples';
import { useTranslation } from '../lib/i18n';
import type { PageSave } from '../cowork/factory/library/pages';
import {
  FACTORY_START_PREFILL_PATH, FACTORY_TRAY_NOTES_PATH, FACTORY_TRAY_SENDS_PATH, type SessionEventsPage, type StartPrefill, type TrayAnchor, type TrayNote,
  type TrayNoteCreate, type TrayNoteList, type TraySendList, type TraySendRow,
  type WorkItemEventsPage,
} from '../../shared/factory-contract';
import { FINDING_ID, isScene, LOGIN_ID, PLAN_HARNESSES, PROJECT_ID, SCENE_REPOSITORY, sceneOf } from './factory-work-item-scenes';
import { FINDINGS_SYNC_STATES, isOneOf } from '../../shared/factory-contract';
import { FindingsStates, partsState } from './factory-findings-states';
import { buildStartResponse } from './factory-build-start';
import { versionListOf } from '../cowork/factory/library/versionListFixtures';

/* ENG-4813's work item page boards, drawn by the app's own parts in the
   Normal style in Dark: the side bar, its rail, and the sync job's page in
   Linear's layout, or the work items list behind Project settings.
   ?scene names the board (factory-work-item-scenes.ts): start, draft, more,
   due, account, activity, project, rerun, or library for ENG-5501's
   Library page, where &page=long draws R8-Reader-UltraWide's longer page
   and &comment=none leaves out the comment whose thread takes a margin.
   On the project scene, &token=refused shows the GitHub permission warning under Personal.
   On findings, &chips=full gives Plan, Build and Review all four chips.
   On Details, repo-bases, repo-parts and repo-prs show the Properties card
   before branch creation, during a split Build and after linking PRs.
   cut-off draws the button that opens a work item's cut-off requests, and
   reply the row of an agent that waits for a reply.
   Remind me later comes from the app's own host (WorkItemRemindHost), and
   ?actions=later adds the Combine action that the app's providers don't
   offer yet.
   Open with `npm run dev:renderer` at
   /visual-fixtures/factory-work-items.html?scene=start. Times read at the
   board's clock only when the page's clock is fixed at 11:02 AM on Tue
   1 Dec 2026 (11:14 AM for rerun, and 11:02 AM on Tue 15 Dec 2026 for
   library). The capture opens the More menu, the Due calendar and the
   Activity view, and folds the side bar's groups the board folds.
   The wi- scenes draw ENG-5776's boards on the flaky login test's page at
   11:02 AM on Tue 1 Dec 2026, with Build's terminal or Review's chat, and
   &view=agent opens the scene's agent on its own page. On
   wi-handoff-warning, &checks names what holds Build's start, and on a
   scene of Plan's sign-off &plan=codex_engine or &plan=anton runs Plan
   there, with no Terminal. A
   version the page saves of a note lands in `window.fixtureSaves`, in the
   order it came, and the note reads as that version from then on. ?tray=note
   and ?tray=thread put a note, or an answered send, in its Description's tray.
   ?file=unreadable makes every page's file one Cowork can't read. */

const params = new URLSearchParams(window.location.search);
const sceneName = params.get('scene');
const findingsState = params.get('sync');
const planOn = params.get('plan');
if (!isScene(sceneName)) throw new Error(`?scene must name a board's scene, not ${sceneName}`);
const scene = sceneOf(sceneName, { longPage: params.get('page') === 'long', noComment: params.get('comment') === 'none',
  fullChips: params.get('chips') === 'full', manyRepositories: params.get('repositories') === 'many',
  ...(isOneOf(PLAN_HARNESSES, planOn) && { planOn }), findingsState: params.get('view') === 'states' ? 'conflict'
    : isOneOf(FINDINGS_SYNC_STATES, findingsState) ? findingsState : undefined });
const board = params.get('board');
const tabBoard = board && WORK_ITEM_TAB_BOARDS.includes(board) ? board : null;
if (tabBoard === 'R14-Tabs-Overflow') {
  const extra = boardSample(tabBoard);
  scene.snapshot.work_items.push(...extra.work_items.filter(row => !scene.snapshot.work_items.some(item => item.id === row.id)));
  scene.snapshot.sessions.push(...extra.sessions.filter(row => !scene.snapshot.sessions.some(agent => agent.session_id === row.session_id)));
}
if (tabBoard === 'R14-Tabs-Close') {
  const runner = scene.snapshot.sessions.find(agent => agent.session_id === 'running-1');
  if (runner) runner.name = 'Review';
}
document.body.dataset.theme = tabBoard === 'R14-Light' || params.get('theme') === 'light' ? 'light' : 'dark';
document.body.dataset.skin = 'normal';
document.body.classList.add('gf-theme-' + document.body.dataset.theme);

const projectRow = { id: PROJECT_ID, name: sceneName === 'project' ? 'beta' : 'general', resources: [] };
/* The coding projects read that R12's dialog fills its fields from. */
const codeProject: CodeProject = {
  schema_version: 1, id: PROJECT_ID, name: scene.projectRepositories ? projectRow.name : 'beta', folders: [], connections: [
    { provider: 'github', name: 'Northwind work', label: 'Northwind work' },
    { provider: 'github', name: 'Personal', label: 'Personal' },
    { provider: 'linear', name: 'Northwind', label: 'Northwind' },
  ],
  resources: (scene.projectRepositories ?? [SCENE_REPOSITORY]).map(({ resource_id, repo, base_branch }) => ({
    id: resource_id, name: repo, kind: 'repository', commands: [], source_url: 'https://github.com/' + repo + '.git',
    provider: 'github', repository: repo, connector_name: null, default_branch: base_branch, checkout_strategy: 'worktree',
  })),
  environment: { variables: {}, port_names: [] }, default_engine_id: '', default_model: '', permission_mode: 'supervised',
  created_at: '2026-11-30T13:38:00.000Z', updated_at: '2026-11-30T13:38:00.000Z',
};
/* The account's connections, as Connect Apps and Data lists them. */
const CONNECTIONS: ConnectorConnection[] = [
  { engine: 'github', name: 'Northwind work', display_name: 'Northwind work', status: 'connected' },
  { engine: 'github', name: 'Personal', display_name: 'Personal', status: 'connected',
    github_pr_permission_refused: params.get('token') === 'refused' },
  { engine: 'linear', name: 'Northwind', display_name: 'Northwind', status: 'connected' },
];

const answer = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const unanswered = new Set<string>();
/* Each version the page saves, as the versions route took it, with its page. */
interface FixtureSave extends PageSave {
  page_id: string;
}
const fixtureSaves: FixtureSave[] = [];
Object.assign(window, { fixtureSaves });
/* A saved version of a note, which the page and its versions read from then on. */
function savedPage(pageId: string) {
  const found = scene.pages.find(candidate => candidate.page_id === pageId);
  const page = found && params.get('file') === 'unreadable' ? { ...found, file_state: 'unreadable' as const } : found;
  const saves = fixtureSaves.filter(save => save.page_id === pageId);
  const last = saves.at(-1);
  if (!page || !last) return page;
  const version = page.version + saves.length;
  return { ...page, body_markdown: last.body_markdown, version, head_version: version };
}
/* What the Description's tray holds: with ?tray=note, one note on its first
   line of words, and with ?tray=thread, one answered send about that line. */
const notesPageId = scene.snapshot.work_items.find(item => item.id === scene.workItemId)?.notes_page_id;
const described = scene.pages.find(row => row.page_id === notesPageId);
const firstWords = described?.body_markdown.split('\n').findIndex(line => /^[A-Za-z]/.test(line)) ?? -1;
const trayAnchor: TrayAnchor | null = described && firstWords >= 0 ? {
  page_id: described.page_id, version: described.version, block_line: firstWords + 1,
  quote: described.body_markdown.split('\n')[firstWords].split(' ').slice(0, 3).join(' '), end_quote: null, prefix: '', suffix: '',
} : null;
const TRAY_AT = '2026-12-01T15:52:00.000Z';
const trayNotes: TrayNote[] = trayAnchor && params.get('tray') === 'note' ? [{
  note_id: 'note-1', page_id: trayAnchor.page_id, project_id: PROJECT_ID, anchor: trayAnchor, note: 'Which run was this?', created_at: TRAY_AT,
}] : [];
const traySends: TraySendRow[] = trayAnchor && params.get('tray') === 'thread' ? [{
  send_id: 'send-1', page_id: trayAnchor.page_id, project_id: PROJECT_ID, session_id: 'build', agent_name: 'Build', state: 'answered',
  reason: null, note_count: 1, created_at: TRAY_AT, updated_at: TRAY_AT, read_at: TRAY_AT, answered_at: TRAY_AT, resolved_at: null,
  reply: 'The 2:14 AM run.', answered_version: described?.version ?? null, closed: false, notes: [], work_item_id: scene.workItemId,
  sent_notes: [{ note_id: 'note-1', anchor: trayAnchor, note: 'Which run was this?', line: trayAnchor.block_line }], sent_message: null,
  passages: [{ note_id: 'note-1', number: 1, resolved_version: trayAnchor.version, line: trayAnchor.block_line, anchor: trayAnchor }],
}] : [];
const codingRoute = /\/coding\/sessions\/([^/]+)(\/events)?$/;
const sessionEventsRoute = /\/factory\/sessions\/([^/]+)\/events$/;
const versionsRoute = /\/factory\/library\/pages\/([^/]+)\/versions(?:\/(\d+))?$/;
window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : input, window.location.href);
  const path = url.pathname;
  const saved = startRepositoriesResponse(scene, path, init, storeMoved);
  if (saved) return Promise.resolve(saved);
  if (path === '/api/v1/connectors/connections/') return answer(CONNECTIONS);
  const start = buildStartResponse(scene, path, init);
  if (start) return start;
  if (sceneName === 'plan-handoff' || sceneName === 'wi-start-build' || sceneName === 'wi-handoff-warning' || scene.startRepositories) {
    if (path === '/api/v1/coding/projects/' + PROJECT_ID) return answer({ ...codeProject,
      resources: codeProject.resources?.map(repo => ({ ...repo, local_path: '/Users/alex/Projects/mindsdb/cowork' })) });
    if (path.endsWith('/factory/version')) {
      return answer({ factory_api_version: '0123456789ab', factory_api_markers: ['skill-dependencies', ...(sceneName === 'wi-handoff-warning' ? ['sign-off-next-start'] : [])] });
    }
    if (path.endsWith('/factory/skill-dependencies')) {
      const roots = ['small-fix', 'kickoff-ticket'];
      return answer({ roots, skills: roots.map(name => ({ name, layer: 'built_in', source_name: 'Built-in',
        version: '1', replaced: [], requires: [] })), warnings: [], refusal: null });
    }
  }
  if (path.endsWith('/factory/state')) return answer(scene.snapshot);
  if (scene.findingsSync && params.get('view') === 'states') {
    const id = path.match(/\/factory\/work-items\/([^/]+)\/findings-sync$/)?.[1];
    if (id) return answer(partsState(id));
  }
  if (scene.findingsSync) {
    const route = `/api/v1/factory/work-items/${scene.workItemId}/findings-sync`;
    if (path === route || path === route + '/retry') return answer(scene.findingsSync);
    if (path === `/api/v1/factory/library/pages/${scene.findingsSync.page_id}/threads`) return answer([]);
  }
  const closed = closeResponse(path, init, scene.snapshot, false);
  if (closed) return Promise.resolve(closed);
  if (path.endsWith(`/factory/work-items/${scene.workItemId}/events`)) {
    const after = Number(url.searchParams.get('after') ?? 0);
    const events: WorkItemEventsPage = { items: scene.events.filter(row => row.seq > after), as_of_seq: 40, epoch: scene.snapshot.epoch,
      more: false };
    return answer(events);
  }
  if (/\/factory\/work-items\/[^/]+\/events$/.test(path)) {
    return answer({ items: [], as_of_seq: 40, epoch: scene.snapshot.epoch, more: false } satisfies WorkItemEventsPage);
  }
  if (path === FACTORY_TRAY_SENDS_PATH && url.searchParams.has('work_item_id')) {
    return answer({ sends: url.searchParams.get('work_item_id') === scene.workItemId ? scene.sends : [] } satisfies TraySendList);
  }
  /* The tray of the Library page the scene opens, or of its work item's
     Description: its notes, its sends and their threads. */
  if (path === FACTORY_TRAY_NOTES_PATH && init?.method === 'POST') {
    const { page_id, anchor, note } = JSON.parse(String(init.body)) as TrayNoteCreate;
    const row: TrayNote = { note_id: 'note-' + (trayNotes.length + 1), page_id, project_id: PROJECT_ID, anchor, note: note ?? null,
      created_at: new Date().toISOString() };
    trayNotes.push(row);
    return answer(row, 201);
  }
  if (path === FACTORY_TRAY_NOTES_PATH) {
    return answer(scene.tray ?? { notes: trayNotes.filter(row => row.page_id === url.searchParams.get('page_id')), writer: null,
      returned: null } satisfies TrayNoteList);
  }
  if (path === FACTORY_TRAY_SENDS_PATH && url.searchParams.has('page_id')) {
    return answer({ sends: [...scene.sends, ...traySends].filter(send => send.page_id === url.searchParams.get('page_id')) } satisfies TraySendList);
  }
  if (/\/factory\/library\/pages\/[^/]+\/threads$/.test(path)) return answer([]);
  /* No work item was a to-do with comments. */
  if (/\/factory\/work-items\/[^/]+\/comments$/.test(path)) return answer({ comments: [] });
  /* The current agent's chat, and an engine agent's Code task. */
  const chat = sessionEventsRoute.exec(path);
  if (chat) {
    const items = scene.chatEvents.filter(row => row.session_id === decodeURIComponent(chat[1]));
    return answer({ items, as_of_seq: items.at(-1)?.seq ?? 0, epoch: 1, more: false } satisfies SessionEventsPage);
  }
  const coding = codingRoute.exec(path);
  if (coding && scene.coding?.session.id === decodeURIComponent(coding[1])) {
    const { session, events } = scene.coding;
    return coding[2] ? answer({ items: events, next_seq: events.length }) : answer(session);
  }
  if (scene.conversation) {
    const { id, messages } = scene.conversation;
    if (path.endsWith('/conversations/' + id)) return answer({ id, title: 'Plan', projectId: PROJECT_ID, harness: 'anton', model: 'claude-opus-5-5' });
    if (path.endsWith(`/conversations/${id}/items`)) return answer(messages);
    if (path.endsWith('/responses/in-flight')) return answer({ in_flight: false, has_buffer: false, latest_seq: 0 });
  }
  if (path.endsWith('/factory/library/pages')) return answer({ pages: scene.pages });
  if (path.endsWith('/factory/library/preferences')) return answer(defaultPreferences);
  const page = scene.pages.find(candidate => path.endsWith('/factory/library/pages/' + candidate.page_id));
  if (page) return answer(savedPage(page.page_id));
  if (/\/factory\/library\/pages\/[^/]+\/read$/.test(path)) return answer({});
  /* A version the page saves: the recorder keeps it, and it is the head from then on. */
  const versions = versionsRoute.exec(path);
  if (versions && init?.method === 'POST') {
    const save: FixtureSave = { ...JSON.parse(String(init.body)) as PageSave, page_id: decodeURIComponent(versions[1]) };
    fixtureSaves.push(save);
    return answer({ page_id: save.page_id, version: savedPage(save.page_id)?.version ?? 1, concurrent_with: null }, 201);
  }
  /* The versions of the page the scene's versions name: the sync job's description, or the library scene's finding. */
  const pageVersions = versions ? scene.versions.filter(row => row.page_id === versions[1]) : [];
  if (versions && pageVersions.length > 0) {
    if (versions[2] === undefined) return answer(versionListOf(pageVersions));
    const row = pageVersions.find(candidate => candidate.version === Number(versions[2]));
    return row ? answer({ ...row, body_markdown: scene.versionBody(row.version, row.page_id) }) : answer({ detail: 'not_found' }, 404);
  }
  if (path.endsWith(`/factory/projects/${PROJECT_ID}/connections`)) {
    return scene.connections ? answer(scene.connections) : answer({ detail: 'not_found' }, 404);
  }
  if (path.endsWith('/api/v1/coding/projects')) return answer({ items: [codeProject], unified_projects: true });
  if (scene.projectRepositories && path === '/api/v1/coding/projects/' + PROJECT_ID) return answer(codeProject);
  if (path.endsWith(`/projects/${PROJECT_ID}`)) return answer(projectRow);
  if (path === FACTORY_START_PREFILL_PATH) {
    return answer({
      prefill: { harness: 'claude_code', launch_mode: 'own_login', mode: 'manual', ultracode: false, model: null, effort: null },
      prefill_source: 'harness_default',
    } satisfies StartPrefill);
  }
  if (path.endsWith('/factory/agents/preferences')) return answer({ work_item_id: null, harness: null, show_cost: false });
  if (path.endsWith('/factory/answers')) return answer({ asks: scene.answers ?? [], next_before: null });
  if (path.endsWith('/security/events')) return answer({ events: [] });
  /* Each read the scene doesn't answer, once, so a capture can name it. */
  if (!unanswered.has(path)) {
    unanswered.add(path);
    console.info('[fixture] unanswered', path);
  }
  return answer({ detail: 'not_found' }, 404);
};
/* The page's open streams, which a scene that takes writes tells of each one. */
const streams = new Set<EventTarget>();
function storeMoved() {
  for (const stream of streams) stream.dispatchEvent(new Event('factory-state-changed'));
}
window.EventSource = class extends EventTarget {
  onopen?: () => void;
  private timer: ReturnType<typeof setTimeout>;
  private readonly moved = () => { this.dispatchEvent(new MessageEvent('factory-state-changed', { data: '{}' })); };
  constructor() {
    super();
    streams.add(this);
    this.timer = setTimeout(() => this.onopen?.(), 10);
    window.addEventListener('fixture:state-changed', this.moved);
  }
  close() {
    clearTimeout(this.timer);
    window.removeEventListener('fixture:state-changed', this.moved);
    streams.delete(this);
  }
} as unknown as typeof EventSource;

/* The scene's work item's page, the work items list for R12, or the finding for ENG-5501. */
function sceneLayout() {
  const title = scene.snapshot.work_items.find(item => item.id === scene.workItemId)?.title;
  const agentId = scene.terminal?.agent.sessionId ?? scene.coding?.session.id ?? scene.conversation?.id;
  const route = sceneName === 'project' ? { kind: 'inbox' as const }
    : scene.findingsSync && params.get('view') === 'library' ? { kind: 'page' as const, id: scene.findingsSync.page_id, workItemId: scene.workItemId }
    : params.get('view') === 'agent' && agentId ? { kind: 'agent' as const, id: agentId, workItemId: scene.workItemId }
    : sceneName === 'library' ? { kind: 'page' as const, id: FINDING_ID, workItemId: LOGIN_ID }
    : { kind: 'workItem' as const, id: scene.workItemId, title };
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
    open(PROJECT_ID, params.get('token') === 'refused' ? {} : { repositoryId: SCENE_REPOSITORY.resource_id });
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

/** Open the board's transient UI only after its real controls and their data have loaded. */
function useTabBoardAction(ready: boolean) {
  const acted = useRef(false);
  useEffect(() => {
    if (!ready || !tabBoard || acted.current) return;
    const act = () => {
      if (acted.current) return;
      const click = (target: HTMLElement | null) => {
        if (!target) return;
        acted.current = true;
        target.click();
      };
      if (tabBoard === 'R14-Tabs-Overflow') click(document.querySelector('.factory-tabs__more'));
      if (tabBoard === 'R14-Tabs-Close') click(document.querySelector('button[aria-label="Close Speed up the test suite"]'));
      if (tabBoard === 'R14-Split') {
        const back = document.querySelector('.factory-workspace__nav[aria-haspopup="menu"]:not([aria-disabled])');
        if (back) {
          acted.current = true;
          back.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
        }
      }
      if ((tabBoard === 'R11-Keys' || tabBoard === 'REF-Keys') && document.querySelector('[data-factory-key-view]')) {
        acted.current = true;
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
      }
    };
    act();
    const observer = new MutationObserver(act);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-disabled'] });
    return () => observer.disconnect();
  }, [ready]);
}

function Fixture() {
  const [collapsed, setCollapsed] = useState(false);
  const [terminalSlot, setTerminalSlot] = useState<HTMLElement | null>(null);
  const relaunch = tabBoard === 'R14-Relaunch';
  useEffect(() => { if (relaunch) terminalPanel.show(); }, [relaunch]);
  const { tabs, items, inbox, view: inboxView, itemId, navigationKey, openAsk } = useFactoryWindow({
    scope: 'fixture', enabled: true, active: true, selectedMode: 'factory',
    bringToFront: () => {}, dismissDrawer: () => {}, revealSidebar: () => {},
  });
  const { replaceLayout, open, route } = tabs;
  useTabBoardAction(inbox.latest.length > 0);
  useEffect(() => {
    if (tabBoard !== 'R14-Relaunch') replaceLayout(tabBoard ? boardLayout(tabBoard) : sceneLayout());
  }, [replaceLayout]);
  const view = route.kind === 'workItem' ? 'inbox'
    : route.kind === 'inbox' || route.kind === 'library' || route.kind === 'agents' ? route.kind : 'start';
  const { t } = useTranslation('factory');
  const requests = useLibraryRequests('fixture');
  const selection = { workItemId: itemId, agentId: route.kind === 'agent' ? route.id : undefined,
    pageId: route.kind === 'page' ? route.id : undefined };
  const envLines = useIgnoredEnvLines(true, true);
  const counts = factoryCountsOf(inbox);
  const sideBar: FactorySideBarProps = {
    view,
    views: { inbox: true, agents: true, library: true, projects: true, connectors: true },
    counts,
    onOpen: next => (next === 'inbox' ? inbox.showList() : open({ kind: next })),
    rowActive: { inbox: view === 'inbox' && inbox.view.kind === 'list' },
    onOpenCoordinator: () => {},
    onStartWork: () => open({ kind: 'start' }),
    groups: <InboxSidebarSection inbox={inbox} active={view === 'inbox'} keysActive envLines={envLines} startShortcut={START_WORK_SHORTCUT}
      selection={selection} openWorkItemIds={new Set(tabs.layout.tabs.slice(1).map(tab => tab.key.slice('workItem:'.length)))} />,
    status: <InboxReconnectingLine stale={inbox.load.stale} />,
  };
  const startProps = { embedded: true, projects: [projectRow], storeKey: 'fixture', initialProjectId: projectRow.id, focusRequest: null };
  return (
    <div style={{ display: 'flex', overflow: 'hidden', width: '100vw', height: '100vh' }} data-shot="window">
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
        collapsed={collapsed}
        onToggleCollapsed={() => setCollapsed(value => !value)}
        onOpenSearch={() => {}}
      />
      <main style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <AppTitlebar />
        <FactoryWorkspace tabs={tabs} getTabEntry={id => inbox.latest.find(entry => entry.item.id === id)} describeRoute={items.describe}
          renderRoute={(shown, context) => <FactoryViewContent route={shown} context={context} inbox={inbox} keysActive
            storeKey="fixture" serverOnline={!inbox.load.stale} requests={requests} loadProjects={async () => [projectRow]}
            startProps={startProps} onStarted={items.started.bind(null, context.viewKey)} models={undefined} modelMeta={undefined} projectName={() => projectRow.name}
            onOpenMemories={() => {}} onOpenArtifact={() => {}} onOutcome={items.report} />}
          terminal={relaunch ? <div ref={setTerminalSlot} className="user-terminal-slot" /> : null}
          modeSwitch={null} onStartWork={sideBar.onStartWork} keysActive />
      </main>
      <WorkItemLifecycleHost storeKey={JSON.stringify([sceneName, inbox.load.snapshot?.epoch])} inbox={inbox} showPending />
      {inbox.load.snapshot && <WorkItemRemindHost key={JSON.stringify([sceneName, inbox.load.snapshot.epoch])} inbox={inbox} />}
      {relaunch && <UserTerminalDock available project={null} projects={[]} slot={terminalSlot} />}
      <FactoryKeysHost inbox={{ ...inbox, view: inboxView }} pageVisible={route.kind === 'workItem'} navigationKey={navigationKey} onOpenAsk={openAsk} />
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
          <LaterActions>{scene.findingsSync && params.get('view') === 'states' ? <FindingsStates /> : <AppHeaderProvider><Fixture /></AppHeaderProvider>}</LaterActions>
        </FactoryWorkItemActions>
      </FactoryProjectSettingsProvider>
    </ToastProvider>
  </StrictMode>,
);
