import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

/* The Factory row reads the sidecar's /factory/version beside /health. A
   cowork-server without Factory routes answers that route with a 404, and
   the row then shows a dash. Any other failed read shows Unavailable instead.
   Either way the Server and Agent rows keep their versions. */

const routes = vi.hoisted(() => ({ factory: null, health: null }));
// authFetch stands in for the transport, so the real factoryVersion module
// (status check, body validation) runs against these answers.
vi.mock('../../api', () => ({
  BASE: 'http://127.0.0.1:26866/api/v1',
  SHORT_REQUEST_TIMEOUT_MS: 10_000,
  authFetch: vi.fn(async (url) => {
    if (url !== 'http://127.0.0.1:26866/api/v1/factory/version') throw new Error(`unexpected ${url}`);
    return routes.factory();
  }),
  fetchHealth: vi.fn((...args) => routes.health(...args)),
}));
vi.mock('../../../platform/host', () => ({
  host: {
    isElectron: true,
    getPlatform: () => 'darwin',
    checkForUpdates: vi.fn(),
    applyUpdate: vi.fn(),
  },
  getVersionInfo: vi.fn(async () => ({ app: '2.26.10.4.1', ui: null, source: 'bundled', buildKind: 'prod' })),
  isElectron: true,
}));
vi.mock('../../lib/clipboard', () => ({ copyText: vi.fn(async () => true) }));

import UpdatesSection from './UpdatesSection';
import { BACKEND_VERSION_RETRY_MS } from '../../lib/useBackendVersions';
import { authFetch, fetchHealth } from '../../api';
import { resetFactoryVersionStoreForTests } from '../../factory/useFactoryVersion';
import { copyText } from '../../lib/clipboard';

const jsonRes = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const HEALTH = { status: 'ok', server_version: '0.26.10.5.2', anton_version: '2.26.10.5.1' };

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  /* The row reads the shared Factory answer, which outlives a test. */
  resetFactoryVersionStoreForTests();
  routes.health = () => Promise.resolve(HEALTH);
});
afterEach(() => { vi.useRealTimers(); });

async function renderDetails() {
  render(<UpdatesSection serverOnline footer={null} />);
  // Both reads settle; well short of the retry interval.
  await act(async () => { await vi.advanceTimersByTimeAsync(50); });
  fireEvent.click(screen.getByRole('button', { name: /^Details$/ }));
}

function rowText(label) {
  return screen.getByText(label, { selector: 'span.text-ink-3' }).parentElement.textContent;
}

describe('UpdatesSection Factory row', () => {
  it('shows the digest of the Factory API markers when the Factory route answers', async () => {
    routes.factory = async () => jsonRes({ factory_api_version: '0123456789ab', factory_api_markers: ['api-markers', 'factory-api-110'] });
    await renderDetails();

    expect(rowText('Factory')).toBe('Factory0123456789ab');
    fireEvent.click(screen.getByRole('button', { name: /^Copy$/ }));
    await act(async () => {});
    expect(copyText.mock.calls[0][0]).toMatch(/\nAgent: 2\.26\.10\.5\.1\nFactory: 0123456789ab$/);
  });

  it('shows the integer version of a sidecar that predates API markers', async () => {
    routes.factory = async () => jsonRes({ factory_api_version: 91 });
    await renderDetails();

    expect(rowText('Factory')).toBe('Factory91');
  });

  it('shows a dash on a 404 and leaves Server and Agent alone', async () => {
    routes.factory = async () => jsonRes({ detail: 'Not Found' }, 404);
    await renderDetails();

    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(rowText('Server')).toBe('Server0.26.10.5.2');
    expect(rowText('Agent')).toBe('Agent2.26.10.5.1');
    expect(rowText('Factory')).toBe('Factory—');
    expect(screen.queryByText('Unavailable')).toBeNull();

    // The 404 does not start the /health retry.
    await act(async () => { await vi.advanceTimersByTimeAsync(BACKEND_VERSION_RETRY_MS * 3); });
    expect(fetchHealth).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a 500', async () => jsonRes({ detail: 'boom' }, 500)],
    ['a network error', async () => { throw new TypeError('Failed to fetch'); }],
  ])('shows Unavailable, not the dash, for %s and leaves Server and Agent alone', async (_label, answer) => {
    routes.factory = answer;
    await renderDetails();

    expect(rowText('Server')).toBe('Server0.26.10.5.2');
    expect(rowText('Agent')).toBe('Agent2.26.10.5.1');
    expect(rowText('Factory')).toBe('FactoryUnavailable');
    fireEvent.click(screen.getByRole('button', { name: /^Copy$/ }));
    await act(async () => {});
    expect(copyText.mock.calls[0][0]).toMatch(/\nFactory: Unavailable$/);
  });

  it('shows the Server row placeholder in the Factory row until the route answers', async () => {
    routes.factory = () => new Promise(() => {});
    routes.health = () => new Promise(() => {});
    render(<UpdatesSection serverOnline footer={null} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: /^Details$/ }));

    expect(rowText('Server')).toBe('ServerLoading…');
    expect(rowText('Factory')).toBe('FactoryLoading…');
  });

  it('keeps the Factory row on Loading, not the dash, while its read is still on its way after /health answers', async () => {
    routes.factory = () => new Promise(() => {});
    await renderDetails();

    expect(rowText('Server')).toBe('Server0.26.10.5.2');
    expect(rowText('Factory')).toBe('FactoryLoading…');
  });
});
