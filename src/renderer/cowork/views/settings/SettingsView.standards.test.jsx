import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

// Settings › Standards and learning sets Memory mode, the Agent section's
// setting, and Memory mode's line names Factory agents once the Factory
// sidecar answers.

vi.mock('../../api', () => ({
  BASE: 'http://127.0.0.1:26866/api/v1',
  fetchHealth: vi.fn(async () => ({})),
  validateSettings: vi.fn(async () => ({ ok: true })),
  revealSettingKey: vi.fn(async () => ''),
  fetchRecommendedModels: vi.fn(async () => ({})),
  testProviders: vi.fn(async () => ({})),
}));
vi.mock('../../../platform/host', () => ({
  host: { isElectron: true, isWeb: false, isMac: () => false, openExternal: vi.fn(), userTerminal: null, pickCodeFolder: vi.fn() },
  getVersionInfo: vi.fn(async () => ({ app: '', ui: null, source: 'electron' })),
  isElectron: true,
  getAccessToken: vi.fn(async () => ''),
}));
vi.mock('../../lib/analytics', () => ({ resetDeviceIdentity: vi.fn(), trackBillingOpened: vi.fn() }));
vi.mock('../ChannelsView', () => ({ default: () => <div data-testid="channels-stub" /> }));
vi.mock('../../factory/standards/standardsApi', async importOriginal => ({
  ...(await importOriginal()),
  listStandards: vi.fn(async () => ['coding', 'writing', 'review'].map(kind => ({
    kind, text: '', bytes: 0, source_name: null, version: null, updated_at: null, over_cap_on_disk: false,
  }))),
  readMemoryFolders: vi.fn(async () => ({ default: null, project: null, effective: null })),
}));

const version = vi.hoisted(() => ({ result: { kind: 'missing' } }));
vi.mock('../../factory/useFactoryVersion', async importOriginal => ({
  ...(await importOriginal()), useFactoryVersion: () => version,
}));
beforeEach(() => { version.result = { kind: 'version', version: '35', rule_cards: true }; });
import SettingsView from './SettingsView';

function renderSection(section, settings = { configReady: true }) {
  const onSave = vi.fn(async () => ({}));
  render(<SettingsView
    settings={settings} setSetting={vi.fn()} onSave={onSave} theme="dark" skin="default" customTheme={{}}
    onThemeChange={vi.fn()} onSkinChange={vi.fn()} onCustomThemeChange={vi.fn()}
    agentLabel="Anton" serverOnline section={section} onSectionChange={vi.fn()}
  />);
  return { onSave };
}

it('names Factory agents in Memory mode’s line once the Factory sidecar answers', () => {
  renderSection('agent');
  expect(screen.getByText('How Anton and Factory agents update long-term memory.')).toBeVisible();
});

it('keeps Memory mode’s line about the agent alone without Factory', () => {
  version.result = { kind: 'missing' };
  renderSection('agent');
  expect(screen.getByText('How Anton updates its long-term memory.')).toBeVisible();
});

it('saves Memory mode as soon as Save what agents learn changes', async () => {
  const { onSave } = renderSection('factoryStandards', { configReady: true, memoryMode: 'off' });
  const control = await screen.findByRole('group', { name: 'Save what agents learn' });
  expect(within(control).getByRole('button', { name: 'Disable long-term memory updates.' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(within(control).getByRole('button', { name: 'Copilot asks you to review each proposed memory change.' }));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ memoryMode: 'copilot' }));
});
