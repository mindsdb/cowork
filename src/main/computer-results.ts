// What the voice call's computer tasks did lately (ENG-5770 owner retest), kept
// by main across calls: a task finished on one call is known on the next, for
// 30 minutes. In memory only, never on disk: its found values and items are
// the person's own. One account's at a time: a sign-out clears it, and a read
// or write for another account drops what the last one kept.

export const RESULTS_TTL_MS = 30 * 60_000;
export const MAX_RESULTS = 8;
const STATUSES = new Set(['done', 'failed', 'blocked', 'stopped']);
const MAX_FOUND = 20;
const MAX_ITEMS = 5;

export interface RememberedResult {
  objective: string;
  app: string;
  status: string;
  outcome: string;
  found?: Record<string, string>;
  items?: { from: string; gist: string }[];
}

const text = (v: unknown, most: number): string => (typeof v === 'string' ? v.trim().slice(0, most) : '');

/** A finished task's result as the renderer sent it, cut to what is kept; null when it isn't one. */
export function cleanResult(value: unknown): RememberedResult | null {
  if (!value || typeof value !== 'object') return null;
  const given = value as Record<string, unknown>;
  const objective = text(given.objective, 300);
  const status = text(given.status, 20);
  if (!objective || !STATUSES.has(status)) return null;
  const found: Record<string, string> = {};
  if (given.found && typeof given.found === 'object') {
    for (const [key, v] of Object.entries(given.found as Record<string, unknown>).slice(0, MAX_FOUND)) {
      const name = key.replace(/[^\w-]/g, '_').slice(0, 40);
      const kept = text(v, 200);
      if (name && kept) found[name] = kept;
    }
  }
  const items = (Array.isArray(given.items) ? given.items : [])
    .filter((i): i is Record<string, unknown> => !!i && typeof i === 'object')
    .map((i) => ({ from: text(i.from, 80), gist: text(i.gist, 240) }))
    .filter((i) => i.from || i.gist)
    .slice(0, MAX_ITEMS);
  return {
    objective,
    app: text(given.app, 120),
    status,
    outcome: text(given.outcome, 500),
    ...(Object.keys(found).length ? { found } : {}),
    ...(items.length ? { items } : {}),
  };
}

export interface ResultStore {
  /** Keeps a finished task's result for `account`; false when it isn't one. */
  remember(account: string, result: unknown): boolean;
  /** `account`'s results of the last 30 minutes, oldest first, each with how long ago it ended. */
  recent(account: string): (RememberedResult & { minutes_ago: number })[];
  /** Forgets everything (a sign-out). */
  clear(): void;
}

export function createResultStore({ now = Date.now, ttlMs = RESULTS_TTL_MS, max = MAX_RESULTS }: { now?: () => number; ttlMs?: number; max?: number } = {}): ResultStore {
  let owner = '';
  let rows: (RememberedResult & { at: number })[] = [];
  // Another account's turn: nothing of the last one's is kept.
  const own = (account: string) => {
    if (account === owner) return;
    owner = account;
    rows = [];
  };
  const fresh = () => {
    const since = now() - ttlMs;
    rows = rows.filter((r) => r.at > since);
  };
  return {
    remember(account, result) {
      own(String(account || ''));
      const kept = cleanResult(result);
      if (!kept) return false;
      fresh();
      rows = [...rows, { ...kept, at: now() }].slice(-max);
      return true;
    },
    recent(account) {
      own(String(account || ''));
      fresh();
      return rows.map(({ at, ...r }) => ({ ...r, minutes_ago: Math.max(0, Math.round((now() - at) / 60_000)) }));
    },
    clear() {
      owner = '';
      rows = [];
    },
  };
}
