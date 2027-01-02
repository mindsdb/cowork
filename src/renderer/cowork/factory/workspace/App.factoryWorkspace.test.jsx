// Factory as the third workspace on Cowork's switch. Only a mount proves App
// gates it on Code mode and the factory version route, keeps it mounted across
// switches, and keeps Cowork's and Code's state while it is on screen.
//
// Mounting pattern copied from App.codeVisit.test.jsx.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/* A Factory sidecar's version read, in the shape fetchFactoryVersion gives:
   its digest and markers, with no checkout named. */
const SIDECAR = vi.hoisted(() => ({
  kind: 'version', version: '0123456789ab', markers: ['factory-api-110'], branch: null, commit: null,
}));

const spies = vi.hoisted(() => ({
  codeModeEnabled: true,
  /* The agents main's launch registry holds, as Electron answers them. */
  hostedAgents: [],
  account: null,
  /* A token refresh still on its way, which each token read waits for. */
  tokenRefresh: null,
  organization: null,
  readWorkspace: vi.fn(),
  saveWorkspace: vi.fn(),
  factoryVersion: SIDECAR,
  fetchSessions: vi.fn(),
  fetchSessionResult: vi.fn(),
  fetchProjects: vi.fn(),
  codeMounts: 0,
  codeUnmounts: 0,
  codeActive: [],
  codeNewTask: [],
  codeSelection: null,
  inboxState: null,
  narrow: false,
  startBox: vi.fn(),
  carries: 0,
  openNotification: null,
  /* The launch registry's calls that end or stop an agent. */
  endAgent: vi.fn(),
  stopNow: vi.fn(),
  stopAllNow: vi.fn(),
  /* Whether the shell runs Claude Code tabs, which a coordinator starts on. */
  hostedClaude: false,
  /* The coordinator's start, and main's launch and resume of its tab. */
  startCoordinator: vi.fn(),
  launch: vi.fn(),
  resumeStopped: vi.fn(),
  /* The coordinator start card's kept pick, or null for the card's own. */
  composerPick: null,
}));

// The Inbox's two reads, answered from the test's snapshot, and a project's
// coordinator, read from the same snapshot.
const answer = (body) => new Response(JSON.stringify(body), { status: 200 });
const coordinatorOf = (projectId) => {
  const row = spies.inboxState.sessions.find((session) => session.flow_agent === 'coordinator' && session.project_id === projectId);
  return row ? { session_id: row.session_id, name: row.name, state: row.state, launched_at: row.launched_at, launch_seq: row.launch_seq ?? 1, harness: row.harness ?? 'claude_code' } : null;
};
vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal()),
  authFetch: vi.fn(async (url) => {
    const path = String(url);
    if (path.split('?')[0].endsWith('/factory/state')) return answer(spies.inboxState);
    if (path.endsWith('/security/events')) return answer({ events: [] });
    const coordinator = path.match(/\/factory\/coordinator\?project_id=([^&]+)/);
    if (coordinator) {
      const projectId = decodeURIComponent(coordinator[1]);
      return answer({ project_id: projectId, name: 'coord-' + projectId, coordinator: coordinatorOf(projectId), replies: [], started: [] });
    }
    return new Response('{}', { status: 404 });
  }),
  fetchHealth: vi.fn(async () => ({ status: 'ok', config_ready: true })),
  fetchSessions: (...args) => spies.fetchSessions(...args),
  fetchSession: vi.fn(async (id) => ({ id, messages: [], hasMoreMessages: false, messagesCursor: null })),
  fetchSessionResult: (...args) => spies.fetchSessionResult(...args),
  fetchConversationList: vi.fn(async () => []),
  // As the real pair: the strict read throws, and the other answers a failed read with an empty list.
  fetchProjectsStrict: (...args) => spies.fetchProjects(...args),
  fetchProjects: async (...args) => { try { return await spies.fetchProjects(...args); } catch { return []; } },
  fetchArtifacts: vi.fn(async () => []),
  fetchSettings: vi.fn(async () => ({})),
  fetchPins: vi.fn(async () => ({ pins: [] })),
  fetchSchedules: vi.fn(async () => []),
  fetchDatasources: vi.fn(async () => ({ connections: [] })),
  fetchInFlightList: vi.fn(async () => []),
  fetchInFlightStatus: vi.fn(async () => ({ in_flight: false })),
  fetchRecommendedModels: vi.fn(async () => []),
  fetchConnector: vi.fn(async () => ({})),
  fetchSavedConnection: vi.fn(async () => ({})),
  createProject: vi.fn(async (name) => {
    window.dispatchEvent(new Event('anton:projects-changed'));
    return { id: 'made-id', name };
  }),
  deleteProject: vi.fn(async () => ({})),
  updateSettings: vi.fn(async () => ({})),
  recordTaskVisit: vi.fn(async () => ({})),
}));

// The workspace switch only renders off the web, so isWeb is false here.
vi.mock('../../../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    host: {
      ...actual.host,
      isElectron: false,
      isWeb: false,
      isMac: () => false,
      getApiOrigin: () => 'http://localhost:1',
      openPath: vi.fn(),
      openExternal: vi.fn(),
      onUpdateStatus: () => () => {},
      onOAuthRefreshError: () => () => {},
      onMindsHubAuthChanged: () => () => {},
      serverDiagnostics: vi.fn(async () => ({})),
      getShellUpdate: vi.fn(async () => null),
    },
    getAccessToken: vi.fn(async () => (await spies.tokenRefresh, spies.account) && ('header.' + btoa(JSON.stringify({ sub: spies.account, activate_organization: spies.organization && { id: spies.organization } })) + '.sig')),
    factoryLaunch: { ...actual.factoryLaunch, agents: async () => spies.hostedAgents,
      endAgent: spies.endAgent, stopNow: spies.stopNow, stopAllNow: spies.stopAllNow,
      supportsHostedClaude: () => spies.hostedClaude, launch: spies.launch, resumeStopped: spies.resumeStopped },
    factoryWorkspace: { read: spies.readWorkspace, save: spies.saveWorkspace, captureClose: vi.fn(async () => {}), onCloseTab: () => () => {} },
    getVersionInfo: vi.fn(async () => ({ app: '', ui: null, source: 'web' })),
    isElectron: false,
  };
});

// The coordinator's start, which entering Factory sends; its read answers
// from the snapshot through authFetch above.
vi.mock('../coordinator/coordinatorApi', async (importOriginal) => ({
  ...(await importOriginal()),
  startCoordinator: (...args) => spies.startCoordinator(...args),
}));

// The coordinator start card's kept pick, which a start with no click goes on.
vi.mock('../coordinator/composerPick', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, readComposerPick: (...args) => spies.composerPick ?? actual.readComposerPick(...args) };
});

vi.mock('../../code/codeModeAccess', async (importOriginal) => ({
  ...(await importOriginal()),
  useCodeModeAccess: () => ({
    available: true,
    enabled: spies.codeModeEnabled,
    state: spies.codeModeEnabled ? 'enabled' : 'disabled',
    setEnabled: () => {},
  }),
}));

// A Code workspace with state of its own: a draft, and a record of every
// mount and every `active` it was drawn with. The live stream's own behavior
// while hidden is covered in codeStreamAcrossSwitch.test.tsx.
vi.mock('../../code/CodeView', async () => {
  const { useEffect, useState } = await import('react');
  return {
    default: function CodeViewMock({ active, newTask }) {
      const [draft, setDraft] = useState('');
      spies.codeNewTask.push(newTask);
      useEffect(() => {
        spies.codeMounts += 1;
        return () => { spies.codeUnmounts += 1; };
      }, []);
      spies.codeActive.push(active);
      return <input aria-label="Code draft" value={draft} onChange={(event) => setDraft(event.target.value)} />;
    },
  };
});
vi.mock('../../code/useCodeModeLifecycle', () => ({ useCodeModeLifecycle: () => {} }));

vi.mock('../useFactoryVersion', async (importOriginal) => ({
  ...(await importOriginal()),
  useFactoryVersion: () => ({ result: spies.factoryVersion, refresh: vi.fn() }),
}));
// Like the real window, it reads its first project once, on mount. Its byline
// button stands in for a Library page's work item title, and its two page
// buttons for rows, whose opened page reports as the real one does.
vi.mock('../library/FactoryLibrary', async () => {
  const { useState } = await import('react');
  const { useWorkItemOpener } = await import('../inbox/workItemOpener');
  const { workItemUuid } = await import('../inbox/inboxFixtures');
  return {
    FactoryLibraryWindow: function FactoryLibraryWindowMock({ initialProjectId, onOpenPage }) {
      const [project] = useState(initialProjectId ?? 'none');
      const openWorkItem = useWorkItemOpener();
      return <>
        <output>Library project: {project}</output>
        <button type="button" disabled={!openWorkItem} onClick={() => openWorkItem(workItemUuid(2))}>B runs</button>
        <button type="button" onClick={() => onOpenPage({ id: 'pg_image', title: 'login.png' })}>login.png</button>
        <button type="button" onClick={() => onOpenPage({ id: 'pg_finding', title: 'Login flake' })}>Login flake</button>
      </>;
    },
  };
});
vi.mock('../library/FactoryLibraryTab', async () => {
  const { useEffect } = await import('react');
  const { workItemUuid } = await import('../inbox/inboxFixtures');
  return {
    FactoryLibraryTab: function FactoryLibraryTabMock({ pageId, onOutcome }) {
      useEffect(() => {
        onOutcome(pageId === 'pg_image'
          ? { outcome: 'ready', title: 'login.png', kind: 'image', project: { id: 'general-id', name: 'general' } }
          : { outcome: 'ready', title: 'Login flake', kind: 'findings', workItem: { id: workItemUuid(2), title: 'B runs' } });
        // One report per page, as the page's own first read makes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [pageId]);
      return <output>Page {pageId}</output>;
    },
  };
});
vi.mock('../../hooks/useBreakpoint', async (importOriginal) => ({
  ...await importOriginal(),
  useBreakpoint: () => ({ isMobile: false, isNarrow: spies.narrow, paneFloats: false }),
}));
vi.mock('../agent/AgentTerminal', () => ({
  AgentTerminal: ({ sessionId }) => <output>Terminal {sessionId}</output>,
}));
vi.mock('../start/FactoryStartBox', () => ({
  FactoryStartBox: (props) => {
    spies.startBox(props);
    return <h2>Start in {props.initialProjectId}</h2>;
  },
}));
// The words New task carries into Code, counted.
vi.mock('../../lib/modeSwitchDraft', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, carryToCode: (text) => { spies.carries += 1; actual.carryToCode(text); } };
});
// Code's selected task, when a test picks one: a task in its own project.
vi.mock('../../code/useCodeWorkspace', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useCodeWorkspace: (...args) => {
      const workspace = actual.useCodeWorkspace(...args);
      return spies.codeSelection ? { ...workspace, ...spies.codeSelection } : workspace;
    },
  };
});
vi.mock('../../views/ChatView', () => ({ default: () => <div>Chat</div> }));
// A system notification's click, delivered as main would deliver it.
vi.mock('../inbox/useNotificationClicks', () => ({
  useNotificationClicks: (_enabled, _store, open) => { spies.openNotification = open; return false; },
}));

