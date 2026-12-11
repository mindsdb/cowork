import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/* Settings offers its Factory group only while the sidecar's Factory route
   answers. A cowork-server without Factory routes answers it with a 404, and
   then the group stays hidden and a Factory section falls back to Updates. */

const routes = vi.hoisted(() => ({ factory: null, branchPrefix: null }));
/* Desktop unless a test says otherwise. */
const hostFlags = vi.hoisted(() => ({ isWeb: false, terminal: true }));
const terminalBridge = vi.hoisted(() => ({
  settings: vi.fn(async () => ({ loginShell: '/bin/bash', shells: ['/bin/bash', '/bin/zsh'], defaultShell: null, screenReaderMode: false })),
  changeSettings: vi.fn(async () => null),
}));
const preferences = vi.hoisted(() => ({
  readPreferences: vi.fn(async () => ({ scope: 'account', values: { asks: true, failures: false, notes: true, parts: true, badge: true } })),
}));
/* A store of another organization still holds records; this test's person
   belongs to no organization, so the pane can't name it. */
const records = vi.hoisted(() => ({
  pending: vi.fn(async () => ({ stores: [{ orgId: 'org-elsewhere', state: 'marked' }] })),
  deleteAll: vi.fn(async () => ({ ok: true })),
}));
/* The account token useAccountUser decodes: none unless a test signs in. */
const account = vi.hoisted(() => ({ token: '' }));
// authFetch stands in for the transport, so the real factoryVersion module
// and the shared store run against these answers.
vi.mock('../../api', () => ({
  BASE: 'http://127.0.0.1:26866/api/v1',
  SHORT_REQUEST_TIMEOUT_MS: 10_000,
  authFetch: vi.fn(async (url) => {
    if (url === 'http://127.0.0.1:26866/api/v1/factory/branch-prefix' && routes.branchPrefix) return routes.branchPrefix();
    if (url.endsWith('/worktrees-folder')) return jsonRes({}, 404);
    if (url !== 'http://127.0.0.1:26866/api/v1/factory/version') throw new Error(`unexpected ${url}`);
    return routes.factory();
  }),
  fetchHealth: vi.fn(async () => ({ server_version: '0.1.0', anton_version: '0.1.0' })),
  validateSettings: vi.fn(async () => ({ ok: true })),
  revealSettingKey: vi.fn(async () => ''),
  fetchRecommendedModels: vi.fn(async () => ({})),
  testProviders: vi.fn(async () => ({ providerStatus: {}, providerStatusDetails: {} })),
}));
vi.mock('../../../platform/host', () => ({
  host: {
    isElectron: true,
    factoryNotifications: preferences,
    factoryRecords: records,
    get isWeb() { return hostFlags.isWeb; },
    get userTerminal() { return hostFlags.terminal ? terminalBridge : null; },
    codeModeAvailable: true,
    isMac: () => false,
    getPlatform: () => 'darwin',
    openExternal: vi.fn(),
    serverDiagnostics: vi.fn(async () => ({})),
    checkForUpdates: vi.fn(async () => ({ ok: true, updateAvailable: false })),
    applyUpdate: vi.fn(async () => false),
    onWindowVisibility: () => () => {},
  },
  getVersionInfo: vi.fn(async () => ({ app: '1.2.3', ui: null, source: 'bundled' })),
  get userTerminal() { return hostFlags.terminal ? terminalBridge : null; },
  factoryLaunch: { supportsHostedClaude: () => false, supportsEngine: () => false },
  isElectron: true,
  getAccessToken: vi.fn(async () => account.token),
  mindshubListOrgs: vi.fn(async () => ({ orgs: [], activeOrgId: null })),
  mindshubSwitchOrg: vi.fn(),
}));
vi.mock('../../lib/analytics', () => ({
  resetDeviceIdentity: vi.fn(),
}));
vi.mock('../../factory/workPicks/FactoryKindsPane', () => ({
  FactoryKindsPane: ({ projects, initialProjectId, onOpenSkills }) => (
    <section aria-label="Kinds of work">
      <span>{projects.find(project => project.id === initialProjectId)?.name}</span>
      <button onClick={onOpenSkills}>Edit in Skills</button>
    </section>
  ),
}));
vi.mock('../ChannelsView', () => ({ default: () => <div data-testid="channels-stub" /> }));

import SettingsView from './SettingsView';
import { authFetch } from '../../api';
import { resetFactoryVersionStoreForTests } from '../../factory/useFactoryVersion';

