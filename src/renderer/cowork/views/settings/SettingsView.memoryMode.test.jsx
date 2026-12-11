import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

// With no memory mode saved, the Memory mode control shows Off, the server's
// default, rather than claiming Autopilot is on.

vi.mock('../../api', () => ({
  BASE: 'http://127.0.0.1:26866/api/v1',
  fetchHealth: vi.fn(async () => ({})),
  validateSettings: vi.fn(async () => ({ ok: true })),
  revealSettingKey: vi.fn(async () => ''),
  fetchRecommendedModels: vi.fn(async () => ({})),
  testProviders: vi.fn(async () => ({})),
}));
vi.mock('../../../platform/host', () => ({
  host: { isElectron: true, isWeb: false, isMac: () => false, openExternal: vi.fn() },
  getVersionInfo: vi.fn(async () => ({ app: '', ui: null, source: 'electron' })),
  isElectron: true,
  getAccessToken: vi.fn(async () => ''),
}));
vi.mock('../../lib/analytics', () => ({ resetDeviceIdentity: vi.fn(), trackBillingOpened: vi.fn() }));
vi.mock('../ChannelsView', () => ({ default: () => <div data-testid="channels-stub" /> }));

const version = vi.hoisted(() => ({ result: { kind: 'missing' } }));
vi.mock('../../factory/useFactoryVersion', async importOriginal => ({
  ...(await importOriginal()), useFactoryVersion: () => version,
}));
beforeEach(() => { version.result = { kind: 'missing' }; });
import SettingsView from './SettingsView';

function renderAgentSection(settings) {
  return render(<SettingsView
    settings={settings} setSetting={vi.fn()} onSave={vi.fn(async () => ({}))} theme="dark" skin="default" customTheme={{}}
    onThemeChange={vi.fn()} onSkinChange={vi.fn()} onCustomThemeChange={vi.fn()}
    agentLabel="Anton" serverOnline section="agent" onSectionChange={vi.fn()}
  />);
}

// Each option's accessible name is its hint (ToggleGroup labels by `title`).
const OFF = 'Disable long-term memory updates.';
const AUTOPILOT = 'Anton updates long-term memory automatically.';
const COPILOT = 'Anton suggests memory updates for you to confirm.';

function memoryModeOption(name) {
  return within(screen.getByRole('group', { name: 'Memory mode' })).getByRole('button', { name });
}

it('selects Off when no memory mode is saved', () => {
  renderAgentSection({ configReady: true });
  expect(memoryModeOption(OFF)).toHaveAttribute('aria-pressed', 'true');
  expect(memoryModeOption(AUTOPILOT)).toHaveAttribute('aria-pressed', 'false');
});

it('shows a saved memory mode as it is', () => {
  renderAgentSection({ configReady: true, memoryMode: 'copilot' });
  expect(memoryModeOption(COPILOT)).toHaveAttribute('aria-pressed', 'true');
  expect(memoryModeOption(OFF)).toHaveAttribute('aria-pressed', 'false');
});

it.each([null, { kind: 'failed' }, { kind: 'version', version: '0123456789ab', markers: ['api-markers', 'factory-api-110'], branch: null, commit: null }])(
  'keeps Off available until the sidecar reports memory rule cards (%j)', result => {
    version.result = result;
    renderAgentSection({ configReady: true });
    const [auto, copilot, off] = within(screen.getByRole('group', { name: 'Memory mode' })).getAllByRole('button');
    expect(auto).toBeDisabled();
    expect(copilot).toBeDisabled();
    expect(off).toBeEnabled();
    fireEvent.click(copilot);
    expect(off).toHaveAttribute('aria-pressed', 'true');
  },
);

it('offers all modes once the Factory sidecar can review rules and preserves the Off default', () => {
  version.result = { kind: 'version', version: '0123456789ab', markers: ['api-markers', 'factory-api-110'], branch: null, commit: null, rule_cards: true };
  renderAgentSection({ configReady: true });
  const [auto, copilot, off] = within(screen.getByRole('group', { name: 'Memory mode' })).getAllByRole('button');
  expect(off).toHaveAttribute('aria-pressed', 'true');
  expect(auto).toBeEnabled();
  fireEvent.click(copilot);
  expect(copilot).toHaveAttribute('aria-pressed', 'true');
});

it('says what each mode does for Factory agents once the Factory sidecar answers', () => {
  version.result = { kind: 'version', version: '0123456789ab', markers: ['api-markers', 'factory-api-110'], branch: null, commit: null, rule_cards: true };
  renderAgentSection({ configReady: true, memoryMode: 'autopilot' });
  expect(memoryModeOption('Lessons and repository facts save on their own, each with its source. Rules wait for you.'))
    .toHaveAttribute('aria-pressed', 'true');
  expect(memoryModeOption('Every lesson, repository fact and rule waits on a card for you.')).toBeEnabled();
  expect(memoryModeOption('Agents read what is saved and save nothing new.')).toBeEnabled();
});
