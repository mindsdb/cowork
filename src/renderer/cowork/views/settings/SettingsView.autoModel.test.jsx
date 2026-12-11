/* MindsHub's smart router `auto` suits the planning role only: Settings offers
   it there, first, and hides it from the coding role, which runs one fixed model. */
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

const settingsWith = (over) => ({
  modelMode: 'default',
  providers: [{ type: 'minds-cloud', apiKey: '***', mindsUrl: 'https://mdb.ai' }],
  providerTypeLabels: { 'minds-cloud': 'MindsHub' },
  recommendedModels: { 'minds-cloud': ['gpt-5.6-sol', 'air', 'auto'] },
  modelLabels: { 'gpt-5.6-sol': 'GPT-5.6 Sol', air: 'MindsHub Air', auto: 'Auto' },
  modelProviders: { auto: 'mindshub' },
  routerModels: ['auto'],
  modelEnabled: { 'gpt-5.6-sol': true, air: true, auto: true },
  planningProvider: 'minds-cloud',
  planningModel: 'gpt-5.6-sol',
  providerStatus: { 'minds-cloud': 'ok' },
  providerStatusDetails: {},
  ...over,
});

describe('SettingsView: the Auto router model', () => {
  it('lists Auto first in the planning picker, with its description', async () => {
    const user = userEvent.setup();
    render(<Harness initialSettings={settingsWith({ modelMode: 'custom' })} />);
    await user.click(screen.getByTitle(/Pick the model used for planning/));
    const rows = await screen.findAllByRole('option');
    expect(rows[0]).toHaveTextContent(/^Auto$/);
    expect(rows[0]).toHaveAttribute('aria-description', 'Picks the best model for each task');
  });

  it('leaves Auto out of the coding picker', async () => {
    const user = userEvent.setup();
    render(<Harness initialSettings={settingsWith({ modelMode: 'custom' })} />);
    await user.click(screen.getByTitle(/Pick the model used for coding/));
    await screen.findByRole('option', { name: /GPT-5\.6 Sol/ });
    expect(screen.queryByRole('option', { name: /^Auto/ })).toBeNull();
  });

  it('leaves Auto out of the routing and summarization picker', async () => {
    const user = userEvent.setup();
    render(<Harness initialSettings={settingsWith({ modelMode: 'custom' })} />);
    await user.click(screen.getByTitle(/Pick the model used for router/));
    await screen.findByRole('option', { name: /GPT-5\.6 Sol/ });
    expect(screen.queryByRole('option', { name: /^Auto/ })).toBeNull();
  });

  it('never shows Auto as the planning default when nothing is picked', () => {
    render(<Harness initialSettings={settingsWith({
      modelMode: 'custom',
      planningModel: '',
      recommendedModels: { 'minds-cloud': ['auto', 'gpt-5.6-sol', 'air'] },
    })} />);
    expect(screen.getByTitle(/Pick the model used for planning/)).toHaveTextContent('GPT-5.6 Sol');
  });

  it('never seeds Auto when the planning row switches provider', async () => {
    const user = userEvent.setup();
    render(<Harness initialSettings={settingsWith({
      modelMode: 'custom',
      providers: [
        { type: 'minds-cloud', apiKey: '***', mindsUrl: 'https://mdb.ai' },
        { type: 'openai', apiKey: '***' },
      ],
      providerTypeLabels: { 'minds-cloud': 'MindsHub', openai: 'OpenAI' },
      recommendedModels: { 'minds-cloud': ['auto', 'gpt-5.6-sol', 'air'], openai: ['gpt-5'] },
      planningProvider: 'openai',
      planningModel: 'gpt-5',
      providerStatus: { 'minds-cloud': 'ok', openai: 'ok' },
    })} />);
    await user.click(screen.getByTitle(/Choose which provider powers the planning role/));
    await user.click(await screen.findByRole('option', { name: 'MindsHub' }));
    expect(screen.getByTitle(/Pick the model used for planning/)).toHaveTextContent('GPT-5.6 Sol');
  });
});
