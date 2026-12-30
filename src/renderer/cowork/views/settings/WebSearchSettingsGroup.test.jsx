import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';

vi.mock('../../api', () => ({ testWebSearch: vi.fn() }));

import { testWebSearch } from '../../api';
import WebSearchSettingsGroup, { webSearchChoice, webSearchSettingsShown } from './WebSearchSettingsGroup';
import { SETTINGS_KEY_MAP, transformSettingsRows } from '../../lib/settingsTransform';

/* The Settings form's draft: what the group sets, it reads back. Not on
   MindsHub unless a test says so. */
function Form({ initial, onSet = () => {}, mindsConnected = false, urlError = null }) {
  const [settings, setSettings] = useState({ planningProvider: 'anthropic', webSearchProvider: 'none', ...initial });
  const setSetting = (key, value) => {
    onSet(key, value);
    setSettings((prev) => ({ ...prev, [key]: value }));
  };
  return <WebSearchSettingsGroup settings={settings} setSetting={setSetting} agentLabel="Cowork" mindsConnected={mindsConnected} urlError={urlError} />;
}

describe('webSearchChoice', () => {
  it("reads the server's settings as the picker's choice", () => {
    expect(webSearchChoice({})).toBe('none');
    expect(webSearchChoice({ webSearchProvider: 'mindshub' })).toBe('mindshub');
    expect(webSearchChoice({ webSearchProvider: 'none' })).toBe('none');
    expect(webSearchChoice({ webSearchProvider: 'exa' })).toBe('exa');
    expect(webSearchChoice({ webSearchProvider: 'exa', webSearchBaseUrl: 'https://s.example' })).toBe('exa-compatible');
    expect(webSearchChoice({ webSearchProvider: 'brave' })).toBe('brave');
  });

  it("maps cowork-server's setting names", () => {
    expect(SETTINGS_KEY_MAP).toMatchObject({
      web_search_provider: 'webSearchProvider',
      web_search_base_url: 'webSearchBaseUrl',
      web_search_api_key: 'webSearchApiKey',
    });
  });
});

