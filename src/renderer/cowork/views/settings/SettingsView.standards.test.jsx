import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

// Settings › Standards and learning sets Memory mode, the Agent section's
// setting, and Memory mode's line names Factory agents once the Factory
// sidecar answers. Both controls save Memory mode as soon as it changes, so
// each shows only a saved value.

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
vi.mock('../../lib/analytics', () => ({
  resetDeviceIdentity: vi.fn(), trackBillingOpened: vi.fn(),
  trackSettingsOpened: vi.fn(), trackSettingsSectionViewed: vi.fn(), trackSettingsChanged: vi.fn(),
}));
vi.mock('../ChannelsView', () => ({ default: () => <div data-testid="channels-stub" /> }));
vi.mock('../../factory/standards/standardsApi', async importOriginal => ({
  ...(await importOriginal()),
  listStandards: vi.fn(async () => ['coding', 'writing', 'review'].map(kind => ({
    kind, text: '', bytes: 0, source: null, source_name: null, version: null, updated_at: null,
    over_cap_on_disk: false, unreadable_on_disk: false,
  }))),
  readMemoryFolders: vi.fn(async () => ({ default: null, project: null, effective: null })),
}));

const version = vi.hoisted(() => ({ result: { kind: 'missing' } }));
vi.mock('../../factory/useFactoryVersion', async importOriginal => ({
  ...(await importOriginal()), useFactoryVersion: () => version,
}));
beforeEach(() => { version.result = { kind: 'version', version: '0123456789ab', markers: ['api-markers', 'factory-api-110'], branch: null, commit: null, rule_cards: true }; });
import { ask, snapshot } from '../../factory/inbox/inboxFixtures';
import SettingsView from './SettingsView';

/* Each mode's hint from a Factory sidecar that holds every proposal for
   review, the one beforeEach sets up. */
const AUTOPILOT = 'Proposed rules and lessons wait for your review.';
const COPILOT = 'Each proposed memory change waits for your review.';
const OFF = 'Disable long-term memory updates.';

/* Settings as App holds them: a save that succeeds becomes the saved value. */
function Settings({ section, initial, onSave, factoryInbox }) {
  const [settings, setSettings] = useState(initial);
  return <SettingsView
    settings={settings} setSetting={vi.fn()} theme="dark" skin="default" customTheme={{}}
    onSave={async (patch) => {
      await onSave(patch);
      setSettings((saved) => ({ ...saved, ...patch }));
      return {};
    }}
    onThemeChange={vi.fn()} onSkinChange={vi.fn()} onCustomThemeChange={vi.fn()}
    agentLabel="Anton" serverOnline section={section} onSectionChange={vi.fn()} factoryInbox={factoryInbox}
  />;
}

function renderSection(section, settings = { configReady: true }, factoryInbox = undefined) {
  const onSave = vi.fn(async () => ({}));
  const element = (next) => <Settings section={next} initial={settings} onSave={onSave} factoryInbox={factoryInbox} />;
  const view = render(element(section));
  return { onSave, show: (next) => view.rerender(element(next)) };
}

function option(group, name) {
  return within(screen.getByRole('group', { name: group })).getByRole('button', { name });
}

