// An Anton agent's artifact link on Factory's Agents list opens that artifact
// in Cowork's Artifacts viewer. The row's link and the Artifacts page's ask
// each have their own tests; only a mount proves App carries the ask from one
// to the other, and only the route's view proves an ask opens once.
//
// Mounting pattern copied from App.codeVisit.test.jsx.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { agent, snapshot, workItem, workItemUuid } from './factory/inbox/inboxFixtures';

const spies = vi.hoisted(() => ({
  inbox: null,
  /* The app's own list, every project's newest artifacts, and the list of
     the Anton agent's project. */
  appArtifacts: [],
  projectArtifacts: [],
  fetchArtifactsStrict: vi.fn(),
}));

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal()),
  authFetch: vi.fn(async url => String(url).split('?')[0].endsWith('/factory/state') && spies.inbox
    ? new Response(JSON.stringify(spies.inbox), { status: 200 })
    : new Response(null, { status: 404 })),
  fetchHealth: vi.fn(async () => ({ status: 'ok', config_ready: true })),
  fetchSessions: vi.fn(async () => []),
  fetchSession: vi.fn(async () => ({ messages: [] })),
  fetchConversationList: vi.fn(async () => []),
  fetchProjects: vi.fn(async () => [{ id: 'p1', name: 'general', path: '/tmp/general' }]),
  fetchArtifacts: vi.fn(async () => []),
  fetchArtifactsStrict: (...args) => spies.fetchArtifactsStrict(...args),
  fetchSettings: vi.fn(async () => ({})),
  fetchPins: vi.fn(async () => ({ pins: [] })),
  fetchSchedules: vi.fn(async () => []),
  fetchDatasources: vi.fn(async () => ({ connections: [] })),
  fetchInFlightList: vi.fn(async () => []),
  fetchInFlightStatus: vi.fn(async () => ({ in_flight: false })),
  fetchRecommendedModels: vi.fn(async () => []),
  fetchConnector: vi.fn(async () => ({})),
  fetchSavedConnection: vi.fn(async () => ({})),
  updateSettings: vi.fn(async () => ({})),
  recordTaskVisit: vi.fn(async () => ({})),
}));

// The workspace switch only renders off the web, so isWeb is false here.
vi.mock('../platform/host', async (importOriginal) => {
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
    getAccessToken: vi.fn(async () => null),
    getVersionInfo: vi.fn(async () => ({ app: '', ui: null, source: 'web' })),
    isElectron: false,
  };
});

/* A Factory sidecar's version read, in the shape fetchFactoryVersion gives:
   its digest and markers, with no checkout named. */
const SIDECAR = vi.hoisted(() => ({
  kind: 'version', version: '0123456789ab', markers: ['factory-api-110'], branch: null, commit: null,
}));

vi.mock('./factory/useFactoryVersion', () => ({
  useFactoryVersion: () => ({ result: SIDECAR, refresh: () => {} }),
}));

vi.mock('./code/codeModeAccess', async (importOriginal) => ({
  ...(await importOriginal()),
  useCodeModeAccess: () => ({ available: true, enabled: true, state: 'enabled', setEnabled: () => {} }),
}));
// The coding workspace and its lifecycle reach for the desktop bridge.
vi.mock('./code/CodeView', () => ({ default: () => <div>Code workspace</div> }));
vi.mock('./code/useCodeModeLifecycle', () => ({ useCodeModeLifecycle: () => {} }));

vi.mock('./components/artifact/ArtifactViewer', async (importOriginal) => ({
  ...(await importOriginal()),
  ArtifactViewer: ({ open, artifact, onClose }) => (open
    ? (
      <div role="dialog" aria-label="Artifact viewer">
        {artifact.title}
        <button type="button" onClick={onClose}>Close viewer</button>
      </div>
    )
    : null),
}));

import App, { RoutedArtifactsView } from './App';
import { ToastProvider } from './components/ui/Toast';
import { __resetForTests } from './lib/artifactsStore';
import { __resetDraftsForTests } from './lib/draftStore';
import { FIRST_TASK_KEY } from './lib/firstRun';