import App from '../../App';
import { host } from '../../../platform/host';
import { fakeFactoryAccount } from '../../../../../tests/helpers/factoryAccount';
import { FACTORY_SEARCH_PATH } from '../../../../shared/factory-contract';
import { authFetch } from '../../api';
import { notifyOrganizationChanged } from '../../lib/organizationChanges';
import { initialWorkspace, workspaceReducer } from './workspaceModel';
import { __resetDraftsForTests } from '../../lib/draftStore';
import { agent, ask, fourGroups, minutesAgo, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';

const general = { id: 'general-id', name: 'general', path: '/projects/general' };
// The side bar's switch comes first; New task also draws an icon-only one.
// App boots slowly under load, so the first lookups wait longer than 1 second.
const BOOT = { timeout: 5_000 };
const workspace = async (name) => (await screen.findAllByRole('button', { name }, BOOT))[0];
const factorySwitch = async () => (await screen.findAllByRole('button', { name: /^Factory/ }, BOOT))[0];
const firstTask = () => screen.findByText(task.title, {}, BOOT);
const factoryNav = () => screen.getByRole('navigation', { name: 'Factory' });
// The side bar below Factory's own navigation, where the project switcher sits above the footer's line.
const sideBarFoot = () => factoryNav().closest('aside');
// The lists show the window's project alone, so a row of another project needs the side bar's switcher first.
async function switchProject(user, name) {
  await user.click(within(sideBarFoot()).getByRole('button', { name: /^Project: / }));
  await user.click(await screen.findByRole('menuitem', { name: new RegExp(`^${name}`) }));
}
const newWorkItem = () => screen.queryByRole('heading', { name: 'New work item' });
/* The view the workspace shows, by its name. A view kept hidden behind another step has no role. */
const shownView = (name) => {
  const [view, ...more] = screen.getAllByRole('region', { name }).filter(region => region.classList.contains('factory-workspace__panel'));
  expect(more).toEqual([]);
  return view;
};
/* The active tab's breadcrumb, which names its work item or list, then its view. */
const breadcrumb = () => screen.getAllByRole('navigation', { name: 'Where you are' })[0];
const tabBack = () => within(screen.getAllByRole('group', { name: 'History' })[0]).getByRole('button', { name: 'Back' });
// The panel itself, hidden or not: role queries skip a hidden panel.
const factoryPanel = () => document.querySelector('.factory-workspace');
const groups = () => within(factoryNav()).getByRole('region', { name: 'Inbox' });
// The Inbox row, named with its open-ask count when one waits.
const inboxRow = () => within(factoryNav()).getByRole('button', { name: /^Inbox(, \d+ open asks?)?$/ });
const foldSideBar = () => fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
const other = { id: 'other-id', name: 'engineering', path: '/projects/engineering' };
const task = {
  id: 'c1', title: 'Find the issue', status: 'idle', projectName: other.name, projectId: other.id,
  projectPath: other.path, messages: [], hasMoreMessages: false, messagesCursor: null,
};
const coworkComposer = () => waitFor(() => {
  const box = document.querySelector('textarea');
  if (!box) throw new Error('composer not mounted');
  return box;
});
// Opens a task, so App has seen the backend online, then goes Home, where
// HomeView mounts straight at its composer.
async function openHomeComposer(user) {
  await user.click(await firstTask());
  await user.click(screen.getByRole('button', { name: /new task/i }));
  return coworkComposer();
}

beforeEach(() => {
  __resetDraftsForTests();
  spies.hostedAgents = [];
  window.history.replaceState(null, '', '/');
  spies.account = null;
  spies.tokenRefresh = null;
  spies.organization = null;
  spies.readWorkspace.mockReset();
  spies.saveWorkspace.mockReset().mockResolvedValue(undefined);
  spies.codeModeEnabled = true;
  spies.factoryVersion = SIDECAR;
  spies.fetchSessions.mockReset().mockResolvedValue([task]);
  spies.fetchSessionResult.mockReset().mockResolvedValue({ status: 'ok', task });
  spies.fetchProjects.mockReset().mockResolvedValue([general, other]);
  spies.codeMounts = 0;
  spies.codeUnmounts = 0;
  spies.codeActive = [];
  spies.codeNewTask = [];
  spies.codeSelection = null;
  spies.inboxState = snapshot();
  spies.narrow = false;
  spies.startBox.mockReset();
  spies.carries = 0;
  spies.openNotification = null;
  spies.endAgent.mockReset();
  spies.stopNow.mockReset();
  spies.stopAllNow.mockReset();
  spies.hostedClaude = false;
  spies.startCoordinator.mockReset().mockRejectedValue(new Error('No coordinator start in this test'));
  spies.launch.mockReset().mockResolvedValue({ ok: false, refusal: { code: 'unsupported' } });
  spies.resumeStopped.mockReset().mockResolvedValue({ ok: false, reason: 'not_found' });
  spies.composerPick = null;
  window.localStorage.clear();
  /* The window's stream opens on a later tick, as a connected Cowork's does,
     so Close and Drop can start. A test of a down stream installs its own. */
  vi.stubGlobal('EventSource', class extends EventTarget {
    constructor() { super(); setTimeout(() => this.onopen?.(), 0); }
    close() {}
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

/* Whether `target` has the focus, itself or through the list row that holds it. */
const holdsFocus = target => document.activeElement === target || document.activeElement === target.closest('[data-work-item-id]');

describe('Factory on the switch', { timeout: 30_000 }, () => {
  it('restores the last Factory work item when the sidecar and hosted coordinator become available', async () => {
    spies.account = 'alice';
    spies.hostedClaude = true;
    const item = workItem(7, { id: 'saved-item', title: 'Saved work' });
    spies.inboxState = snapshot({ work_items: [item] });
    const layout = workspaceReducer(initialWorkspace(), { type: 'open', route: { kind: 'workItem', id: item.id }, options: {} });
    spies.readWorkspace.mockResolvedValue({ scope: 'alice-store', layout: { ...layout, mode: 'factory' } });
    spies.factoryVersion = { kind: 'failed' };
    const view = render(<App />);
    await waitFor(() => expect(spies.readWorkspace).toHaveBeenCalled());
    expect(factoryPanel()).toBeNull();
    spies.factoryVersion = SIDECAR;
    view.rerender(<App />);
    expect(await screen.findByRole('region', { name: 'Saved work' })).toBeVisible();
    expect(document.documentElement.dataset.workspace).toBe('factory');
    expect(spies.saveWorkspace).not.toHaveBeenCalled();
  });

  it.each(['code', 'cowork'])('keeps the saved %s workspace in front', async mode => {
    spies.account = 'alice';
    spies.readWorkspace.mockResolvedValue({ scope: 'alice-store', layout: { ...initialWorkspace(), mode } });
    render(<App />);
    await waitFor(() => expect(spies.readWorkspace).toHaveBeenCalled());
    await waitFor(() => expect(document.documentElement.dataset.workspace).toBe(mode));
    expect(factoryPanel()).toBeNull();
    expect(spies.saveWorkspace).not.toHaveBeenCalled();
  });

  // A fresh home has no saved Factory window yet.
  it('opens a fresh home on Cowork, and Factory\'s first open on New work item with the Start box on General', async () => {
    spies.account = 'alice';
    let finishRead;
    spies.readWorkspace.mockImplementation(() => new Promise(resolve => { finishRead = resolve; }));
    render(<App />);
    const toFactory = await factorySwitch();
    await waitFor(() => expect(spies.readWorkspace).toHaveBeenCalled());
    // The window starts on Cowork, so only the finished read shows where a fresh home opens.
    await act(async () => finishRead({ scope: 'alice-store', layout: null }));
    expect(document.documentElement.dataset.workspace).toBe('cowork');
    expect(factoryPanel()).toBeNull();
    // Nothing changed, so nothing is written until the user moves.
    expect(spies.saveWorkspace).not.toHaveBeenCalled();

    await userEvent.click(toFactory);
    expect(await screen.findByRole('heading', { name: 'Start in general-id' }, BOOT)).toBeVisible();
    expect(newWorkItem()).toBeVisible();
    await waitFor(() => expect(spies.saveWorkspace).toHaveBeenCalledWith('alice-store', expect.objectContaining({ mode: 'factory' })));
  });

  it('restores each organization when the window moves away and back', async () => {
    spies.account = 'alice';
    spies.organization = 'first';
    const layouts = { first: { ...initialWorkspace(), mode: 'cowork' }, second: { ...initialWorkspace(), mode: 'cowork' } };
    spies.readWorkspace.mockImplementation(async () => ({ scope: spies.organization, layout: layouts[spies.organization] }));
    spies.saveWorkspace.mockImplementation(async (scope, layout) => { layouts[scope] = layout; });
    render(<App />);
    await waitFor(() => expect(spies.readWorkspace).toHaveBeenCalled());
    await userEvent.click(await workspace('Code'));
    await waitFor(() => expect(layouts.first.mode).toBe('code'));
    for (const [scope, mode] of [['second', 'cowork'], ['first', 'code']]) {
      spies.organization = scope;
      await act(async () => notifyOrganizationChanged('alice'));
      await waitFor(() => expect(document.documentElement.dataset.workspace).toBe(mode));
    }
    expect(spies.saveWorkspace).toHaveBeenCalledTimes(1);
  });

  it('saves a selection made while reading and leaves that workspace in front', async () => {
    spies.account = 'alice';
    let finishRead;
    spies.readWorkspace.mockImplementation(() => new Promise(resolve => { finishRead = resolve; }));
    render(<App />);
    await waitFor(() => expect(spies.readWorkspace).toHaveBeenCalled());
    await userEvent.click(await workspace('Code'));
    await act(async () => finishRead({ scope: 'alice-store', layout: { ...initialWorkspace(), mode: 'factory' } }));
    await waitFor(() => expect(spies.saveWorkspace).toHaveBeenCalledWith('alice-store', expect.objectContaining({ mode: 'code' })));
    expect(document.documentElement.dataset.workspace).toBe('code');
    expect(factoryPanel()).toBeNull();
  });

  it('shows only with Code mode on and the factory version route answering', async () => {
    const view = render(<App />);
    await workspace('Code');
    expect(await factorySwitch()).toBeInTheDocument();

    spies.factoryVersion = { kind: 'missing' };
    view.rerender(<App />);
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Factory/ })).toBeNull());

    spies.factoryVersion = SIDECAR;
    spies.codeModeEnabled = false;
    view.rerender(<App />);
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Factory/ })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Code' })).toBeNull();
  });

  it.each([
    ['while the first read runs', null],
    ['after a failed read', { kind: 'failed' }],
    ['on a sidecar with no factory route', { kind: 'missing' }],
  ])('offers no Factory and mounts no panel %s', async (_, answerKind) => {
    spies.factoryVersion = answerKind;
    render(<App />);
    expect(await workspace('Code')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Factory/ })).toBeNull();
    expect(factoryPanel()).toBeNull();
  });

  it('mounts the panel on the first pick, and keeps it mounted and hidden in Cowork', async () => {
    const user = userEvent.setup();
    render(<App />);
    await factorySwitch();
    expect(factoryPanel()).toBeNull();

    await user.click(await factorySwitch());
    expect(factoryPanel()).not.toBeNull();
    await user.click(await workspace('Cowork'));
    const panel = factoryPanel();
    expect(panel).not.toBeNull();
    expect(panel.closest('.workspace-mode-panel')).toHaveAttribute('hidden');
  });

  it('puts Factory after Code on the folded switch, and leaves it off with Code mode off', async () => {
    const user = userEvent.setup();
    const view = render(<App />);
    await user.click(await factorySwitch());
    foldSideBar();
    const folded = await waitFor(() => {
      const names = screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'));
      const code = names.indexOf('Code');
      if (code < 0 || !names.includes('Factory')) throw new Error('no folded switch yet');
      return names;
    });
    expect(folded.indexOf('Factory')).toBe(folded.indexOf('Code') + 1);
    expect(folded.indexOf('Cowork')).toBeLessThan(folded.indexOf('Code'));

    spies.codeModeEnabled = false;
    view.rerender(<App />);
    await waitFor(() => expect(factoryPanel()).toBeNull());
    expect(screen.queryByRole('button', { name: /^Factory/ })).toBeNull();
  });

  it('opens on New work item with Factory\'s side bar and no amber dot', async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(newWorkItem()).toBeNull();

    await user.click(await factorySwitch());

    expect(newWorkItem()).toBeVisible();
    expect(shownView('New work item')).toBeVisible();
    const nav = factoryNav();
    for (const name of ['Inbox', 'Agents', 'Library', 'Coordinator', 'Projects', 'Connectors']) {
      expect(within(nav).getByRole('button', { name })).not.toHaveAttribute('aria-disabled');
    }
    expect(screen.getByRole('button', { name: 'Back' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Forward' })).toHaveAttribute('aria-disabled', 'true');
    // The footer stays: Settings sits below Factory's rows.
    const settings = screen.getByRole('button', { name: /Settings/ });
    expect(settings).toBeVisible();
    expect(within(nav).getByRole('button', { name: 'Coordinator' }).compareDocumentPosition(settings)
      & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // New sits above the rows, and the Start box on the page in the first tab.
    expect(within(nav).getAllByRole('button', { name: /^New work item/ })).toHaveLength(1);
    expect(within(nav).getByText('New')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Start in general-id' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Factory, something needs you' })).toBeNull();
    // Cowork's own navigation is not on screen in Factory: these are Factory's rows alone.
    expect(screen.getAllByRole('button', { name: 'Projects' })).toEqual([within(nav).getByRole('button', { name: 'Projects' })]);
  });

  it('keeps a Cowork draft across a switch to Factory and back', async () => {
    const user = userEvent.setup();
    render(<App />);
    const composer = await openHomeComposer(user);
    await user.type(composer, 'half a thought');

    await user.click(await factorySwitch());
    expect(composer).not.toBeVisible();
    await user.click(await workspace('Cowork'));

    expect(document.querySelector('textarea')).toBe(composer);
    expect(composer).toHaveValue('half a thought');
    expect(composer).toBeVisible();
  });

  it('keeps the Code workspace mounted, hidden while Factory is on screen', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await workspace('Code'));
    const draft = await screen.findByRole('textbox', { name: 'Code draft' });
    await user.type(draft, 'fix the parser');

    await user.click(await factorySwitch());
    expect(draft).not.toBeVisible();
    expect(spies.codeActive.at(-1)).toBe(false);
    await user.click(await workspace('Code'));

    expect(screen.getByRole('textbox', { name: 'Code draft' })).toBe(draft);
    expect(draft).toHaveValue('fix the parser');
    expect(spies.codeActive.at(-1)).toBe(true);
    expect(spies.codeMounts).toBe(1);
    expect(spies.codeUnmounts).toBe(0);
  });

  it('keeps Factory mounted across switches, and opens New work item over the view it was left on', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await user.click(within(factoryNav()).getByRole('button', { name: 'Library' }));
    expect(await screen.findByText(/Library project:/)).toBeVisible();

    await user.click(await workspace('Cowork'));
    expect(screen.getByText(/Library project:/)).not.toBeVisible();
    await user.click(await factorySwitch());

    expect(shownView('New work item')).toBeVisible();
    await user.click(tabBack());
    expect(screen.getByText(/Library project:/)).toBeVisible();
    expect(shownView('Library')).toBeVisible();
  });

  it('opens the Library in Factory on the project of the Cowork task it came from', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await firstTask());
    await screen.findByText('Chat');

    await user.click(await factorySwitch());
    await user.click(within(factoryNav()).getByRole('button', { name: 'Library' }));

    expect(await screen.findByText('Library project: other-id')).toBeVisible();
    // The Library is Factory's view, not a Cowork route.
    expect(window.location.pathname).not.toBe('/library');
  });

  it('opens the Start box on Cmd+N in Factory, on the task\'s project, and leaves the Cowork task open', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await firstTask());
    await screen.findByText('Chat');
    await user.click(await factorySwitch());
    await user.click(within(factoryNav()).getByRole('button', { name: 'Library' }));

    fireEvent.keyDown(window, { key: 'n', ctrlKey: true });

    expect(await screen.findByRole('heading', { name: 'Start in other-id' })).toBeVisible();
    expect(shownView('New work item')).toBeVisible();
    expect(screen.getAllByRole('button', { name: /^Factory/ })[0]).toHaveAttribute('aria-pressed', 'true');
    // Cowork's new task would have left the task for Home behind Factory.
    await user.click(await workspace('Cowork'));
    expect(screen.getByText('Chat')).toBeVisible();
  });

  it('keeps Cowork\'s Cmd+N, which leaves a task for a new one', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await firstTask());
    await screen.findByText('Chat');

    fireEvent.keyDown(window, { key: 'n', ctrlKey: true });

    await waitFor(() => expect(screen.queryByText('Chat')).toBeNull());
    expect(await coworkComposer()).toBeVisible();
  });

  it('keeps Code\'s Cmd+N, which opens a new Code task', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await workspace('Code'));
    await screen.findByRole('textbox', { name: 'Code draft' });
    // Code opens on its task list here, so a new task can only come from Cmd+N.
    expect(spies.codeNewTask.at(-1)).toBeFalsy();
    spies.codeNewTask = [];

    fireEvent.keyDown(window, { key: 'n', ctrlKey: true });

    await waitFor(() => expect(spies.codeNewTask.at(-1)).toBe(true));
  });

  it('returns the window to Cowork and unmounts Factory when Code mode turns off', async () => {
    const user = userEvent.setup();
    const view = render(<App />);
    const composer = await openHomeComposer(user);
    await user.click(await factorySwitch());
    expect(newWorkItem()).toBeVisible();

    spies.codeModeEnabled = false;
    view.rerender(<App />);

    await waitFor(() => expect(factoryPanel()).toBeNull());
    expect(screen.queryByRole('navigation', { name: 'Factory' })).toBeNull();
    expect(composer).toBeVisible();

    // Turning it back on does not bring Factory back by itself.
    spies.codeModeEnabled = true;
    view.rerender(<App />);
    await factorySwitch();
    expect(factoryPanel()).toBeNull();
  });
});

