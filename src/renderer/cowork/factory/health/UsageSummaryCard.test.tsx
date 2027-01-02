import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { authFetch } from '../../api';
import { host } from '../../../platform/host';
import { fakeFactoryAccount } from '../../../../../tests/helpers/factoryAccount';
import { UNREACHED_GRACE_MS, UsageSummaryCard } from './UsageSummaryCard';
import { FACTORY_USAGE_SUMMARY_PATH, USAGE_SUMMARY_TIMEOUT_MS, usageSummaryFileName, usageSummaryQuery } from './usageSummary';

vi.mock('../../api', () => ({
  authFetch: vi.fn(),
  BASE: 'http://sidecar.test/api/v1',
}));

const { downloadBlob } = vi.hoisted(() => ({ downloadBlob: vi.fn(() => true) }));
vi.mock('../../lib/browserDownload', async (importActual) => ({
  ...await importActual<typeof import('../../lib/browserDownload')>(), downloadBlob,
}));

/* A dev or staging build's app version, which `git describe` gives. */
const VERSIONS = { app: '2.26.12.14.1-817-ge6a0d15f8', claude: '2.1.322', codex: null };
const ZIP = new Uint8Array([0x50, 0x4b, 0x05, 0x06]);
const zip = (headers: Record<string, string> = {}) => new Response(ZIP, { status: 200, headers: { 'Content-Type': 'application/zip', ...headers } });
/* An answer that never comes, which rejects as fetch does once its request aborts. */
const hangs = (_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
  init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
});

beforeEach(() => {
  vi.mocked(authFetch).mockReset();
  downloadBlob.mockReset();
  downloadBlob.mockReturnValue(true);
});

afterEach(() => { vi.useRealTimers(); });

const button = () => screen.getByRole('button', { name: 'Export…' });
const savedName = () => (downloadBlob.mock.calls[0] as unknown as [Blob, string])[1];

