import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

/*
 * The desktop nav lists up to eleven sections. In a 720px window that is taller
 * than the modal, and the modal body clips its overflow, so the nav has to
 * scroll on its own or its last sections can't be reached. happy-dom does no
 * layout, so this pins the classes that make it scroll.
 */
vi.mock('../../../lib/buildTarget', () => ({ WEB_BUILD: false }));
vi.mock('../../api', () => ({
  fetchHealth: vi.fn(async () => ({})),
  validateSettings: vi.fn(async () => ({ ok: true })),
  revealSettingKey: vi.fn(async () => ''),
  fetchRecommendedModels: vi.fn(async () => ({})),
  testProviders: vi.fn(async () => ({})),
}));
vi.mock('../../../platform/host', () => ({
  host: { isWeb: false, isElectron: true, isMac: () => false, openExternal: vi.fn() },
  getVersionInfo: vi.fn(async () => ({ app: '', ui: null, source: 'bundled' })),
  isElectron: true, getAccessToken: vi.fn(async () => ''),
}));
vi.mock('../../lib/analytics', () => ({ resetDeviceIdentity: vi.fn(), trackBillingOpened: vi.fn() }));
vi.mock('../ChannelsView', () => ({ default: () => <div>Channels</div> }));

import SettingsView from './SettingsView';

it('lets the section nav scroll when it is taller than the modal', () => {
  render(<SettingsView
    settings={{ configReady: true }} setSetting={vi.fn()} onSave={vi.fn(async () => ({}))} theme="dark" skin="normal" customTheme={{}}
    onThemeChange={vi.fn()} onSkinChange={vi.fn()} onCustomThemeChange={vi.fn()}
    agentLabel="Cowork" serverOnline section="appearance" onSectionChange={vi.fn()}
  />);
  const nav = screen.getByRole('navigation');
  expect(nav).toHaveClass('min-h-0', 'overflow-y-auto');
});
