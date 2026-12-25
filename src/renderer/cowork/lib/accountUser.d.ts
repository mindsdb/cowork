/* Hand-written types for accountUser.js. Only the members TypeScript
   callers use are declared; extend as they need more. */

/** The signed-in account, decoded from the access token
 *  (accountUserFromToken). */
export interface AccountUser {
  name: string | null;
  email: string | null;
  username: string | null;
  sub: string | null;
  picture: string | null;
  org: string | null;
  orgId: string | null;
  orgIsPersonal: boolean;
}

/** The avatar's initials: the first letters of the first two name words,
 *  else the email's first letter, else "?". */
export function accountInitials(user: Pick<AccountUser, 'name' | 'email'> | null | undefined): string;