// The amber dot and the Inbox count read the Inbox's open-ask count, the
// Dock badge's, which App loads while Factory is offered, even unopened.
describe('the open-ask count', { timeout: 30_000 }, () => {
  const dotted = () => screen.queryAllByRole('button', { name: 'Factory, something needs you' });

  it('shows 1 on Inbox and the dot on Factory in Cowork, Code and Factory', async () => {
    spies.inboxState = fourGroups();
    const user = userEvent.setup();
    render(<App />);
    await factorySwitch();
    await waitFor(() => expect(dotted()).toHaveLength(1));
    await user.click(await workspace('Code'));
    expect(dotted()).toHaveLength(1);
    await user.click(await factorySwitch());
    expect(dotted()).toHaveLength(1);
    expect(within(factoryNav()).getByRole('button', { name: 'Inbox, 1 open ask' })).toHaveTextContent('1');
    // a1 needs you and b1 works; c1 is stopped.
    expect(within(factoryNav()).getByRole('button', { name: 'Agents, 2 running' })).toHaveTextContent('2');

    // Folded, Factory's bar draws the icon-only switch, which names the waiting.
    foldSideBar();
    expect(await screen.findByRole('button', { name: 'Factory, something needs you' })).toBeVisible();
  });

  it.each([
    ['no open ask', () => snapshot()],
    ['only answered asks', () => snapshot({ open_asks: [ask('done', { state: 'answered' })] })],
    ['only a rule card', () => snapshot({ open_asks: [ask('rule', { kind: 'rule_proposal' })] })],
  ])('shows neither the count nor the dot with %s', async (_, state) => {
    spies.inboxState = state();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await within(groups()).findByText(/No work items yet/);
    expect(dotted()).toHaveLength(0);
    expect(within(factoryNav()).getByRole('button', { name: 'Inbox' })).not.toHaveTextContent(/\d/);
    foldSideBar();
    expect(await screen.findByRole('button', { name: 'Factory' })).toBeVisible();
  });

  it('drops the dot and the Inbox count when the last open ask is answered', async () => {
    const streams = [];
    vi.stubGlobal('EventSource', class extends EventTarget {
      constructor() { super(); streams.push(this); }
      close() {}
    });
    spies.inboxState = fourGroups();
    render(<App />);
    // Factory hasn't been opened, and the switch in Cowork already shows the dot.
    await waitFor(() => expect(dotted()).toHaveLength(1));
    await waitFor(() => expect(streams.length).toBeGreaterThan(0));

    // The ask is answered anywhere (its card, its tab); the stream says so,
    // and the next snapshot holds no open ask.
    spies.inboxState = { ...fourGroups(), as_of_seq: 41, open_asks: [] };
    const answered = JSON.stringify({ kind: 'ask.answered', seq: 41, project_id: 'p1', data: { ask_id: 'ask-a', decision: 'allow' } });
    await act(async () => {
      for (const stream of streams) stream.dispatchEvent(new MessageEvent('factory-event', { data: answered }));
    });
    await waitFor(() => expect(dotted()).toHaveLength(0));
    fireEvent.click(await factorySwitch());
    expect(within(factoryNav()).getByRole('button', { name: 'Inbox' })).not.toHaveTextContent(/\d/);
  });
});

