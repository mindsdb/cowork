/* The Video model row (ENG-6075): the model video clips run on, from the
   providers' video models only, and the profile a new clip starts from. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { setOrgMode } from '../../../lib/orgMode';

vi.mock('../../api', () => ({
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
  trackSettingsOpened: vi.fn(), trackSettingsSectionViewed: vi.fn(), trackSettingsChanged: vi.fn(),
  resetDeviceIdentity: vi.fn(),
  trackBillingOpened: vi.fn(),
}));
vi.mock('../ChannelsView', () => ({ default: () => <div data-testid="channels-stub" /> }));

import SettingsView from './SettingsView';
import { mergeRecommendedModels } from '../../lib/settingsTransform';

const MUSE = 'aurora-video-1';
const REEL = 'reel-video-1';

function Harness({ initialSettings, onSave }) {
  const [settings, setSettings] = useState(initialSettings);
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
      section="agent"
      onSectionChange={vi.fn()}
    />
  );
}

const settingsWith = (over = {}, rec = {}) => {
  const base = {
    modelMode: 'default',
    providers: [{ type: 'minds-cloud', apiKey: '***', mindsUrl: 'https://mdb.ai' }],
    providerTypeLabels: { 'minds-cloud': 'MindsHub' },
    providerStatus: { 'minds-cloud': 'ok' },
    providerStatusDetails: {},
    planningProvider: 'minds-cloud',
    planningModel: 'sonnet',
    codingProvider: 'minds-cloud',
    codingModel: 'sonnet',
    ...over,
  };
  return {
    ...base,
    ...mergeRecommendedModels(base, {
      recommendedModels: { 'minds-cloud': ['sonnet', MUSE] },
      recommendedPair: { 'minds-cloud': ['sonnet', 'sonnet', 'sonnet'] },
      modelLabels: { sonnet: 'Claude Sonnet 5', [MUSE]: 'Aurora Video 1', [REEL]: 'Reel Video 1' },
      modelProviders: { sonnet: 'anthropic', [MUSE]: 'acme', [REEL]: 'globex' },
      videoModels: [MUSE, REEL],
      videoModelDefault: MUSE,
      ...rec,
    }),
  };
};

const videoPicker = () => screen.getByTitle('Pick the model used to generate video clips.');
const optionNames = () => screen.getAllByRole('option').map((o) => o.textContent);

let onSave;
beforeEach(() => {
  onSave = vi.fn(async () => {});
  setOrgMode(false);
});

describe('SettingsView: Video model and profile (ENG-6075)', () => {
  it('lists only the video models the providers offer, and the catalog default', async () => {
    const user = userEvent.setup();
    render(<Harness initialSettings={settingsWith()} onSave={onSave} />);
    expect(screen.getByText('Video model')).toBeInTheDocument();
    expect(videoPicker()).toHaveTextContent('Aurora Video 1');
    await user.click(videoPicker());
    const names = optionNames();
    expect(names.some((n) => n.includes('Reel Video 1'))).toBe(true);
    expect(names.some((n) => /Claude/.test(n))).toBe(false);
  });

  it('starts from the defaults, says it is billed per second, and saves a changed profile', async () => {
    const user = userEvent.setup();
    render(<Harness initialSettings={settingsWith()} onSave={onSave} />);
    const duration = screen.getByRole('spinbutton', { name: 'Default duration (seconds)' });
    expect(duration).toHaveValue(10);
    expect(duration).toHaveAttribute('min', '4');
    expect(duration).toHaveAttribute('max', '30');
    expect(screen.getAllByText(/billed per second/).length).toBeGreaterThan(0);
    fireEvent.change(duration, { target: { value: '12' } });
    await user.click(screen.getByRole('button', { name: /^Save/ }));
    expect(onSave.mock.calls[0][0].videoProfile).toEqual({ duration: 12, ratio: '16:9', resolution: '720p', moderation: 'auto' });
  });

  it('explains that video is off when the organization requires zero data retention', () => {
    render(<Harness initialSettings={settingsWith({ routing: { zdr: true } })} onSave={onSave} />);
    expect(screen.getByText(/Video generation is off/)).toBeInTheDocument();
    expect(screen.queryByTitle('Pick the model used to generate video clips.')).toBeNull();
  });

  it('hides the row when MindsHub is connected and lists no video model', () => {
    render(<Harness initialSettings={settingsWith({}, { videoModels: [], videoModelDefault: '' })} onSave={onSave} />);
    expect(screen.queryByText('Video model')).toBeNull();
  });
});
