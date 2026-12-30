/* A provider with no key or URL is left out of Model Router's Provider dropdown: picking one
   saved a model the server then rejected, without naming the missing key (ENG-2396). */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';

const spies = vi.hoisted(() => ({ testProviders: vi.fn(async () => ({})) }));
vi.mock('../../api', () => ({
  fetchHealth: vi.fn(async () => ({})),
  validateSettings: vi.fn(async () => ({ ok: true })),
  revealSettingKey: vi.fn(async () => ''),
  fetchRecommendedModels: vi.fn(async () => ({})),
  testProviders: spies.testProviders,
}));

const hostMock = vi.hoisted(() => ({
  host: { isElectron: true, isWeb: false, isMac: () => false, openExternal: vi.fn() },
  getVersionInfo: vi.fn(async () => ({ app: '', ui: null, source: 'electron' })),
  isElectron: true,
  getAccessToken: vi.fn(async () => ''),
}));
vi.mock('../../../platform/host', () => hostMock);

const analyticsMock = vi.hoisted(() => ({
  trackSettingsOpened: vi.fn(), trackSettingsSectionViewed: vi.fn(), trackSettingsChanged: vi.fn(),
  resetDeviceIdentity: vi.fn(),
  trackBillingOpened: vi.fn(),
}));
vi.mock('../../lib/analytics', () => analyticsMock);
vi.mock('../ChannelsView', () => ({ default: () => <div data-testid="channels-stub" /> }));

import SettingsView from './SettingsView';

function Harness({ initialSettings }) {
  const [settings, setSettings] = useState(initialSettings);
  const setSetting = (key, value) => setSettings((s) => ({ ...s, [key]: value }));
  return (
    <SettingsView
      settings={settings}
      setSetting={setSetting}
      onSave={vi.fn(async () => {})}
      theme="dark"
      onThemeChange={vi.fn()}
      skin="default"
      onSkinChange={vi.fn()}
      customTheme={{}}
      onCustomThemeChange={vi.fn()}
      agentLabel="Anton"
      serverOnline
      section="agent"
      onSectionChange={vi.fn()}
    />
  );
}

const MINDS = { type: 'minds-cloud', apiKey: '***', mindsUrl: 'https://mdb.ai' };
const LOCAL = { type: 'openai-compatible', name: 'localhost:11434', baseUrl: 'http://localhost:11434/v1', apiKey: '' };
const OPENAI = { type: 'openai', apiKey: '' };

const settingsWith = (providers, over) => ({
  modelMode: 'custom',
  providers,
  providerTypeLabels: { 'minds-cloud': 'MindsHub', openai: 'OpenAI' },
  recommendedModels: { 'minds-cloud': ['air'], openai: ['gpt-5.5-mini'], 'openai-compatible': ['gemma'] },
  recommendedPair: { openai: ['gpt-5.5', 'gpt-5.5-mini', 'gpt-5.5-mini'] },
  planningProvider: 'openai-compatible',
  planningModel: 'gemma',
  codingProvider: 'openai-compatible',
  codingModel: 'gemma',
  providerStatus: {},
  providerStatusDetails: {},
  ...over,
});

const providerSelect = () => screen.queryByTitle(/provider.*coding|coding.*provider/i);
const offered = async (user) => {
  await user.click(providerSelect());
  return (await screen.findAllByRole('option')).map((o) => o.textContent);
};

describe('SettingsView: which providers a role can pick', () => {
  it('leaves out a provider added without a key', async () => {
    render(<Harness initialSettings={settingsWith([MINDS, LOCAL, OPENAI])} />);
    expect(await offered(userEvent.setup())).toEqual(['MindsHub', 'localhost:11434']);
  });

  it('offers a provider that has a key', async () => {
    render(<Harness initialSettings={settingsWith([MINDS, LOCAL, { ...OPENAI, apiKey: 'sk-test' }])} />);
    expect(await offered(userEvent.setup())).toEqual(['MindsHub', 'localhost:11434', 'OpenAI']);
  });

  it('leaves out a custom endpoint with no URL', async () => {
    const providers = [MINDS, { ...LOCAL, baseUrl: '' }, { ...OPENAI, apiKey: 'sk-test' }];
    render(<Harness initialSettings={settingsWith(providers, { codingProvider: 'openai', codingModel: 'gpt-5.5-mini' })} />);
    expect(await offered(userEvent.setup())).toEqual(['MindsHub', 'OpenAI']);
  });

  it('shows no dropdown when only one provider can run', () => {
    render(<Harness initialSettings={settingsWith([{ ...MINDS, apiKey: '' }, LOCAL, OPENAI])} />);
    expect(providerSelect()).toBeNull();
    expect(screen.getByTitle(/Pick the model used for coding/)).toHaveTextContent(/gemma/i);
  });

  it('shows no dropdown, and the warning, when no provider can run', () => {
    render(<Harness initialSettings={settingsWith([{ ...MINDS, apiKey: '' }, OPENAI])} />);
    expect(providerSelect()).toBeNull();
    expect(screen.getAllByText(/isn.t configured/).length).toBeGreaterThan(0);
  });
});