/* The save status a control shows beside itself. */
function statusBeside(group) {
  return within(screen.getByRole('group', { name: group }).parentElement).findByText('Saved');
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

it('shows Autopilot, the sidecar’s default, in Save what agents learn for a profile that never chose a Memory mode', async () => {
  renderSection('factoryStandards');
  await screen.findByRole('group', { name: 'Save what agents learn' });
  expect(option('Save what agents learn', AUTOPILOT)).toHaveAttribute('aria-pressed', 'true');
  expect(option('Save what agents learn', OFF)).toHaveAttribute('aria-pressed', 'false');
});

/* One gate picks the hints for both controls: only a sidecar that reports
   autopilot_saves gets the promise that Autopilot saves on its own. */
it.each([
  [true, 'Lessons and repository facts save on their own, each with its source. Rules wait for you.',
    'Every lesson, repository fact and rule waits on a card for you.', 'Agents read what is saved and save nothing new.'],
  [false, AUTOPILOT, COPILOT, OFF],
])('gives Save what agents learn the hints Memory mode shows in Agent (autopilot_saves: %s)', async (saves, autopilot, copilot, off) => {
  version.result = { kind: 'version', version: '0123456789ab', markers: ['api-markers', 'factory-api-110'], branch: null, commit: null, rule_cards: true, ...(saves && { autopilot_saves: true }) };
  const { show } = renderSection('factoryStandards', { configReady: true, memoryMode: 'autopilot' });
  await screen.findByRole('group', { name: 'Save what agents learn' });
  expect(option('Save what agents learn', autopilot)).toHaveAttribute('aria-pressed', 'true');
  expect(option('Save what agents learn', copilot)).toBeEnabled();
  expect(option('Save what agents learn', off)).toBeEnabled();
  expect(screen.getByText(autopilot, { selector: 'p' })).toBeVisible();
  if (!saves) expect(screen.queryByText(/save on their own/)).toBeNull();

  show('agent');
  expect(option('Memory mode', autopilot)).toHaveAttribute('aria-pressed', 'true');
  expect(option('Memory mode', copilot)).toBeEnabled();
  expect(option('Memory mode', off)).toBeEnabled();
});

it('keeps the Copilot a profile picked in Save what agents learn', async () => {
  renderSection('factoryStandards', { configReady: true, memoryMode: 'copilot' });
  await screen.findByRole('group', { name: 'Save what agents learn' });
  expect(option('Save what agents learn', COPILOT)).toHaveAttribute('aria-pressed', 'true');
  expect(option('Save what agents learn', OFF)).toHaveAttribute('aria-pressed', 'false');
});

it('saves Memory mode as soon as Save what agents learn changes, with its status beside the control', async () => {
  const { onSave, show } = renderSection('factoryStandards', { configReady: true, memoryMode: 'off' });
  const control = await screen.findByRole('group', { name: 'Save what agents learn' });
  expect(within(control).getByRole('button', { name: OFF })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(within(control).getByRole('button', { name: COPILOT }));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ memoryMode: 'copilot' }));
  expect(await statusBeside('Save what agents learn')).toBeVisible();
  expect(screen.getByRole('heading', { level: 4, name: 'Save what agents learn' })).toBeVisible();

  show('agent');
  expect(option('Memory mode', COPILOT)).toHaveAttribute('aria-pressed', 'true');
});

it('saves a Memory mode change in Agent at once, and Save what agents learn shows it', async () => {
  const { onSave, show } = renderSection('agent', { configReady: true, memoryMode: 'off' });
  fireEvent.click(option('Memory mode', COPILOT));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ memoryMode: 'copilot' }));
  expect(await statusBeside('Memory mode')).toBeVisible();

  show('factoryStandards');
  await screen.findByRole('group', { name: 'Save what agents learn' });
  expect(option('Save what agents learn', COPILOT)).toHaveAttribute('aria-pressed', 'true');
});

it('shows a standard’s open "changed outside Cowork" card under its row', async () => {
  const card = ask('std-coding', {
    kind: 'memory_change', storeEpoch: 1,
    memory_change: { slot: 'coding', scope: 'standards', external_version_id: '5', diff: '', initial_snapshot: false },
  });
  const factoryInbox = { asks: [card], answer: vi.fn(async () => {}), load: { snapshot: snapshot({ epoch: 1 }), retry: vi.fn() } };
  renderSection('factoryStandards', { configReady: true }, factoryInbox);
  const coding = (await screen.findByRole('heading', { name: 'Coding standards' })).closest('.factory-standards__row');
  expect(within(coding).getByRole('heading', { name: 'Your coding standards changed outside Cowork' })).toBeVisible();
});
