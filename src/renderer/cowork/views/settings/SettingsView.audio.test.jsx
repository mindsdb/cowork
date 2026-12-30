/* Settings → Agent's Show more (ENG-6108): the main models stay in view; the
   image, video, music, voice-over and decision models wait under Show more,
   and zero data retention takes the generation rows away with one line. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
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
vi.mock('../../lib/voiceLibrary', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchVoices: vi.fn(async () => [
    { id: 'v-r', name: 'Rachel', description: 'warm', language: 'en', accent: '', gender: 'female', age: '', hasSample: true },
    { id: 'v-a', name: 'Adam', description: 'calm', language: 'en', accent: '', gender: 'male', age: '', hasSample: false },
  ]),
}));

import SettingsView from './SettingsView';
import { mergeRecommendedModels } from '../../lib/settingsTransform';


const FLARE = 'gpt-image-2.6-flare';
const SUNBURST = 'gpt-image-2.6-sunburst';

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

/* Settings as the app holds them: the rows, then the recommended-models
   response merged on top, the way readSettings builds them. This response
   lists an image model in the chat bucket too, to prove the merge drops it. */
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
      recommendedModels: { 'minds-cloud': ['sonnet', FLARE, 'opus'] },
      recommendedPair: { 'minds-cloud': ['sonnet', 'sonnet', 'sonnet'] },
      modelLabels: {
        sonnet: 'Claude Sonnet 5',
        opus: 'Claude Opus 5',
        [FLARE]: 'GPT Image 2.6 Flare',
        [SUNBURST]: 'GPT Image 2.6 Sunburst',
      },
      modelProviders: { sonnet: 'anthropic', opus: 'anthropic', [FLARE]: 'openai', [SUNBURST]: 'openai' },
      imageModels: [FLARE, SUNBURST],
      imageModelDefault: FLARE,
      ...rec,
    }),
  };
};


let onSave;
beforeEach(() => {
  onSave = vi.fn(async () => {});
  setOrgMode(false);
});

const audioRec = {
  audioModels: ['music_v2_5', 'tts_flash'],
  musicModels: ['music_v2_5'],
  musicModelDefault: 'music_v2_5',
  audio: { available: true, reason: null, models: { music: 'music_v2_5', voiceover: 'tts_flash' }, voice: null },
  modelLabels: { music_v2_5: 'Eleven Music 2.5', tts_flash: 'Eleven Flash' },
};

describe('SettingsView: Show more (ENG-6108)', () => {
  it('keeps the main models in view and the rest under Show more', async () => {
    const user = userEvent.setup();
    render(<Harness initialSettings={settingsWith({}, audioRec)} onSave={onSave} />);
    expect(screen.getByText('Planning model')).toBeInTheDocument();
    expect(screen.queryByText('Image model')).toBeNull();
    expect(screen.queryByText('Music model')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(screen.getByText('Image model')).toBeInTheDocument();
    expect(screen.getByText('Music model')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Music generation' })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument();
  });

  it('shows the default voice with its sample, and changes it from the library', async () => {
    const user = userEvent.setup();
    render(<Harness initialSettings={settingsWith({ voiceoverVoiceId: 'v-r', voiceoverVoiceName: 'Rachel' }, audioRec)} onSave={onSave} />);
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    const row = await screen.findByTestId('voiceover-settings');
    expect(await within(row).findByText('Rachel')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Play a sample of Rachel' })).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'Change' }));
    await user.click(await screen.findByRole('radio', { name: /Adam/ }));
    await user.click(screen.getByRole('button', { name: 'Use Adam' }));
    expect(await within(row).findByText('Adam')).toBeInTheDocument();
  });

  it("offers only the answer's music models in the music picker", async () => {
    const user = userEvent.setup();
    render(<Harness initialSettings={settingsWith({}, audioRec)} onSave={onSave} />);
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await user.click(screen.getByTitle('The model generated music runs on'));
    const names = screen.getAllByRole('option').map((o) => o.textContent);
    expect(names.some((n) => n.includes('Eleven Music 2.5'))).toBe(true);
    expect(names.some((n) => n.includes('Eleven Flash'))).toBe(false);
  });

  it('turns music generation off with its switch', async () => {
    const user = userEvent.setup();
    render(<Harness initialSettings={settingsWith({}, audioRec)} onSave={onSave} />);
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await user.click(screen.getByRole('switch', { name: 'Music generation' }));
    expect(screen.getByRole('switch', { name: 'Music generation' })).not.toBeChecked();
  });

  it('takes the generation rows away under zero data retention, saying why', async () => {
    const user = userEvent.setup();
    render(<Harness initialSettings={settingsWith({ routing: { mode: 'jev', zdr: true } }, audioRec)} onSave={onSave} />);
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(screen.getByRole('note')).toHaveTextContent('zero data retention');
    expect(screen.queryByText('Image model')).toBeNull();
    expect(screen.queryByText('Music model')).toBeNull();
    expect(screen.queryByTestId('voiceover-settings')).toBeNull();
  });

  it('hides music and voice for a server that says nothing of audio', async () => {
    const user = userEvent.setup();
    render(<Harness initialSettings={settingsWith()} onSave={onSave} />);
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(screen.queryByText('Music model')).toBeNull();
    expect(screen.queryByTestId('voiceover-settings')).toBeNull();
  });
});
