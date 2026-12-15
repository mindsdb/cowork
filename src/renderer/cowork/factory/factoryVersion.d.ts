/* Hand-written types for factoryVersion.js, the same pattern as api.d.ts. The
   JSDoc typedefs in factoryVersion.js are the source; keep the two in step. */

export const FACTORY_VERSION_PATH: '/factory/version';
export const FACTORY_API_MARKER_PATTERN: RegExp;
export const FACTORY_API_MARKER_MAX_CHARS: 64;
export const FACTORY_API_BASELINE_MARKER: 'factory-api-110';
export const BRANCH_MAX_CHARS: 255;

/** The sorted contract markers this build is written against, one file each in ./api-markers. */
export const FACTORY_API_MARKERS: readonly string[];

/**
 * What one read of /factory/version found: `version` for a 200 with
 * well-formed markers and their digest, or an older sidecar's integer
 * factory_api_version and null markers, carrying the checkout's branch and
 * commit when the body holds well-formed ones and null otherwise; `missing`
 * for a 404, the answer of a cowork-server without Factory routes; `failed`
 * for anything else.
 */
export type FactoryVersionResult =
  | {
    kind: 'version'; version: string; markers: string[] | null; branch: string | null; commit: string | null; rule_cards?: true;
    /** The sidecar saves a project lesson or a new repository fact on its own under Autopilot. */
    autopilot_saves?: true;
  }
  | { kind: 'missing' }
  | { kind: 'failed' };

/** The markers each side lacks; both empty when the two speak the same Factory API. */
export interface FactoryApiMarkerGap {
  sidecarLacks: string[];
  desktopLacks: string[];
}

/** Whether `value` is a well-formed contract marker name. */
export function isFactoryApiMarker(value: unknown): value is string;

/** Compare the sidecar's markers with this build's (or `desktopMarkers`). */
export function compareFactoryApiMarkers(sidecarMarkers: readonly string[], desktopMarkers?: readonly string[]): FactoryApiMarkerGap;

/** Whether the sidecar serves what the integer Factory API `version` added: any marker sidecar does. */
export function servesFactoryApiVersion(result: FactoryVersionResult | null | undefined, version: number): boolean;

/** Whether the sidecar lists `marker` among its contract markers; an older, integer sidecar lists none. */
export function servesFactoryApiMarker(result: FactoryVersionResult | null | undefined, marker: string): boolean;

/** Read the route once, bounded by `timeoutMs`. It never rejects. */
export function fetchFactoryVersion(options?: { timeoutMs?: number }): Promise<FactoryVersionResult>;
