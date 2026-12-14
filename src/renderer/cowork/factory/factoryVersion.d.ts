/* Hand-written types for factoryVersion.js, the same pattern as api.d.ts. The
   JSDoc typedefs in factoryVersion.js are the source; keep the two in step. */

export const FACTORY_VERSION_PATH: '/factory/version';
export const EXPECTED_FACTORY_API_VERSION: 105;
export const BRANCH_MAX_CHARS: 255;

/**
 * What one read of /factory/version found: `version` for a 200 with an
 * integer factory_api_version, carrying the checkout's branch and commit when
 * the body holds well-formed ones and null otherwise; `missing` for a 404,
 * the answer of a cowork-server without Factory routes; `failed` for anything
 * else.
 */
export type FactoryVersionResult =
  | { kind: 'version'; version: string; branch: string | null; commit: string | null; rule_cards?: true }
  | { kind: 'missing' }
  | { kind: 'failed' };

/** Read the route once, bounded by `timeoutMs`. It never rejects. */
export function fetchFactoryVersion(options?: { timeoutMs?: number }): Promise<FactoryVersionResult>;
