import { useEffect, useMemo, useState } from 'react';

const emptyResults = [];

/** Reopening the same query starts a new visit. Only that visit can supply the displayed answer. */
export function useSearchLookup(open, query, search) {
  const term = query.trim();
  const lookup = useMemo(() => ({ open, term, search }), [open, term, search]);
  const [answer, setAnswer] = useState(null);
  useEffect(() => {
    if (!lookup.open || !lookup.term) return;
    const request = new AbortController();
    const timer = setTimeout(async () => {
      setAnswer({ lookup, busy: true });
      try {
        const data = await lookup.search(lookup.term, request.signal);
        if (!request.signal.aborted) setAnswer({ lookup, results: data.results || emptyResults });
      } catch (err) {
        if (!request.signal.aborted) setAnswer({ lookup, error: { message: err?.message } });
      }
    }, 180);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [lookup]);
  const current = answer?.lookup === lookup ? answer : null;
  return { results: current?.results ?? emptyResults, busy: current?.busy, error: current?.error, complete: Boolean(current?.results) };
}
