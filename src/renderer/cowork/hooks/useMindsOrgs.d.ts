/* Hand-written types for useMindsOrgs.js. Only the members TypeScript
   callers use are declared; extend as they need more. */

import type { MindsOrg } from '../../../shared/minds-orgs';

export interface MindsOrgsState {
  /** The person's organizations; empty while the read is in flight, after a
   *  failed read, and while signed out. */
  orgs: MindsOrg[];
  /** The `sub` whose read `orgs` answers, or null until a read for the
   *  current identity lands. A read that reached its source lands, a partial
   *  one included, which is retried; one that didn't leaves it null until a
   *  retry lands, or until the retries run out, which lands no
   *  organizations. */
  subject: string | null;
}

/** `accountUser` is useAccountUser's result; only its `sub` keys the read. */
export function useMindsOrgs(accountUser: { sub?: string | null } | null | undefined): MindsOrgsState;
