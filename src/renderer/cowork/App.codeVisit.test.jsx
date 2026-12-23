// App reports each switch into Code to the visit tracker, and never while Code
// Mode is off; the tracker keeps the first per launch (analytics.test.js). The
// unit tests cover the tracker and the sidebar callback separately; only a
// mount proves App wires the effect to the effective workspace mode.
//
// Mounting pattern copied from App.deleteTask.test.jsx.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ask, fourGroups, workItemUuid } from './factory/inbox/inboxFixtures';

/* A Factory sidecar's version read, in the shape fetchFactoryVersion gives:
   its digest and markers, with no checkout named. */
const SIDECAR = vi.hoisted(() => ({
  kind: 'version', version: '0123456789ab', markers: ['factory-api-110'], branch: null, commit: null,
}));

const spies = vi.hoisted(() => ({
  codeModeEnabled: true,
  inbox: null,
  trackCodeViewOpened: vi.fn(),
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
  fetchProjects: vi.fn(async () => [{ name: 'general', path: '/tmp/general' }]),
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

vi.mock('./factory/useFactoryVersion', () => ({
  useFactoryVersion: () => ({ result: spies.inbox ? SIDECAR : { kind: 'missing' }, refresh: () => {} }),
}));

vi.mock('./code/codeModeAccess', async (importOriginal) => ({
  ...(await importOriginal()),
  useCodeModeAccess: () => ({
    available: true,
    enabled: spies.codeModeEnabled,
    state: spies.codeModeEnabled ? 'enabled' : 'disabled',
    setEnabled: () => {},
  }),
}));
// The coding workspace and its lifecycle reach for the desktop bridge; the
// visit count only depends on App's mode state.
vi.mock('./code/CodeView', () => ({ default: () => <div>Code workspace</div> }));
vi.mock('./code/useCodeModeLifecycle', () => ({ useCodeModeLifecycle: () => {} }));

vi.mock('./lib/analytics', async (importOriginal) => ({
  ...(await importOriginal()),
  trackCodeViewOpened: spies.trackCodeViewOpened,
}));

import App from './App';
import { __resetDraftsForTests } from './lib/draftStore';
import { FIRST_TASK_KEY } from './lib/firstRun';

// The Cowork/Code switch is the icon toggle beside the titlebar wordmark.
const switchTo = async (user, name) => {
  const toggle = await screen.findByRole('group', { name: 'Workspace' });
  await user.click(within(toggle).getByRole('button', { name }));
};

beforeEach(() => {
  // An existing user: past the first visit's short sidebar and Home (ENG-5349).
  localStorage.setItem(FIRST_TASK_KEY, '1');
  __resetDraftsForTests();
  spies.codeModeEnabled = true;
  spies.inbox = null;
  spies.trackCodeViewOpened.mockReset();
});

describe('counting Code visits', () => {
  it('reports one visit per switch into Code, not per navigation inside it', async () => {
    const user = userEvent.setup();
    render(<App />);

    await switchTo(user, 'Code');
    await waitFor(() => expect(spies.trackCodeViewOpened).toHaveBeenCalledTimes(1));

    await user.click(await screen.findByRole('button', { name: /New code task/ }));
    await switchTo(user, 'Code');
    expect(spies.trackCodeViewOpened).toHaveBeenCalledTimes(1);

    await switchTo(user, 'Cowork');
    expect(spies.trackCodeViewOpened).toHaveBeenCalledTimes(1);

    await switchTo(user, 'Code');
    await waitFor(() => expect(spies.trackCodeViewOpened).toHaveBeenCalledTimes(2));
  });

  it('does not count a visit while Code Mode is off', async () => {
    spies.codeModeEnabled = false;
    render(<App />);

    await screen.findByRole('button', { name: /New task/ });
    // The switch may still offer Compare, but not Code.
    expect(screen.queryByRole('button', { name: 'Code' })).toBeNull();
    expect(spies.trackCodeViewOpened).not.toHaveBeenCalled();
  });
});

it('keeps A and ? in Code after leaving an open Factory Inbox', async () => {
  const user = userEvent.setup();
  spies.inbox = fourGroups();
  spies.inbox.open_asks = [ask('review', { kind: 'next_agent', work_item_id: workItemUuid(2), opened_seq: 7,
    proposal: {
      flow_agent: 'pr_review', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false,
      start_line: 'PR review on work item 00000002 (pr review).', proposed_by_session_id: null, proposed_by_name: null,
    } })];
  render(<App />);
  // The Inbox lives in Factory, so the visit goes through Factory's switch.
  // An open ask names the waiting in the button: "Factory, something waits on you".
  await switchTo(user, /^Factory/);
  await user.click(await screen.findByRole('button', { name: 'Inbox, 1 open ask' }));
  await screen.findByRole('tablist', { name: 'Work items' });
  await screen.findAllByText('B runs');
  await switchTo(user, 'Code');
  expect(await screen.findByText('Code workspace')).toBeVisible();
  act(() => document.activeElement.blur());
  expect(document.body).toHaveFocus();
  expect(fireEvent.keyDown(document.body, { key: '?', shiftKey: true })).toBe(true);
  expect(screen.queryByRole('dialog', { name: 'Keys' })).toBeNull();
  expect(fireEvent.keyDown(document.body, { key: 'a' })).toBe(true);
  expect(screen.getByText('Code workspace')).toBeVisible();
}, 15_000);
