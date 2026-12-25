// Connecting from Factory's Connectors page. A connector with a form keeps
// Factory on screen, and one that connects through a chat goes to Cowork and
// comes back. Only a mount of App shows both workspaces take part.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const spies = vi.hoisted(() => ({ inboxState: null }));

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal()),
  authFetch: vi.fn(async (url) => (String(url).split('?')[0].endsWith('/factory/state')
    ? new Response(JSON.stringify(spies.inboxState), { status: 200 })
    : new Response('{}', { status: 404 }))),
  fetchHealth: vi.fn(async () => ({ status: 'ok', config_ready: true })),
  fetchSessions: vi.fn(async () => [{
    id: 'c1', title: 'Find the issue', status: 'idle', projectName: 'general', projectId: 'general-id', projectPath: '/projects/general',
    messages: [], hasMoreMessages: false, messagesCursor: null,
  }]),
  fetchSession: vi.fn(async (id) => ({ id, messages: [], hasMoreMessages: false, messagesCursor: null })),
  fetchConversationList: vi.fn(async () => []),
  fetchProjects: vi.fn(async () => [{ id: 'general-id', name: 'general', path: '/projects/general' }]),
  fetchArtifacts: vi.fn(async () => []),
  fetchSettings: vi.fn(async () => ({})),
  fetchPins: vi.fn(async () => ({ pins: [] })),
  fetchSchedules: vi.fn(async () => []),
  fetchDatasources: vi.fn(async () => ({ connections: [] })),
  fetchInFlightList: vi.fn(async () => []),
  fetchInFlightStatus: vi.fn(async () => ({ in_flight: false })),
  fetchRecommendedModels: vi.fn(async () => []),
  fetchConnector: vi.fn(),
  fetchSavedConnection: vi.fn(async () => ({})),
  updateSettings: vi.fn(async () => ({})),
  recordTaskVisit: vi.fn(async () => ({})),
  allocateConversationId: vi.fn(() => 'conv-new'),
  fetchCanBuildCustomConnector: vi.fn(async () => true),
  fetchConnectors: vi.fn(async () => []),
  deleteConversation: vi.fn(async () => ({})),
  streamNewSession: vi.fn(() => ({ abort: () => {}, done: new Promise(() => {}) })),
}));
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
      onUpdateStatus: () => () => {},
      onOAuthRefreshError: () => () => {},
      onMindsHubAuthChanged: () => () => {},
      serverDiagnostics: vi.fn(async () => ({})),
      getShellUpdate: vi.fn(async () => null),
    },
    getAccessToken: vi.fn(async () => null),
    factoryLaunch: { ...actual.factoryLaunch, agents: async () => [], supportsHostedClaude: () => false },
    getVersionInfo: vi.fn(async () => ({ app: '', ui: null, source: 'web' })),
    isElectron: false,
  };
});
vi.mock('../../code/codeModeAccess', async (importOriginal) => ({
  ...(await importOriginal()),
  useCodeModeAccess: () => ({ available: true, enabled: true, state: 'enabled', setEnabled: () => {} }),
}));
vi.mock('../../code/CodeView', () => ({ default: () => null }));
vi.mock('../../code/useCodeModeLifecycle', () => ({ useCodeModeLifecycle: () => {} }));
vi.mock('../useFactoryVersion', async (importOriginal) => ({
  ...(await importOriginal()),
  useFactoryVersion: () => ({
    result: { kind: 'version', version: '0123456789ab', markers: ['factory-api-110'], branch: null, commit: null }, refresh: vi.fn(),
  }),
}));
vi.mock('../../hooks/useBreakpoint', async (importOriginal) => ({
  ...await importOriginal(),
  useBreakpoint: () => ({ isMobile: false, isNarrow: false, paneFloats: false }),
}));
vi.mock('../start/FactoryStartBox', () => ({ FactoryStartBox: () => null }));
// The connections page, reduced to a connector with a form, one without, and
// what the page is told to mark.
vi.mock('../../views/CustomizeView', () => ({
  default: ({ onReconnect, onConnectNew, highlight }) => (
    <div data-testid="connectors" data-highlight={JSON.stringify(highlight)}>
      <button type="button" onClick={() => onReconnect({ id: 'notion', label: 'Notion' }, { existingName: 'notion-1' })}>Notion</button>
      <button type="button" onClick={() => onReconnect({ id: 'acme', label: 'Acme' }, {})}>Acme</button>
      <button type="button" onClick={() => onReconnect({ id: 'ours', label: 'Ours', custom: true }, {})}>Ours</button>
      <button type="button" onClick={() => onConnectNew()}>Connect</button>
    </div>
  ),
}));
vi.mock('../../views/ChatView', () => ({
  default: ({ task, onDismissConnectForm, onConnectCustomConnector, onDeleteTask }) => (
    <div data-testid="chat" data-task-id={task?.id}>
      <button type="button" onClick={() => onDismissConnectForm(task.id)}>Close form</button>
      <button type="button" onClick={() => onConnectCustomConnector({ id: 'notion', label: 'Notion' })}>Connect Notion here</button>
      <button type="button" onClick={() => onDeleteTask(task.id)}>Delete this chat</button>
    </div>
  ),
}));

