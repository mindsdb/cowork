import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';

// A hosted organization runs every turn on MindsHub with a key minted for the
// turn, so it stores no MindsHub key. Rows naming another provider (written
// through the settings API) used to win the Agent page: the keyless MindsHub
// card read as unconfigured, the OpenAI-compatible card (it has a base URL)
// read as configured, and every role displayed it, whatever was saved.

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

// What GET /settings serves an organization after the API writes in the
// ticket's repro, plus the MindsHub catalog the page merges in.
const catalog = {
  providerTypeLabels: { 'minds-cloud': 'MindsHub', 'openai-compatible': 'OpenAI-compatible' },
  recommendedPair: { 'minds-cloud': ['mindshub_air', 'mindshub_air', 'mindshub_air'] },
  recommendedModels: { 'minds-cloud': ['mindshub_air', 'sonnet'] },
  modelEnabled: { mindshub_air: true, sonnet: true },
};
const stuckSettings = () => ({
  ...transformSettingsRows([
    row('model_mode', 'custom'),
    row('openai_base_url', 'https://api.openai.com/v1'),
    row('planning_provider', 'openai_compatible'),
    row('planning_model', 'gpt-4o-mini'),
    row('router_provider', 'openai_compatible'),
    row('router_model', 'gpt-4o-mini'),
    row('coding_provider', 'openai_compatible'),
  ]),
  ...catalog,
});

function Harness({ initial, onSave, ssoConnected = true }) {
  const [settings, setSettings] = useState(initial);
  const setSetting = (key, value) => setSettings((s) => ({ ...s, [key]: value }));
  return (
    <SettingsView
      settings={settings}
      setSetting={setSetting}
      onSave={onSave}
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
      isSsoConnected={ssoConnected}
      onSsoSignIn={vi.fn()}
      shellUpdate={null}
      onDownloadShellUpdate={vi.fn()}
    />
  );
}

async function save(initial) {
  const onSave = vi.fn(async () => {});
  const user = userEvent.setup();
  render(<Harness initial={initial} onSave={onSave} />);
  await user.click(screen.getByLabelText('Act first, ask later'));
  await user.click(await screen.findByRole('button', { name: /save settings/i }));
  expect(onSave).toHaveBeenCalledTimes(1);
  return onSave.mock.calls[0][0];
}

afterEach(() => {
  cleanup();
  setOrgMode(false);
});

describe('Agent settings in a hosted organization', () => {
  it('shows MindsHub on every role when stored rows name an own endpoint', () => {
    setOrgMode(true);
    const { container } = render(<Harness initial={stuckSettings()} onSave={vi.fn()} />);
    // Before the fix each role read "Provider: api.openai.com" with a warning
    // pointing at an LLM Providers section Web doesn't have.
    expect(container.textContent).not.toMatch(/api\.openai\.com/);
    expect(container.textContent).not.toMatch(/failed its last test|isn't configured|LLM Providers above/);
    expect(screen.getByText('Planning model')).toBeInTheDocument();
  });

  it('saves MindsHub over the own endpoint, and MindsHub is still shown after a reload', async () => {
    setOrgMode(true);
    const patch = await save(stuckSettings());
    expect(patch.planningProvider).toBe('minds-cloud');
    expect(patch.codingProvider).toBe('minds-cloud');
    expect(patch.routerProvider).toBe('minds-cloud');
    // The own endpoint's model ids would not run on MindsHub: cleared, so the
    // server's default for each role governs.
    expect(patch.planningModel).toBeNull();
    expect(patch.routerModel).toBeNull();

    cleanup();
    // Reload: the server serves what was saved, the base URL row included.
    const reloaded = { ...stuckSettings(), ...patch, planningModel: '', routerModel: '' };
    const { container } = render(<Harness initial={reloaded} onSave={vi.fn()} />);
    expect(container.textContent).not.toMatch(/api\.openai\.com/);
  });

  it("doesn't send a failed MindsHub check to a providers section Web doesn't have", () => {
    setOrgMode(true);
    const failed = { ...stuckSettings(), providerStatus: { 'minds-cloud': 'fail' } };
    const { container } = render(<Harness initial={failed} onSave={vi.fn()} />);
    expect(container.textContent).toMatch(/MindsHub failed its last test\. Try again in a moment\./);
    expect(container.textContent).not.toMatch(/LLM Providers above/);
  });

  it('drops a stored override naming another provider when a MindsHub model is picked', async () => {
    setOrgMode(true);
    const withOverride = {
      ...transformSettingsRows([
        row('model_mode', 'custom'),
        row('planning_provider', 'minds_cloud'),
        row('coding_provider', 'openai_compatible'),
        row('openai_base_url', 'https://api.openai.com/v1'),
        row('model_overrides', JSON.stringify({ coding: { providerType: 'openai-compatible', model: 'gpt-4o-mini' } })),
      ]),
      ...catalog,
    };
    const onSave = vi.fn(async () => {});
    const user = userEvent.setup();
    render(<Harness initial={withOverride} onSave={onSave} />);
    await user.click(screen.getAllByTitle(/model/i).find((el) => el.tagName === 'BUTTON' || el.getAttribute('role') === 'combobox'));
    await user.click(await screen.findByRole('option', { name: /sonnet/i }));
    await user.click(await screen.findByRole('button', { name: /save settings/i }));
    const patch = onSave.mock.calls[0][0];
    expect(patch.planningModel).toBe('sonnet');
    // Only MindsHub may be named, or the server refuses the whole save.
    const named = Object.values(patch.modelOverrides || {}).map((o) => o.providerType);
    expect(named).toContain('minds-cloud');
    expect(named.every((p) => p === 'minds-cloud')).toBe(true);
  });

  it("doesn't call MindsHub unconfigured while sign-in state is still loading", () => {
    setOrgMode(true);
    const { container } = render(<Harness initial={stuckSettings()} onSave={vi.fn()} ssoConnected={false} />);
    expect(container.textContent).not.toMatch(/isn't configured|LLM Providers above/);
  });

  it('keeps a MindsHub model the organization picked in custom mode', async () => {
    setOrgMode(true);
    const picked = {
      ...stuckSettings(),
      planningProvider: 'minds-cloud',
      planningModel: 'sonnet',
      codingProvider: 'minds-cloud',
      routerProvider: 'minds-cloud',
      routerModel: '',
    };
    const patch = await save(picked);
    expect(patch.planningModel).toBeUndefined();
    expect(patch.planningProvider).toBeUndefined();
  });
});

describe('Agent settings outside a hosted organization (Desktop)', () => {
  it('keeps a stored override naming another provider on an unrelated save', async () => {
    const withOverride = {
      ...transformSettingsRows([
        row('openai_base_url', 'https://api.openai.com/v1'),
        row('coding_provider', 'openai_compatible'),
        row('model_overrides', JSON.stringify({ coding: { providerType: 'openai-compatible', model: 'gpt-4o-mini' } })),
      ]),
      ...catalog,
    };
    const patch = await save(withOverride);
    expect(patch.modelOverrides).toBeUndefined();
  });

  it('still shows and keeps the configured own endpoint', async () => {
    const { container } = render(<Harness initial={stuckSettings()} onSave={vi.fn()} />);
    expect(container.textContent).toMatch(/Provider:api\.openai\.com/);
    cleanup();

    const patch = await save(stuckSettings());
    expect(patch.planningProvider).toBeUndefined();
    expect(patch.codingProvider).toBeUndefined();
    expect(patch.routerProvider).toBeUndefined();
  });
});
