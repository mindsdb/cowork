import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

// A saved model the org can't use keeps showing, with a line naming the model that runs instead.

vi.mock('../../api', () => ({
  fetchHealth: vi.fn(async () => ({ server_version: '0.1.0', anton_version: '0.1.0' })),
  validateSettings: vi.fn(async () => ({ ok: true })),
  revealSettingKey: vi.fn(async () => ''),
  fetchRecommendedModels: vi.fn(async () => ({})),
  testProviders: vi.fn(async () => ({ providerStatus: {}, providerStatusDetails: {} })),
}));
vi.mock('../../../platform/host', () => ({
  host: { isElectron: false, isWeb: true, isMac: () => false, openExternal: vi.fn() },
  getVersionInfo: vi.fn(async () => ({ app: '1.2.3', ui: null, source: 'bundled' })),
  isElectron: false,
  getAccessToken: vi.fn(async () => ''),
}));
vi.mock('../../lib/analytics', () => ({ trackSettingsOpened: vi.fn(), trackSettingsSectionViewed: vi.fn(), trackSettingsChanged: vi.fn(), resetDeviceIdentity: vi.fn() }));
vi.mock('../ChannelsView', () => ({ default: () => <div data-testid="channels-stub" /> }));

import SettingsView from './SettingsView';
import { transformSettingsRows } from '../../lib/settingsTransform';
import { setOrgMode } from '../../../lib/orgMode';

const row = (key, value) => ({ key, value, is_set: true, is_sensitive: false });
const settingsWith = (extra) => ({
  ...transformSettingsRows([row('model_mode', 'default'), row('limits_enabled', 'true'), row('max_tool_rounds', '100'), row('max_continuations', '5')]),
  providerTypeLabels: { 'minds-cloud': 'MindsHub' },
  recommendedPair: { 'minds-cloud': ['mindshub_air', 'mindshub_air', 'mindshub_air'] },
  recommendedModels: { 'minds-cloud': ['mindshub_air', 'sonnet'] },
  modelEnabled: { mindshub_air: true, sonnet: true },
  ...extra,
});

function renderSettings(settings) {
  return render(
    <SettingsView
      settings={settings}
      setSetting={vi.fn()}
      onSave={vi.fn()}
      theme="dark"
      onThemeChange={vi.fn()}
      skin="default"
      onSkinChange={vi.fn()}
      customTheme={{}}
      onCustomThemeChange={vi.fn()}
      agentLabel="Anton"
      serverOnline
      serverBusy={false}
      onStartServer={vi.fn()}
      onStopServer={vi.fn()}
      section="agent"
      onSectionChange={vi.fn()}
      isSsoConnected
      onSsoSignIn={vi.fn()}
      shellUpdate={null}
      onDownloadShellUpdate={vi.fn()}
    />,
  );
}

afterEach(() => {
  cleanup();
  setOrgMode(false);
});

const withPick = (extra) => settingsWith({
  ...transformSettingsRows([row('model_mode', 'custom'), row('planning_model', 'sonnet')]),
  modelEnabled: { mindshub_air: true, sonnet: false },
  recommendedModels: { 'minds-cloud': ['mindshub_air', 'sonnet'] },
  ...extra,
});

describe('a saved model that is unavailable', () => {
  it('says which model runs instead', () => {
    setOrgMode(true);
    renderSettings(withPick({ resolvedModels: { planning: 'mindshub_air', coding: 'mindshub_air', router: 'mindshub_air' } }));
    expect(screen.getAllByText(/Running on (MindsHub Air|mindshub_air) instead until this model is available/).length).toBeGreaterThan(0);
  });

  it('says nothing when the server does not report what runs', () => {
    setOrgMode(true);
    renderSettings(withPick({}));
    expect(screen.queryByText(/Running on .* instead/)).toBeNull();
  });

  it('says nothing when the saved model is the one that runs', () => {
    setOrgMode(true);
    renderSettings(withPick({ modelEnabled: { mindshub_air: true, sonnet: true }, resolvedModels: { planning: 'sonnet', coding: 'mindshub_air', router: 'mindshub_air' } }));
    expect(screen.queryByText(/Running on .* instead/)).toBeNull();
  });
});
