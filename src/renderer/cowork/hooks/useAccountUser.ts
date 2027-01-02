import { useEffect, useRef, useState } from 'react';
import { getAccessToken, onMindsHubAuthChanged } from '../../platform/host';
import { accountUserFromToken, type AccountUser } from '../lib/accountUser';
import { subscribeOrganizationChanges } from '../lib/organizationChanges';
import { decodeJwtPayload } from '../lib/jwtClaims';

export type AccountSessionRead =
  | { state: 'signed_in'; expiresAt: number }
  | { state: 'signed_out' | 'no_access_token' | 'unknown' };

interface AccountReadOptions {
  active?: boolean;
  onSessionRead?: (session: AccountSessionRead) => void;
}

// The signed-in account identity, decoded from the access token — null while
// loading and when signed out. Shared by the settings Account section and the
// sidebar user menu.
//
// Re-runs when the signed-in state flips (ENG-761): previously signing in
// while a consumer was already mounted never re-read the token — the UI
// stayed on its signed-out state. The cancelled guard means a stale
// resolution (from a slow network refresh in getAccessToken) can't overwrite
// a newer run.
//
// `active` false reads no token and answers null, for a surface that needs
// the account only while one of its features is on (useSharingOrgName).
//
// Also re-reads after an in-place organization switch (a newer UI on an older
// desktop shell), so console links never name the org just left (ENG-4333).
export function useAccountUser(isSsoConnected = false, { active = true, onSessionRead }: AccountReadOptions = {}): AccountUser | null {
  const [accountUser, setAccountUser] = useState<AccountUser | null>(null);
  const [orgVersion, setOrgVersion] = useState(0);
  const observedLogout = useRef(false);

  useEffect(() => {
    if (!active) return undefined;
    return subscribeOrganizationChanges(() => setOrgVersion((v) => v + 1));
  }, [active]);

  useEffect(() => {
    if (!active) return undefined;
    let generation = 0;
    function read() {
      const start = ++generation;
      onSessionRead?.({ state: 'unknown' });
      getAccessToken().then((token) => {
        if (generation !== start) return;
        setAccountUser(accountUserFromToken(token));
        if (!onSessionRead) return;
        if (!token) {
          onSessionRead({ state: observedLogout.current ? 'signed_out' : 'no_access_token' });
          return;
        }
        // A failed refresh can return the old access token. Its expiry lets a
        // menu opened later distinguish a live session from a failed read.
        const exp = decodeJwtPayload(token)?.exp;
        onSessionRead(typeof exp === 'number' && Number.isFinite(exp)
          ? { state: 'signed_in', expiresAt: exp * 1000 } : { state: 'unknown' });
      }).catch(() => { /* No account update; the session read remains unknown. */ });
    }
    // The account can refresh before the UI opens, and a newer refresh can
    // arrive before the opening read returns. Follow every transition when
    // App needs the lifetime of the session, including repeat sign-ins.
    const stop = onSessionRead && onMindsHubAuthChanged(({ authenticated }) => {
      observedLogout.current = !authenticated;
      if (authenticated) { read(); return; }
      // Main pushes false only after it has cleared the whole SSO session.
      // That is definitive even if the Factory owner has not updated yet.
      generation++;
      setAccountUser(null);
      onSessionRead({ state: 'signed_out' });
    });
    read();
    return () => { generation++; stop?.(); };
  }, [isSsoConnected, active, orgVersion, onSessionRead]);

  return active ? accountUser : null;
}