// ENG-4532's Library and ENG-4527's Inbox moved from Cowork into Factory.
describe('the takeover of the interim Factory hooks', { timeout: 30_000 }, () => {
  it.each([true, false])('leaves Cowork with no Library or Inbox, open or folded (Code mode %s)', async (codeMode) => {
    spies.codeModeEnabled = codeMode;
    render(<App />);
    await firstTask();
    for (const fold of [false, true]) {
      if (fold) foldSideBar();
      await waitFor(() => expect(screen.queryByRole('button', { name: /^Library$|^Inbox/ })).toBeNull());
      expect(screen.queryByRole('region', { name: 'Inbox' })).toBeNull();
      expect(screen.queryByTestId('factory-inbox-groups')).toBeNull();
    }
  });


  it('says only "No work items yet." and, on its own line, "Start one with Ctrl+N." in Factory\'s groups slot while the Inbox is empty', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    const line = await within(groups()).findByText((_, el) => el?.tagName === 'P' && el.textContent === 'No work items yet.Start one with Ctrl+N.');
    expect(line).toBeVisible();
    // The canvas sets each sentence on its own line (InboxLoadState.test.tsx checks their looks).
    expect([...line.children].map(span => span.textContent)).toEqual(['No work items yet.', 'Start one with Ctrl+N.']);
    expect(within(groups()).getAllByText(/No work items yet/)).toHaveLength(1);
    // "Factory, first open" draws no group headings under the empty line.
    for (const heading of ['Needs you', 'In progress', 'Idle', 'To-dos']) {
      expect(within(groups()).queryByRole('button', { name: new RegExp(`^${heading}`) })).toBeNull();
    }
  });

  it('shows the groups beside the open-ask count on Inbox and the dot on Factory', async () => {
    spies.inboxState = fourGroups();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    expect(await within(groups()).findByText('A asks')).toBeVisible();
    expect(within(factoryNav()).getByRole('button', { name: 'Inbox, 1 open ask' })).toHaveTextContent('1');
    expect(screen.queryAllByRole('button', { name: 'Factory, something needs you' })).toHaveLength(1);
  });

  it('names an agent by its kind in search, from the agents the Inbox lists', async () => {
    spies.inboxState = fourGroups();
    spies.inboxState.sessions = spies.inboxState.sessions.map(row => row.session_id === 'b1' ? { ...row, name: 'build-8cb51212' } : row);
    const base = vi.mocked(authFetch).getMockImplementation();
    vi.mocked(authFetch).mockImplementation(async (url, init) => new URL(String(url), 'http://localhost').pathname.endsWith(FACTORY_SEARCH_PATH)
      ? answer({ results: [{ type: 'agent', id: 'b1', title: 'build-8cb51212', work_item_title: 'B runs', harness: 'claude_code',
        model: null, effort: null, state: 'working', group: 'working' }] }) : base(url, init));
    try {
      render(<App />);
      fireEvent.click(await factorySwitch());
      expect(await within(groups()).findByText('B runs')).toBeVisible();
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
      fireEvent.change(await screen.findByRole('combobox', { name: 'Search Factory' }), { target: { value: 'runs' } });
      const agents = await screen.findByRole('group', { name: 'Agents' }, BOOT);
      expect(within(agents).getByRole('option')).toHaveTextContent(/^Build/);
      expect(agents).not.toHaveTextContent('build-8cb51212');
    } finally { vi.mocked(authFetch).mockImplementation(base); }
  });

  it('opens Work items and a work item inside Factory, and Inbox returns to Open', async () => {
    spies.inboxState = fourGroups();
    spies.inboxState.work_items.push({ ...spies.inboxState.work_items[1], id: workItemUuid(9), title: 'E done', state: 'done', closed_reason: 'done', session_ids: [] });
    render(<App />);
    fireEvent.click(await factorySwitch());

    fireEvent.click(inboxRow());
    const list = await screen.findByRole('tablist', { name: 'Work items' });
    expect(inboxRow()).toHaveAttribute('aria-current', 'page');
    expect(shownView('Inbox')).toBeVisible();
    expect(window.location.pathname).toBe('/');
    fireEvent.click(within(list).getByRole('tab', { name: /^Done/ }));
    fireEvent.click(await within(groups()).findByText('B runs'));
    fireEvent.click(screen.getByRole('tab', { name: 'Inbox' }));
    expect(within(list).getByRole('tab', { name: /^Done/ })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(inboxRow());
    expect(within(screen.getByRole('tablist', { name: 'Work items' })).getByRole('tab', { name: /^Open/ })).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(await within(groups()).findByText('B runs'));
    expect(await screen.findByRole('heading', { name: 'B runs' })).toBeVisible();
    expect(screen.getAllByRole('button', { name: /^Factory/ })[0]).toHaveAttribute('aria-pressed', 'true');
    // The open item's own row marks it; the Inbox row stays unmarked on a page.
    expect(inboxRow()).not.toHaveAttribute('aria-current');
  });

  it.each([
    ['x', 'Drop', 'drop', 'dropped', 'Dropped', 'Dropped or combined'],
    ['e', 'Close', 'done', 'done', 'Closed', 'Done'],
  ])('shows the %s result and its restore when focus returns before each snapshot arrives', async (key, action, route, state, label, tab) => {
    const { authFetch } = await import('../../api');
    const normalRead = authFetch.getMockImplementation();
    const user = userEvent.setup();
    const before = fourGroups();
    spies.inboxState = before;
    const changed = { ...before.work_items[0], state, closed_reason: state, updated_at: minutesAgo(0), changed_seq: 41 };
    const restored = { ...before.work_items[0], updated_at: minutesAgo(-1), changed_seq: 42 };
    const after = item => ({ ...before, as_of_seq: item.changed_seq, work_items: [item, ...before.work_items.slice(1)] });
    let committed = false;
    let restoring = false;
    let deliverChanged, deliverRestored;
    const changedRead = new Promise(resolve => { deliverChanged = resolve; });
    const restoredRead = new Promise(resolve => { deliverRestored = resolve; });
    await authFetch.withImplementation(async (url, options) => {
      const path = new URL(url, 'http://localhost').pathname;
      if (options?.method === 'POST' && path.endsWith('/work-items/' + changed.id + '/' + route)) {
        committed = JSON.parse(options.body).confirmation_token === 'checked';
        return answer({
          kind: 'transition', needs_confirm: !committed, closed: committed && route === 'done', dropped: committed && route === 'drop',
          results: committed ? [changed] : [], open_asks: [],
          running_agents: [{ work_item_id: changed.id, session_id: 'a1', name: 'Build', harness: 'claude_code', launch_seq: 1, stop_capability: 'graceful' }],
          uncommitted_files: [], unpushed_branches: [], unavailable: [],
          confirmation_token: committed ? null : 'checked', undo_token: committed ? 'operation-undo' : null,
          undo_until: committed ? new Date(Date.now() + 15_000).toISOString() : null,
        });
      }
      if (options?.method === 'POST' && (path.endsWith('/work-items/' + changed.id + '/reopen') || path.endsWith('/work-items/bulk/undo'))) {
        restoring = true;
        return answer({ results: [restored] });
      }
      if (committed && path.split('?')[0].endsWith('/factory/state')) return (restoring ? restoredRead : changedRead).then(answer);
      return normalRead(url, options);
    }, async () => {
      render(<App />);
      fireEvent.click(await factorySwitch());
      fireEvent.click(inboxRow());
      const list = await screen.findByTestId('factory-work-items');
      const row = await within(list).findByRole('button', { name: 'A asks' });
      act(() => row.focus());
      fireEvent.keyDown(row, { key });
      const dialog = within(await screen.findByRole('dialog', { name: action + ' A asks?' }));
      await user.click(dialog.getByRole('radio', { name: /Keep it running/ }));
      await user.click(dialog.getByRole('button', { name: action + ' anyway' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: action + ' A asks?' })).toBeNull());

      fireEvent.pointerEnter(list);
      await act(async () => { deliverChanged(after(changed)); });
      const retained = label + ', 1 agent still running';
      expect(await within(within(list).getByRole('region', { name: 'In progress' })).findByText(retained)).toBeVisible();
      expect(within(groups()).getByText(retained)).toBeVisible();
      fireEvent.click(within(list).getByRole('tab', { name: tab + ' 0' }));
      expect(within(list).queryByRole('button', { name: 'A asks' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(restoring).toBe(true));
      fireEvent.pointerEnter(list);
      await act(async () => { deliverRestored(after(restored)); });
      await waitFor(() => expect(within(list).getByRole('tab', { name: tab + ' 0' })).toBeVisible());
      expect(within(groups()).queryByText(retained)).toBeNull();
      expect(within(groups()).getByText('A asks')).toBeVisible();
    });
  });

  it('routes editing and lifecycle shortcuts to the active work item across Factory', async () => {
    const user = userEvent.setup();
    const { authFetch } = await import('../../api');
    const normalRead = authFetch.getMockImplementation();
    const patches = [];
    const lifecycleRequests = [];
    const itemId = workItemUuid(2);
    spies.inboxState = fourGroups();
    await authFetch.withImplementation(async (url, options) => {
      const path = new URL(url, 'http://localhost').pathname;
      if (options?.method === 'POST' && ['/done', '/drop'].some(action => path.endsWith('/factory/work-items/' + itemId + action))) {
        lifecycleRequests.push([path, JSON.parse(options.body)]);
        return answer({
          kind: 'transition', needs_confirm: true, closed: false, dropped: false, results: [], open_asks: [],
          running_agents: [{ work_item_id: itemId, session_id: 'b1', name: 'Build', harness: 'claude_code', launch_seq: 1, stop_capability: 'graceful' }],
          uncommitted_files: [], unpushed_branches: [], unavailable: [], confirmation_token: 'checked-b', undo_token: null,
        });
      }
      if (options?.method !== 'PATCH') return normalRead(url, options);
      const item = spies.inboxState.work_items.find(row => String(url).endsWith('/factory/work-items/' + row.id));
      if (!item) return new Response('{}', { status: 404 });
      const patch = JSON.parse(options.body);
      patches.push([item.id, patch]);
      Object.assign(item, patch);
      return answer(item);
    }, async () => {
      render(<App />);
      fireEvent.click(await factorySwitch());
      const sidebar = within(groups());
      fireEvent.click(await sidebar.findByText('B runs'));
      fireEvent.click(await sidebar.findByText('A asks'));
      /* Selecting B's tab returns the keyboard controls to B. */
      fireEvent.click(screen.getByRole('tab', { name: 'B runs' }));
      await waitFor(() => expect(breadcrumb()).toHaveTextContent(/^B runs$/));
      const pane = within(document.querySelector('[data-factory-key-view]'));
      const dueChip = pane.getByRole('button', { name: 'Due: Set due date' });
      act(() => dueChip.focus());
      await user.keyboard('{F2}');
      const field = pane.getByRole('textbox', { name: 'Work item title' });
      expect(field).toHaveFocus();
      await user.clear(field);
      await user.type(field, 'Updated import');
      expect(field).toHaveValue('Updated import');
      expect(screen.queryByRole('menuitemradio')).toBeNull();
      expect(screen.queryByRole('dialog', { name: 'Due date' })).toBeNull();
      await user.keyboard('{Enter}');
      const renamed = await pane.findByRole('heading', { name: 'Updated import' });
      expect(patches).toEqual([[workItemUuid(2), { title: 'Updated import' }]]);
      expect(await sidebar.findByText('Updated import')).toBeVisible();
      expect(breadcrumb()).toHaveTextContent(/^Updated import$/);
      expect(sidebar.getByText('A asks')).toBeVisible();

      act(() => within(renamed).getByRole('button').focus());
      await user.keyboard('p');
      expect(await screen.findByRole('menu')).toBeVisible();
      await user.keyboard('{Escape}');
      act(() => within(renamed).getByRole('button').focus());
      await user.keyboard('d');
      /* The Due calendar opens in a popover, which renders outside the pane. */
      await waitFor(() => expect(screen.getByRole('dialog', { name: 'Due date' })).toBeVisible());
      expect(pane.getByTitle('Set priority (P)')).toBeVisible();
      expect(pane.getByTitle('Set due date (D)')).toBeVisible();
      expect(pane.getByTitle(/Rename \(F2\)$/)).toBeVisible();
      /* The key's click moves the item at once, and the confirm puts it back as
         it opens, so a list draws the item's row anew: `targetOf` reads it
         each time, and Cancel gives the focus back to the item's row. */
      async function checkLifecycleKeys(targetOf) {
        for (const [key, action] of [['e', 'Close'], ['x', 'Drop']]) {
          act(() => targetOf().focus());
          expect(fireEvent.keyDown(targetOf(), { key })).toBe(false);
          const dialog = await screen.findByRole('dialog', { name: action + ' Updated import?' });
          expect(within(dialog).getByText('Build is still running.')).toBeVisible();
          await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
          await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
          await waitFor(() => expect(holdsFocus(targetOf())).toBe(true));
        }
      }
      await checkLifecycleKeys(() => within(pane.getByRole('heading', { name: 'Updated import' })).getByRole('button'));
      const titleButton = within(pane.getByRole('heading', { name: 'Updated import' })).getByRole('button');
      // Z on the page opens Remind me later for this work item; S stays unbound.
      expect(fireEvent.keyDown(titleButton, { key: 'z' })).toBe(false);
      expect(await screen.findByRole('menu', { name: 'Remind me later' })).toBeVisible();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('menu', { name: 'Remind me later' })).toBeNull());
      expect(fireEvent.keyDown(titleButton, { key: 's' })).toBe(true);

      fireEvent.click(inboxRow());
      const list = within(await screen.findByTestId('factory-work-items'));
      const row = await list.findByRole('button', { name: 'Updated import' });
      act(() => row.focus());
      for (const key of ['F2', 'p', 'd', 's']) {
        expect(fireEvent.keyDown(row, { key })).toBe(true);
      }
      expect(row).toHaveFocus();
      // Z on a focused row opens Remind me later for that work item.
      expect(fireEvent.keyDown(row, { key: 'z' })).toBe(false);
      expect(await screen.findByRole('menu', { name: 'Remind me later' })).toBeVisible();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('menu', { name: 'Remind me later' })).toBeNull());
      await checkLifecycleKeys(() => list.getByRole('button', { name: 'Updated import' }));
      expect(lifecycleRequests).toEqual(['done', 'drop', 'done', 'drop'].map(action =>
        ['/api/v1/factory/work-items/' + itemId + '/' + action, { operation_id: expect.any(String) }]));
    });
  });

  it('starts no Close or Drop from E or X while the stream is down or open without a fresh read, and starts them once it is live', async () => {
    const streams = [];
    vi.stubGlobal('EventSource', class extends EventTarget {
      constructor() { super(); streams.push(this); }
      close() {}
    });
    const user = userEvent.setup();
    const { authFetch } = await import('../../api');
    const normalRead = authFetch.getMockImplementation();
    const lifecycleRequests = [];
    /* The read that follows the open waits until the test releases it, so
       the stream is open but not yet live in between. */
    let holdRead = false;
    let releaseRead;
    spies.inboxState = fourGroups();
    const itemId = spies.inboxState.work_items[0].id;
    await authFetch.withImplementation(async (url, options) => {
      const path = new URL(url, 'http://localhost').pathname;
      if (holdRead && path.split('?')[0].endsWith('/factory/state')) {
        holdRead = false;
        const read = answer(spies.inboxState);
        return new Promise(resolve => { releaseRead = () => resolve(read); });
      }
      if (options?.method === 'POST' && ['/done', '/drop'].some(action => path.endsWith('/factory/work-items/' + itemId + action))) {
        lifecycleRequests.push(path);
        return answer({
          kind: 'transition', needs_confirm: true, closed: false, dropped: false, results: [], open_asks: [],
          running_agents: [{ work_item_id: itemId, session_id: 'a1', name: 'Build', harness: 'claude_code', launch_seq: 1, stop_capability: 'graceful' }],
          uncommitted_files: [], unpushed_branches: [], unavailable: [], confirmation_token: 'checked-a', undo_token: null,
        });
      }
      return normalRead(url, options);
    }, async () => {
      render(<App />);
      fireEvent.click(await factorySwitch());
      fireEvent.click(inboxRow());
      const list = within(await screen.findByTestId('factory-work-items'));
      const row = await list.findByRole('button', { name: 'A asks' });
      await waitFor(() => expect(streams.length).toBeGreaterThan(0));

      for (const key of ['e', 'x']) {
        act(() => row.focus());
        fireEvent.keyDown(row, { key });
      }
      await act(async () => {});
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(lifecycleRequests).toEqual([]);

      holdRead = true;
      await act(async () => { for (const stream of streams) stream.onopen?.(); });
      await waitFor(() => expect(releaseRead).toBeTypeOf('function'));
      for (const key of ['e', 'x']) {
        act(() => row.focus());
        fireEvent.keyDown(row, { key });
      }
      await act(async () => {});
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(lifecycleRequests).toEqual([]);

      await act(async () => { releaseRead(); });
      /* Each key moves the item at once and the confirm puts it back as it
         opens, so the list draws its row anew, and Cancel gives that row the focus. */
      const rowOf = () => list.getByRole('button', { name: 'A asks' });
      for (const [key, action] of [['e', 'Close'], ['x', 'Drop']]) {
        act(() => rowOf().focus());
        fireEvent.keyDown(rowOf(), { key });
        const dialog = await screen.findByRole('dialog', { name: action + ' A asks?' });
        await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        await waitFor(() => expect(holdsFocus(rowOf())).toBe(true));
      }
      expect(lifecycleRequests).toEqual(['done', 'drop'].map(action => '/api/v1/factory/work-items/' + itemId + '/' + action));
    });
  });

  it('opens a Library byline\'s work item in Factory\'s Inbox view', async () => {
    spies.inboxState = fourGroups();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await user.click(within(factoryNav()).getByRole('button', { name: 'Library' }));
    const byline = await screen.findByRole('button', { name: 'B runs' });
    await waitFor(() => expect(byline).toBeEnabled());

    await user.click(byline);

    expect(await screen.findByRole('heading', { name: 'B runs' })).toBeVisible();
    expect(shownView('B runs')).toBeVisible();
    expect(screen.getAllByRole('button', { name: /^Factory/ })[0]).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('Factory\'s side bar in the window', { timeout: 30_000 }, () => {
  it('follows the project of the task the user comes from on each entry to the Library', async () => {
    const second = { ...task, id: 'c2', title: 'Plan the launch', projectName: general.name, projectId: general.id, projectPath: general.path };
    spies.fetchSessions.mockResolvedValue([task, second]);
    spies.fetchSessionResult.mockImplementation(async (id) => ({ status: 'ok', task: id === second.id ? second : task }));
    const user = userEvent.setup();
    render(<App />);
    await user.click(await firstTask());
    await user.click(await factorySwitch());
    await user.click(within(factoryNav()).getByRole('button', { name: 'Library' }));
    expect(await screen.findByText('Library project: other-id')).toBeVisible();

    await user.click(await workspace('Cowork'));
    await user.click(await screen.findByText(second.title));
    await user.click(await factorySwitch());
    await user.click(within(factoryNav()).getByRole('button', { name: 'Library' }));

    expect(await screen.findByText('Library project: general-id')).toBeVisible();
  });

  it('opens the Library on the Code task\'s project when the user comes from Code', async () => {
    spies.codeSelection = {
      selectedId: 's1',
      sessions: [{
        schema_version: 1, id: 's1', title: 'Fix the parser', engine_id: 'codex', engine_adapter_version: '1',
        model: 'gpt-5', permission_mode: 'default', status: 'ready', project_id: 'code-project', project_name: 'Parser',
        source_path: '/work/parser', workspace_path: '/work/parser', workspace_kind: 'direct_folder', source_dirty: false,
        created_at: '2026-12-04T10:00:00Z', updated_at: '2026-12-04T10:00:00Z',
      }],
    };
    const user = userEvent.setup();
    render(<App />);
    await user.click(await firstTask());
    await user.click(await workspace('Code'));
    await user.click(await factorySwitch());
    await user.click(within(factoryNav()).getByRole('button', { name: 'Library' }));

    expect(await screen.findByText('Library project: code-project')).toBeVisible();
  });

  it('opens the Library as a step after New work item, and Back returns there', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await user.click(within(factoryNav()).getByRole('button', { name: 'Library' }));
    expect(shownView('Library')).toBeVisible();
    expect(screen.queryByRole('region', { name: 'New work item' })).toBeNull();
    await user.keyboard('{Control>}[[{/Control}');
    expect(shownView('New work item')).toBeVisible();
  });

  it('keeps Library marked on an opened page with no work item, and unmarks it on a work item\'s page', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    const row = within(factoryNav()).getByRole('button', { name: 'Library' });
    await user.click(row);
    expect(row).toHaveAttribute('aria-current', 'page');

    await user.click(await screen.findByRole('button', { name: 'login.png' }));
    expect(await screen.findByText('Page pg_image')).toBeVisible();
    await waitFor(() => expect(row).toHaveAttribute('aria-current', 'page'));

    await user.click(row);
    await user.click(await screen.findByRole('button', { name: 'Login flake' }));
    expect(await screen.findByText('Page pg_finding')).toBeVisible();
    await waitFor(() => expect(row).not.toHaveAttribute('aria-current'));
  });

  it('keeps a Cowork draft and the Code workspace across 30 seconds in Factory', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await workspace('Code'));
    const draft = await screen.findByRole('textbox', { name: 'Code draft' });
    await user.type(draft, 'fix the parser');
    await user.click(await workspace('Cowork'));
    const composer = await openHomeComposer(user);
    await user.type(composer, 'half a thought');

    const factoryButton = await factorySwitch();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    fireEvent.click(factoryButton);
    await act(async () => { vi.advanceTimersByTime(30_000); });
    vi.useRealTimers();
    expect(newWorkItem()).toBeVisible();

    await user.click(await workspace('Cowork'));
    expect(document.querySelector('textarea')).toBe(composer);
    expect(composer).toHaveValue('half a thought');
    await user.click(await workspace('Code'));
    expect(screen.getByRole('textbox', { name: 'Code draft' })).toBe(draft);
    expect(draft).toHaveValue('fix the parser');
    expect(spies.codeMounts).toBe(1);
    expect(spies.codeUnmounts).toBe(0);
  });

  it('ends and stops no agent the user leaves by the side bar or Back, and still counts it running', async () => {
    spies.inboxState = fourGroups();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await user.click(await within(groups()).findByRole('button', { name: /^B runs/ }));
    /* The side bar lists work items only, so the agent opens from its work item's page. */
    await screen.findByRole('heading', { name: 'B runs' });
    await user.click(within(shownView('B runs')).getByRole('button', { name: /^Build(?!’s)/ }));
    await waitFor(() => expect(breadcrumb()).toHaveTextContent('B runs›Build'));

    await user.click(within(groups()).getByRole('button', { name: /A asks/ }));
    await waitFor(() => expect(breadcrumb()).toHaveTextContent(/^A asks$/));
    await user.click(within(groups()).getByRole('button', { name: /B runs/ }));
    await waitFor(() => expect(breadcrumb()).toHaveTextContent('B runs›Build'));
    await user.click(inboxRow());
    const list = within(await screen.findByTestId('factory-work-items'));
    await user.click(await list.findByRole('button', { name: 'B runs' }));
    await waitFor(() => expect(breadcrumb()).toHaveTextContent('B runs›Build'));
    await user.click(tabBack());
    expect(breadcrumb()).toHaveTextContent(/^B runs$/);

    expect(spies.endAgent).not.toHaveBeenCalled();
    expect(spies.stopNow).not.toHaveBeenCalled();
    expect(spies.stopAllNow).not.toHaveBeenCalled();
    expect(within(factoryNav()).getByRole('button', { name: 'Agents, 2 running' })).toBeVisible();
  });
});

