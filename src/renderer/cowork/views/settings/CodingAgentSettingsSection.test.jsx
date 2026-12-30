/* The Code Mode default-model picker builds its rows from the same settings
   maps as every other picker, so an admin-restricted model reads "Restricted"
   here too, not "Needs credits" with an Add credits button. */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const platform = vi.hoisted(() => ({ isWeb: true }));
vi.mock('../../../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  // Web: the section skips its engine and shell reads, which need the desktop.
  return { ...actual, host: { ...actual.host, get isWeb() { return platform.isWeb; }, isElectron: false, openExternal: vi.fn() } };
});
vi.mock('../../code/api', () => ({
  codingApi: {
    engines: vi.fn(async () => []),
    terminalShells: vi.fn(async () => ({ items: [{ id: 'auto', label: 'Automatic' }, { id: 'zsh', label: 'zsh' }] })),
  },
}));
vi.mock('../../lib/analytics', async (importOriginal) => ({ ...(await importOriginal()), trackSettingsChanged: vi.fn() }));
vi.mock('../../hooks/useAccountUser', () => ({
  useAccountUser: () => ({ orgIsPersonal: true, orgId: 'org-1', sub: 'u-1' }),
}));

import CodingAgentSettingsSection from './CodingAgentSettingsSection';
import { trackSettingsChanged } from '../../lib/analytics';
import { HubUsageContext } from '../../lib/hubUsageContext';

const settings = {
  codingAgentEngine: 'codex',
  codingAgentModel: 'gpt-codex',
  recommendedModels: { 'minds-cloud': ['gpt-codex', 'opus', 'fable'] },
  modelLabels: { 'gpt-codex': 'GPT 5.3 Codex', opus: 'Claude Opus 5', fable: 'Claude Fable 5' },
  modelEnabled: { 'gpt-codex': true, opus: false, fable: false },
  modelDisabledReasons: { opus: 'model_restricted', fable: 'wallet_empty' },
};

