import { useCallback, useEffect, useState } from 'react';

/* Closing the usage bar. A dismissal is per KEY, and the key is the warning's
   kind unless the warning narrows it: closing "620K free tokens left" keeps it
   closed while the tokens drain, and the bar comes back the moment the state
   changes to something else (free tokens used, balance low, ...).
   A balance running low is the case a bare kind gets wrong. "Low" is a band the
   balance sits in the whole way down, so one close would hide the only offer to
   top up until the balance emptied. Those warnings carry a stepped dismissKey
   instead (see balanceDismissStep in usageWarnings.ts), so a close holds for the
   step it was made in and the next step down asks again.
   Everything is forgotten once usage is healthy again, so the next time a limit
   approaches the bar shows up as new. */

const KEY = 'anton.usageBar.dismissed';

/* Dismissals are kept per organization: a warning closed in one organization
   says nothing about another's allowance or balance. No organization (signed
   out, or not known yet) uses the bare key. */
const storageKey = (scope: string | null) => (scope ? `${KEY}:${scope}` : KEY);

function read(scope: string | null): string[] {
  try {
    const raw = window.localStorage.getItem(storageKey(scope));
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((k) => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

function write(kinds: string[], scope: string | null) {
  try {
    if (kinds.length) window.localStorage.setItem(storageKey(scope), JSON.stringify(kinds));
    else window.localStorage.removeItem(storageKey(scope));
  } catch { /* storage unavailable: dismissals just don't persist */ }
}

/**
 * @param opts.resetWhenClear true only when usage is KNOWN and the bar is at
 *        rest: nothing to warn about, for every pick. "Not loaded
 *        yet" and "unreachable" must not count (that was how a closed bar came
 *        back on every launch), and neither may a warning the person merely
 *        closed, or "healthy" would just mean "closed".
 * @param opts.scope the organization the dismissals belong to.
 * @returns [dismissed keys, dismiss(key)]
 */
export function useUsageBarDismiss({ resetWhenClear = false, scope = null }: { resetWhenClear?: boolean; scope?: string | null } = {}) {
  const [state, setState] = useState(() => ({ scope, keys: read(scope) }));
  // Both adjust state during render, React's pattern for state that follows a
  // prop: another organization reads its own dismissals fresh, and healthy
  // usage forgets every dismissal for this organization.
  let current = state;
  if (current.scope !== scope) current = { scope, keys: read(scope) };
  if (resetWhenClear && current.keys.length) current = { scope, keys: [] };
  if (current !== state) setState(current);
  const dismissed = current.keys;
  useEffect(() => {
    if (resetWhenClear) write([], scope);
  }, [resetWhenClear, scope]);

  const dismiss = useCallback((key: string) => {
    if (!key) return;
    setState((prev) => {
      const keys = prev.scope === scope ? prev.keys : read(scope);
      const next = keys.includes(key) ? keys : [...keys, key];
      write(next, scope);
      return { scope, keys: next };
    });
  }, [scope]);

  return [dismissed, dismiss] as const;
}

export function resetUsageBarDismissForTests() {
  try {
    for (let i = window.localStorage.length - 1; i >= 0; i -= 1) {
      const name = window.localStorage.key(i);
      if (name === KEY || name?.startsWith(`${KEY}:`)) window.localStorage.removeItem(name);
    }
  } catch { /* storage unavailable */ }
}
