import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { authFetch } from '../../api';
import { UsageSummaryCard } from './UsageSummaryCard';
import { FACTORY_USAGE_SUMMARY_PATH, usageSummaryFileName, usageSummaryQuery } from './usageSummary';

vi.mock('../../api', () => ({
  authFetch: vi.fn(),
  BASE: 'http://sidecar.test/api/v1',
}));

const { downloadBlob } = vi.hoisted(() => ({ downloadBlob: vi.fn(() => true) }));
vi.mock('../../lib/browserDownload', () => ({ downloadBlob }));

const VERSIONS = { app: '2.26.12.1', claude: '2.1.322', codex: null };
const ZIP = new Uint8Array([0x50, 0x4b, 0x05, 0x06]);

beforeEach(() => {
  vi.mocked(authFetch).mockReset();
  downloadBlob.mockReset();
  downloadBlob.mockReturnValue(true);
});

afterEach(() => { vi.useRealTimers(); });

const button = () => screen.getByRole('button', { name: 'Export…' });

describe('the usage summary file', () => {
  it('names the file for the laptop\'s local date', () => {
    expect(usageSummaryFileName(new Date(2026, 11, 8, 23, 59))).toBe('factory-usage-summary-2026-12-08.zip');
    expect(usageSummaryFileName(new Date(2027, 0, 1, 0, 0))).toBe('factory-usage-summary-2027-01-01.zip');
  });

  it('sends only the versions the window read', () => {
    expect(usageSummaryQuery(VERSIONS)).toBe('?app_version=2.26.12.1&claude_version=2.1.322');
    expect(usageSummaryQuery({ app: null, claude: null, codex: null })).toBe('');
  });
});

describe('UsageSummaryCard', () => {
  it('shows the heading, the line and the button', () => {
    render(<UsageSummaryCard connected versions={VERSIONS} />);
    expect(screen.getByRole('region', { name: 'Usage summary' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Export a usage summary' })).toBeInTheDocument();
    expect(screen.getByText(/A \.zip of your Factory records for every day so far/)).toBeInTheDocument();
    expect(button()).toBeEnabled();
    expect(authFetch).not.toHaveBeenCalled();
  });

  it('GETs the summary once per click and saves its bytes under the dated name', async () => {
    vi.mocked(authFetch).mockResolvedValue(new Response(ZIP, { status: 200, headers: { 'Content-Type': 'application/zip' } }));
    render(<UsageSummaryCard connected versions={VERSIONS} />);
    await userEvent.click(button());
    await waitFor(() => expect(downloadBlob).toHaveBeenCalledTimes(1));
    expect(authFetch).toHaveBeenCalledTimes(1);
    const [url, init] = vi.mocked(authFetch).mock.calls[0];
    expect(url).toBe(`http://sidecar.test/api/v1${FACTORY_USAGE_SUMMARY_PATH}?app_version=2.26.12.1&claude_version=2.1.322`);
    expect(init?.method ?? 'GET').toBe('GET');
    const [blob, name] = downloadBlob.mock.calls[0] as unknown as [Blob, string];
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(ZIP);
    expect(name).toBe(usageSummaryFileName(new Date()));
    expect(button()).toBeEnabled();
  });

  it('waits while Cowork reconnects: the button saves nothing and the card says so', async () => {
    render(<UsageSummaryCard connected={false} versions={VERSIONS} />);
    expect(screen.getByRole('status')).toHaveTextContent('The export waits until Cowork reconnects.');
    expect(button()).toBeDisabled();
    await userEvent.click(button());
    expect(authFetch).not.toHaveBeenCalled();
    expect(downloadBlob).not.toHaveBeenCalled();
  });

  it('drops an export in flight when the connection drops, and saves nothing', async () => {
    let answer: (response: Response) => void = () => {};
    vi.mocked(authFetch).mockImplementation((_url, init) => new Promise((resolve, reject) => {
      answer = resolve;
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    const { rerender } = render(<UsageSummaryCard connected versions={VERSIONS} />);
    await userEvent.click(button());
    expect(screen.getByRole('status')).toHaveTextContent('Exporting…');
    rerender(<UsageSummaryCard connected={false} versions={VERSIONS} />);
    await act(async () => { answer(new Response(ZIP, { status: 200 })); });
    expect(screen.getByRole('status')).toHaveTextContent('The export waits until Cowork reconnects.');
    expect(downloadBlob).not.toHaveBeenCalled();
    rerender(<UsageSummaryCard connected versions={VERSIONS} />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(button()).toBeEnabled();
  });

  it('says so when the export fails, and the button tries again', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(new Response('{"detail":"boom"}', { status: 500 }));
    render(<UsageSummaryCard connected versions={VERSIONS} />);
    await userEvent.click(button());
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t export the usage summary. Try again.');
    vi.mocked(authFetch).mockResolvedValueOnce(new Response(ZIP, { status: 200 }));
    await userEvent.click(button());
    await waitFor(() => expect(downloadBlob).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('names a service that predates the export', async () => {
    vi.mocked(authFetch).mockResolvedValue(new Response('{"detail":"Not Found"}', { status: 404 }));
    render(<UsageSummaryCard connected versions={VERSIONS} />);
    await userEvent.click(button());
    expect(await screen.findByRole('status')).toHaveTextContent('This Cowork service can’t export a usage summary yet.');
    expect(downloadBlob).not.toHaveBeenCalled();
  });

  it('says so when this app can\'t save files', async () => {
    vi.mocked(authFetch).mockResolvedValue(new Response(ZIP, { status: 200 }));
    downloadBlob.mockReturnValue(false);
    render(<UsageSummaryCard connected versions={VERSIONS} />);
    await userEvent.click(button());
    expect(await screen.findByRole('status')).toHaveTextContent('This app can’t save files.');
  });
});
