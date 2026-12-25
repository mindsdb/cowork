/*
 * The Factory API contract markers the sidecar reports, with the branch and
 * commit its checkout runs. The app reads it through useFactoryVersion:
 * Settings, for the Factory row in Updates, its Factory group and Health, and
 * the Project rail, for its Connections card. Only the copied diagnostics
 * read it here directly. A cowork-server without Factory routes answers this
 * route with a 404, the one sign on screen that such a server ran. So a 404
 * reads as `missing`, and every other failure reads as `failed`.
 */
import { authFetch, BASE, SHORT_REQUEST_TIMEOUT_MS } from '../api';

/* cowork-server mirrors this route in cowork/factory/router.py, and the
   body's fields in cowork/factory/schemas.py (FactoryVersion). */
export const FACTORY_VERSION_PATH = '/factory/version';

/* A contract marker's name: lowercase letters and digits in words joined by
   single hyphens, at most FACTORY_API_MARKER_MAX_CHARS characters. Mirrors
   FACTORY_API_MARKER_PATTERN and FACTORY_API_MARKER_MAX_CHARS in
   cowork-server's cowork/factory/schemas.py. */
export const FACTORY_API_MARKER_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const FACTORY_API_MARKER_MAX_CHARS = 64;

/* The marker that stands for the Factory API up to its last integer
   version, 110: every route a gate on an integer version waits for. */
export const FACTORY_API_BASELINE_MARKER = 'factory-api-110';

/* The digest the body carries in factory_api_version: the first 12 hex
   characters of the SHA-256 of the sorted markers joined by newlines
   (factory_api_digest in cowork-server's cowork/factory/schemas.py). */
const FACTORY_API_DIGEST = /^[0-9a-f]{12}$/;

const MARKER_FILE = /^\.\/api-markers\/(.+)\.md$/;

/* The contract markers this build's Factory panes are written against, one
   file in ./api-markers for each change to the Factory API. cowork-server
   keeps a file of the same name in cowork/factory/api_markers, so a change
   adds a file on each side and two changes never edit the same line.
   src/shared/factory-contract.test.ts checks that the two folders hold the
   same names. */
export const FACTORY_API_MARKERS = Object.keys(
  import.meta.glob('./api-markers/*.md', { eager: true, query: '?raw', import: 'default' }),
).map((key) => MARKER_FILE.exec(key)[1]).sort();

/* The longest branch name the body may carry. Mirrors _BRANCH_MAX_CHARS in
   cowork-server's cowork/factory/checkout.py, which counts code points as
   Python's len() does. */
export const BRANCH_MAX_CHARS = 255;

/* A full commit SHA, the shape cowork-server's cowork/factory/checkout.py
   (_COMMIT) lets through. */
const COMMIT_SHA = /^[0-9a-f]{40}$/;

/**
 * The body the sidecar answers with: FactoryVersion in cowork-server's
 * cowork/factory/schemas.py.
 *
 * @typedef {object} FactoryVersionBody
 * @property {boolean} [rule_cards] True when the sidecar checks a proposal’s quote and accepts rule-card answers.
 * @property {boolean} [autopilot_saves] True when the sidecar saves a project lesson or a new repository fact
 *   on its own under Autopilot, with its source, rather than holding it on a card.
 * @property {string|number} factory_api_version The digest of the sorted
 *   markers, 12 lowercase hex characters. An older sidecar, one that predates
 *   API markers, answers an integer here.
 * @property {string[]} [factory_api_markers] The sorted contract markers the
 *   sidecar speaks. Absent from an older sidecar.
 * @property {string|null} [branch] The sidecar checkout's branch, such as
 *   "factory-m0"; null when HEAD is detached or unknown. Absent from older
 *   sidecars.
 * @property {string|null} [commit] The checkout's full 40-hex commit SHA; null
 *   when unknown. Absent from older sidecars.
 */

/**
 * What one read of the route found: `version` for a 200 whose body holds
 * well-formed markers and their digest, or an older sidecar's integer
 * factory_api_version and no markers. `version` is the digest, or the
 * integer as a string; `markers` is the sorted list, or null from an older
 * sidecar. The result carries the checkout's `branch` and `commit` when the
 * body holds well-formed ones and null otherwise (an older sidecar's body has
 * neither and still reads as `version`). `missing` is a 404, where the
 * sidecar is a cowork-server without Factory routes; `failed` is any other
 * status, a network failure, a timeout or a malformed body.
 *
 * @typedef {{kind: 'version', version: string, markers: string[]|null, branch: string|null, commit: string|null, rule_cards?: true,
 *   autopilot_saves?: true}
 *   | {kind: 'missing'}
 *   | {kind: 'failed'}} FactoryVersionResult
 */

/**
 * The markers each side lacks: `sidecarLacks` holds the desktop's markers the
 * sidecar doesn't speak, and `desktopLacks` the sidecar's markers this build
 * doesn't know. Both empty means the two speak the same Factory API.
 *
 * @typedef {{sidecarLacks: string[], desktopLacks: string[]}} FactoryApiMarkerGap
 */

/**
 * Whether `value` is a well-formed contract marker name.
 *
 * @param {unknown} value
 * @returns {value is string}
 */
