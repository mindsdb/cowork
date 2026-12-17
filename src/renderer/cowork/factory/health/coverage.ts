/*
 * The coverage route's body, as Factory health reads it. This file mirrors
 * cowork-server: HARNESSES mirrors Harness in cowork/factory/ask_records.py,
 * UNPRICED_REASONS mirrors CountedUnpricedReason in cowork/factory/schemas.py
 * (UnpricedReason in cowork/factory/prices.py plus `unknown`), and
 * FACTORY_COVERAGE_PATH, the other literals and the models (FactoryCoverage,
 * CoverageGroup, EngineerCount, SessionCoverage) mirror
 * cowork/factory/schemas.py. parsers.test.ts pins the values. Change both
 * sides together.
 *
 * The body comes off the wire, so each field is checked rather than trusted,
 * and a body that doesn't match reads as a failed read, never as "no data".
 */
import type { StartPath } from '../harness/harnessOptions';
import { MalformedBody, oneOf, record, text } from './parseHelpers';

/* Relative to BASE (/api/v1), so the route is /api/v1/factory/coverage. The
   server's FACTORY_COVERAGE_PATH is the same route relative to its factory
   router. */
export const FACTORY_COVERAGE_PATH = '/factory/coverage';

export const TELEMETRY_STATES = [
  'on', 'off_user_exporter', 'off_nothing_arriving', 'codex_not_arriving', 'not_used',
] as const;
export type TelemetryState = typeof TELEMETRY_STATES[number];

export const LAUNCH_PATHS = ['claude_own_login', 'claude_mindshub', 'codex_tab', 'codex_engine', 'anton'] as const;
export type LaunchPath = typeof LAUNCH_PATHS[number];

/* The harness menu's entry for each launch path, whose name the pane shows:
   `harnessMenu.<entry>` in the factory catalog. */
export const LAUNCH_PATH_ENTRIES = {
  claude_own_login: 'claudeOwn', claude_mindshub: 'claudeMindsHub', codex_tab: 'codexOwn', codex_engine: 'codexMindsHub', anton: 'anton',
} as const satisfies Record<LaunchPath, StartPath>;

/* The launch paths in the harness menu's order, which a per-path count lists
   them in: "1 Codex · MindsHub, 0 Codex · your sign-in". */
export const LAUNCH_PATHS_IN_MENU_ORDER: readonly LaunchPath[] = ['claude_own_login', 'claude_mindshub', 'codex_engine', 'codex_tab', 'anton'];

export const HARNESSES = ['claude_code', 'codex_tab', 'codex_engine', 'anton'] as const;
export type Harness = typeof HARNESSES[number];

export const TURN_SOURCES = ['hook', 'engine', 'anton', 'agent_view'] as const;
export type TurnSource = typeof TURN_SOURCES[number];

export const MAKERS = ['session', 'subagent', 'workflow'] as const;
export type Maker = typeof MAKERS[number];

/* Why a request has no list price. `served_unknown` and `not_proxied` are
   the proxy's misses, and `unknown` is a stored reason that is NULL or
   outside the rest of this list. */
export const UNPRICED_REASONS = [
  'no_row', 'price_ambiguous', 'fast_tier', 'tier_unknown', 'served_unknown', 'not_proxied', 'unknown',
] as const;
export type UnpricedReason = typeof UNPRICED_REASONS[number];

/* Every Anton agent runs on MindsHub until key-paid calls are recorded. */
export const ANTON_PAYERS = ['mindshub'] as const;
export type AntonPayer = typeof ANTON_PAYERS[number];

export const ENGINEER_HARNESSES = ['claude_code', 'codex', 'anton'] as const;
export type EngineerHarness = typeof ENGINEER_HARNESSES[number];

/* The harness menu's plain name for each harness the engineers are counted
   by, which holds both of its paths: `harnessMenu.<entry>`. */
export const ENGINEER_HARNESS_ENTRIES = {
  claude_code: 'claude', codex: 'codex', anton: 'anton',
} as const satisfies Record<EngineerHarness, string>;

