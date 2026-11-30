import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

/* The desktop names MindsHub on the browser's model-provider line while the
   app is signed in to it. */
vi.mock('../../../lib/buildTarget', () => ({ WEB_BUILD: false }));
vi.mock('../../api', () => ({
  fetchHealth: vi.fn(async () => ({})),
  validateSettings: vi.fn(async () => ({ ok: true })),
  revealSettingKey: vi.fn(async () => ''),
  fetchRecommendedModels: vi.fn(async () => ({})),
  testProviders: vi.fn(async () => ({})),
  fetchBrowseStatus: vi.fn(async () => ({ enabled: true, available: true, status: 'running' })),
  signOutOfBrowserSites: vi.fn(),
  updateSettings: vi.fn(async () => ({})),
}));
vi.mock('../../../platform/host', () => ({
  host: {
    isWeb: false, isElectron: true, supportsInAppBrowser: true, isMac: () => false, openExternal: vi.fn(),
    inAppBrowser: { clearData: vi.fn(async () => ({ ok: true })) },
    getUsageEventsPref: vi.fn(async () => null),
    setUsageEventsPref: vi.fn(async () => true),
  },
  onInAppBrowserRegistered: () => () => {},
  getVersionInfo: vi.fn(async () => ({ app: '', ui: null, source: 'bundled' })),
  isElectron: true, getAccessToken: vi.fn(async () => ''),
}));
vi.mock('../../lib/analytics', () => ({ resetDeviceIdentity: vi.fn(), trackBillingOpened: vi.fn() }));
vi.mock('../ChannelsView', () => ({ default: () => <div>Channels</div> }));

import SettingsView from './SettingsView';
import { pageContentLine } from './BrowserSettingsSection';
import { fetchBrowseStatus } from '../../api';

function renderSettings(isSsoConnected) {
  return render(<SettingsView
    settings={{ configReady: true }} setSetting={vi.fn()} onSave={vi.fn(async () => ({}))} theme="dark" skin="normal" customTheme={{}}
    onThemeChange={vi.fn()} onSkinChange={vi.fn()} onCustomThemeChange={vi.fn()}
    agentLabel="Cowork" serverOnline section="agent" onSectionChange={vi.fn()} isSsoConnected={isSsoConnected}
  />);
}

it.each([
  ['names MindsHub while the app is signed in to it', true],
  ['names no provider while the app is signed out', false],
])('the browser group %s', async (_case, signedIn) => {
  renderSettings(signedIn);
  // On the browser switch, on hover.
  await userEvent.hover(await screen.findByRole('switch', { name: 'Browser mode' }));
  expect(await screen.findByText(pageContentLine('Cowork', { signedInToMindsHub: signedIn }))).toBeInTheDocument();
});

it.each([
  ['shows Voice when MindsHub is the LLM provider', 'minds-cloud', true],
  ['shows Voice when no provider is set (MindsHub by default)', undefined, true],
  ['hides Voice with another LLM provider', 'anthropic', false],
])('Settings %s', async (_case, planningProvider, shown) => {
  render(<SettingsView
    settings={{ configReady: true, planningProvider }} setSetting={vi.fn()} onSave={vi.fn(async () => ({}))} theme="dark" skin="normal" customTheme={{}}
    onThemeChange={vi.fn()} onSkinChange={vi.fn()} onCustomThemeChange={vi.fn()}
    agentLabel="Cowork" serverOnline section="agent" onSectionChange={vi.fn()} isSsoConnected={false}
  />);
  await screen.findByRole('switch', { name: 'Browser mode' });
  if (shown) expect(screen.getByRole('switch', { name: 'Voice agent' })).toBeInTheDocument();
  else expect(screen.queryByRole('switch', { name: 'Voice agent' })).not.toBeInTheDocument();
});

/* The decision model's fields reach the server when the form saves, and App
   then hands Settings the saved settings. The browser group asks the status
   again on that, as App's + menu hook does, so it names the model the server
   uses from then on. */
it('asks the browse status again once a saved decision model reaches Settings', async () => {
  const view = (settings) => (
    <SettingsView
      settings={settings} setSetting={vi.fn()} onSave={vi.fn(async () => ({}))} theme="dark" skin="normal" customTheme={{}}
      onThemeChange={vi.fn()} onSkinChange={vi.fn()} onCustomThemeChange={vi.fn()}
      agentLabel="Cowork" serverOnline section="agent" onSectionChange={vi.fn()} isSsoConnected={false}
    />
  );
  const { rerender } = render(view({ configReady: true }));
  await screen.findByRole('switch', { name: 'Browser mode' });
  const reads = fetchBrowseStatus.mock.calls.length;
  rerender(view({ configReady: true, decisionModelUrl: 'https://decide.example.test/d', decisionModelApiKey: '***' }));
  await waitFor(() => expect(fetchBrowseStatus.mock.calls.length).toBe(reads + 1));
});