import App from '../../App';
import { fetchConnector, fetchDatasources, streamNewSession } from '../../api';
import { setOrgMode } from '../../../lib/orgMode';
import { clearForm, getForm, patchForm, setForm } from '../../components/datavault/formStore';
import { snapshot } from '../inbox/inboxFixtures';

const BOOT = { timeout: 5_000 };
const mode = () => document.documentElement.dataset.workspace;
const chat = () => screen.queryByTestId('chat');
const succeed = (taskId) => act(async () => { patchForm(taskId, { form_id: getForm(taskId).form_id, _is_success: true }); });

beforeEach(() => {
  spies.inboxState = snapshot();
  window.history.replaceState(null, '', '/');
  window.localStorage.clear();
  clearForm('conv-new');
  streamNewSession.mockClear();
  fetchConnector.mockReset().mockImplementation(async (id) => (id === 'notion'
    ? { id, label: 'Notion', form: { fields: [], methods: [{ id: 'oauth', fields: [] }] } } : { id, label: 'Acme' }));
});

async function openConnectors() {
  const user = userEvent.setup();
  render(<App />);
  await user.click((await screen.findAllByRole('button', { name: /^Factory/ }, BOOT))[0]);
  await user.click(within(screen.getByRole('navigation', { name: 'Factory' })).getByRole('button', { name: 'Connectors' }));
  return user;
}

async function connectFromFactory(name) {
  const user = await openConnectors();
  await user.click(within(await screen.findByTestId('connectors')).getByRole('button', { name }));
  await waitFor(() => expect(chat()).not.toBeNull());
  return user;
}

describe('a connector with a form', { timeout: 30_000 }, () => {
  it('connects with Factory on screen, then marks the connection and puts Cowork back where it was', async () => {
    await connectFromFactory('Notion');
    const taskId = chat().dataset.taskId;
    expect(taskId).toMatch(/^tmp-connect-/);
    expect(getForm(taskId)._existing_name).toBe('notion-1');
    expect(mode()).toBe('factory');
    expect(screen.getByTestId('connectors')).toBeVisible();

    await succeed(taskId);

    expect(mode()).toBe('factory');
    expect(JSON.parse(screen.getByTestId('connectors').dataset.highlight)).toEqual({ name: 'notion-1', engine: 'notion' });
    await waitFor(() => expect(chat()).toBeNull());
    expect(getForm(taskId)).toBeNull();
  });

  it('leaves a user who opened another Cowork page while the connections refresh on that page', async () => {
    const user = await connectFromFactory('Notion');
    let finishRefresh;
    fetchDatasources.mockImplementationOnce(() => new Promise((resolve) => { finishRefresh = () => resolve({ connections: [] }); }));
    await succeed(chat().dataset.taskId);
    await waitFor(() => expect(finishRefresh).toBeTypeOf('function'));
    await user.click(screen.getAllByRole('button', { name: 'Cowork' })[0]);
    await user.click(screen.getByRole('button', { name: /artifacts/i }));
    expect(await screen.findByRole('heading', { name: 'Artifacts' })).toBeVisible();
    await act(async () => finishRefresh());
    expect(screen.getByRole('heading', { name: 'Artifacts' })).toBeVisible();
  });

  it('opens nothing when the user left Connectors before its setup loaded', async () => {
    let finishLoad;
    fetchConnector.mockImplementation(() => new Promise((resolve) => { finishLoad = resolve; }));
    const user = await openConnectors();
    await user.click(within(await screen.findByTestId('connectors')).getByRole('button', { name: 'Notion' }));
    await user.click(screen.getAllByRole('button', { name: 'Cowork' })[0]);
    await act(async () => finishLoad({ id: 'notion', label: 'Notion', form: { fields: [], methods: [{ id: 'oauth', fields: [] }] } }));
    expect(chat()).toBeNull();
    expect(mode()).toBe('cowork');
  });

  it('stays on Connectors when the user closes the form, and drops the connect task', async () => {
    await connectFromFactory('Notion');
    act(() => within(chat()).getByRole('button', { name: 'Close form', hidden: true }).click());
    await waitFor(() => expect(chat()).toBeNull());
    expect(mode()).toBe('factory');
    expect(screen.getByTestId('connectors')).toBeVisible();
  });
});