export interface CoverageGroup {
  agent: Harness;
  /* The user whose turns these are. The pane doesn't print it: one laptop
     holds one user. It keeps two users' otherwise equal groups apart. */
  user_id: string;
  launch_path: LaunchPath;
  harness_version: string | null;
  source: TurnSource;
  /* Turns with `complete` true. */
  turns: number;
  /* Of `turns`, those with at least one request record. */
  turns_with_requests: number;
  /* Turns with `complete` false, counted apart. */
  incomplete_turns: number;
  /* The requests of the group's turns, complete or not; the counts below
     cover the same requests. */
  requests_by_maker: Partial<Record<Maker, number>>;
  priced_requests: number;
  unpriced_requests_by_reason: Partial<Record<UnpricedReason, number>>;
  /* An Anton group's requests by payer; empty for every other harness. */
  anton_requests_by_payer: Partial<Record<AntonPayer, number>>;
}

export interface EngineerCount {
  harness: EngineerHarness;
  engineers: number;
  per_path: Partial<Record<LaunchPath, number>>;
}

export interface SessionCoverage {
  session_id: string;
  /* From 0 to 1, or null while the session has no turn. */
  hook_turn_share: number | null;
  telemetry: TelemetryState;
}

export interface FactoryCoverage {
  groups: CoverageGroup[];
  engineers: EngineerCount[];
  sessions: SessionCoverage[];
}

function count(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < 0) throw new MalformedBody();
  return value as number;
}

function counts<K extends string>(keys: readonly K[], value: unknown): Partial<Record<K, number>> {
  if (value === undefined) return {};
  const parsed: Partial<Record<K, number>> = {};
  for (const [key, n] of Object.entries(record(value))) parsed[oneOf(keys, key)] = count(n);
  return parsed;
}

function list<T>(value: unknown, parse: (item: unknown) => T): T[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new MalformedBody();
  return value.map(parse);
}

function group(value: unknown): CoverageGroup {
  const body = record(value);
  const version = body.harness_version;
  if (version !== undefined && version !== null && typeof version !== 'string') throw new MalformedBody();
  return {
    agent: oneOf(HARNESSES, body.agent),
    user_id: text(body.user_id),
    launch_path: oneOf(LAUNCH_PATHS, body.launch_path),
    harness_version: version ?? null,
    source: oneOf(TURN_SOURCES, body.source),
    turns: count(body.turns),
    turns_with_requests: count(body.turns_with_requests),
    incomplete_turns: count(body.incomplete_turns),
    requests_by_maker: counts(MAKERS, body.requests_by_maker),
    priced_requests: count(body.priced_requests),
    unpriced_requests_by_reason: counts(UNPRICED_REASONS, body.unpriced_requests_by_reason),
    anton_requests_by_payer: counts(ANTON_PAYERS, body.anton_requests_by_payer),
  };
}

function engineers(value: unknown): EngineerCount {
  const body = record(value);
  return {
    harness: oneOf(ENGINEER_HARNESSES, body.harness),
    engineers: count(body.engineers),
    per_path: counts(LAUNCH_PATHS, body.per_path),
  };
}

function session(value: unknown): SessionCoverage {
  const body = record(value);
  const share = body.hook_turn_share;
  if (share !== undefined && share !== null
    && (typeof share !== 'number' || !Number.isFinite(share) || share < 0 || share > 1)) throw new MalformedBody();
  return {
    session_id: text(body.session_id),
    hook_turn_share: share ?? null,
    telemetry: oneOf(TELEMETRY_STATES, body.telemetry),
  };
}

/** The checked body, or null when it doesn't match the contract. */
export function parseFactoryCoverage(body: unknown): FactoryCoverage | null {
  try {
    const parsed = record(body);
    return {
      groups: list(parsed.groups, group),
      engineers: list(parsed.engineers, engineers),
      sessions: list(parsed.sessions, session),
    };
  } catch (error) {
    if (error instanceof MalformedBody) return null;
    throw error;
  }
}