describe('the usage summary file', () => {
  it('pins the route the sidecar serves', () => {
    /* cowork-server pins FACTORY_USAGE_SUMMARY_PATH as /usage-summary under its factory router. */
    expect(FACTORY_USAGE_SUMMARY_PATH).toBe('/factory/usage-summary');
  });

  it("names the file for the laptop's local date", () => {
    expect(usageSummaryFileName(new Date(2026, 11, 8, 23, 59))).toBe('factory-usage-summary-2026-12-08.zip');
    expect(usageSummaryFileName(new Date(2027, 0, 1, 0, 0))).toBe('factory-usage-summary-2027-01-01.zip');
  });

  it("names the file for the local date where it differs from the UTC date", () => {
    const zone = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
      /* 03:30 UTC on 9 Dec is 22:30 on 8 Dec in New York. */
      expect(usageSummaryFileName(new Date('2026-12-09T03:30:00Z'))).toBe('factory-usage-summary-2026-12-08.zip');
    } finally {
      /* Assigning undefined would set the string 'undefined'. */
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it('sends only the versions the window read, as the builds bake them', () => {
    expect(usageSummaryQuery(VERSIONS)).toBe('?app_version=2.26.12.14.1-817-ge6a0d15f8&claude_version=2.1.322');
    /* A release build's app version. */
    expect(usageSummaryQuery({ app: '2.26.12.14.1', claude: null, codex: '0.170.0' })).toBe('?app_version=2.26.12.14.1&codex_version=0.170.0');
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
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(authFetch).not.toHaveBeenCalled();
  });

  it('keeps the button off until the window has read the versions', () => {
    render(<UsageSummaryCard connected versions={null} />);
    expect(button()).toBeDisabled();
  });

  it('GETs the summary once per click and saves its bytes under the name the sidecar gave it', async () => {
    vi.mocked(authFetch).mockResolvedValue(zip({ 'Content-Disposition': 'attachment; filename="factory-usage-summary-2026-12-08.zip"' }));
    render(<UsageSummaryCard connected versions={VERSIONS} />);
    await userEvent.click(button());
    await waitFor(() => expect(downloadBlob).toHaveBeenCalledTimes(1));
    expect(authFetch).toHaveBeenCalledTimes(1);
    const [url, init] = vi.mocked(authFetch).mock.calls[0];
    expect(url).toBe(`http://sidecar.test/api/v1${FACTORY_USAGE_SUMMARY_PATH}?app_version=2.26.12.14.1-817-ge6a0d15f8&claude_version=2.1.322`);
    expect(init?.method ?? 'GET').toBe('GET');
    const [blob] = downloadBlob.mock.calls[0] as unknown as [Blob, string];
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(ZIP);
    expect(savedName()).toBe('factory-usage-summary-2026-12-08.zip');
    expect(button()).toBeEnabled();
  });

  it('names a file the sidecar left unnamed for the date of the click, not the date the answer arrives', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 23, 59, 59));
    vi.mocked(authFetch).mockImplementation(async () => {
      vi.setSystemTime(new Date(2026, 11, 9, 0, 0, 5));
      return zip();
    });
    render(<UsageSummaryCard connected versions={VERSIONS} />);
    await userEvent.click(button());
    await waitFor(() => expect(downloadBlob).toHaveBeenCalledTimes(1));
    expect(savedName()).toBe('factory-usage-summary-2026-12-08.zip');
  });

  it('waits while Cowork reconnects: the button saves nothing and the one status line says so', async () => {
    const view = render(<UsageSummaryCard connected versions={VERSIONS} />);
    const line = screen.getByRole('status');
    view.rerender(<UsageSummaryCard connected={false} versions={VERSIONS} />);
    /* The line stays mounted and changes its text, so a screen reader announces it. */
    expect(screen.getByRole('status')).toBe(line);
    expect(line).toHaveTextContent('The export waits until Cowork reconnects.');
    expect(button()).toBeDisabled();
    await userEvent.click(button());
    expect(authFetch).not.toHaveBeenCalled();
    expect(downloadBlob).not.toHaveBeenCalled();
  });

  it('runs an export a dropped connection stopped again once Cowork reconnects, and saves it once', async () => {
    vi.mocked(authFetch).mockImplementationOnce(hangs).mockResolvedValueOnce(zip());
    const { rerender } = render(<UsageSummaryCard connected versions={VERSIONS} />);
    await userEvent.click(button());
    expect(screen.getByRole('status')).toHaveTextContent('Exporting…');

    rerender(<UsageSummaryCard connected={false} versions={VERSIONS} />);
    await act(async () => {});
    expect(screen.getByRole('status')).toHaveTextContent('The export waits until Cowork reconnects.');
    expect(downloadBlob).not.toHaveBeenCalled();

    rerender(<UsageSummaryCard connected versions={VERSIONS} />);
    await waitFor(() => expect(downloadBlob).toHaveBeenCalledTimes(1));
    expect(authFetch).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(button()).toBeEnabled();
  });

  it('runs an export again once Cowork reconnects when its fetch saw the dropped connection first, and saves it once', async () => {
    vi.mocked(authFetch).mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(zip());
    const { rerender } = render(<UsageSummaryCard connected versions={VERSIONS} />);
    await userEvent.click(button());
    /* Until `connected` turns false, the failure shows. */
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t export the usage summary. Try again.');

    rerender(<UsageSummaryCard connected={false} versions={VERSIONS} />);
    await act(async () => {});
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('The export waits until Cowork reconnects.');
    expect(authFetch).toHaveBeenCalledTimes(1);

    rerender(<UsageSummaryCard connected versions={VERSIONS} />);
    await waitFor(() => expect(downloadBlob).toHaveBeenCalledTimes(1));
    expect(authFetch).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(button()).toBeEnabled();
  });

  it('keeps an export its fetch saw fail failed once the grace passes, so a later reconnect saves nothing', async () => {
    vi.useFakeTimers();
    vi.mocked(authFetch).mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(zip());
    const { rerender } = render(<UsageSummaryCard connected versions={VERSIONS} />);
    fireEvent.click(button());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t export the usage summary. Try again.');

    /* The person leaves the pane open, and Cowork drops and reconnects long after. */
    await act(async () => { await vi.advanceTimersByTimeAsync(UNREACHED_GRACE_MS); });
    rerender(<UsageSummaryCard connected={false} versions={VERSIONS} />);
    rerender(<UsageSummaryCard connected versions={VERSIONS} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(downloadBlob).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t export the usage summary. Try again.');
    expect(button()).toBeEnabled();
  });

  it('leaves a refused export failed across a reconnect, since the same GET gets the same refusal', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(new Response('{"detail":"boom"}', { status: 500 }));
    const { rerender } = render(<UsageSummaryCard connected versions={VERSIONS} />);
    await userEvent.click(button());
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t export the usage summary. Try again.');
    rerender(<UsageSummaryCard connected={false} versions={VERSIONS} />);
    rerender(<UsageSummaryCard connected versions={VERSIONS} />);
    await act(async () => {});
    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t export the usage summary. Try again.');
    expect(downloadBlob).not.toHaveBeenCalled();
  });

  /* Main hasn't said whether Factory is signed in here, which never reads as
     signed out, so the sidecar's signed-in refusal is a failed export too. */
  it.each([
    ['a server error', 500, '{"detail":"boom"}'],
    ['a refusal other than a signed-out window', 401, '{"detail":"invalid_token"}'],
    ['the signed-in refusal before main answers', 401, '{"detail":"signed_in_account_required"}'],
  ])('says so when the export fails with %s, and the button tries again', async (_label, status, body) => {
    vi.mocked(authFetch).mockResolvedValueOnce(new Response(body, { status }));
    render(<UsageSummaryCard connected versions={VERSIONS} />);
    await userEvent.click(button());
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t export the usage summary. Try again.');
    vi.mocked(authFetch).mockResolvedValueOnce(zip());
    await userEvent.click(button());
    await waitFor(() => expect(downloadBlob).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  describe("with main's word on Factory's account", () => {
    const realRead = host.getFactoryAccountState;
    const realFollow = host.onFactoryAccountChanged;
    afterEach(() => { Object.assign(host, { getFactoryAccountState: realRead, onFactoryAccountChanged: realFollow }); });

    it('asks the person to sign in, with the button off, while main says Factory is signed out, and exports once signed in', async () => {
      const account = fakeFactoryAccount('signed_out');
      Object.assign(host, account.host);
      render(<UsageSummaryCard connected versions={VERSIONS} />);
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Sign in to export a usage summary.'));
      expect(button()).toBeDisabled();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(authFetch).not.toHaveBeenCalled();

      await act(async () => { account.push('signed_in'); });
      expect(screen.getByRole('status')).toHaveTextContent('');
      vi.mocked(authFetch).mockResolvedValueOnce(zip());
      await userEvent.click(button());
      await waitFor(() => expect(downloadBlob).toHaveBeenCalledTimes(1));
    });

    it('reads the signed-in refusal while main names the account as a failed export, with no Sign in line', async () => {
      Object.assign(host, fakeFactoryAccount('signed_in').host);
      vi.mocked(authFetch).mockResolvedValue(new Response('{"detail":"signed_in_account_required"}', { status: 401 }));
      render(<UsageSummaryCard connected versions={VERSIONS} />);
      await waitFor(() => expect(host.getFactoryAccountState).toHaveBeenCalled());
      await userEvent.click(button());
      expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t export the usage summary. Try again.');
      expect(screen.getByRole('status')).not.toHaveTextContent('Sign in');
      expect(button()).toBeEnabled();
    });
  });

  it('ends an export the sidecar never answers once its minute passes, keeps it failed across a reconnect, and the button tries again', async () => {
    vi.useFakeTimers();
    vi.mocked(authFetch).mockImplementation(hangs);
    const { rerender } = render(<UsageSummaryCard connected versions={VERSIONS} />);
    fireEvent.click(button());
    await act(async () => { await vi.advanceTimersByTimeAsync(USAGE_SUMMARY_TIMEOUT_MS - 1); });
    expect(screen.getByRole('status')).toHaveTextContent('Exporting…');
    expect(button()).toBeDisabled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t export the usage summary. Try again.');
    expect(button()).toBeEnabled();
    expect(downloadBlob).not.toHaveBeenCalled();

    /* The read's own timeout is no network failure, so a reconnect runs nothing. */
    rerender(<UsageSummaryCard connected={false} versions={VERSIONS} />);
    rerender(<UsageSummaryCard connected versions={VERSIONS} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t export the usage summary. Try again.');
  });

  it('names a service that predates the export', async () => {
    vi.mocked(authFetch).mockResolvedValue(new Response('{"detail":"Not Found"}', { status: 404 }));
    render(<UsageSummaryCard connected versions={VERSIONS} />);
    await userEvent.click(button());
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('This Cowork service can’t export a usage summary yet.'));
    expect(downloadBlob).not.toHaveBeenCalled();
  });

  it('says so when this app can\'t save files', async () => {
    vi.mocked(authFetch).mockResolvedValue(zip());
    downloadBlob.mockReturnValue(false);
    render(<UsageSummaryCard connected versions={VERSIONS} />);
    await userEvent.click(button());
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('This app can’t save files.'));
  });
});
