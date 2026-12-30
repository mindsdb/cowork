import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';

// Settings > Web search inside Settings (ENG-6076): shown only where the server
// can apply it, and a save refused over its URL shows under the URL field.

vi.mock('../../api', () => ({
  fetchHealth: vi.fn(async () => ({ server_version: '0.1.0', anton_version: '0.1.0' })),
  validateSettings: vi.fn(async () => ({ ok: true })),
  revealSettingKey: vi.fn(async () => ''),
  fetchRecommendedModels: vi.fn(async () => ({})),
  testProviders: vi.fn(async () => ({ providerStatus: {}, providerStatusDetails: {} })),
  testDecisionModel: vi.fn(async () => ({ ok: true, error: null, ms: 1 })),
  testWebSearch: vi.fn(async () => ({ ok: true, error: null, ms: 1 })),
}));
const host = vi.hoisted(() => ({ isElectron: true, isWeb: false, isMac: () => false, openExternal: () => {} }));
vi.mock('../../../platform/host', () => ({
  host,
  getVersionInfo: vi.fn(async () => ({ app: '1.2.3', ui: null, source: 'bundled' })),
  isElectron: true,
  getAccessToken: vi.fn(async () => ''),
}));
vi.mock('../../lib/analytics', () => ({ trackSettingsOpened: vi.fn(), trackSettingsSectionViewed: vi.fn(), trackSettingsChanged: vi.fn(), resetDeviceIdentity: vi.fn() }));
vi.mock('../ChannelsView', () => ({ default: () => <div data-testid="channels-stub" /> }));

import SettingsView from './SettingsView';

const COMPAT = { type: 'openai-compatible', name: 'Ollama', apiKey: '', baseUrl: 'http://localhost:11434/v1' };
const BASE = {
  modelMode: 'default',
  planningProvider: 'openai-compatible',
  codingProvider: 'openai-compatible',
  routerProvider: 'openai-compatible',
  providers: [COMPAT],
  providerStatus: { 'openai-compatible': 'ok' },
  providerTypeLabels: { 'openai-compatible': 'OpenAI-compatible' },
};

function Harness({ initial, onSave }) {
  const [settings, setSettings] = useState(initial);
  const setSetting = (key, value) => setSettings((s) => ({ ...s, [key]: value }));
  return (
    <SettingsView
      settings={settings} setSetting={setSetting} onSave={onSave}
      theme="dark" onThemeChange={vi.fn()} skin="default" onSkinChange={vi.fn()} customTheme={{}} onCustomThemeChange={vi.fn()}
      agentLabel="Anton" serverOnline serverBusy={false} onStartServer={vi.fn()} onStopServer={vi.fn()}
      section="agent" onSectionChange={vi.fn()} isSsoConnected={false} onSsoSignIn={vi.fn()}
      shellUpdate={null} onDownloadShellUpdate={vi.fn()}
    />
  );
}

describe('Settings > Web search', () => {
  it('shows on a server with the settings, and not where it marks them unavailable or lacks them', async () => {
    const { unmount } = render(<Harness initial={{ ...BASE, webSearchProvider: 'none' }} onSave={vi.fn()} />);
    expect(await screen.findByText('Web search')).toBeInTheDocument();
    unmount();
    const second = render(<Harness initial={{ ...BASE, webSearchProvider: 'none', unavailableSettings: { webSearchProvider: true, webSearchBaseUrl: true, webSearchApiKey: true } }} onSave={vi.fn()} />);
    expect(await screen.findByText('Planning model')).toBeInTheDocument();
    expect(screen.queryByText('Web search')).toBeNull();
    second.unmount();
    render(<Harness initial={BASE} onSave={vi.fn()} />);
    expect(await screen.findByText('Planning model')).toBeInTheDocument();
    expect(screen.queryByText('Web search')).toBeNull();
  });

  it("shows the server's refusal of a custom endpoint under the URL field, not only in the footer", async () => {
    const refusal = Object.assign(new Error('A custom web search endpoint needs a newer agent. Update cowork-server.'), { status: 400 });
    const onSave = vi.fn(async () => { throw refusal; });
    render(<Harness initial={{ ...BASE, webSearchProvider: 'exa', webSearchBaseUrl: 'https://s.example', webSearchApiKey: '' }} onSave={onSave} />);
    fireEvent.change(await screen.findByLabelText('Endpoint URL'), { target: { value: 'https://t.example' } });
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'k' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(screen.getByTestId('web-search-url-error')).toHaveTextContent('A custom web search endpoint needs a newer agent.'));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ webSearchBaseUrl: 'https://t.example' }));
  });

  it('keeps any other refusal in the footer alone', async () => {
    const refusal = Object.assign(new Error('Something else went wrong.'), { status: 400 });
    render(<Harness initial={{ ...BASE, webSearchProvider: 'exa', webSearchBaseUrl: 'https://s.example', webSearchApiKey: '' }} onSave={vi.fn(async () => { throw refusal; })} />);
    fireEvent.change(await screen.findByLabelText('Endpoint URL'), { target: { value: 'https://t.example' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(screen.getByText('Something else went wrong.')).toBeInTheDocument());
    expect(screen.queryByTestId('web-search-url-error')).toBeNull();
  });
});