// ENG-4519's Start box, taken over from Cowork's side bar into Factory.
describe('New work item in Factory', { timeout: 30_000 }, () => {
  const launched = {
    sessionId: 'session-2', name: 'Start B', flowAgent: 'start_work', workItemId: workItemUuid(2),
    cliVersion: null, model: null, effort: null, ultracode: false, permissionMode: null,
    cwd: '/project', commit: null, running: true, exitCode: null,
  };
  const startWork = () => within(factoryNav()).getByRole('button', { name: /^New work item/ });

  it.each([
    ['a Cowork task', 'other-id'],
    ['a work item\'s page', 'general-id'],
    ['an agent inside a work item', 'general-id'],
  ])('opens the Start box on the project of %s', async (origin, expected) => {
    spies.inboxState = fourGroups();
    spies.inboxState.work_items[1].project_id = 'general-id';
    const user = userEvent.setup();
    render(<App />);
    await user.click(await firstTask());
    await user.click(await factorySwitch());
    if (origin !== 'a Cowork task') {
      await switchProject(user, 'general');
      await user.click(await within(groups()).findByText('B runs'));
      await screen.findByRole('heading', { name: 'B runs' });
      if (origin === 'an agent inside a work item') {
        const item = shownView('B runs');
        await user.click(within(item).getByRole('button', { name: /^Build(?!’s)/ }));
        expect(await screen.findByRole('tab', { name: 'Terminal' })).toBeVisible();
      }
    }
    await user.click(startWork());
    expect(await screen.findByRole('heading', { name: `Start in ${expected}` })).toBeVisible();
    expect(shownView('New work item')).toBeVisible();
  });

  it('lays out New work item as one column with the heading and the box', async () => {
    spies.inboxState = fourGroups();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await user.click(startWork());
    const box = await screen.findByRole('heading', { name: 'Start in general-id' });
    const panel = shownView('New work item');
    const title = within(panel).getByRole('heading', { level: 1, name: 'New work item' });
    const column = title.parentElement;
    expect(column).toHaveClass('factory-start-column');
    /* The heading, then the box, with no lead line between them. */
    expect(title.nextElementSibling).toContainElement(box);
    expect(within(column).queryByText(/^Say what you want done\./)).toBeNull();
  });

  it('asks the Start box to take the caret each time New work item opens', async () => {
    spies.inboxState = fourGroups();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await user.click(startWork());
    await screen.findByRole('heading', { name: 'Start in general-id' });
    const first = spies.startBox.mock.lastCall[0].focusRequest;
    expect(first).toBeTruthy();
    await user.click(inboxRow());
    await user.click(startWork());
    expect(spies.startBox.mock.lastCall[0].focusRequest).toBeTruthy();
    expect(spies.startBox.mock.lastCall[0].focusRequest).not.toBe(first);
  });

  it('opens the Start box on the Code task\'s project when the user comes from Code', async () => {
    spies.codeSelection = { selectedId: 's1', sessions: [{
      schema_version: 1, id: 's1', title: 'Fix the parser', engine_id: 'codex', engine_adapter_version: '1',
      model: 'gpt-5', permission_mode: 'default', status: 'ready', project_id: 'other-id', project_name: 'engineering',
      source_path: '/work/parser', workspace_path: '/work/parser', workspace_kind: 'direct_folder', source_dirty: false,
      created_at: '2026-12-04T10:00:00Z', updated_at: '2026-12-04T10:00:00Z',
    }] };
    const user = userEvent.setup();
    render(<App />);
    await user.click(await workspace('Code'));
    await user.click(await factorySwitch());
    await user.click(startWork());
    expect(await screen.findByRole('heading', { name: 'Start in other-id' })).toBeVisible();
  });

  it('offers only runnable projects and opens the work item of the new agent on its Overview', async () => {
    spies.inboxState = fourGroups();
    const shared = { id: 'shared-id', shared: true, capabilities: { canRun: false } };
    spies.fetchProjects.mockResolvedValue([general, shared, other]);
    const user = userEvent.setup();
    render(<App />);
    await user.click(await firstTask());
    await user.click(await factorySwitch());
    await user.click(startWork());
    await screen.findByRole('heading', { name: 'Start in other-id' });
    const { onOpenItem, projects } = spies.startBox.mock.lastCall[0];
    expect(projects.map((project) => project.id)).toEqual(['general-id', 'other-id']);
    spies.hostedAgents = [launched];
    act(() => onOpenItem(workItemUuid(2)));
    /* The work item's page opens on its Overview, where the new session
       shows beside the document, and Back from it shows the Start box. */
    expect(await screen.findByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('heading', { name: 'Start in other-id' })).toBeNull();
    expect(shownView('B runs')).toBeVisible();
    expect(breadcrumb()).not.toHaveTextContent('›');
    await user.click(screen.getByRole('tab', { name: 'New work item' }));
    expect(await screen.findByRole('heading', { name: 'Start in other-id' })).toBeVisible();
  });
});

// Factory's keys (ENG-4801) and the A key's proposal visit (ENG-4742) belong
// to Factory's panel and side bar, not to Cowork's routes.
describe('Factory\'s keys', { timeout: 30_000 }, () => {
  const launched = {
    sessionId: 'session-2', name: 'Start B', flowAgent: 'start_work', workItemId: workItemUuid(2),
    cliVersion: null, model: null, effort: null, ultracode: false, permissionMode: null,
    cwd: '/project', commit: null, running: true, exitCode: null,
  };
  const withProposal = () => {
    const state = fourGroups();
    state.open_asks = [ask('first-review', {
      kind: 'next_agent', work_item_id: workItemUuid(2), opened_seq: 7, summary: 'Review the change?',
      proposal: {
        flow_agent: 'pr_review', harness: 'claude_code', launch_mode: 'own_login', model: 'opus', effort: 'high', ultracode: false,
        start_line: 'Review the change.', proposed_by_session_id: null, proposed_by_name: null,
      },
    })];
    return state;
  };
  const startWork = () => within(factoryNav()).getByRole('button', { name: /^New work item/ });

  it('opens the Keys sheet from Factory\'s Library and leaves Cowork\'s keys alone', async () => {
    const user = userEvent.setup();
    render(<App />);
    await firstTask();
    expect(fireEvent.keyDown(document.body, { key: '?', shiftKey: true })).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();

    await user.click(await factorySwitch());
    const library = within(factoryNav()).getByRole('button', { name: 'Library' });
    await user.click(library);
    await screen.findByText(/Library project:/);
    expect(fireEvent.keyDown(library, { key: '?', shiftKey: true })).toBe(false);
    expect(await screen.findByRole('dialog', { name: 'Keys' })).toBeVisible();
  });

  it('takes ? and A with focus on the side bar\'s switch while Factory is on screen', async () => {
    spies.inboxState = withProposal();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await within(groups()).findByText('B runs');
    const factory = await factorySwitch();
    act(() => factory.focus());
    await user.keyboard('?');
    expect(await screen.findByRole('dialog', { name: 'Keys' })).toBeVisible();
    await user.keyboard('{Escape}');
    act(() => factory.focus());
    await user.keyboard('a');
    /* A focuses the proposal's row. */
    const row = await screen.findByRole('group', { name: /Review the change\?$/ });
    await waitFor(() => expect(row).toHaveFocus());
  });

  it('keeps A and ? on a Factory side bar control whose view is not open', async () => {
    spies.inboxState = withProposal();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await user.click(within(factoryNav()).getByRole('button', { name: 'Library' }));
    await screen.findByText(/Library project:/);
    await within(groups()).findByText('B runs');
    act(() => startWork().focus());
    await user.keyboard('?');
    expect(await screen.findByRole('dialog', { name: 'Keys' })).toBeVisible();
    await user.keyboard('{Escape}');
    act(() => startWork().focus());
    await user.keyboard('a');
    /* A focuses the proposal's row. */
    const row = await screen.findByRole('group', { name: /Review the change\?$/ });
    await waitFor(() => expect(row).toHaveFocus());
    expect(shownView('B runs')).toBeVisible();
  });

  it.each(['New work item', "a started work item's Terminal"])('opens Keys from %s, and A focuses the oldest proposal on its work item', async (origin) => {
    spies.inboxState = withProposal();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await within(groups()).findByText('B runs');
    await user.click(startWork());
    await screen.findByRole('heading', { name: /Start in/ });
    if (origin !== 'New work item') {
      spies.hostedAgents = [launched];
      act(() => spies.startBox.mock.lastCall[0].onOpenItem(workItemUuid(2)));
      const terminal = await screen.findByRole('tab', { name: 'Terminal' });
      act(() => terminal.focus());
    }
    await user.keyboard('?');
    expect(await screen.findByRole('dialog', { name: 'Keys' })).toBeVisible();
    await user.keyboard('{Escape}a');
    const card = await screen.findByRole('group', { name: /Review the change\?$/ });
    await waitFor(() => expect(card).toHaveFocus());
    expect(shownView('B runs')).toBeVisible();
    expect(screen.queryByText('Terminal session-2', { ignore: '[hidden] *' })).toBeNull();
    await user.keyboard('{Enter}');
    expect(card).toHaveAttribute('data-factory-ask-state', 'open');
  });

  it('leaves A and ? to Code after an open Factory Inbox', async () => {
    spies.inboxState = withProposal();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await user.click(inboxRow());
    await screen.findByRole('tablist', { name: 'Work items' });
    await user.click(await workspace('Code'));
    act(() => document.activeElement.blur());
    expect(fireEvent.keyDown(document.body, { key: '?', shiftKey: true })).toBe(true);
    expect(screen.queryByRole('dialog', { name: 'Keys' })).toBeNull();
    expect(fireEvent.keyDown(document.body, { key: 'a' })).toBe(true);
  });
});

