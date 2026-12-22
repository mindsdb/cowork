// A scheduled task's left-out connections. They follow the server's rules for
// a run, which are the composer's rules for a mute (connectionMutes.ts).

import {
  type ConnectionEntry, type Connector, connectionEntryFor, matchesConnectionEntry, normalizeConnectionEntry
} from './connectionMutes';

/** A task's stored exclusions, trimmed, keeping each database's id and shared mark. */
export function scheduleConnectionExclusions(list: unknown): ConnectionEntry[] {
  if (!Array.isArray(list)) return [];
  return list.map(normalizeConnectionEntry).filter((entry) => entry !== null);
}

/** Whether a task's exclusion leaves `connector` out, as the server decides it for a run. */
export function matchesScheduleExclusion(
  exclusion: ConnectionEntry,
  connector: Connector,
  connectors: readonly Connector[] = [],
) {
  return matchesConnectionEntry(exclusion, connector, connectors);
}

/** A task's exclusions with `connector` given back (`allowed`) or left out. */
export function toggleScheduleExclusion(
  exclusions: readonly ConnectionEntry[],
  connector: Connector,
  allowed: boolean,
  connectors: readonly Connector[] = [],
) {
  const remaining = exclusions.filter((entry) => !matchesScheduleExclusion(entry, connector, connectors));
  const entry = connectionEntryFor(connector);
  return allowed || !entry ? remaining : [...remaining, entry];
}
