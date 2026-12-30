/*
 * The side panel's connection switches through the real App, chat view,
 * composer and stream: a connection switched off in the panel goes out in the
 * next message's `disabled_connections`, switching it back on takes it out,
 * the other connections stay on, and the switch belongs to that chat only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const spies = vi.hoisted(() => ({ fetchSessions: vi.fn(), fetchSessionResult: vi.fn() }));

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchHealth: vi.fn(async () => ({ status: 'ok', config_ready: true })),
  fetchSessions: (...args) => spies.fetchSessions(...args),
  fetchSession: vi.fn(async (id) => ({ id, messages: [], hasMoreMessages: false, messagesCursor: null })),
  fetchSessionResult: (...args) => spies.fetchSessionResult(...args),
  fetchOlderMessages: vi.fn(async () => ({ messages: [] })),
  fetchConversationList: vi.fn(async () => []),
  fetchProjects: vi.fn(),
  fetchComparisons: vi.fn(async () => ({ comparisons: [], hasMore: false })),
  fetchArtifacts: vi.fn(async () => []),
  fetchSettings: vi.fn(async () => ({ configReady: true })),
  fetchPins: vi.fn(async () => ({ pins: [] })),
  fetchSchedules: vi.fn(async () => []),
  fetchDatasources: vi.fn(async () => ({
    connections: [],
  })),
  listDatasourceConnections: vi.fn(async () => []),
  listSharedDatasourceConnections: vi.fn(async () => ({ sharedWithYou: [], sharing: null })),
  listCustomConnections: vi.fn(async () => []),
  fetchInFlightList: vi.fn(async () => []),
  fetchInFlightStatus: vi.fn(async () => ({ in_flight: false })),
  fetchRecommendedModels: vi.fn(async () => null),
  fetchConnector: vi.fn(async () => ({})),
  fetchSavedConnection: vi.fn(async () => ({})),
  updateSettings: vi.fn(async () => ({})),
  recordTaskVisit: vi.fn(async () => ({})),
  cancelResponse: vi.fn(async () => ({})),
}));

vi.mock('../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    host: {
      ...actual.host,
      isElectron: false,
      isWeb: true,
      isMac: () => false,
      getApiOrigin: () => 'http://localhost:1',
      openPath: vi.fn(),
      openExternal: vi.fn(),
      onUpdateStatus: () => () => {},
      onOAuthRefreshError: () => () => {},
      onMindsHubAuthChanged: () => () => {},
      getKeychainPref: vi.fn(async () => false),
      serverDiagnostics: vi.fn(async () => ({})),
      getShellUpdate: vi.fn(async () => null),
    },
    getAccessToken: vi.fn(async () => null),
    getVersionInfo: vi.fn(async () => ({ app: '', ui: null, source: 'web' })),
    isElectron: false,
  };
});

import App from './App';
import { fetchDatasources, fetchProjects, listDatasourceConnections, listSharedDatasourceConnections } from './api';
import { setOrgMode } from '../lib/orgMode';

const GMAIL_OFF = { engine: 'gmail', name: 'Work mail' };
const CONNECTIONS = [
  { engine: 'gmail', name: 'Work mail', display_name: 'Gmail' },
  { engine: 'slack', name: 'Team', display_name: 'Slack' },
  { engine: 'hubspot', name: 'crm', display_name: 'HubSpot', method: 'mcp' },
];

function savedTask(id, title) {
  return { id, title, status: 'idle', projectName: 'general', hasMoreMessages: false, messagesCursor: null, messages: [] };
}

/** The real stream over a fake server: each `/responses` body is kept and its turn completes at once. */
function serveTurns() {
  const enc = new TextEncoder();
  const bodies = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (String(url).endsWith('/connectors/connections/tool-context')) {
      toolContext.asked.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ connections: toolContext.rows }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (String(url).endsWith('/responses')) {
      bodies.push(JSON.parse(init.body));
      return {
        ok: true,
        status: 200,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'response.completed' })}\n\n`));
            controller.close();
          },
        }),
      };
    }
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
  return bodies;
}

const TWO_TOOLS = [{
  engine: 'hubspot', name: 'crm', error: null, est_tokens: 1234,
  tools: [
    { name: 'hubspot__search', description: 'Find CRM records.', est_tokens: 700 },
    { name: 'hubspot__add', description: 'Add a contact.', est_tokens: 534 },
  ],
}];
const ONE_TOOL = [{ ...TWO_TOOLS[0], est_tokens: 700, tools: TWO_TOOLS[0].tools.slice(0, 1) }];
const toolContext = { rows: TWO_TOOLS, asked: [] };

function panel() {
  return screen.getByRole('region', { name: 'Active connections' });
}

async function openChat(user, title) {
  await user.click(await screen.findByText(title));
  await waitFor(() => expect(panel()).toBeInTheDocument());
}

async function send(user, bodies, text) {
  const before = bodies.length;
  const composer = await waitFor(() => {
    const ta = document.querySelector('textarea');
    if (!ta || ta.disabled) throw new Error('composer not ready');
    return ta;
  });
  await user.click(composer);
  await user.keyboard(`${text}{Enter}`);
  await waitFor(() => expect(bodies.length).toBe(before + 1));
  return bodies.at(-1);
}

const width = window.innerWidth;

beforeEach(() => {
  // Wide enough for the side panel to start open.
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  vi.mocked(fetchProjects).mockResolvedValue([{ name: 'general', path: '/tmp/general' }]);
  spies.fetchSessions.mockReset().mockResolvedValue([
    { id: 'conv-a', title: 'Alpha task', messages: [], status: 'idle', projectName: 'general' },
    { id: 'conv-b', title: 'Beta task', messages: [], status: 'idle', projectName: 'general' },
  ]);
  spies.fetchSessionResult.mockReset().mockImplementation(async (id) => ({
    status: 'ok',
    task: savedTask(id, id === 'conv-a' ? 'Alpha task' : 'Beta task'),
  }));
  vi.mocked(fetchDatasources).mockResolvedValue({ connections: CONNECTIONS });
  toolContext.rows = TWO_TOOLS;
  toolContext.asked = [];
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  vi.unstubAllGlobals();
  setOrgMode(false);
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
});

describe("the side panel's connection switches", () => {
  it('apply to the next message in a saved chat without a resolved project or memories', async () => {
    vi.mocked(fetchProjects).mockResolvedValue([]);
    const bodies = serveTurns();
    const user = userEvent.setup();
    render(<App />);
    await openChat(user, 'Alpha task');

    await user.click(within(panel()).getByRole('switch', { name: 'Disable Work mail for this chat' }));
    expect(within(panel()).getByRole('switch', { name: 'Enable Work mail for this chat' })).toHaveAttribute('aria-checked', 'false');
    expect(within(panel()).getByRole('switch', { name: 'Disable Team for this chat' })).toHaveAttribute('aria-checked', 'true');

    const off = await send(user, bodies, 'first');
    expect(off.conversation).toBe('conv-a');
    expect(off.disabled_connections).toEqual([GMAIL_OFF]);

    await user.click(within(panel()).getByRole('switch', { name: 'Enable Work mail for this chat' }));
    const on = await send(user, bodies, 'second');
    expect(on.conversation).toBe('conv-a');
    expect(on.disabled_connections).toEqual([]);
  });

  it("switch one chat's connection only", async () => {
    const bodies = serveTurns();
    const user = userEvent.setup();
    render(<App />);
    await openChat(user, 'Alpha task');
    await user.click(within(panel()).getByRole('switch', { name: 'Disable Work mail for this chat' }));

    await openChat(user, 'Beta task');
    expect(within(panel()).getByRole('switch', { name: 'Disable Work mail for this chat' })).toHaveAttribute('aria-checked', 'true');
    const beta = await send(user, bodies, 'in beta');
    expect(beta.conversation).toBe('conv-b');
    expect(beta.disabled_connections ?? []).toEqual([]);

    await openChat(user, 'Alpha task');
    expect(within(panel()).getByRole('switch', { name: 'Enable Work mail for this chat' })).toHaveAttribute('aria-checked', 'false');
    const alpha = await send(user, bodies, 'in alpha');
    expect(alpha.conversation).toBe('conv-a');
    expect(alpha.disabled_connections).toEqual([GMAIL_OFF]);
  });

  it("keep a person's own database and a shared one of the same name apart", async () => {
    setOrgMode(true);
    vi.mocked(fetchDatasources).mockResolvedValue({ connections: [] });
    vi.mocked(listDatasourceConnections).mockResolvedValue([
      { id: 12, connector_id: 'postgres', name: 'Sales', status: 'verified' },
    ]);
    vi.mocked(listSharedDatasourceConnections).mockResolvedValue({
      sharedWithYou: [{ id: 69, connector_id: 'postgres', name: 'Sales', status: 'verified' }],
      sharing: { can_share: true },
    });
    const ownOff = { engine: 'postgres', name: 'Sales' };
    const sharedOff = { engine: 'postgres', name: 'Sales', datasource_id: 69, shared: true };
    const bodies = serveTurns();
    const user = userEvent.setup();
    render(<App />);
    await openChat(user, 'Alpha task');
    const own = () => within(panel()).getByRole('switch', { name: /able Sales for this chat$/ });
    const shared = () => within(panel()).getByRole('switch', { name: /able Sales · Shared with you for this chat$/ });
    await waitFor(() => expect(shared()).toBeInTheDocument());

    await user.click(own());
    expect(own()).toHaveAttribute('aria-checked', 'false');
    expect(shared()).toHaveAttribute('aria-checked', 'true');
    expect((await send(user, bodies, 'own off')).disabled_connections).toEqual([ownOff]);

    await user.click(shared());
    expect(shared()).toHaveAttribute('aria-checked', 'false');
    expect((await send(user, bodies, 'both off')).disabled_connections).toEqual([ownOff, sharedOff]);

    await user.click(own());
    expect(own()).toHaveAttribute('aria-checked', 'true');
    expect(shared()).toHaveAttribute('aria-checked', 'false');
    expect((await send(user, bodies, 'shared off')).disabled_connections).toEqual([sharedOff]);
  });
});

describe("the side panel's revoked connections", () => {
  it('show a revoked Slack sign-in as needing a reconnect, while Gmail keeps its switch and still applies', async () => {
    vi.mocked(fetchDatasources).mockResolvedValue({
      connections: CONNECTIONS.map((c) => (c.engine === 'slack' ? { ...c, status: 'needs_reconnect' } : c)),
    });
    const bodies = serveTurns();
    const user = userEvent.setup();
    render(<App />);
    await openChat(user, 'Alpha task');

    expect(within(panel()).getByText('Reconnect needed')).toBeInTheDocument();
    expect(within(panel()).queryByRole('switch', { name: /Team/ })).not.toBeInTheDocument();

    await user.click(within(panel()).getByRole('switch', { name: 'Disable Work mail for this chat' }));
    const off = await send(user, bodies, 'first');
    expect(off.disabled_connections).toEqual([GMAIL_OFF]);
  });
});

describe("the side panel's MCP tool sizes", () => {
  it("ask with the chat's turned-off list, and drop when tools are switched off and the chat is reopened", async () => {
    serveTurns();
    const user = userEvent.setup();
    render(<App />);
    await openChat(user, 'Alpha task');

    const summary = await within(panel()).findByRole('button', { name: 'Show the tools crm sends' });
    expect(summary).toHaveTextContent('2 tools on · about 1,234 tokens per message');
    await user.click(summary);
    const dialog = await screen.findByRole('dialog', { name: 'crm' });
    expect(within(dialog).getByText('hubspot__search')).toBeInTheDocument();
    expect(within(dialog).getByText('Find CRM records.')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(within(panel()).getByRole('switch', { name: 'Disable Work mail for this chat' }));
    await waitFor(() => expect(toolContext.asked.at(-1)).toEqual({ disabled_connections: [{ engine: 'gmail', name: 'Work mail' }] }));

    // Half its tools switched off in Connect Apps and Data, then the chat reopened.
    toolContext.rows = ONE_TOOL;
    await openChat(user, 'Beta task');
    await openChat(user, 'Alpha task');

    await waitFor(() => expect(within(panel()).getByRole('button', { name: 'Show the tools crm sends' }))
      .toHaveTextContent('1 tool on · about 700 tokens per message'));
  });

  it("open Connect Apps and Data on that connection's settings from Manage tools", async () => {
    serveTurns();
    const user = userEvent.setup();
    render(<App />);
    await openChat(user, 'Alpha task');

    await user.click(await within(panel()).findByRole('button', { name: 'Show the tools crm sends' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'crm' })).getByRole('button', { name: 'Manage tools' }));
    const settings = await screen.findByRole('dialog', { name: 'hubspot' });
    expect(within(settings).getByText('crm')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'hubspot' })).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'Connect Apps and Data' })).toBeInTheDocument();

    // A later visit from the sidebar shows the page without reopening those settings.
    await openChat(user, 'Alpha task');
    await user.click(screen.getAllByRole('button', { name: /Connected Apps and Data/ })[0]);
    expect(await screen.findByRole('heading', { name: 'Connect Apps and Data' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'hubspot' })).not.toBeInTheDocument();
  });
});