describe('a connector that connects through a chat', { timeout: 30_000 }, () => {
  async function chatWithForm() {
    const user = await connectFromFactory('Acme');
    await waitFor(() => expect(chat()?.dataset.taskId).toBe('conv-new'));
    expect(mode()).toBe('cowork');
    expect(chat()).toBeVisible();
    await waitFor(() => expect(streamNewSession).toHaveBeenCalledOnce());
    // The agent's own form in that chat.
    act(() => { setForm('conv-new', { form_id: 'f1', title: 'Connect Acme' }); });
    return user;
  }

  it('opens the chat in Cowork, and comes back to Connectors once it connects', async () => {
    await chatWithForm();
    await succeed('conv-new');
    await waitFor(() => expect(mode()).toBe('factory'));
    expect(screen.getByTestId('connectors')).toBeVisible();
  });

  it('comes back to Connectors when the user closes its form', async () => {
    const user = await chatWithForm();
    await user.click(within(chat()).getByRole('button', { name: 'Close form' }));
    await waitFor(() => expect(mode()).toBe('factory'));
    expect(screen.getByTestId('connectors')).toBeVisible();
  });

  it('leaves a user who moved to another Cowork page there', async () => {
    const user = await chatWithForm();
    await user.keyboard('{Control>}n{/Control}');
    await waitFor(() => expect(chat()).toBeNull());
    await succeed('conv-new');
    expect(mode()).toBe('cowork');
  });

  it('comes back to Connectors when the user deletes the chat', async () => {
    const user = await chatWithForm();
    await user.click(within(chat()).getByRole('button', { name: 'Delete this chat' }));
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mode()).toBe('factory'));
    expect(screen.getByTestId('connectors')).toBeVisible();
  });

  it('comes back to Connectors from a connect the chat itself opened', async () => {
    const user = await chatWithForm();
    await user.click(within(chat()).getByRole('button', { name: 'Connect Notion here' }));
    await waitFor(() => expect(chat().dataset.taskId).toMatch(/^tmp-connect-/));
    expect(mode()).toBe('cowork');
    await succeed(chat().dataset.taskId);
    await waitFor(() => expect(mode()).toBe('factory'));
    expect(screen.getByTestId('connectors')).toBeVisible();
  });

  it('ends the return for a user who moved on from a connect the chat opened', async () => {
    const user = await chatWithForm();
    await user.click(within(chat()).getByRole('button', { name: 'Connect Notion here' }));
    await waitFor(() => expect(chat().dataset.taskId).toMatch(/^tmp-connect-/));
    await user.keyboard('{Control>}n{/Control}');
    await waitFor(() => expect(chat()).toBeNull());
    await user.click(screen.getAllByRole('button', { name: /Acme/ })[0]);
    await waitFor(() => expect(chat()?.dataset.taskId).toBe('conv-new'));
    await user.click(within(chat()).getByRole('button', { name: 'Close form' }));
    await waitFor(() => expect(getForm('conv-new')).toBeNull());
    expect(mode()).toBe('cowork');
  });

  it('builds a custom connector in a chat that comes back to Connectors', async () => {
    const user = await openConnectors();
    await user.click(within(await screen.findByTestId('connectors')).getByRole('button', { name: 'Connect' }));
    await user.click(await screen.findByRole('button', { name: /custom connector/i }));
    await waitFor(() => expect(chat()?.dataset.taskId).toBe('conv-new'));
    expect(mode()).toBe('cowork');
    act(() => { setForm('conv-new', { form_id: 'f3', title: 'Connect your connector' }); });
    await succeed('conv-new');
    await waitFor(() => expect(mode()).toBe('factory'));
    expect(screen.getByTestId('connectors')).toBeVisible();
  });

  it('shows in Cowork why a connector that may not use a chat didn\'t open', async () => {
    setOrgMode(true);
    try {
      await connectFromFactory('Ours');
      await waitFor(() => expect(mode()).toBe('cowork'));
      expect(chat()).toBeVisible();
      expect(streamNewSession).not.toHaveBeenCalled();
    } finally { act(() => setOrgMode(false)); }
  });

  // The agent's form lands in the hidden chat after the user moved on.
  async function closeLateForm() {
    act(() => { setForm('conv-new', { form_id: 'f2', title: 'Connect Acme' }); });
    act(() => within(chat()).getByRole('button', { name: 'Close form', hidden: true }).click());
    await waitFor(() => expect(getForm('conv-new')).toBeNull());
  }

  it('leaves a user who moved on to Factory on their page there', async () => {
    const user = await chatWithForm();
    await user.click(screen.getAllByRole('button', { name: /^Factory/ })[0]);
    await user.click(within(screen.getByRole('navigation', { name: 'Factory' })).getByRole('button', { name: 'Agents' }));
    await closeLateForm();
    expect(mode()).toBe('factory');
    expect(screen.queryByTestId('connectors')).toBeNull();
  });

  it('leaves a user who moved on to Code there', async () => {
    const user = await chatWithForm();
    await user.click(screen.getAllByRole('button', { name: 'Code' })[0]);
    await closeLateForm();
    expect(mode()).toBe('code');
  });
});
