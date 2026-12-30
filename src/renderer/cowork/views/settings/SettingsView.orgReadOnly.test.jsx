import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';

// A member of an organization can't change its model router, limits or Jev
// switches: the page shows them read-only instead of failing on Save.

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
import { transformSettingsRows, mergeRecommendedModels } from '../../lib/settingsTransform';
import { setOrgMode } from '../../../lib/orgMode';

// The image, video, music, voice-over and decision models sit under Show more (ENG-6108).
function renderOpen(ui) {
  const view = render(ui);
  const more = screen.queryByRole('button', { name: 'Show more' });
  if (more) fireEvent.click(more);
  return view;
}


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
  return renderOpen(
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

describe('org settings for a member', () => {
  it('shows the model router and limits read-only with the reason', () => {
    setOrgMode(true);
    renderSettings(settingsWith({ canManageOrg: false }));
    expect(screen.getAllByText('Only organization admins can change this.').length).toBeGreaterThan(0);
    const locked = screen.getAllByTestId('org-read-only');
    expect(locked.every((el) => el.querySelector('fieldset[disabled]'))).toBe(true);
  });

  it('leaves them editable for an admin', () => {
    setOrgMode(true);
    renderSettings(settingsWith({ canManageOrg: true }));
    expect(screen.queryByTestId('org-read-only')).toBeNull();
  });

  it('leaves them editable when the server does not say', () => {
    setOrgMode(true);
    renderSettings(settingsWith({}));
    expect(screen.queryByTestId('org-read-only')).toBeNull();
  });

  it('does not lock anything outside org mode, whatever the flag says', () => {
    setOrgMode(false);
    renderSettings(settingsWith({ canManageOrg: false }));
    expect(screen.queryByTestId('org-read-only')).toBeNull();
  });

  it('disables the controls but leaves the hint text readable', () => {
    setOrgMode(true);
    renderSettings(settingsWith({ canManageOrg: false }));
    for (const el of screen.getAllByTestId('org-read-only')) {
      expect(el.querySelector('fieldset[disabled]').children.length).toBeGreaterThan(0);
      expect(el.querySelector('[inert]')).toBeNull();
    }
  });

  it('keeps the personal image model editable for a member', () => {
    setOrgMode(true);
    renderSettings(settingsWith({
      canManageOrg: false,
      imageModels: ['img-a', 'img-b'],
      imageModel: 'img-a',
      modelEnabled: { mindshub_air: true, sonnet: true, 'img-a': true, 'img-b': true },
    }));
    const image = screen.getByText('Image model').closest('section, div');
    expect(image.closest('[data-testid="org-read-only"]')).toBeNull();
  });

  it('shows the notice once for the model router', () => {
    setOrgMode(true);
    renderSettings(settingsWith({ canManageOrg: false }));
    expect(screen.getAllByRole('note').length).toBeGreaterThan(0);
  });

  it('disables the limits and Jev switches, which a fieldset does not reach', () => {
    setOrgMode(true);
    renderSettings(settingsWith({ canManageOrg: false, jevDecisionsEnabled: true }));
    fireEvent.click(screen.getByText('Advanced Settings'));
    const switches = screen.getAllByRole('switch').filter((el) => /Limit|Jev/.test(el.getAttribute('aria-label') || ''));
    expect(switches.length).toBeGreaterThan(0);
    for (const el of switches) expect(el.hasAttribute('data-disabled') || el.getAttribute('aria-disabled') === 'true').toBe(true);
  });

  it('disables the budget fields and the no-limit checkbox for a member', () => {
    setOrgMode(true);
    renderSettings(settingsWith({ canManageOrg: false }));
    fireEvent.click(screen.getByText('Advanced Settings'));
    const fields = screen.getAllByRole('spinbutton');
    expect(fields.length).toBeGreaterThan(0);
    for (const el of fields) expect(el.disabled).toBe(true);
    for (const el of screen.queryAllByRole('checkbox')) {
      expect(el.hasAttribute('data-disabled') || el.getAttribute('aria-disabled') === 'true' || el.disabled).toBe(true);
    }
  });

  it('keeps the flag across a payload that omits it, and follows a change', () => {
    const base = settingsWith({ canManageOrg: false });
    expect(mergeRecommendedModels(base, {}).canManageOrg).toBe(false);
    expect(mergeRecommendedModels(base, { canManageOrg: true }).canManageOrg).toBe(true);
  });
});
