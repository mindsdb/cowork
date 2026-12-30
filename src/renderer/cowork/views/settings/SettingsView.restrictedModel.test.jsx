/* A model an org admin's rule blocks arrives as `enabled: false`, the same as
   one the wallet cannot pay for. Settings used to tag both "Needs credits" and
   send both to billing, where money cannot lift an admin rule. With the
   reason relayed in `modelDisabledReasons`, the restricted model says an admin
   restricted it and offers no billing route. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';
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
import { MINDS_BUDGETS_URL } from '../../../lib/mindsUrls';

// The image, video, music, voice-over and decision models sit under Show more (ENG-6108).
function renderOpen(ui) {
  const view = render(ui);
  const more = screen.queryByRole('button', { name: 'Show more' });
  if (more) fireEvent.click(more);
  return view;
}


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
  recommendedModels: { 'minds-cloud': ['gpt-5.6-sol', 'air', 'opus'] },
  modelLabels: { 'gpt-5.6-sol': 'GPT-5.6 Sol', air: 'MindsHub Air', opus: 'Claude Opus 5' },
  planningProvider: 'minds-cloud',
  planningModel: 'gpt-5.6-sol',
  providerStatus: { 'minds-cloud': 'ok' },
  providerStatusDetails: {},
  ...over,
});

beforeEach(() => {
  analyticsMock.trackBillingOpened.mockClear();
  spies.testProviders.mockReset().mockResolvedValue({});
});

describe('SettingsView: a model an admin restricted', () => {
  it('names the admin restriction under the current model, with no billing link', async () => {
    renderOpen(<Harness initialSettings={settingsWith({
      modelEnabled: { 'gpt-5.6-sol': false },
      modelDisabledReasons: { 'gpt-5.6-sol': 'model_restricted' },
    })} />);

    await waitFor(() => expect(
      screen.getAllByText('GPT-5.6 Sol is restricted by an admin in your organization. Choose another model.').length,
    ).toBeGreaterThan(0));
    expect(screen.queryByText(/needs credits/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Top up your balance' })).toBeNull();
  });

  it('links a current model a spent budget stops to Budgets, never to credits', async () => {
    const user = userEvent.setup();
    hostMock.host.openExternal.mockClear();
    renderOpen(<Harness initialSettings={settingsWith({
      modelEnabled: { 'gpt-5.6-sol': false },
      modelDisabledReasons: { 'gpt-5.6-sol': 'budget_exceeded' },
    })} />);

    await waitFor(() => expect(
      screen.getAllByText(/GPT-5.6 Sol can't run because a budget covering it is used up\./).length,
    ).toBeGreaterThan(0));
    expect(screen.queryByText(/needs credits/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Top up your balance' })).toBeNull();

    await user.click(screen.getAllByRole('button', { name: 'View budgets' })[0]);
    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith('budget_notice');
    // A warning before any call was refused, so the link stays untagged.
    expect(hostMock.host.openExternal).toHaveBeenCalledWith(MINDS_BUDGETS_URL);
  });

  it('keeps the credits hint for a current model the wallet closes', async () => {
    renderOpen(<Harness initialSettings={settingsWith({
      modelEnabled: { 'gpt-5.6-sol': false },
      modelDisabledReasons: { 'gpt-5.6-sol': 'wallet_empty' },
    })} />);

    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Top up your balance' }).length).toBeGreaterThan(0));
    expect(screen.queryByText(/is restricted by an admin/)).toBeNull();
  });

  it('tags a restricted row in the picker without an Add credits button', async () => {
    const user = userEvent.setup();
    renderOpen(<Harness initialSettings={settingsWith({
      modelEnabled: { 'gpt-5.6-sol': true, opus: false },
      modelDisabledReasons: { opus: 'model_restricted' },
    })} />);

    await user.click(screen.getByTitle(/Pick the model used for planning/));
    const row = await screen.findByRole('option', { name: /Claude Opus 5/ });
    expect(row).toHaveTextContent('Restricted');
    expect(row).not.toHaveTextContent('Needs credits');
    expect(row).toHaveAttribute('title', 'An admin in your organization restricted this model.');
    expect(within(row).queryByRole('button', { name: 'Add credits' })).toBeNull();
  });
});

describe('SettingsView: a model zero data retention blocks', () => {
  it('names ZDR under the current model, with no billing link or admin wording', async () => {
    renderOpen(<Harness initialSettings={settingsWith({
      modelEnabled: { 'gpt-5.6-sol': false },
      modelDisabledReasons: { 'gpt-5.6-sol': 'zdr_restricted' },
    })} />);

    await waitFor(() => expect(
      screen.getAllByText(
        'GPT-5.6 Sol is not ZDR-compliant, and zero data retention is on for your organization. Choose another model.',
      ).length,
    ).toBeGreaterThan(0));
    expect(screen.queryByText(/needs credits/)).toBeNull();
    expect(screen.queryByText(/is restricted by an admin/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Top up your balance' })).toBeNull();
  });

  it('names ZDR, not an admin, under a blocked image model', async () => {
    renderOpen(<Harness initialSettings={settingsWith({
      modelLabels: { 'gpt-5.6-sol': 'GPT-5.6 Sol', 'gpt-image-flare': 'Image Flare' },
      imageModels: ['gpt-image-flare'],
      imageModel: 'gpt-image-flare',
      modelEnabled: { 'gpt-image-flare': false },
      modelDisabledReasons: { 'gpt-image-flare': 'zdr_restricted' },
    })} />);

    await waitFor(() => expect(
      screen.getAllByText(
        'Image Flare is not ZDR-compliant, and zero data retention is on for your organization. Choose another model.',
      ).length,
    ).toBeGreaterThan(0));
    expect(screen.queryByText(/is restricted by an admin/)).toBeNull();
  });

  it('tags a ZDR-blocked row in the picker without an Add credits button', async () => {
    const user = userEvent.setup();
    renderOpen(<Harness initialSettings={settingsWith({
      modelEnabled: { 'gpt-5.6-sol': true, opus: false },
      modelDisabledReasons: { opus: 'zdr_restricted' },
    })} />);

    await user.click(screen.getByTitle(/Pick the model used for planning/));
    const row = await screen.findByRole('option', { name: /Claude Opus 5/ });
    expect(row).toHaveTextContent('Zero data retention');
    expect(row).not.toHaveTextContent('Needs credits');
    expect(row).toHaveAttribute(
      'title',
      'Zero data retention is on, so only models from ZDR-compliant providers can be used.',
    );
    expect(within(row).queryByRole('button', { name: 'Add credits' })).toBeNull();
  });
});
