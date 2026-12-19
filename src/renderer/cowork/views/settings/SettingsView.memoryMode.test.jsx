import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

// With no memory mode saved, the Memory mode control shows Autopilot, the
// server's default, rather than claiming memory is off.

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
vi.mock('../../lib/analytics', () => ({
  resetDeviceIdentity: vi.fn(), trackBillingOpened: vi.fn(),
  trackSettingsOpened: vi.fn(), trackSettingsSectionViewed: vi.fn(), trackSettingsChanged: vi.fn(),
}));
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

it('selects Autopilot when no memory mode is saved', () => {
  renderAgentSection({ configReady: true });
  expect(memoryModeOption(AUTOPILOT)).toHaveAttribute('aria-pressed', 'true');
  expect(memoryModeOption(OFF)).toHaveAttribute('aria-pressed', 'false');
});

it('shows a saved memory mode as it is', () => {
  renderAgentSection({ configReady: true, memoryMode: 'copilot' });
  expect(memoryModeOption(COPILOT)).toHaveAttribute('aria-pressed', 'true');
  expect(memoryModeOption(OFF)).toHaveAttribute('aria-pressed', 'false');
});

it.each([null, { kind: 'failed' }, { kind: 'version', version: '0123456789ab', markers: ['api-markers', 'factory-api-110'], branch: null, commit: null }])(
  'keeps Off available until the sidecar reports memory rule cards (%j)', result => {
    version.result = result;
    renderAgentSection({ configReady: true, memoryMode: 'off' });
    const [auto, copilot, off] = within(screen.getByRole('group', { name: 'Memory mode' })).getAllByRole('button');
    expect(auto).toBeDisabled();
    expect(copilot).toBeDisabled();
    expect(off).toBeEnabled();
    fireEvent.click(copilot);
    expect(off).toHaveAttribute('aria-pressed', 'true');
  },
);

it('offers all modes once the Factory sidecar can review rules and shows the Autopilot default', () => {
  version.result = { kind: 'version', version: '0123456789ab', markers: ['api-markers', 'factory-api-110'], branch: null, commit: null, rule_cards: true };
  renderAgentSection({ configReady: true });
  const [auto, copilot, off] = within(screen.getByRole('group', { name: 'Memory mode' })).getAllByRole('button');
  expect(auto).toHaveAttribute('aria-pressed', 'true');
  expect(off).toBeEnabled();
  fireEvent.click(copilot);
  expect(copilot).toHaveAttribute('aria-pressed', 'true');
});

it('says what each mode does for Factory agents once the Factory sidecar says it saves under Autopilot', () => {
  version.result = { kind: 'version', version: '0123456789ab', markers: ['api-markers', 'factory-api-110'], branch: null, commit: null, rule_cards: true, autopilot_saves: true };
  renderAgentSection({ configReady: true, memoryMode: 'autopilot' });
  expect(memoryModeOption('Lessons and repository facts save on their own, each with its source. Rules wait for you.'))
    .toHaveAttribute('aria-pressed', 'true');
  expect(memoryModeOption('Every lesson, repository fact and rule waits on a card for you.')).toBeEnabled();
  expect(memoryModeOption('Agents read what is saved and save nothing new.')).toBeEnabled();
});

/* A Factory sidecar without autopilot_saves holds every proposal for review in either mode, so Settings promises
   no save it won't make. */
it('promises no Autopilot save from a Factory sidecar that holds every proposal for review', () => {
  version.result = { kind: 'version', version: '0123456789ab', markers: ['api-markers', 'factory-api-110'], branch: null, commit: null, rule_cards: true };
  renderAgentSection({ configReady: true, memoryMode: 'autopilot' });
  expect(memoryModeOption('Proposed rules and lessons wait for your review.')).toHaveAttribute('aria-pressed', 'true');
  expect(memoryModeOption('Each proposed memory change waits for your review.')).toBeEnabled();
  expect(memoryModeOption(OFF)).toBeEnabled();
  expect(screen.queryByRole('button', { name: /save on their own/ })).toBeNull();
});
