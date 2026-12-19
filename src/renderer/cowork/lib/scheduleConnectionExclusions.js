// A scheduled task's left-out connections. They follow the server's rules for
// a run, which are the composer's rules for a mute (connectionMutes.js).

import { connectionEntryFor, matchesConnectionEntry, normalizeConnectionEntry } from './connectionMutes';

/** A task's stored exclusions, trimmed, keeping each database's id and shared mark. */
export function scheduleConnectionExclusions(list) {
  if (!Array.isArray(list)) return [];
  return list.map(normalizeConnectionEntry).filter(Boolean);
}

/** Whether a task's exclusion leaves `connector` out, as the server decides it for a run. */
export function matchesScheduleExclusion(exclusion, connector, connectors = []) {
  return matchesConnectionEntry(exclusion, connector, connectors);
}

/** A task's exclusions with `connector` given back (`allowed`) or left out. */
export function toggleScheduleExclusion(exclusions, connector, allowed, connectors = []) {
  const remaining = exclusions.filter((entry) => !matchesScheduleExclusion(entry, connector, connectors));
  const entry = connectionEntryFor(connector);
  return allowed || !entry ? remaining : [...remaining, entry];
}