// App boots slowly under load, so the first lookups wait longer than 1 second.
const BOOT = { timeout: 5_000 };
const dashboard = {
  id: '1'.padStart(32, '0'), path: '/tmp/general/.anton/artifacts/sync-dashboard/index.html', title: 'Sync dashboard',
  type: 'html-app', projectId: 'p1', originConversationId: 'a1',
};
const viewer = () => screen.findByRole('dialog', { name: 'Artifact viewer' });

beforeEach(() => {
  // An existing user: past the first visit's short sidebar and Home.
  localStorage.setItem(FIRST_TASK_KEY, '1');
  __resetDraftsForTests();
  __resetForTests();
  spies.inbox = snapshot({
    work_items: [workItem(2, { title: 'Add retry to the uploader', session_ids: ['a1'] })],
    sessions: [agent('a1', workItemUuid(2), {
      name: 'answer-2', flow_agent: 'answer', harness: 'anton', pick: { model: 'claude-sonnet-5-5' },
    })],
  });
  /* The agent made its dashboard before the user's 80 newest artifacts, so
     only its project's list holds it. */
  spies.appArtifacts = [];
  spies.projectArtifacts = [dashboard];
  spies.fetchArtifactsStrict.mockReset()
    .mockImplementation(async (scope) => (scope?.projectId ? spies.projectArtifacts : spies.appArtifacts));
  vi.stubGlobal('EventSource', class extends EventTarget { close() {} });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("an Anton agent's artifact link", { timeout: 30_000 }, () => {
  it("opens the artifact in Cowork's Artifacts viewer from Factory's Agents list, and again from the Artifacts route", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click((await screen.findAllByRole('button', { name: /^Factory/ }, BOOT))[0]);
    const nav = await screen.findByRole('navigation', { name: 'Factory' }, BOOT);
    await user.click(within(nav).getByRole('button', { name: /^Agents/ }));

    // From Home: the app's list lacks the artifact, so the viewer shows the link's own card.
    await user.click(await screen.findByRole('button', { name: 'Sync dashboard' }, BOOT));
    const first = await viewer();
    expect(first).toHaveTextContent('Sync dashboard');
    expect(document.documentElement.dataset.workspace).toBe('cowork');

    // From the Artifacts route, which reads the app's list again, so the viewer shows the list's card.
    await user.click(within(first).getByRole('button', { name: 'Close viewer' }));
    spies.appArtifacts = [{ ...dashboard, title: 'Sync dashboard, as the list has it' }];
    // A click on Factory opens New work item, so the user goes back to Agents.
    await user.click((await screen.findAllByRole('button', { name: /^Factory/ }))[0]);
    const again = await screen.findByRole('navigation', { name: 'Factory' });
    await user.click(within(again).getByRole('button', { name: /^Agents/ }));
    await user.click(await screen.findByRole('button', { name: 'Sync dashboard' }));
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Artifact viewer' }))
      .toHaveTextContent('Sync dashboard, as the list has it'));
    expect(document.documentElement.dataset.workspace).toBe('cowork');
  });
});

describe("the Artifacts route's ask to open an artifact", () => {
  const page = (router) => (
    <ToastProvider>
      <RouterProvider router={router} />
    </ToastProvider>
  );

  it('opens it once: the entry drops the ask, so a later mount on that entry opens nothing', async () => {
    const router = createMemoryRouter([{ path: '/artifacts', element: <RoutedArtifactsView artifacts={[]} /> }], {
      initialEntries: [{ pathname: '/artifacts', state: { openArtifact: { path: dashboard.path, artifact: dashboard } } }],
    });
    const view = render(page(router));
    expect(await viewer()).toHaveTextContent('Sync dashboard');
    await waitFor(() => expect(router.state.location.state).toBeNull());
    // The viewer stays open once its ask leaves the entry.
    expect(screen.getByRole('dialog', { name: 'Artifact viewer' })).toBeVisible();

    view.unmount();
    render(page(router));
    expect(router.state.location.pathname).toBe('/artifacts');
    expect(screen.queryByRole('dialog', { name: 'Artifact viewer' })).toBeNull();
  });
});