const jsonRes = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const alpha = { id: 'p-alpha', name: 'alpha' };
const beta = { id: 'p-beta', name: 'beta', display_name: 'Beta team' };

function renderSettings({ section, onOpenFactoryProject = vi.fn(), onSectionChange = vi.fn(), serverOnline = true, ...props }) {
  const view = (online) => (
    <SettingsView
      settings={{
        modelMode: 'default',
        providers: [{ type: 'minds-cloud', apiKey: '***', mindsUrl: 'https://mdb.ai' }],
        providerStatus: { 'minds-cloud': 'ok' },
        providerStatusDetails: {},
        providerTypeLabels: { 'minds-cloud': 'MindsHub' },
      }}
      setSetting={vi.fn()}
      onSave={vi.fn(async () => {})}
      theme="dark"
      onThemeChange={vi.fn()}
      skin="default"
      onSkinChange={vi.fn()}
      customTheme={{}}
      onCustomThemeChange={vi.fn()}
      agentLabel="Anton"
      serverOnline={online}
      onStartServer={vi.fn()}
      onStopServer={vi.fn()}
      section={section}
      onSectionChange={onSectionChange}
      isSsoConnected={false}
      onSsoSignIn={vi.fn()}
      factoryProjects={[alpha, beta]}
      onOpenFactoryProject={onOpenFactoryProject}
      {...props}
    />
  );
  const { rerender } = render(view(serverOnline));
  return {
    onOpenFactoryProject,
    setServerOnline: (online) => rerender(view(online)),
    setSection: (id) => { section = id; rerender(view(serverOnline)); },
  };
}

const nav = () => screen.getByRole('navigation', { name: 'Settings sections' });

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.setItem('mindshub.code.enabled.v1', 'true');
  hostFlags.isWeb = false;
  account.token = '';
  hostFlags.terminal = true;
  routes.branchPrefix = null;
  resetFactoryVersionStoreForTests();
});

const factoryReads = () => vi.mocked(authFetch).mock.calls.filter(([url]) => String(url).endsWith('/factory/version'));

