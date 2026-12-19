/* Hand-written types for useAccountUser.js. */

import type { AccountUser } from '../lib/accountUser';

/** The signed-in account, decoded from the access token: null while it
 *  loads, when signed out, and while `active` is false. */
export function useAccountUser(isSsoConnected?: boolean, options?: { active?: boolean }): AccountUser | null;