export function isFactoryApiMarker(value) {
  return typeof value === 'string' && value.length <= FACTORY_API_MARKER_MAX_CHARS && FACTORY_API_MARKER_PATTERN.test(value);
}

/**
 * Compare the sidecar's markers with this build's.
 *
 * @param {readonly string[]} sidecarMarkers
 * @param {readonly string[]} [desktopMarkers] Defaults to FACTORY_API_MARKERS.
 * @returns {FactoryApiMarkerGap}
 */
export function compareFactoryApiMarkers(sidecarMarkers, desktopMarkers = FACTORY_API_MARKERS) {
  const sidecar = new Set(sidecarMarkers);
  const desktop = new Set(desktopMarkers);
  return {
    sidecarLacks: [...desktop].filter((marker) => !sidecar.has(marker)).sort(),
    desktopLacks: [...sidecar].filter((marker) => !desktop.has(marker)).sort(),
  };
}

/**
 * Whether the sidecar serves what the integer Factory API `version` added,
 * for a gate that predates API markers. A sidecar that answers markers serves
 * it when it lists FACTORY_API_BASELINE_MARKER, which carries every integer
 * version's routes; an older sidecar serves its own integer and the ones
 * before it.
 *
 * @param {FactoryVersionResult|null|undefined} result
 * @param {number} version
 * @returns {boolean}
 */
export function servesFactoryApiVersion(result, version) {
  if (result?.kind !== 'version') return false;
  if (result.markers !== null) return result.markers.includes(FACTORY_API_BASELINE_MARKER);
  return Number(result.version) >= version;
}

/**
 * Whether the sidecar lists `marker` among the contract markers it speaks,
 * for a gate on a change made after API markers. An older sidecar, one that
 * answers an integer, speaks no marker.
 *
 * @param {FactoryVersionResult|null|undefined} result
 * @param {string} marker
 * @returns {boolean}
 */
export function servesFactoryApiMarker(result, marker) {
  return result?.kind === 'version' && result.markers !== null && result.markers.includes(marker);
}

/**
 * The body's branch when it is a non-empty string of at most
 * BRANCH_MAX_CHARS code points, else null.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
function branchFromBody(value) {
  if (typeof value !== 'string' || value.length === 0) return null;
  return [...value].length <= BRANCH_MAX_CHARS ? value : null;
}

/**
 * The body's commit when it is a full 40-hex SHA, else null.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
function commitFromBody(value) {
  return typeof value === 'string' && COMMIT_SHA.test(value) ? value : null;
}

/**
 * The body's API: its digest and sorted markers, or an older sidecar's
 * integer as a string with null markers. Null for anything else, such as a
 * marker that fails FACTORY_API_MARKER_PATTERN, an empty list, or an integer
 * beside markers.
 *
 * @param {Record<string, unknown>} body
 * @returns {{version: string, markers: string[]|null}|null}
 */
function apiFromBody(body) {
  const { factory_api_version: version, factory_api_markers: markers } = body;
  if (markers === undefined) return Number.isInteger(version) ? { version: String(version), markers: null } : null;
  if (typeof version !== 'string' || !FACTORY_API_DIGEST.test(version)) return null;
  if (!Array.isArray(markers) || markers.length === 0 || !markers.every(isFactoryApiMarker)) return null;
  return { version, markers: [...markers].sort() };
}

/**
 * The result for a 200's body. The body comes off the wire, so its shape is
 * checked rather than trusted. A malformed branch or commit reads as null
 * rather than failing the read: the API alone still answers whether the
 * Factory route is there.
 *
 * @param {unknown} body
 * @returns {FactoryVersionResult}
 */
function resultFromBody(body) {
  if (!body || typeof body !== 'object') return { kind: 'failed' };
  const api = apiFromBody(body);
  if (!api) return { kind: 'failed' };
  return {
    kind: 'version',
    ...api,
    branch: branchFromBody(body.branch),
    commit: commitFromBody(body.commit),
    ...(body.rule_cards === true && { rule_cards: true }),
    ...(body.autopilot_saves === true && { autopilot_saves: true }),
  };
}

/**
 * Read the Factory API markers, bounded the way fetchHealth's read is: the
 * request (and the wait for its access token on web) is aborted once
 * `timeoutMs` passes. It never rejects.
 *
 * @param {{timeoutMs?: number}} [options] Defaults to SHORT_REQUEST_TIMEOUT_MS.
 * @returns {Promise<FactoryVersionResult>}
 */
export async function fetchFactoryVersion({ timeoutMs } = {}) {
  let timer = null;
  try {
    /* Everything that touches the api module stays inside the try: Settings
       tests mock that module wholesale, and a missing export there must read
       as a failed read rather than break the panel. */
    const ctrl = new AbortController();
    timer = setTimeout(() => ctrl.abort(), timeoutMs ?? SHORT_REQUEST_TIMEOUT_MS);
    const res = await authFetch(BASE + FACTORY_VERSION_PATH, {
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json' },
    });
    if (res.status === 404) return { kind: 'missing' };
    if (res.status !== 200) return { kind: 'failed' };
    return resultFromBody(await res.json());
  } catch {
    return { kind: 'failed' };
  } finally {
    clearTimeout(timer);
  }
}