describe('CodingAgentSettingsSection model picker', () => {
  it('tags a restricted model Restricted with no credits route, and a wallet-closed one Needs credits', async () => {
    const user = userEvent.setup();
    render(
      <CodingAgentSettingsSection
        settings={settings}
        setSetting={vi.fn()}
        available
        enabled
        onEnabledChange={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('combobox', { name: 'Coding agent model' }));
    const restricted = await screen.findByRole('option', { name: /Claude Opus 5/ });
    expect(restricted).toHaveTextContent('Restricted');
    expect(within(restricted).queryByRole('button', { name: 'Add credits' })).toBeNull();

    const walletRow = screen.getByRole('option', { name: /Claude Fable 5/ });
    expect(walletRow).toHaveTextContent('Needs credits');
    expect(within(walletRow).getByRole('button', { name: 'Add credits' })).toBeInTheDocument();
  });

  it('on Plus, names the plan a locked row needs and the plan an open row is covered by', async () => {
    const user = userEvent.setup();
    const onPlus = {
      ...settings,
      modelEnabled: { 'gpt-codex': true, opus: false, fable: true },
      modelDisabledReasons: { opus: 'model_not_in_tier' },
      modelCoveredByTier: { 'gpt-codex': 'plus', opus: 'pro', fable: 'pro' },
    };
    const usage = {
      reachable: true,
      isBillingOwner: true,
      plan: { tier: 'plus', status: 'active', renewsAt: null, cancelAtPeriodEnd: false, windows: [] },
    };
    render(
      <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud' }}>
        <CodingAgentSettingsSection
          settings={onPlus}
          setSetting={vi.fn()}
          available
          enabled
          onEnabledChange={vi.fn()}
        />
      </HubUsageContext.Provider>,
    );

    await user.click(screen.getByRole('combobox', { name: 'Coding agent model' }));
    const locked = await screen.findByRole('option', { name: /Claude Opus 5/ });
    expect(locked).toHaveTextContent('Needs Pro');
    expect(screen.getByRole('option', { name: /GPT 5\.3 Codex/ })).toHaveTextContent('Plus');
  });

  it('asks for a model availability re-check when the picker opens', async () => {
    const user = userEvent.setup();
    const onModelMenuOpenChange = vi.fn();
    render(
      <CodingAgentSettingsSection
        settings={settings}
        setSetting={vi.fn()}
        available
        enabled
        onEnabledChange={vi.fn()}
        onModelMenuOpenChange={onModelMenuOpenChange}
      />,
    );

    await user.click(screen.getByRole('combobox', { name: 'Coding agent model' }));
    expect(onModelMenuOpenChange.mock.calls[0][0]).toBe(true);
  });
});

describe('CodingAgentSettingsSection: router models', () => {
  it('leaves MindsHub Auto out of the coding agent picker', async () => {
    const user = userEvent.setup();
    render(
      <CodingAgentSettingsSection
        settings={{
          ...settings,
          recommendedModels: { 'minds-cloud': ['auto', 'gpt-codex'] },
          modelLabels: { ...settings.modelLabels, auto: 'Auto' },
          modelProviders: { auto: 'mindshub' },
        }}
        setSetting={vi.fn()}
        available
        enabled
        onEnabledChange={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('combobox', { name: 'Coding agent model' }));
    await screen.findByRole('option', { name: /GPT 5\.3 Codex/ });
    expect(screen.queryByRole('option', { name: /^Auto/ })).toBeNull();
  });

  it('leaves out every router the server lists in routerModels', async () => {
    const user = userEvent.setup();
    render(
      <CodingAgentSettingsSection
        settings={{
          ...settings,
          recommendedModels: { 'minds-cloud': ['auto', 'smart', 'gpt-codex'] },
          modelLabels: { ...settings.modelLabels, auto: 'Auto', smart: 'Smart' },
          routerModels: ['auto', 'smart'],
        }}
        setSetting={vi.fn()}
        available
        enabled
        onEnabledChange={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('combobox', { name: 'Coding agent model' }));
    await screen.findByRole('option', { name: /GPT 5\.3 Codex/ });
    expect(screen.queryByRole('option', { name: /^Auto/ })).toBeNull();
    expect(screen.queryByRole('option', { name: /^Smart/ })).toBeNull();
  });
});

describe('CodingAgentSettingsSection usage events', () => {
  beforeEach(() => { vi.mocked(trackSettingsChanged).mockClear(); });
  afterEach(() => { platform.isWeb = true; localStorage.clear(); });

  it('counts turning Code mode on or off', async () => {
    const onEnabledChange = vi.fn();
    render(<CodingAgentSettingsSection settings={settings} setSetting={vi.fn()} available enabled={false} onEnabledChange={onEnabledChange} />);
    await userEvent.click(screen.getByRole('switch'));
    expect(onEnabledChange.mock.calls[0][0]).toBe(true);
    expect(trackSettingsChanged).toHaveBeenCalledExactlyOnceWith('codingAgent', ['codeMode']);
  });

  it('counts a different terminal shell, not the one already chosen', async () => {
    platform.isWeb = false;
    const user = userEvent.setup();
    render(<CodingAgentSettingsSection settings={settings} setSetting={vi.fn()} available enabled onEnabledChange={vi.fn()} />);
    const shell = screen.getByRole('combobox', { name: /shell/i });
    await waitFor(() => expect(shell).toBeEnabled());
    await user.click(shell);
    await user.click(await screen.findByRole('option', { name: 'Automatic' }));
    expect(trackSettingsChanged).not.toHaveBeenCalled();
    await user.click(shell);
    await user.click(await screen.findByRole('option', { name: 'zsh' }));
    expect(trackSettingsChanged).toHaveBeenCalledExactlyOnceWith('codingAgent', ['terminalShell']);
  });
});
