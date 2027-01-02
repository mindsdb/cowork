import { createHash } from 'node:crypto';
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

import {
  fetchFactoryVersion, compareFactoryApiMarkers, servesFactoryApiMarker, servesFactoryApiVersion, isFactoryApiMarker,
  BRANCH_MAX_CHARS, FACTORY_API_MARKERS, FACTORY_API_MARKER_MAX_CHARS, FACTORY_API_MARKER_PATTERN,
} from './factoryVersion';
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
const MARKERS = ['api-markers', 'factory-api-110'];
/* factory_api_digest in cowork-server's cowork/factory/schemas.py. */
const DIGEST = createHash('sha256').update(MARKERS.join('\n')).digest('hex').slice(0, 12);
const body = (fields = {}) => ({ factory_api_version: DIGEST, factory_api_markers: MARKERS, ...fields });
const read = (fields = {}) => ({ kind: 'version', version: DIGEST, markers: MARKERS, branch: null, commit: null, ...fields });

describe('FACTORY_API_MARKERS', () => {
  it('lists the folder\'s markers, sorted, each a well-formed name', () => {
    expect(FACTORY_API_MARKERS.length).toBeGreaterThan(0);
    expect(FACTORY_API_MARKERS).toEqual([...FACTORY_API_MARKERS].sort());
    expect(FACTORY_API_MARKERS).toEqual(expect.arrayContaining(MARKERS));
    for (const marker of FACTORY_API_MARKERS) {
      expect(marker).toMatch(FACTORY_API_MARKER_PATTERN);
      expect(marker.length).toBeLessThanOrEqual(FACTORY_API_MARKER_MAX_CHARS);
    }
  });

  /* The Codex cards say the agent asks first, which only a sidecar that sets
     ask_first on every Codex go makes true. cowork-server's
     cowork/factory/api_markers/ holds the same name. */
  it('names the Codex go the permission line depends on, so Health shows a sidecar without it', () => {
    expect(compareFactoryApiMarkers(MARKERS).sidecarLacks).toContain('work-item-mode-codex');
  });

  it('holds a description in each marker file', () => {
    for (const marker of FACTORY_API_MARKERS) {
      expect(readFileSync(join(__dirname, 'api-markers', `${marker}.md`), 'utf8').trim()).not.toBe('');
    }
  });

  it.each([
    ['factory-api-110', true],
    ['a', true],
    ['m'.repeat(FACTORY_API_MARKER_MAX_CHARS), true],
    ['m'.repeat(FACTORY_API_MARKER_MAX_CHARS + 1), false],
    ['Factory-api', false],
    ['factory--api', false],
    ['-factory', false],
    ['factory-', false],
    ['factory_api', false],
    ['factory-api\n', false],
    ['', false],
    [91, false],
  ])('reads %j as a marker: %s', (value, expected) => {
    expect(isFactoryApiMarker(value)).toBe(expected);
  });
});

describe('compareFactoryApiMarkers', () => {
  it('finds no gap between the same markers in any order', () => {
    expect(compareFactoryApiMarkers([...FACTORY_API_MARKERS].reverse())).toEqual({ sidecarLacks: [], desktopLacks: [] });
  });

  it('names the markers each side lacks', () => {
    expect(compareFactoryApiMarkers(['factory-api-110', 'zz-new', 'aa-new'], MARKERS))
      .toEqual({ sidecarLacks: ['api-markers'], desktopLacks: ['aa-new', 'zz-new'] });
  });
});

describe('servesFactoryApiVersion', () => {
  it.each([
    ['a marker sidecar', read(), 3, true],
    ['a marker sidecar without the baseline marker', { ...read(), markers: ['api-markers'] }, 3, false],
    ['an older sidecar at the version', { ...read(), version: '3', markers: null }, 3, true],
    ['an older sidecar past the version', { ...read(), version: '91', markers: null }, 2, true],
    ['an older sidecar before the version', { ...read(), version: '2', markers: null }, 3, false],
    ['a missing Factory route', { kind: 'missing' }, 2, false],
    ['a failed read', { kind: 'failed' }, 2, false],
    ['no read yet', null, 2, false],
  ])('answers %s', (_label, result, version, expected) => {
    expect(servesFactoryApiVersion(result, version)).toBe(expected);
  });
});

describe('servesFactoryApiMarker', () => {
  it.each([
    ['a sidecar that lists the marker', read(), 'factory-api-110', true],
    ['a sidecar that lacks the marker', read(), 'skill-layers', false],
    ['an older, integer sidecar', { ...read(), version: '110', markers: null }, 'factory-api-110', false],
    ['a missing Factory route', { kind: 'missing' }, 'factory-api-110', false],
    ['a failed read', { kind: 'failed' }, 'factory-api-110', false],
    ['no read yet', null, 'factory-api-110', false],
  ])('answers %s', (_label, result, marker, expected) => {
    expect(servesFactoryApiMarker(result, marker)).toBe(expected);
  });
});