describe('entering Factory', { timeout: 30_000 }, () => {
  const saved = (route) => workspaceReducer(initialWorkspace(), { type: 'open', route, options: {} });
  const item = workItem(7, { id: 'saved-item', title: 'Saved work' });

  it('holds New work item until the saved tabs load, and leaves the open work item\'s tab behind it', async () => {
    spies.account = 'alice';
    spies.inboxState = snapshot({ work_items: [item] });
    let finishRead;
    spies.readWorkspace.mockImplementation(() => new Promise(resolve => { finishRead = resolve; }));
    render(<App />);
    await waitFor(() => expect(spies.readWorkspace).toHaveBeenCalled());
    await userEvent.click(await factorySwitch());
    await act(async () => finishRead({ scope: 'alice-store', layout: { ...saved({ kind: 'workItem', id: item.id }), mode: 'cowork' } }));
    expect(await screen.findByRole('tab', { name: 'Saved work' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tab', { name: 'New work item' })).toHaveAttribute('aria-selected', 'true');
    expect(shownView('New work item')).toBeVisible();
    expect(spies.saveWorkspace.mock.lastCall[1]).toMatchObject({ mode: 'factory', activeTab: 'home' });
  });

  describe('from a click made before the account identity resolves', () => {
    const clickThenResolve = async (beforeResolve = async () => {}) => {
      let finishRefresh;
      spies.account = 'alice';
      spies.tokenRefresh = new Promise(resolve => { finishRefresh = resolve; });
      spies.inboxState = snapshot({ work_items: [item] });
      spies.readWorkspace.mockResolvedValue({ scope: 'alice-store', layout: { ...saved({ kind: 'workItem', id: item.id }), mode: 'cowork' } });
      const user = userEvent.setup();
      render(<App />);
      await user.click(await factorySwitch());
      expect(shownView('New work item')).toBeVisible();
      await beforeResolve(user);
      expect(spies.readWorkspace).not.toHaveBeenCalled();
      await act(async () => finishRefresh());
    };
    const savedTab = () => screen.findByRole('tab', { name: 'Saved work' });

    it('keeps New work item in front of the account\'s saved tabs', async () => {
      await clickThenResolve();
      const tab = await savedTab();
      expect(document.documentElement.dataset.workspace).toBe('factory');
      expect(tab).toHaveAttribute('aria-selected', 'false');
      expect(shownView('New work item')).toBeVisible();
    });

    it('leaves the saved place alone once the user opened another view', async () => {
      await clickThenResolve(user => user.click(within(factoryNav()).getByRole('button', { name: 'Library' })));
      expect(await savedTab()).toHaveAttribute('aria-selected', 'true');
      expect(document.documentElement.dataset.workspace).toBe('factory');
    });

    it('leaves the saved place alone once the user left Factory', async () => {
      await clickThenResolve(async user => user.click(await workspace('Cowork')));
      /* The tab strip leaves with Factory. The hidden workspace keeps the place. */
      await waitFor(() => expect(within(factoryPanel()).getByRole('navigation', { name: 'Where you are', hidden: true })).toHaveTextContent('Saved work'));
      expect(document.documentElement.dataset.workspace).toBe('cowork');
      expect(screen.queryByRole('tab', { name: 'Saved work', hidden: true })).toBeNull();
    });
  });

  it('does nothing on a click on Factory while Factory is on screen', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await user.click(within(factoryNav()).getByRole('button', { name: 'Library' }));
    await user.click(await factorySwitch());
    expect(shownView('Library')).toBeVisible();
    expect(breadcrumb()).toHaveTextContent(/^Library$/);
  });

  it('keeps a notification\'s own place, with no New work item in front', async () => {
    spies.inboxState = fourGroups();
    render(<App />);
    await factorySwitch();
    await waitFor(() => expect(spies.openNotification).toBeTypeOf('function'));
    act(() => spies.openNotification({ kind: 'work-item', workItemId: workItemUuid(2) }));
    expect(await screen.findByRole('heading', { name: 'B runs' })).toBeVisible();
    expect(document.documentElement.dataset.workspace).toBe('factory');
    expect(screen.getByRole('tab', { name: 'New work item' })).toHaveAttribute('aria-selected', 'false');
  });

  it.each([
    /* A project of its own tells the saved step from the fresh window's. */
    ['welcome', { projectId: other.id }, 'New work item'], ['projects', {}, 'Projects'], ['connectors', {}, 'Connect Apps and Data'],
  ])('relaunches into Factory on a saved %s page', async (kind, place, title) => {
    spies.account = 'alice';
    const layout = { tabs: [{ key: 'home', history: [{ kind, ...place }], index: 0 }], activeTab: 'home', mode: 'factory' };
    spies.readWorkspace.mockResolvedValue({ scope: 'alice-store', layout });
    render(<App />);
    await waitFor(() => expect(document.documentElement.dataset.workspace).toBe('factory'), BOOT);
    expect(await waitFor(() => shownView(title))).toBeVisible();
  });
});

describe('Factory\'s Projects page', { timeout: 30_000 }, () => {
  const openProjects = async (user) => {
    render(<App />);
    await user.click(await factorySwitch());
    await user.click(within(factoryNav()).getByRole('button', { name: 'Projects' }));
    return waitFor(() => shownView('Projects'));
  };
  const switcher = (name) => within(sideBarFoot()).findByRole('button', { name: new RegExp(`^Project: ${name}`) });
  const cardOf = (page, name) => within(page).getByText(name).closest('.card');
  const createLaunch = async (user, page) => {
    await user.click(within(page).getByRole('button', { name: /new project/i }));
    const dialog = await screen.findByRole('dialog', { name: /new project/i });
    await user.type(within(dialog).getAllByRole('textbox')[0], 'launch');
    return () => user.click(within(dialog).getByRole('button', { name: /^create/i }));
  };

  it('keeps the projects and Factory\'s own when the read that opening the page sends fails', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    expect(await switcher(general.name)).toBeVisible();
    const reads = spies.fetchProjects.mock.calls.length;
    spies.fetchProjects.mockRejectedValue(new Error('500'));
    await user.click(within(factoryNav()).getByRole('button', { name: 'Projects' }));
    await waitFor(() => expect(spies.fetchProjects.mock.calls.length).toBeGreaterThan(reads));
    await act(async () => {});
    expect(await switcher(general.name)).toBeVisible();
    expect(within(shownView('Projects')).getByText(other.name)).toBeVisible();
  });

  it('keeps the projects and says so when the read after a new project fails', async () => {
    const user = userEvent.setup();
    const page = await openProjects(user);
    const create = await createLaunch(user, page);
    spies.fetchProjects.mockRejectedValue(new Error('500'));
    await create();
    expect(await screen.findByText('Cowork couldn\'t load your projects. Try again.')).toBeVisible();
    expect(await switcher(general.name)).toBeVisible();
    expect(within(page).getByText(other.name)).toBeVisible();
  });

  it('uses the project the user made, not another of the same name', async () => {
    const made = { id: 'made-id', name: 'launch', path: '/projects/launch' };
    const user = userEvent.setup();
    const page = await openProjects(user);
    const create = await createLaunch(user, page);
    spies.fetchProjects.mockResolvedValue([{ ...made, id: 'their-id' }, general, other, made]);
    await create();
    expect(await switcher('launch')).toBeVisible();
    await user.click(within(factoryNav()).getByRole('button', { name: /^New work item/ }));
    expect(await screen.findByRole('heading', { name: 'Start in made-id' })).toBeVisible();
  });

  it('leaves Cowork on New task, not on another chat, after a delete there of the open unsent chat\'s project', async () => {
    const elsewhere = { ...task, id: 'c2', title: 'Another chat', projectName: general.name, projectId: general.id, projectPath: general.path };
    spies.fetchSessions.mockResolvedValue([elsewhere, { ...task, id: 'tmp-unsent' }]);
    const user = userEvent.setup();
    render(<App />);
    await user.click(await firstTask());
    expect(await screen.findByText('Chat')).toBeVisible();
    await user.click(await factorySwitch());
    await user.click(within(factoryNav()).getByRole('button', { name: 'Projects' }));
    const page = await waitFor(() => shownView('Projects'));
    await user.click(within(cardOf(page, other.name)).getByRole('button', { name: /project (menu|actions)|more/i }));
    await user.click(await screen.findByText(/^Delete/));
    spies.fetchProjects.mockResolvedValue([general]);
    spies.fetchSessions.mockResolvedValue([elsewhere]);
    await user.click(await screen.findByRole('button', { name: 'Delete project' }));
    await waitFor(() => expect(within(page).queryByText(other.name)).toBeNull());
    await user.click(await workspace('Cowork'));
    expect(await coworkComposer()).toBeVisible();
    expect(screen.queryByText('Chat')).toBeNull();
  });

  it('drops only the deleted project when the read after a delete fails', async () => {
    const user = userEvent.setup();
    const page = await openProjects(user);
    await user.click(within(cardOf(page, other.name)).getByRole('button', { name: /project (menu|actions)|more/i }));
    await user.click(await screen.findByText(/^Delete/));
    const reads = spies.fetchProjects.mock.calls.length;
    spies.fetchProjects.mockRejectedValue(new Error('500'));
    await user.click(await screen.findByRole('button', { name: 'Delete project' }));
    await waitFor(() => expect(spies.fetchProjects.mock.calls.length).toBeGreaterThan(reads));
    await act(async () => {});
    expect(within(page).queryByText(other.name)).toBeNull();
    expect(within(page).getByText(general.name)).toBeVisible();
    expect(await switcher(general.name)).toBeVisible();
  });

  it.each([
    ['working', 'working', true], ['idle', 'idle', true], ['stopped', 'stopped', false], ['done', 'ended', false],
  ])('says in the confirm whether the delete stops the coordinator (%s)', async (state, group, says) => {
    const listed = fourGroups();
    listed.sessions.push(agent('coord', null, { name: 'coord-other-id', flow_agent: 'coordinator', project_id: other.id, state, group }));
    spies.inboxState = listed;
    const user = userEvent.setup();
    const page = await openProjects(user);
    await user.click(within(cardOf(page, other.name)).getByRole('button', { name: /project (menu|actions)|more/i }));
    await user.click(await screen.findByText(/^Delete/));
    const dialog = await screen.findByRole('dialog', { name: /^Delete project/ });
    const sentence = within(dialog).queryByText("This project's coordinator is running. Deleting the project stops it.");
    if (says) expect(sentence).toBeVisible();
    else expect(sentence).toBeNull();
  });

  it('takes the deleted project\'s coordinator off the Agents list at once, before the sidecar\'s next state', async () => {
    const listed = fourGroups();
    listed.sessions.push(
      agent('coord', null, { name: 'coord-other-id', flow_agent: 'coordinator', project_id: other.id, launched_at: minutesAgo(30) }),
      agent('coord-kept', null, { name: 'coord-general-id', flow_agent: 'coordinator', project_id: general.id, launched_at: minutesAgo(30) }),
    );
    spies.inboxState = listed;
    const user = userEvent.setup();
    const page = await openProjects(user);
    await user.click(within(cardOf(page, other.name)).getByRole('button', { name: /project (menu|actions)|more/i }));
    await user.click(await screen.findByText(/^Delete/));
    spies.fetchProjects.mockResolvedValue([general]);
    await user.click(await screen.findByRole('button', { name: 'Delete project' }));
    await waitFor(() => expect(within(page).queryByText(other.name)).toBeNull());
    await user.click(within(factoryNav()).getByRole('button', { name: /^Agents/ }));
    const pinned = await screen.findByRole('list', { name: 'Coordinator' });
    expect([...pinned.querySelectorAll('[data-session-id]')].map(row => row.dataset.sessionId)).toEqual(['coord-kept']);
  });

  it('makes a clicked card\'s project Factory\'s own, and stays on the page', async () => {
    const user = userEvent.setup();
    const page = await openProjects(user);
    expect(await switcher(general.name)).toBeVisible();
    await user.click(await within(page).findByText(other.name));
    expect(await switcher(other.name)).toBeVisible();
    expect(shownView('Projects')).toBeVisible();
    expect(within(page).getByText(general.name)).toBeVisible();
    expect(cardOf(page, other.name)).toHaveClass('selected');
    expect(cardOf(page, other.name)).toHaveAttribute('aria-current', 'true');
    expect(cardOf(page, general.name)).not.toHaveClass('selected');
    expect(document.documentElement.dataset.workspace).toBe('factory');
    await user.click(within(factoryNav()).getByRole('button', { name: /^New work item/ }));
    expect(await screen.findByRole('heading', { name: 'Start in other-id' })).toBeVisible();
  });

  it('refuses a project the user can\'t run, and keeps Factory\'s project', async () => {
    const shared = { id: 'shared-id', name: 'handbook', path: '/projects/handbook', shared: true, capabilities: { canRun: false } };
    spies.fetchProjects.mockResolvedValue([general, other, shared]);
    const user = userEvent.setup();
    const page = await openProjects(user);
    await user.click(await within(page).findByText('handbook'));
    expect(await switcher(general.name)).toBeVisible();
    expect(shownView('Projects')).toBeVisible();
  });

  it('uses a project the user creates there', async () => {
    const made = { id: 'made-id', name: 'launch', path: '/projects/launch' };
    const user = userEvent.setup();
    const page = await openProjects(user);
    await user.click(within(page).getByRole('button', { name: /new project/i }));
    const dialog = await screen.findByRole('dialog', { name: /new project/i });
    spies.fetchProjects.mockResolvedValue([general, other, made]);
    await user.type(within(dialog).getAllByRole('textbox')[0], 'launch');
    await user.click(within(dialog).getByRole('button', { name: /^create/i }));
    expect(await switcher('launch')).toBeVisible();
    expect(shownView('Projects')).toBeVisible();
  });
});

describe('Factory\'s Connectors page with nothing connected', { timeout: 30_000 }, () => {
  // Longer than the page waits before it opens the directory.
  const settle = () => act(() => new Promise(resolve => { setTimeout(resolve, 400); }));

  it('opens the directory on a click on Connectors, and not on the way back to it', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await user.click(within(factoryNav()).getByRole('button', { name: 'Connectors' }));
    const directory = await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(directory).not.toBeInTheDocument());
    await user.click(within(factoryNav()).getByRole('button', { name: 'Library' }));
    await user.click(tabBack());
    expect(shownView('Connect Apps and Data')).toBeVisible();
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens no directory on a relaunch into Connectors', async () => {
    spies.account = 'alice';
    const layout = { tabs: [{ key: 'home', history: [{ kind: 'connectors' }], index: 0 }], activeTab: 'home', mode: 'factory' };
    spies.readWorkspace.mockResolvedValue({ scope: 'alice-store', layout });
    render(<App />);
    await waitFor(() => expect(document.documentElement.dataset.workspace).toBe('factory'), BOOT);
    expect(await waitFor(() => shownView('Connect Apps and Data'))).toBeVisible();
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('leaving and coming back to Factory', { timeout: 30_000 }, () => {
  it('carries New task\'s words into Code only from Cowork, never from Factory', async () => {
    const user = userEvent.setup();
    render(<App />);
    const composer = await openHomeComposer(user);
    await user.type(composer, 'Summarize Q3');
    await user.click(await workspace('Code'));
    expect(spies.carries).toBe(1);

    await user.click(await factorySwitch());
    await user.click(await workspace('Code'));

    expect(spies.carries).toBe(1);
  });

  it('returns from the folded strip\'s switch to the Cowork task the user left', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await firstTask());
    await screen.findByText('Chat');
    await user.click(await factorySwitch());
    foldSideBar();
    const strip = await waitFor(() => {
      const found = document.querySelector('.factory-workspace__switch');
      if (!found) throw new Error('no strip switch yet');
      return found;
    });

    await user.click(within(strip).getByRole('button', { name: 'Cowork' }));

    expect(await screen.findByText('Chat')).toBeVisible();
  });

  it('returns from the folded strip\'s switch to Code without opening a new Code task', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await workspace('Code'));
    await screen.findByRole('textbox', { name: 'Code draft' });
    await user.click(await factorySwitch());
    foldSideBar();
    const strip = await waitFor(() => {
      const found = document.querySelector('.factory-workspace__switch');
      if (!found) throw new Error('no strip switch yet');
      return found;
    });

    await user.click(within(strip).getByRole('button', { name: 'Code' }));

    expect(screen.getByRole('textbox', { name: 'Code draft' })).toBeVisible();
    expect(spies.codeNewTask.at(-1)).toBeFalsy();
  });

  it('opens the coordinator\'s page from its row, marks the row while it shows, and Back returns to New work item', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    const row = within(factoryNav()).getByRole('button', { name: 'Coordinator' });
    expect(row).not.toHaveAttribute('aria-current');

    await user.click(row);

    const page = await waitFor(() => shownView('Coordinator'));
    expect(within(page).getByRole('heading', { level: 1, name: 'Coordinator' })).toBeVisible();
    // The page reads the project the user came from: Cowork's, general.
    expect(await within(page).findByRole('heading', { name: 'Start a coordinator for general?' })).toBeVisible();
    expect(within(page).getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
    expect(row).toHaveAttribute('aria-current', 'page');
    expect(row).toHaveClass('active');

    await user.click(screen.getByRole('button', { name: 'Back' }));

    expect(await waitFor(() => shownView('New work item'))).toBeVisible();
    expect(row).not.toHaveAttribute('aria-current');
    expect(row).not.toHaveClass('active');
  });

  it("leaves the Coordinator row on the open project while another project's coordinator waits, and counts it on the switcher", async () => {
    const state = snapshot({ sessions: [
      agent('coord-general', null, { name: 'coord-general', flow_agent: 'coordinator', project_id: general.id, launched_at: minutesAgo(30) }),
      agent('coord-other', null, { name: 'coord-other', flow_agent: 'coordinator', project_id: other.id, launched_at: minutesAgo(30),
        state: 'needs_you', group: 'needs_you' }),
    ] });
    spies.inboxState = state;
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await switchProject(user, general.name);

    await user.click(await within(factoryNav()).findByRole('button', { name: 'Coordinator' }));
    expect(within(await waitFor(() => shownView('Coordinator'))).getAllByTitle(general.name)[0]).toBeVisible();
    expect(within(sideBarFoot()).getByRole('button', { name: `Project: ${general.name}. 1 ask waits in other projects. Switch project` })).toBeVisible();

    await switchProject(user, other.name);
    await user.click(await within(factoryNav()).findByRole('button', { name: 'Coordinator, needs you' }));
    const page = await waitFor(() => shownView('Coordinator'));
    expect(within(page).getAllByTitle(other.name)[0]).toBeVisible();
    expect(within(page).getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
    await user.click(await within(page).findByRole('tab', { name: 'Terminal' }));
    expect(within(page).getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
    // The row opens the waiting coordinator's Chat again, though the user left its page on the Terminal.
    await user.click(within(factoryNav()).getByRole('button', { name: /^Agents/ }));
    await waitFor(() => expect(shownView('Agents')).toBeVisible());
    await user.click(within(factoryNav()).getByRole('button', { name: 'Coordinator, needs you' }));
    const again = await waitFor(() => shownView('Coordinator'));
    expect(within(again).getAllByTitle(other.name)[0]).toBeVisible();
    await waitFor(() => expect(within(again).getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true'));
  });

  it('opens a waiting coordinator\'s Chat from the marked row when Cowork has no project of its own to open there', async () => {
    const shared = { id: 'shared-id', shared: true, capabilities: { canRun: false } };
    spies.fetchProjects.mockResolvedValue([shared, other]);
    spies.inboxState = snapshot({ sessions: [agent('coord-other', null, { name: 'coord-other', flow_agent: 'coordinator', project_id: other.id,
      launched_at: minutesAgo(30), state: 'needs_you', group: 'needs_you' })] });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());

    const row = await within(factoryNav()).findByRole('button', { name: 'Coordinator, needs you' });
    expect(row).not.toHaveAttribute('aria-disabled');
    await user.click(row);

    const page = await waitFor(() => shownView('Coordinator'));
    expect(within(page).getAllByTitle(other.name)[0]).toBeVisible();
    expect(within(page).getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
  });

  it('opens each list by shortcut and shares the working-agent count with the side bar', async () => {
    const state = fourGroups();
    state.sessions = [agent('working', workItemUuid(2)), agent('idle', workItemUuid(1), { state: 'idle', group: 'idle' })];
    spies.inboxState = state;
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await within(factoryNav()).findByRole('button', { name: 'Agents, 1 running' });
    for (const [key, title] of [['1', 'Inbox'], ['2', 'Agents'], ['3', 'Library'], ['2', 'Agents']]) {
      fireEvent.keyDown(window, { key, metaKey: true });
      await waitFor(() => expect(shownView(title)).toBeVisible());
    }
    const pane = shownView('Agents');
    // Open counts the working and the idle agent.
    expect(await within(pane).findByRole('tab', { name: /^Open\s*2$/ })).toBeVisible();
    /* Agents opened twice is two steps in the tab's history, with one view mounted. */
    expect(document.querySelectorAll('.factory-workspace__panel[aria-label="Agents"]')).toHaveLength(1);
  });

  it('opens the Agents list from the Agents row, on the Inbox\'s snapshot, and keeps it a step behind New work item across a switch to Cowork', async () => {
    spies.inboxState = fourGroups();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await user.click(within(factoryNav()).getByRole('button', { name: /^Agents/ }));

    expect(shownView('Agents')).toBeVisible();
    expect(newWorkItem()).toBeNull();
    const panel = shownView('Agents');
    expect(await within(panel).findByRole('tablist', { name: 'Agent views' })).toBeVisible();
    // The list draws the agents the Inbox's snapshot names.
    expect(await within(panel).findAllByText('B runs')).not.toHaveLength(0);

    await user.click(await workspace('Cowork'));
    await user.click(await factorySwitch());
    expect(shownView('New work item')).toBeVisible();
    await user.click(tabBack());
    expect(shownView('Agents')).toBeVisible();
  });

  it('opens a coordinator\'s page on its own project from the Agents list\'s Open, and marks its row', async () => {
    const state = fourGroups();
    state.sessions.push(agent('coord', null, { name: 'coord-other-id', flow_agent: 'coordinator', project_id: other.id,
      launched_at: minutesAgo(30) }));
    spies.inboxState = state;
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await switchProject(user, other.name);
    await user.click(within(factoryNav()).getByRole('button', { name: /^Agents/ }));
    const pinned = await screen.findByRole('list', { name: 'Coordinator' });

    await user.click(within(pinned).getByRole('button', { name: /^Open the coordinator/ }));

    const page = await waitFor(() => shownView('Coordinator'));
    expect(within(page).getAllByTitle(other.name)[0]).toBeVisible();
    const row = within(factoryNav()).getByRole('button', { name: 'Coordinator' });
    expect(row).toHaveAttribute('aria-current', 'page');
  });

  it('offers no Open on a coordinator whose project the project list lacks, so no other project\'s page opens', async () => {
    const state = fourGroups();
    state.sessions.push(
      agent('coord-gone', null, { name: 'coord-gone-id', flow_agent: 'coordinator', project_id: 'gone-id', launched_at: minutesAgo(30) }),
      agent('coord', null, { name: 'coord-other-id', flow_agent: 'coordinator', project_id: other.id, launched_at: minutesAgo(30) }),
    );
    spies.inboxState = state;
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await switchProject(user, other.name);
    await user.click(within(factoryNav()).getByRole('button', { name: /^Agents/ }));
    const pinned = await screen.findByRole('list', { name: 'Coordinator' });
    const pinnedRow = (sessionId) => pinned.querySelector(`[data-session-id="${sessionId}"]`);
    // The projects have loaded once the runnable project's row offers Open.
    expect(await within(pinnedRow('coord')).findByRole('button', { name: /^Open the coordinator/ })).toBeVisible();

    expect(within(pinnedRow('coord-gone')).queryByRole('button', { name: /^Open the coordinator/ })).toBeNull();
    expect(document.querySelector('.factory-workspace__panel[aria-label="Coordinator"]')).toBeNull();
  });
});

// ENG-4849's notification clicks open their target in Factory's Inbox, from any workspace.
describe('a notification click', { timeout: 30_000 }, () => {
  const withAsks = (...asks) => {
    const state = fourGroups();
    state.open_asks = [...state.open_asks, ...asks];
    return state;
  };

  it('brings Factory on screen from Cowork with the work item open', async () => {
    spies.inboxState = fourGroups();
    render(<App />);
    await firstTask();
    await waitFor(() => expect(spies.openNotification).toBeTypeOf('function'));

    act(() => spies.openNotification({ kind: 'work-item', workItemId: workItemUuid(2) }));

    expect(await screen.findByRole('heading', { name: 'B runs' })).toBeVisible();
    expect(screen.getAllByRole('button', { name: /^Factory/ })[0]).toHaveAttribute('aria-pressed', 'true');
  });

  it("opens a coordinator's notification on its project's coordinator page", async () => {
    spies.inboxState = fourGroups();
    render(<App />);
    await waitFor(() => expect(spies.openNotification).toBeTypeOf('function'));
    act(() => spies.openNotification({ kind: 'coordinator', projectId: general.id }));
    const page = await waitFor(() => shownView('Coordinator'));
    expect(breadcrumb()).toHaveTextContent(/^Coordinator$/);
    expect(await within(page).findByRole('heading', { name: 'Start a coordinator for general?' })).toBeVisible();
  });

  it('reveals the item behind its open agent and shows one first-agent proposal', async () => {
    spies.inboxState = withAsks(
      ask('proposal', { kind: 'next_agent', opened_seq: 38, work_item_id: workItemUuid(2), summary: 'Review this change',
        proposal: { flow_agent: 'pr_review', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false,
          start_line: 'Review this change.', proposed_by_session_id: null, proposed_by_name: null } }),
      ask('permission', { opened_seq: 39, work_item_id: workItemUuid(2), session_id: 'b1', summary: 'Run this check?' }),
    );
    render(<App />);
    fireEvent.click(await factorySwitch());
    /* A Claude Code agent's ask opens that agent on its Terminal as one step, with the card above. */
    act(() => spies.openNotification({ kind: 'agent', workItemId: workItemUuid(2), sessionId: 'b1', askId: 'permission', openedSeq: 39 }));
    expect(await screen.findByRole('group', { name: /Run this check\?$/ })).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'false');
    expect(breadcrumb()).toHaveTextContent(/^B runs›/);

    act(() => spies.openNotification({ kind: 'work-item', workItemId: workItemUuid(2), askId: 'proposal', openedSeq: 38 }));

    /* The work item's page replaces the agent's, on its Overview. */
    expect(await screen.findByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('tab', { name: 'Chat', selected: true })).toBeNull();
    expect(await screen.findByRole('heading', { name: 'B runs' })).toBeVisible();
    /* The proposal is not the stage's own question, so its row shows once,
       in the strip at the top of the left pane where the stage row draws its
       cards, and the stage row's answers stay closed. */
    await screen.findByRole('region', { name: 'Stage' });
    const strip = document.querySelector('.factory-wi__strip');
    expect(await within(strip).findByRole('group', { name: /Review this change/ })).toBeVisible();
    expect(screen.getAllByRole('group', { name: /^Next agent Review this change/ })).toHaveLength(1);
    expect(screen.queryByRole('dialog', { name: 'What Build asks' })).toBeNull();
  });

  it('opens Work items from the folded side bar, and unfolds it only for Needs you', async () => {
    spies.inboxState = fourGroups();
    window.localStorage.setItem('cowork.sidebarCollapsed', '1');
    render(<App />);
    await waitFor(() => expect(spies.openNotification).toBeTypeOf('function'), BOOT);
    const sidebar = document.querySelector('aside.app-sidebar');
    expect(sidebar).toHaveClass('collapsed');

    act(() => spies.openNotification({ kind: 'inbox', needsYou: false }));
    expect(await screen.findByRole('tablist', { name: 'Work items' })).toBeVisible();
    expect(sidebar).toHaveClass('collapsed');

    act(() => spies.openNotification({ kind: 'inbox', needsYou: true }));
    const needsYou = await screen.findByRole('list', { name: 'Needs you' });
    expect(needsYou).toHaveTextContent('A asks');
    expect(sidebar).not.toHaveClass('collapsed');
  });

  it('keeps an in-view Needs you ask new until the Settings modal uncovers its row', async () => {
    spies.inboxState = fourGroups();
    const user = userEvent.setup();
    const page = render(<App />);
    let bounds;
    try {
      await user.click(await factorySwitch());
      await within(factoryNav()).findByRole('list', { name: 'Needs you' });
      await user.click(await screen.findByRole('button', { name: /^(Open )?Settings$/ }));
      await screen.findByRole('dialog', { name: 'Settings' });
      // The row and its clipping ancestors sit inside the window while the modal covers them.
      bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 240, 300));
      spies.inboxState = withAsks(ask('covered', { work_item_id: workItemUuid(2), opened_seq: 39 }));
      await act(async () => { window.dispatchEvent(new Event('focus')); });
      expect(await screen.findByText('1 new')).toBeInTheDocument();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull());
      await waitFor(() => expect(screen.queryByText('1 new')).toBeNull());
    } finally {
      page.unmount();
      bounds?.mockRestore();
    }
  });
});

