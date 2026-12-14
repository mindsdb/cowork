import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';

// Desktop shape: main adds the bearer token, so authFetch attaches nothing and
// the request goes straight to fetch.
vi.mock('../../platform/host', async (importOriginal) => ({
  ...(await importOriginal()),
  host: {
    isWeb: false,
    isElectron: true,
    getApiOrigin: () => 'http://127.0.0.1:26866',
    getAccessToken: vi.fn(async () => null),
  },
}));
vi.mock('../lib/analytics', () => ({ setAntonInstallId: vi.fn() }));

import { fetchFactoryVersion, EXPECTED_FACTORY_API_VERSION, BRANCH_MAX_CHARS } from './factoryVersion';
import { SHORT_REQUEST_TIMEOUT_MS } from '../api';

const jsonRes = (body, ok = true, status = 200) => ({
  ok,
  status,
  headers: { get: () => 'application/json' },
  json: async () => body,
  text: async () => JSON.stringify(body),
});

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const SHA = '0123456789abcdef0123456789abcdef01234567';

describe('fetchFactoryVersion', () => {
  it('reads the version off the Factory route', async () => {
    const fetchMock = vi.fn(async () => jsonRes({ factory_api_version: 1 }));
    vi.stubGlobal('fetch', fetchMock);

    expect(await fetchFactoryVersion()).toEqual({ kind: 'version', version: '1', branch: null, commit: null });
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:26866/api/v1/factory/version');
  });

  it('carries the checkout\'s branch and commit when the body holds them', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ factory_api_version: 1, branch: 'factory-m0', commit: SHA })));
    expect(await fetchFactoryVersion()).toEqual({ kind: 'version', version: '1', branch: 'factory-m0', commit: SHA });
  });

  it('reads a body without branch and commit, as an older sidecar sends, as a version', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ factory_api_version: 1 })));
    expect(await fetchFactoryVersion()).toEqual({ kind: 'version', version: '1', branch: null, commit: null });
  });

  it('reads the sidecar\'s own nulls as null', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ factory_api_version: 1, branch: null, commit: null })));
    expect(await fetchFactoryVersion()).toEqual({ kind: 'version', version: '1', branch: null, commit: null });
  });

  it.each([
    ['a short SHA', SHA.slice(0, 12)],
    ['an upper-case SHA', SHA.toUpperCase()],
    ['a 64-hex SHA', SHA + SHA.slice(0, 24)],
    ['a SHA with a trailing newline', `${SHA}\n`],
    ['a number', 1234],
    ['an object', { sha: SHA }],
  ])('reads %s as no commit, and keeps the version and branch', async (_label, commit) => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ factory_api_version: 1, branch: 'factory-m0', commit })));
    expect(await fetchFactoryVersion()).toEqual({ kind: 'version', version: '1', branch: 'factory-m0', commit: null });
  });

  it.each([
    ['an empty branch', ''],
    ['a branch past the bound', 'b'.repeat(BRANCH_MAX_CHARS + 1)],
    ['a number', 7],
    ['a list', ['factory-m0']],
  ])('reads %s as no branch, and keeps the version and commit', async (_label, branch) => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ factory_api_version: 1, branch, commit: SHA })));
    expect(await fetchFactoryVersion()).toEqual({ kind: 'version', version: '1', branch: null, commit: SHA });
  });

  it('keeps a branch at the bound, counted in code points as the server counts it', async () => {
    const atBound = 'b'.repeat(BRANCH_MAX_CHARS - 1) + '\u{1F33F}';
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ factory_api_version: 1, branch: atBound, commit: SHA })));
    expect(await fetchFactoryVersion()).toEqual({ kind: 'version', version: '1', branch: atBound, commit: SHA });
  });

  it('mirrors the server\'s FACTORY_API_VERSION and branch bound', () => {
    /* cowork-server: FACTORY_API_VERSION in cowork/factory/schemas.py,
       _BRANCH_MAX_CHARS in cowork/factory/checkout.py. */
    expect(EXPECTED_FACTORY_API_VERSION).toBe(111);
    expect(BRANCH_MAX_CHARS).toBe(255);
  });

  it('declares the same literals in factoryVersion.d.ts', () => {
    const declared = readFileSync(join(__dirname, 'factoryVersion.d.ts'), 'utf8');
    expect(declared).toContain(`\nexport const EXPECTED_FACTORY_API_VERSION: ${EXPECTED_FACTORY_API_VERSION};\n`);
    expect(declared).toContain(`\nexport const BRANCH_MAX_CHARS: ${BRANCH_MAX_CHARS};\n`);
  });

  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)('matches the paired sidecar API version', () => {
    const schemas = readFileSync(join(process.env.FACTORY_SIDECAR_CHECKOUT, 'cowork/factory/schemas.py'), 'utf8');
    expect(schemas).toContain(`\nFACTORY_API_VERSION = ${EXPECTED_FACTORY_API_VERSION}\n`);
  });

  it('answers missing on the 404 a cowork-server without Factory routes gives', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ detail: 'Not Found' }, false, 404)));
    expect(await fetchFactoryVersion()).toEqual({ kind: 'missing' });
  });

  it.each([401, 500])('answers failed, not missing, on a %i', async (status) => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ detail: 'nope' }, false, status)));
    expect(await fetchFactoryVersion()).toEqual({ kind: 'failed' });
  });

  it('answers failed for a body without an integer version', async () => {
    for (const body of [{ factory_api_version: '1' }, { factory_api_version: 1.5 }, {}, null, [1]]) {
      vi.stubGlobal('fetch', vi.fn(async () => jsonRes(body)));
      expect(await fetchFactoryVersion()).toEqual({ kind: 'failed' });
    }
  });

  it('answers failed when fetch throws', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    expect(await fetchFactoryVersion()).toEqual({ kind: 'failed' });
  });

  it('answers failed at the bound on a server that holds the request open', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })));

    let settled = null;
    fetchFactoryVersion().then((result) => { settled = result; });
    await vi.advanceTimersByTimeAsync(SHORT_REQUEST_TIMEOUT_MS - 1);
    expect(settled).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toEqual({ kind: 'failed' });
  });
});

it.each([true, false, 'true', undefined])('reads verified rule card support (%j)', async rule_cards => {
  vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ factory_api_version: EXPECTED_FACTORY_API_VERSION, rule_cards })));
  expect((await fetchFactoryVersion()).rule_cards).toBe(rule_cards === true ? true : undefined);
});