describe('SettingsView — the Factory group', () => {
  it('shows Work first under Factory, with the branch prefix the sidecar holds', async () => {
    routes.factory = async () => jsonRes({ factory_api_version: 1, branch: 'factory-m0', commit: null });
    routes.branchPrefix = async () => jsonRes({ branch_prefix: 'jdoe' });
    renderSettings({ section: 'factoryWork' });

    const pane = await screen.findByRole('region', { name: 'Work' });
    const items = within(nav()).getAllByRole('button').map((button) => button.textContent);
    expect(items.indexOf('Work')).toBe(items.indexOf('Agent') + 1);
    expect(items.indexOf('Kinds of work')).toBe(items.indexOf('Work') + 1);
    expect(items.indexOf('Projects')).toBe(items.indexOf('Kinds of work') + 1);
    expect(within(nav()).getByRole('button', { name: 'Work' })).toHaveAttribute('aria-current', 'page');
    expect(await within(pane).findByRole('textbox', { name: 'Branch prefix' })).toHaveValue('jdoe');
    expect(within(pane).getByRole('region', { name: 'Branches and agents' })).toBeInTheDocument();
  });

  it('keeps Work in the nav and says the sidecar has no Work settings when its branch prefix route answers 404', async () => {
    routes.factory = async () => jsonRes({ factory_api_version: 1, branch: 'factory-m0', commit: null });
    routes.branchPrefix = async () => jsonRes({ detail: 'Not Found' }, 404);
    renderSettings({ section: 'factoryWork' });

    const pane = await screen.findByRole('region', { name: 'Work' });
    expect(await within(pane).findByRole('note')).toHaveTextContent('This version of Cowork doesn’t have branch prefix settings yet.');
    expect(within(nav()).getByRole('button', { name: 'Work' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('textbox', { name: 'Branch prefix' })).toBeNull();
  });

  it('shows Projects, Notifications, Terminal, Records, Health and Standards and learning under Factory when the route answers, and opens the clicked project', async () => {
    routes.factory = async () => jsonRes({ factory_api_version: 1, branch: 'factory-m0', commit: null });
    const user = userEvent.setup();
    const { onOpenFactoryProject } = renderSettings({ section: 'factoryProjects' });

    const pane = await screen.findByRole('region', { name: 'Projects' });
    const items = within(nav()).getAllByRole('button').map((button) => button.textContent);
    expect(items.indexOf('Kinds of work')).toBe(items.indexOf('Work') + 1);
    expect(items.indexOf('Projects')).toBe(items.indexOf('Kinds of work') + 1);
    expect(items.indexOf('Notifications')).toBe(items.indexOf('Projects') + 1);
    expect(items.indexOf('Terminal')).toBe(items.indexOf('Notifications') + 1);
    expect(items.indexOf('Records')).toBe(items.indexOf('Terminal') + 1);
    expect(items.indexOf('Health')).toBe(items.indexOf('Records') + 1);
    expect(items.indexOf('Standards and learning')).toBe(items.indexOf('Health') + 1);
    expect(items.indexOf('Coding agent')).toBe(items.indexOf('Standards and learning') + 1);
    expect(within(nav()).getByText('Factory')).toBeInTheDocument();
    expect(within(nav()).getByRole('button', { name: 'Projects' })).toHaveAttribute('aria-current', 'page');

    await user.click(within(pane).getByRole('button', { name: 'Open Beta team' }));
    expect(onOpenFactoryProject).toHaveBeenCalledTimes(1);
    expect(onOpenFactoryProject).toHaveBeenCalledWith(beta);
  });

  it('opens Kinds of work on the requested project and routes its Skills action', async () => {
    routes.factory = async () => jsonRes({ factory_api_version: 3, branch: 'factory-m0', commit: null });
    const onOpenFactorySkills = vi.fn();
    renderSettings({ section: 'factoryKinds', factoryKindsProjectId: alpha.id, onOpenFactorySkills });
    const pane = await screen.findByRole('region', { name: 'Kinds of work' });
    expect(within(pane).getByText('alpha')).toBeVisible();
    expect(within(nav()).getByRole('button', { name: 'Kinds of work' })).toHaveAttribute('aria-current', 'page');
    await userEvent.click(within(pane).getByRole('button', { name: 'Edit in Skills' }));
    expect(onOpenFactorySkills).toHaveBeenCalledOnce();
  });

  it('opens the Notifications pane from Factory and reads the saved switches', async () => {
    routes.factory = async () => jsonRes({ factory_api_version: 3, branch: 'factory-m0', commit: null });
    const user = userEvent.setup();
    const onSectionChange = vi.fn();
    const { setSection } = renderSettings({ section: 'factoryProjects', onSectionChange });
    const button = await within(nav()).findByRole('button', { name: 'Notifications' });
    await user.click(button);
    expect(onSectionChange).toHaveBeenCalledWith('factoryNotifications');
    setSection('factoryNotifications');
    expect(within(nav()).getByRole('button', { name: 'Notifications' })).toHaveAttribute('aria-current', 'page');
    const pane = await screen.findByRole('region', { name: 'Notifications' });
    expect(await within(pane).findByRole('switch', { name: 'Something fails' })).not.toBeChecked();
    expect(within(pane).getAllByRole('switch')).toHaveLength(5);
  });

  it('opens the Records pane from Factory and lists the stores that still hold records', async () => {
    const part = (value) => btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    account.token = `${part({ alg: 'none' })}.${part({ sub: 'user-1' })}.sig`;
    routes.factory = async () => jsonRes({ factory_api_version: 3, branch: 'factory-m0', commit: null });
    const user = userEvent.setup();
    const onSectionChange = vi.fn();
    const { setSection } = renderSettings({ section: 'factoryNotifications', onSectionChange });
    await user.click(await within(nav()).findByRole('button', { name: 'Records' }));
    expect(onSectionChange).toHaveBeenCalledWith('factoryRecords');
    setSection('factoryRecords');
    expect(within(nav()).getByRole('button', { name: 'Records' })).toHaveAttribute('aria-current', 'page');
    const pane = await screen.findByRole('region', { name: 'Records' });
    expect(within(pane).getByRole('button', { name: 'Delete all records…' })).toBeEnabled();
    expect(await within(pane).findByText('Records Cowork can’t tie to an organization are still on this Mac.'))
      .toBeInTheDocument();
    expect(records.pending).toHaveBeenCalledTimes(1);
  });

  it('opens the Terminal pane from Factory with the login shell picked and Screen reader mode off', async () => {
    routes.factory = async () => jsonRes({ factory_api_version: 3, branch: 'factory-m0', commit: null });
    renderSettings({ section: 'factoryTerminal' });
    const pane = await screen.findByRole('region', { name: 'Terminal' });
    expect(await within(pane).findByText('Your terminal tabs')).toBeInTheDocument();
    expect(within(pane).getByText('A new tab opens your login shell. Pick another for new tabs.')).toBeInTheDocument();
    expect(within(pane).getByRole('combobox', { name: 'Default shell' })).toHaveTextContent('bash (your login shell)');
    expect(within(pane).getByRole('switch', { name: 'Screen reader mode' })).not.toBeChecked();
  });

  it('leaves Terminal out of the group on a desktop without terminal tabs', async () => {
    routes.factory = async () => jsonRes({ factory_api_version: 3, branch: 'factory-m0', commit: null });
    hostFlags.terminal = false;
    renderSettings({ section: 'factoryProjects' });
    await screen.findByRole('region', { name: 'Projects' });
    const items = within(nav()).getAllByRole('button').map((button) => button.textContent);
    expect(items).toContain('Notifications');
    expect(items).not.toContain('Terminal');
    expect(items.indexOf('Records')).toBe(items.indexOf('Notifications') + 1);
    expect(items.indexOf('Health')).toBe(items.indexOf('Records') + 1);
  });

  it('keeps Terminal usable while the local server is down', async () => {
    routes.factory = async () => jsonRes({ factory_api_version: 3, branch: 'factory-m0', commit: null });
    const { setServerOnline } = renderSettings({ section: 'factoryProjects' });
    await screen.findByRole('region', { name: 'Projects' });
    setServerOnline(false);
    expect(within(nav()).getByRole('button', { name: 'Terminal' })).not.toHaveAttribute('aria-disabled');
    expect(within(nav()).getByRole('button', { name: 'Notifications' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('hides the group on the 404 a cowork-server without Factory routes answers, and shows Updates for a Factory section', async () => {
    routes.factory = async () => jsonRes({ detail: 'Not Found' }, 404);
    renderSettings({ section: 'factoryProjects' });

    await waitFor(() => expect(authFetch).toHaveBeenCalled());
    await act(async () => {});
    expect(await screen.findByText('Current version')).toBeInTheDocument();
    expect(within(nav()).queryByText('Factory')).toBeNull();
    expect(within(nav()).queryByRole('button', { name: 'Work' })).toBeNull();
    expect(within(nav()).queryByRole('button', { name: 'Kinds of work' })).toBeNull();
    expect(within(nav()).queryByRole('button', { name: 'Projects' })).toBeNull();
    expect(within(nav()).queryByRole('button', { name: 'Health' })).toBeNull();
    expect(within(nav()).queryByRole('button', { name: 'Notifications' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Projects' })).toBeNull();
  });

  it('hides the group on a failed read, and shows Updates for a Factory section', async () => {
    routes.factory = async () => jsonRes({ detail: 'starting' }, 503);
    renderSettings({ section: 'factoryHealth' });

    await waitFor(() => expect(factoryReads()).toHaveLength(1));
    expect(await screen.findByText('Current version')).toBeInTheDocument();
    expect(within(nav()).queryByText('Factory')).toBeNull();
    expect(within(nav()).queryByRole('button', { name: 'Health' })).toBeNull();
    expect(within(nav()).queryByRole('button', { name: 'Notifications' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Factory health' })).toBeNull();
  });

  it('reads the route again when the service comes back, and then shows the group', async () => {
    /* On a section other than Updates, whose own /health reads also retry
       the Factory read, so only Settings' own read again can bring the group. */
    routes.factory = async () => jsonRes({ detail: 'starting' }, 503);
    const { setServerOnline } = renderSettings({ section: 'appearance', serverOnline: false });
    await waitFor(() => expect(factoryReads()).toHaveLength(1));
    await act(async () => {});
    expect(within(nav()).queryByText('Factory')).toBeNull();

    routes.factory = async () => jsonRes({ factory_api_version: 3, branch: 'factory-m0', commit: null });
    setServerOnline(true);

    expect(await within(nav()).findByText('Factory')).toBeInTheDocument();
    expect(within(nav()).getByRole('button', { name: 'Projects' })).toBeInTheDocument();
    expect(within(nav()).getByRole('button', { name: 'Health' })).toBeInTheDocument();
    expect(factoryReads()).toHaveLength(2);
  });

  it('never reads the route on web, where the group never shows', async () => {
    hostFlags.isWeb = true;
    routes.factory = async () => jsonRes({ factory_api_version: 3, branch: 'factory-m0', commit: null });
    renderSettings({ section: 'appearance' });

    expect(await screen.findByRole('navigation', { name: 'Settings sections' })).toBeInTheDocument();
    await act(async () => {});
    expect(factoryReads()).toEqual([]);
    expect(within(nav()).queryByText('Factory')).toBeNull();
  });
});
