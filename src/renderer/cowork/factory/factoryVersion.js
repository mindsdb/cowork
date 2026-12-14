/*
 * The Factory API version the sidecar reports, with the branch and commit
 * its checkout runs. The app reads it through useFactoryVersion: Settings,
 * for the Factory row in Updates, its Factory group and Health, and the
 * Project rail, for its Connections card. Only the copied diagnostics read it
 * here directly. A cowork-server without Factory routes answers this route
 * with a 404, the one sign on screen that such a server ran. So a 404 reads
 * as `missing`, and every other failure reads as `failed`.
 */
import { authFetch, BASE, SHORT_REQUEST_TIMEOUT_MS } from '../api';

/* cowork-server mirrors this route in cowork/factory/router.py, and the
   body's fields in cowork/factory/schemas.py (FactoryVersion). */
export const FACTORY_VERSION_PATH = '/factory/version';

/* The Factory API version this build's Factory panes are written against.
   Mirrors FACTORY_API_VERSION in cowork-server's
   cowork/factory/schemas.py; factoryVersion.test.js pins it. */
export const EXPECTED_FACTORY_API_VERSION = 111;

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
 * @property {number} factory_api_version An integer, FACTORY_API_VERSION in
 *   the same file.
 * @property {string|null} [branch] The sidecar checkout's branch, such as
 *   "factory-m0"; null when HEAD is detached or unknown. Absent from older
 *   sidecars.
 * @property {string|null} [commit] The checkout's full 40-hex commit SHA; null
 *   when unknown. Absent from older sidecars.
 */

/**
 * What one read of the route found: `version` for a 200 whose body holds an
 * integer factory_api_version, with the checkout's `branch` and `commit` when
 * the body carries well-formed ones and null otherwise (an older sidecar's
 * body has neither and still reads as `version`); `missing` for a 404, where
 * the sidecar is a cowork-server without Factory routes; `failed` for any
 * other status, a network failure, a timeout or a malformed body.
 *
 * @typedef {{kind: 'version', version: string, branch: string|null, commit: string|null, rule_cards?: true}
 *   | {kind: 'missing'}
 *   | {kind: 'failed'}} FactoryVersionResult
 */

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
 * The result for a 200's body. The body comes off the wire, so its shape is
 * checked rather than trusted. A malformed branch or commit reads as null
 * rather than failing the read: the version alone still answers whether the
 * Factory route is there.
 *
 * @param {unknown} body
 * @returns {FactoryVersionResult}
 */
function resultFromBody(body) {
  if (!body || typeof body !== 'object') return { kind: 'failed' };
  const version = body.factory_api_version;
  if (!Number.isInteger(version)) return { kind: 'failed' };
  return {
    kind: 'version',
    version: String(version),
    branch: branchFromBody(body.branch),
    commit: commitFromBody(body.commit),
    ...(body.rule_cards === true && { rule_cards: true }),
  };
}

/**
 * Read the Factory API version, bounded the way fetchHealth's read is: the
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