describe('fetchFactoryVersion', () => {
  it('reads the markers and their digest off the Factory route', async () => {
    const fetchMock = vi.fn(async () => jsonRes(body()));
    vi.stubGlobal('fetch', fetchMock);

    expect(await fetchFactoryVersion()).toEqual(read());
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:26866/api/v1/factory/version');
  });

  it('sorts the markers', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(body({ factory_api_markers: [...MARKERS].reverse() }))));
    expect(await fetchFactoryVersion()).toEqual(read());
  });

  it('reads an older sidecar\'s integer version, with no markers', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ factory_api_version: 91, branch: 'factory-m0', commit: SHA })));
    expect(await fetchFactoryVersion()).toEqual(read({ version: '91', markers: null, branch: 'factory-m0', commit: SHA }));
  });

  it('carries the checkout\'s branch and commit when the body holds them', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(body({ branch: 'factory-m0', commit: SHA }))));
    expect(await fetchFactoryVersion()).toEqual(read({ branch: 'factory-m0', commit: SHA }));
  });

  it('reads the sidecar\'s own nulls as null', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(body({ branch: null, commit: null }))));
    expect(await fetchFactoryVersion()).toEqual(read());
  });

  it.each([
    ['a short SHA', SHA.slice(0, 12)],
    ['an upper-case SHA', SHA.toUpperCase()],
    ['a 64-hex SHA', SHA + SHA.slice(0, 24)],
    ['a SHA with a trailing newline', `${SHA}\n`],
    ['a number', 1234],
    ['an object', { sha: SHA }],
  ])('reads %s as no commit, and keeps the API and branch', async (_label, commit) => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(body({ branch: 'factory-m0', commit }))));
    expect(await fetchFactoryVersion()).toEqual(read({ branch: 'factory-m0' }));
  });

  it.each([
    ['an empty branch', ''],
    ['a branch past the bound', 'b'.repeat(BRANCH_MAX_CHARS + 1)],
    ['a number', 7],
    ['a list', ['factory-m0']],
  ])('reads %s as no branch, and keeps the API and commit', async (_label, branch) => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(body({ branch, commit: SHA }))));
    expect(await fetchFactoryVersion()).toEqual(read({ commit: SHA }));
  });

  it('keeps a branch at the bound, counted in code points as the server counts it', async () => {
    const atBound = 'b'.repeat(BRANCH_MAX_CHARS - 1) + '\u{1F33F}';
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(body({ branch: atBound, commit: SHA }))));
    expect(await fetchFactoryVersion()).toEqual(read({ branch: atBound, commit: SHA }));
  });

  it('mirrors the server\'s marker pattern and bounds', () => {
    /* cowork-server: FACTORY_API_MARKER_PATTERN and FACTORY_API_MARKER_MAX_CHARS
       in cowork/factory/schemas.py, _BRANCH_MAX_CHARS in cowork/factory/checkout.py. */
    expect(FACTORY_API_MARKER_PATTERN.source).toBe('^[a-z0-9]+(?:-[a-z0-9]+)*$');
    expect(FACTORY_API_MARKER_MAX_CHARS).toBe(64);
    expect(BRANCH_MAX_CHARS).toBe(255);
  });

  it('declares the same literals in factoryVersion.d.ts', () => {
    const declared = readFileSync(join(__dirname, 'factoryVersion.d.ts'), 'utf8');
    expect(declared).toContain(`\nexport const FACTORY_API_MARKER_MAX_CHARS: ${FACTORY_API_MARKER_MAX_CHARS};\n`);
    expect(declared).toContain(`\nexport const BRANCH_MAX_CHARS: ${BRANCH_MAX_CHARS};\n`);
  });

  it('answers missing on the 404 a cowork-server without Factory routes gives', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ detail: 'Not Found' }, false, 404)));
    expect(await fetchFactoryVersion()).toEqual({ kind: 'missing' });
  });

  it.each([401, 500])('answers failed, not missing, on a %i', async (status) => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ detail: 'nope' }, false, status)));
    expect(await fetchFactoryVersion()).toEqual({ kind: 'failed' });
  });

  it.each([
    ['a string version without markers', { factory_api_version: '1' }],
    ['a fractional version', { factory_api_version: 1.5 }],
    ['no version', {}],
    ['null', null],
    ['a list', [1]],
    ['an integer version beside markers', body({ factory_api_version: 91 })],
    ['a digest that is not 12 hex characters', body({ factory_api_version: DIGEST.toUpperCase() })],
    ['a long digest', body({ factory_api_version: `${DIGEST}0` })],
    ['no digest beside markers', { factory_api_markers: MARKERS }],
    ['markers that are not a list', body({ factory_api_markers: 'factory-api-110' })],
    ['null markers', body({ factory_api_markers: null })],
    ['an empty marker list', body({ factory_api_markers: [] })],
    ['a marker that is not a string', body({ factory_api_markers: ['factory-api-110', 92] })],
    ['a marker that breaks the pattern', body({ factory_api_markers: ['factory-api-110', 'Factory_API'] })],
    ['a marker past the bound', body({ factory_api_markers: ['m'.repeat(FACTORY_API_MARKER_MAX_CHARS + 1)] })],
  ])('answers failed for %s', async (_label, payload) => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(payload)));
    expect(await fetchFactoryVersion()).toEqual({ kind: 'failed' });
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
  vi.stubGlobal('fetch', vi.fn(async () => jsonRes(body({ rule_cards }))));
  expect((await fetchFactoryVersion()).rule_cards).toBe(rule_cards === true ? true : undefined);
});

it.each([true, false, 'true', undefined])('reads whether the sidecar saves lessons and facts on its own under Autopilot (%j)', async autopilot_saves => {
  vi.stubGlobal('fetch', vi.fn(async () => jsonRes(body({ autopilot_saves }))));
  expect((await fetchFactoryVersion()).autopilot_saves).toBe(autopilot_saves === true ? true : undefined);
});

/* The capability mirrors FactoryVersion in cowork-server's cowork/factory/schemas.py, which always sends it. */
it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)('matches the paired sidecar\'s Autopilot saves capability', () => {
  const schemas = readFileSync(join(process.env.FACTORY_SIDECAR_CHECKOUT, 'cowork/factory/schemas.py'), 'utf8');
  expect(schemas).toContain('\n    autopilot_saves: Literal[True] = True\n');
});
