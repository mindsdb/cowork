/* Hand-written types for useAccountUser.js. */

import type { AccountUser } from '../lib/accountUser';

/** The signed-in account, decoded from the access token: null while it
 *  loads, when signed out, and while `active` is false. */
export type AccountSessionRead =
  | { state: 'signed_in'; expiresAt: number }
  | { state: 'signed_out' | 'no_access_token' | 'unknown' };

export function useAccountUser(isSsoConnected?: boolean, options?: {
  active?: boolean;
  onSessionRead?: (session: AccountSessionRead) => void;
}): AccountUser | null;
