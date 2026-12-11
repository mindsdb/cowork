import { useCallback, useState } from 'react';

interface AccountQuery {
  accountKey: string;
  query: string;
}

/* Factory's search query, which the search modal edits and each pane's
   search field shows. It belongs to one account: a new account key reads ''
   in the same render, so no bar or modal ever shows another account's query.
   Coming back to an earlier account reads '' too. A write from a setter made
   for another account changes nothing. */
export function useFactorySearchQuery(accountKey: string): [string, (query: string) => void] {
  const [entry, setEntry] = useState<AccountQuery>({ accountKey, query: '' });
  if (entry.accountKey !== accountKey) setEntry({ accountKey, query: '' });
  const setQuery = useCallback((query: string) => {
    setEntry(current => current.accountKey === accountKey ? { accountKey, query } : current);
  }, [accountKey]);
  return [entry.accountKey === accountKey ? entry.query : '', setQuery];
}