describe('WebSearchSettingsGroup', () => {
  beforeEach(() => { testWebSearch.mockReset(); });

  it('shows nothing on a server that predates the settings', () => {
    const { container } = render(<Form initial={{ webSearchProvider: undefined }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('says what the early search does, under the picker', () => {
    render(<Form initial={{}} />);
    expect(screen.getByTestId('web-search-explainer')).toHaveTextContent('The early search shows sources and answers simple web questions in seconds.');
    // None: no key, no URL, no Test, and no other line.
    expect(screen.queryByLabelText('API key')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Test' })).not.toBeInTheDocument();
  });

  it('on MindsHub offers MindsHub (included) with no key, and Test runs it', async () => {
    const user = userEvent.setup();
    testWebSearch.mockResolvedValueOnce({ ok: true, error: null, ms: 180 });
    render(<Form initial={{ planningProvider: 'minds-cloud', webSearchProvider: 'mindshub' }} mindsConnected />);
    expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveTextContent('MindsHub (Exa) — included');
    expect(screen.queryByLabelText('API key')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Endpoint URL')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    await waitFor(() => expect(screen.getByTestId('web-search-test-result')).toHaveTextContent('Search works (180 ms).'));
    expect(testWebSearch).toHaveBeenCalledWith({ provider: 'mindshub', baseUrl: '', apiKey: '' });
    await user.click(screen.getByRole('combobox', { name: 'Provider' }));
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual([
      'MindsHub (Exa) — included', "None — no early search; the model's own search only", 'Exa', 'Exa-compatible (custom URL)', 'Brave',
    ]);
  });

  it('does not offer MindsHub off MindsHub, unless it is already the choice', async () => {
    const user = userEvent.setup();
    render(<Form initial={{}} />);
    await user.click(screen.getByRole('combobox', { name: 'Provider' }));
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).not.toContain('MindsHub (Exa) — included');
  });

  it('picking None saves none', async () => {
    const user = userEvent.setup();
    const onSet = vi.fn();
    render(<Form initial={{ planningProvider: 'minds-cloud', webSearchProvider: 'mindshub' }} mindsConnected onSet={onSet} />);
    await user.click(screen.getByRole('combobox', { name: 'Provider' }));
    await user.click(await screen.findByRole('option', { name: /^None/ }));
    expect(onSet).toHaveBeenCalledWith('webSearchProvider', 'none');
  });

  it('picks Exa-compatible as exa with a URL field, and drops the URL for plain Exa or Brave', async () => {
    const user = userEvent.setup();
    const onSet = vi.fn();
    render(<Form initial={{}} onSet={onSet} />);
    await user.click(screen.getByRole('combobox', { name: 'Provider' }));
    await user.click(await screen.findByRole('option', { name: 'Exa-compatible (custom URL)' }));
    expect(onSet).toHaveBeenCalledWith('webSearchProvider', 'exa');
    fireEvent.change(screen.getByLabelText('Endpoint URL'), { target: { value: 'https://s.example' } });
    expect(onSet).toHaveBeenCalledWith('webSearchBaseUrl', 'https://s.example');
    await user.click(screen.getByRole('combobox', { name: 'Provider' }));
    await user.click(await screen.findByRole('option', { name: 'Exa' }));
    expect(onSet).toHaveBeenLastCalledWith('webSearchBaseUrl', '');
    expect(screen.queryByLabelText('Endpoint URL')).not.toBeInTheDocument();
  });

  it('shows a saved key as saved, and the URL field only for an Exa-compatible endpoint', () => {
    const { unmount } = render(<Form initial={{ webSearchProvider: 'exa', webSearchBaseUrl: 'https://s.example', webSearchApiKey: '***' }} />);
    expect(screen.getByLabelText('Endpoint URL')).toHaveValue('https://s.example');
    expect(screen.getByLabelText('API key')).toHaveValue('');
    expect(screen.getByLabelText('API key')).toHaveAttribute('placeholder', 'Saved. Type to replace.');
    unmount();
    render(<Form initial={{ webSearchProvider: 'brave', webSearchApiKey: '***' }} />);
    expect(screen.queryByLabelText('Endpoint URL')).not.toBeInTheDocument();
  });

  it('switching from Exa-compatible to Brave clears the URL', async () => {
    const user = userEvent.setup();
    const onSet = vi.fn();
    render(<Form initial={{ webSearchProvider: 'exa', webSearchBaseUrl: 'https://s.example' }} onSet={onSet} />);
    await user.click(screen.getByRole('combobox', { name: 'Provider' }));
    await user.click(await screen.findByRole('option', { name: 'Brave' }));
    expect(onSet).toHaveBeenCalledWith('webSearchProvider', 'brave');
    expect(onSet).toHaveBeenCalledWith('webSearchBaseUrl', '');
  });

  it('tests the provider in the fields and says how it went', async () => {
    testWebSearch.mockResolvedValueOnce({ ok: true, error: null, ms: 240 });
    render(<Form initial={{ webSearchProvider: 'exa', webSearchApiKey: '***' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    await waitFor(() => expect(screen.getByTestId('web-search-test-result')).toHaveTextContent('Search works (240 ms).'));
    expect(testWebSearch).toHaveBeenCalledWith({ provider: 'exa', baseUrl: '', apiKey: '***' });
  });

  it('says why a test failed, and clears the line on the next edit', async () => {
    testWebSearch.mockResolvedValueOnce({ ok: false, error: 'The search provider refused the API key.', ms: 120 });
    render(<Form initial={{ webSearchProvider: 'brave', webSearchApiKey: 'bad' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    await waitFor(() => expect(screen.getByTestId('web-search-test-result')).toHaveTextContent('Search failed: The search provider refused the API key.'));
    expect(screen.getByTestId('web-search-test-result').className).toContain('text-danger');
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'good' } });
    expect(screen.queryByTestId('web-search-test-result')).not.toBeInTheDocument();
  });

  it('a 400 from the server (no key for a changed provider) reads as a failed test', async () => {
    testWebSearch.mockRejectedValueOnce(new Error('Enter the API key for this search provider.'));
    render(<Form initial={{ webSearchProvider: 'brave', webSearchApiKey: '***' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    await waitFor(() => expect(screen.getByTestId('web-search-test-result')).toHaveTextContent('Search failed: Enter the API key for this search provider.'));
  });

  it("can't test without a key, or an Exa-compatible endpoint without its URL", () => {
    const { unmount } = render(<Form initial={{ webSearchProvider: 'brave' }} />);
    expect(screen.getByRole('button', { name: 'Test' })).toBeDisabled();
    unmount();
    render(<Form initial={{ webSearchProvider: 'exa', webSearchBaseUrl: 'https://s.example', webSearchApiKey: 'k' }} />);
    expect(screen.getByRole('button', { name: 'Test' })).not.toBeDisabled();
    fireEvent.change(screen.getByLabelText('Endpoint URL'), { target: { value: '' } });
    // The field stays (Exa-compatible was the saved choice), and so does the need for a URL.
    expect(screen.getByRole('button', { name: 'Test' })).toBeDisabled();
  });

  it('shows the server\'s refusal of the URL under its field, until the URL changes', () => {
    const urlError = { url: 'https://s.example', message: 'A custom web search endpoint needs a newer agent.' };
    render(<Form initial={{ webSearchProvider: 'exa', webSearchBaseUrl: 'https://s.example', webSearchApiKey: 'k' }} urlError={urlError} />);
    expect(screen.getByTestId('web-search-url-error')).toHaveTextContent('A custom web search endpoint needs a newer agent.');
    expect(screen.getByLabelText('Endpoint URL')).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(screen.getByLabelText('Endpoint URL'), { target: { value: 'https://t.example' } });
    expect(screen.queryByTestId('web-search-url-error')).not.toBeInTheDocument();
  });

  it('reads the key as empty, not saved, once the provider or URL changes without a new one', async () => {
    const user = userEvent.setup();
    render(<Form initial={{ webSearchProvider: 'exa', webSearchBaseUrl: 'https://s.example', webSearchApiKey: '***' }} />);
    expect(screen.getByLabelText('API key')).toHaveAttribute('placeholder', 'Saved. Type to replace.');
    fireEvent.change(screen.getByLabelText('Endpoint URL'), { target: { value: 'https://t.example' } });
    expect(screen.getByLabelText('API key')).toHaveAttribute('placeholder', '');
    expect(screen.getByRole('button', { name: 'Test' })).toBeDisabled();
    // Back to the saved URL: the saved key is the one again.
    fireEvent.change(screen.getByLabelText('Endpoint URL'), { target: { value: 'https://s.example' } });
    expect(screen.getByLabelText('API key')).toHaveAttribute('placeholder', 'Saved. Type to replace.');
    await user.click(screen.getByRole('combobox', { name: 'Provider' }));
    await user.click(await screen.findByRole('option', { name: 'Brave' }));
    expect(screen.getByLabelText('API key')).toHaveAttribute('placeholder', '');
  });
});

describe('webSearchSettingsShown', () => {
  const row = (key, value, extra = {}) => ({ key, value, is_set: false, is_sensitive: false, ...extra });

  it('hides the group where the server marks the settings unavailable; null or missing is available', () => {
    const rows = (available) => [
      row('web_search_provider', 'none', { available }),
      row('web_search_base_url', '', { available }),
      row('web_search_api_key', null, { is_sensitive: true, available }),
    ];
    expect(webSearchSettingsShown(transformSettingsRows(rows(false)))).toBe(false);
    expect(webSearchSettingsShown(transformSettingsRows(rows(null)))).toBe(true);
    expect(webSearchSettingsShown(transformSettingsRows(rows(undefined)))).toBe(true);
    expect(webSearchSettingsShown(transformSettingsRows([]))).toBe(false);
  });

  it('renders nothing when unavailable', () => {
    const { container } = render(<Form initial={{ unavailableSettings: { webSearchProvider: true } }} />);
    expect(container).toBeEmptyDOMElement();
  });
});