describe('the Factory connection', () => {
  it('keeps cached work items marked stale in the lists and footer until a fresh read completes', { timeout: 60_000 }, async () => {
    const streams = [];
    vi.stubGlobal('EventSource', class extends EventTarget {
      constructor(url) {
        super();
        if (String(url).includes('/factory/stream?')) streams.push(this);
      }
      close() {}
    });
    spies.inboxState = fourGroups();
    render(<App />);
    await waitFor(() => expect(spies.openNotification).toBeTypeOf('function'), BOOT);
    act(() => spies.openNotification({ kind: 'inbox', needsYou: false }));
    const workItems = within(await screen.findByTestId('factory-work-items'));
    const sidebar = within(groups());
    const footer = within(document.querySelector('aside.app-sidebar .anton-sidebar__footer'));
    await waitFor(() => expect(streams).toHaveLength(1));
    await act(async () => { streams[0].onopen(); });
    expect(await workItems.findByText('B runs')).toBeVisible();
    expect(footer.queryByRole('status')).toBeNull();

    await act(async () => { streams[0].onerror(); });
    /* With the Work items list open, the list carries the stale bar and the side bar closes its rows with the foot line. */
    expect(sidebar.queryByText(/^Reconnecting… showing the Inbox/)).toBeNull();
    const sidebarNotice = within(factoryNav()).getByText('Reconnecting to Cowork…');
    /* The line sits under the side bar's scrolling list, not in it, so a long list never pushes it below the fold. */
    const scroller = groups().closest('.factory-sidebar__scroll');
    expect(scroller).not.toBeNull();
    expect(scroller.contains(sidebarNotice)).toBe(false);
    expect(scroller.nextElementSibling).toBe(sidebarNotice);
    const listNotice = workItems.getByText(/^Reconnecting… showing the list as of .+ Answers wait until Cowork reconnects\.$/);
    const footerNotice = footer.getByText(/^Reconnecting to Cowork’s service/);
    for (const notice of [footerNotice, sidebarNotice, listNotice]) expect(notice).toBeVisible();
    expect(screen.getAllByText(/^Reconnecting/)).toHaveLength(3);
    expect(workItems.getByText('B runs')).toBeVisible();
    expect(sidebar.getByText('B runs')).toBeVisible();

    await waitFor(() => expect(streams).toHaveLength(2), { timeout: 5_000 });
    const { authFetch } = await import('../../api');
    const normalRead = authFetch.getMockImplementation();
    let finishRead;
    const freshRead = new Promise(resolve => { finishRead = resolve; });
    await authFetch.withImplementation((url, ...args) =>
      String(url).split('?')[0].endsWith('/factory/state') ? freshRead.then(answer) : normalRead(url, ...args), async () => {
      await act(async () => { streams[1].onopen(); });
      expect(footerNotice).toBeVisible();
      expect(listNotice).toBeVisible();
      expect(workItems.getByText('B runs')).toBeVisible();

      const updated = fourGroups();
      updated.as_of_seq += 1;
      updated.work_items[1].title = 'Build completed during the outage';
      await act(async () => { finishRead(updated); });
      expect(await workItems.findByText('Build completed during the outage')).toBeVisible();
      expect(sidebar.getByText('Build completed during the outage')).toBeVisible();
      expect(workItems.queryByText('B runs')).toBeNull();
      expect(sidebar.queryByText('B runs')).toBeNull();
      expect(screen.queryAllByText(/^Reconnecting/)).toHaveLength(0);
      expect(footer.queryByRole('status')).toBeNull();
      expect(within(factoryPanel()).queryByRole('status')).toBeNull();
    });
  });

  /* Desktop main says Factory is signed out (useFactoryAccount): the stream's
     drop says nothing of Cowork's service then, so nothing says Reconnecting,
     neither the side bar, the footer nor the Work items list. The snapshot and
     the stream answer with no owner, so the stream tries again each second. */
  it('asks to sign in in the side bar, with no Reconnecting line there or in the footer, while main says Factory is signed out', { timeout: 60_000 }, async () => {
    const streams = [];
    vi.stubGlobal('EventSource', class extends EventTarget {
      constructor(url) {
        super();
        if (String(url).includes('/factory/stream?')) streams.push(this);
      }
      close() {}
    });
    const realRead = host.getFactoryAccountState;
    const realFollow = host.onFactoryAccountChanged;
    const account = fakeFactoryAccount('signed_out');
    Object.assign(host, account.host);
    try {
      spies.inboxState = fourGroups();
      render(<App />);
      await waitFor(() => expect(spies.openNotification).toBeTypeOf('function'), BOOT);
      act(() => spies.openNotification({ kind: 'inbox', needsYou: false }));
      await screen.findByTestId('factory-work-items');
      const footer = within(document.querySelector('aside.app-sidebar .anton-sidebar__footer'));
      await waitFor(() => expect(streams).toHaveLength(1));
      await act(async () => { streams[0].onopen(); });
      const sidebar = within(groups());
      expect(await sidebar.findByText('Signed out of Cowork. Sign in to see your work items.')).toBeVisible();
      expect(sidebar.queryByText('B runs')).toBeNull();

      await act(async () => { streams[0].onerror(); });
      expect(screen.queryAllByText(/^Reconnecting/)).toHaveLength(0);
      expect(footer.queryByRole('status')).toBeNull();
      await waitFor(() => expect(streams).toHaveLength(2), { timeout: 5_000 });
      await act(async () => { streams[1].onopen(); });
      expect(screen.queryAllByText(/^Reconnecting/)).toHaveLength(0);
      expect(sidebar.getByText('Signed out of Cowork. Sign in to see your work items.')).toBeVisible();

      /* Signing in reads again at once, and a later drop says Reconnecting as before. */
      const reads = () => vi.mocked(authFetch).mock.calls.filter(([url]) => String(url).split('?')[0].endsWith('/factory/state')).length;
      const readsBefore = reads();
      await act(async () => { account.push('signed_in'); });
      await waitFor(() => expect(reads()).toBeGreaterThan(readsBefore));
      expect(await sidebar.findByText('B runs')).toBeVisible();
      await act(async () => { streams[1].onerror(); });
      expect(await footer.findByText(/^Reconnecting to Cowork’s service/)).toBeVisible();
      expect(within(factoryNav()).getByText('Reconnecting to Cowork…')).toBeVisible();
    } finally {
      Object.assign(host, { getFactoryAccountState: realRead, onFactoryAccountChanged: realFollow });
    }
  });

  /* Main pushes the sidecar's state (useServerControl). While Cowork's
     service is down, Factory reads as it does signed in: Reconnecting, and
     no signed-out line, whatever main says of the account. */
  it.each([['signed out', 'signed_out'], ['signed in', 'signed_in']])('says Reconnecting, and offers no Sign in, while the service is down and main says %s', { timeout: 60_000 }, async (_case, state) => {
    const streams = [];
    vi.stubGlobal('EventSource', class extends EventTarget {
      constructor(url) {
        super();
        if (String(url).includes('/factory/stream?')) streams.push(this);
      }
      close() {}
    });
    const real = { getFactoryAccountState: host.getFactoryAccountState, onFactoryAccountChanged: host.onFactoryAccountChanged, onServerState: host.onServerState };
    let pushServerState = () => {};
    Object.assign(host, fakeFactoryAccount(state).host, {
      onServerState: (callback) => { pushServerState = callback; return () => {}; },
    });
    const SIGNED_OUT = 'Signed out of Cowork. Sign in to see your work items.';
    try {
      spies.inboxState = fourGroups();
      render(<App />);
      await waitFor(() => expect(spies.openNotification).toBeTypeOf('function'), BOOT);
      act(() => spies.openNotification({ kind: 'inbox', needsYou: false }));
      await screen.findByTestId('factory-work-items');
      const footer = within(document.querySelector('aside.app-sidebar .anton-sidebar__footer'));
      await waitFor(() => expect(streams).toHaveLength(1));
      await act(async () => { streams[0].onopen(); });
      const sidebar = within(groups());
      if (state === 'signed_out') expect(await sidebar.findByText(SIGNED_OUT)).toBeVisible();
      else expect(await sidebar.findByText('B runs')).toBeVisible();

      await act(async () => { pushServerState({ running: false }); });
      expect(await footer.findByText(/^Reconnecting to Cowork’s service/)).toBeVisible();
      expect(screen.queryByText(SIGNED_OUT)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
      await act(async () => { streams[0].onerror(); });
      expect(await within(factoryNav()).findByText('Reconnecting to Cowork…')).toBeVisible();
      expect(screen.queryByText(SIGNED_OUT)).toBeNull();

      /* Once the service answers, main's signed_out shows again. */
      await act(async () => { pushServerState({ running: true }); });
      if (state === 'signed_out') {
        expect(await sidebar.findByText(SIGNED_OUT)).toBeVisible();
        expect(within(factoryNav()).queryByText('Reconnecting to Cowork…')).toBeNull();
        expect(footer.queryByRole('status')).toBeNull();
      } else {
        expect(within(factoryNav()).getByText('Reconnecting to Cowork…')).toBeVisible();
        expect(screen.queryByText(SIGNED_OUT)).toBeNull();
      }
    } finally {
      Object.assign(host, real);
    }
  });
});

describe("the side bar's project switcher", { timeout: 30_000 }, () => {
  /* A asks, its agent and its ask belong to general, and B runs and its agent to engineering, each project with its coordinator. */
  const twoProjects = (coordinatorFields = {}) => {
    const state = fourGroups();
    const projectOf = { [workItemUuid(1)]: general.id, [workItemUuid(2)]: other.id };
    for (const item of state.work_items) item.project_id = projectOf[item.id] ?? item.project_id;
    for (const row of state.sessions) row.project_id = projectOf[row.work_item_id] ?? row.project_id;
    const sessionProject = Object.fromEntries(state.sessions.map((row) => [row.session_id, row.project_id]));
    for (const row of state.open_asks) row.project_id = sessionProject[row.session_id] ?? row.project_id;
    state.sessions.push(
      agent('coord-general', null, { name: 'coord-general-id', flow_agent: 'coordinator', project_id: general.id, launched_at: minutesAgo(30) }),
      agent('coord-other', null, { name: 'coord-other-id', flow_agent: 'coordinator', project_id: other.id, launched_at: minutesAgo(30),
        ...coordinatorFields }),
    );
    return state;
  };
  const switcherNames = (name) => within(sideBarFoot()).getByRole('button', { name: new RegExp(`^Project: ${name}\\.`) });

  it('keeps New work item in the fixed tab for a project with work and returns to an open item after changing projects', async () => {
    spies.inboxState = twoProjects();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await switchProject(user, general.name);
    await within(groups()).findByText('A asks');
    expect(shownView('New work item')).toBeVisible();
    await user.click(await within(groups()).findByText('A asks'));
    await switchProject(user, other.name);
    await user.click(await within(groups()).findByText('B runs'));
    await user.click(screen.getByRole('tab', { name: 'A asks' }));
    await waitFor(() => expect(switcherNames(general.name)).toBeVisible());
    expect(shownView('A asks')).toBeVisible();
    expect(screen.getByRole('tab', { name: 'B runs' })).toHaveAttribute('aria-selected', 'false');
  });

  it('moves the Inbox, Agents and Coordinator pages to the picked project together, and names it in the side bar', async () => {
    spies.inboxState = twoProjects();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await switchProject(user, general.name);
    expect(switcherNames(general.name)).toBeVisible();
    expect(await within(groups()).findByText('A asks')).toBeVisible();
    expect(within(groups()).queryByText('B runs')).toBeNull();
    await user.click(within(factoryNav()).getByRole('button', { name: 'Coordinator' }));
    expect(within(await waitFor(() => shownView('Coordinator'))).getAllByTitle(general.name)[0]).toBeVisible();

    await switchProject(user, other.name);
    expect(switcherNames(other.name)).toBeVisible();
    expect(within(await waitFor(() => shownView('Coordinator'))).getAllByTitle(other.name)[0]).toBeVisible();
    expect(within(shownView('Coordinator')).queryByRole('combobox', { name: 'Project' })).toBeNull();
    expect(await within(groups()).findByText('B runs')).toBeVisible();
    expect(within(groups()).queryByText('A asks')).toBeNull();

    await user.click(within(factoryNav()).getByRole('button', { name: /^Agents/ }));
    const pinned = await screen.findByRole('list', { name: 'Coordinator' });
    expect(pinned.querySelector('[data-session-id="coord-other"]')).not.toBeNull();
    expect(pinned.querySelector('[data-session-id="coord-general"]')).toBeNull();
  });

  it("keeps the dot on Factory and on the switcher for an ask in another project, while the Inbox counts the open project's alone", async () => {
    spies.inboxState = twoProjects();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await switchProject(user, other.name);
    await waitFor(() => expect(within(factoryNav()).getByRole('button', { name: 'Inbox' })).not.toHaveTextContent(/\d/));
    expect(screen.queryAllByRole('button', { name: 'Factory, something needs you' })).toHaveLength(1);
    expect(within(sideBarFoot()).getByRole('button', { name: `Project: ${other.name}. 1 ask waits in other projects. Switch project` })).toBeVisible();
    await switchProject(user, general.name);
    expect(await within(factoryNav()).findByRole('button', { name: 'Inbox, 1 open ask' })).toBeVisible();
    await switchProject(user, other.name);
    // Folded, the icon-only switch still names the wait in the other project.
    foldSideBar();
    expect(await screen.findByRole('button', { name: 'Factory, something needs you' })).toBeVisible();
  });

  it("gives way to the Inbox when the work item on screen belongs to the project the user leaves", async () => {
    spies.inboxState = twoProjects();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await switchProject(user, other.name);
    await user.click(await within(groups()).findByText('B runs'));
    await screen.findByRole('heading', { name: 'B runs' });
    await switchProject(user, general.name);
    expect(await waitFor(() => shownView('Inbox'))).toBeVisible();
    expect(switcherNames(general.name)).toBeVisible();
  });

  it("follows another project's coordinator that a notification opens, and names it on the switcher", async () => {
    spies.inboxState = twoProjects();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await switchProject(user, general.name);
    await waitFor(() => expect(spies.openNotification).toBeTypeOf('function'));
    act(() => spies.openNotification({ kind: 'coordinator', projectId: other.id }));
    expect(within(await waitFor(() => shownView('Coordinator'))).getAllByTitle(other.name)[0]).toBeVisible();
    await waitFor(() => expect(switcherNames(other.name)).toBeVisible());
    expect(await within(groups()).findByText('B runs')).toBeVisible();
  });

  it("opens the open project's settings in one click from the switcher", async () => {
    spies.inboxState = twoProjects();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await switchProject(user, other.name);
    await user.click(switcherNames(other.name));
    await user.click(await screen.findByRole('menuitem', { name: "Project settings" }));
    expect(await screen.findByRole('dialog', { name: 'Project settings' })).toBeVisible();
  });
});

describe('the coordinator on entering Factory', { timeout: 30_000 }, () => {
  beforeEach(() => {
    /* A signed-in home whose Factory window has no saved layout yet. */
    spies.account = 'alice';
    spies.readWorkspace.mockResolvedValue({ scope: 'alice-store', layout: null });
    spies.hostedClaude = true;
    /* A start with no click runs on a MindsHub pick alone. */
    spies.composerPick = { pick: { model: null, effort: null, ultracode: false, launch_mode: 'mindshub' }, own: false };
    spies.startCoordinator.mockResolvedValue({ kind: 'started', receipt: { proposal_ask_id: 'coord-ask', name: 'coord-general' } });
    spies.launch.mockResolvedValue({ ok: true, agent: { sessionId: 'coord-1', workItemId: null } });
  });
  const settled = () => act(() => new Promise(resolve => { setTimeout(resolve, 0); }));

  it('starts the project\'s coordinator once on a click into Factory, stays on New work item, and starts nothing more on focus', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await waitFor(() => expect(spies.launch).toHaveBeenCalledOnce());
    expect(spies.startCoordinator).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ project_id: general.id }));
    expect(spies.launch).toHaveBeenCalledWith('coord-ask', undefined, { checkContext: { projectId: general.id, flowAgent: 'coordinator' } });
    fireEvent.focus(window);
    await settled();
    expect(spies.startCoordinator).toHaveBeenCalledOnce();
    expect(shownView('New work item')).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Coordinator' })).toBeNull();
  });

  it('does the same on a launch straight into Factory, once its window is restored', async () => {
    spies.account = 'alice';
    let finishRead;
    spies.readWorkspace.mockImplementation(() => new Promise(resolve => { finishRead = resolve; }));
    render(<App />);
    await waitFor(() => expect(spies.readWorkspace).toHaveBeenCalled());
    await settled();
    expect(spies.startCoordinator).not.toHaveBeenCalled();
    await act(async () => finishRead({ scope: 'alice-store', layout: { ...initialWorkspace(), mode: 'factory' } }));
    await waitFor(() => expect(spies.startCoordinator).toHaveBeenCalledOnce());
    await settled();
    expect(shownView('New work item')).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Coordinator' })).toBeNull();
  });

  it("brings nothing more when the user opens another project's work item", async () => {
    spies.inboxState = fourGroups();
    spies.inboxState.work_items[1].project_id = other.id;
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    await waitFor(() => expect(spies.startCoordinator).toHaveBeenCalledOnce());
    // The Inbox lists the open project's items alone, so a notification opens the other project's.
    act(() => spies.openNotification({ kind: 'work-item', workItemId: workItemUuid(2) }));
    await screen.findByRole('heading', { name: 'B runs' });
    await settled();
    expect(spies.startCoordinator).toHaveBeenCalledOnce();
  });

  it('opens New work item and brings nothing in a shell that runs no Claude Code tab', async () => {
    spies.hostedClaude = false;
    const user = userEvent.setup();
    render(<App />);
    await user.click(await factorySwitch());
    expect(await screen.findByRole('heading', { name: 'Start in general-id' }, BOOT)).toBeVisible();
    await settled();
    expect(spies.startCoordinator).not.toHaveBeenCalled();
  });
});
