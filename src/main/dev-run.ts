import { buildKind } from './cowork-home';
import { devRunFrom, type DevRun } from './channels';

let resolved: DevRun | null | undefined;

/** The named dev run this process is (`make dev RUN=<name>`), or null for every
 *  other run. Resolved once, like buildKind(); a malformed one throws
 *  (devRunFrom in channels.ts). */
export function devRun(): DevRun | null {
  if (resolved === undefined) resolved = devRunFrom(buildKind(), process.env);
  return resolved;
}
