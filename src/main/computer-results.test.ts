import { describe, expect, it } from 'vitest';
import { RESULTS_TTL_MS, cleanResult, createResultStore } from './computer-results';

const done = { objective: 'fill the contact form with the info from the terminal', app: 'Google Chrome', status: 'done', outcome: 'Filled Your name and Email.', found: { name: 'Ada Lovelace', email: 'ada@example.com' } };

describe('cleanResult', () => {
  it('keeps a finished task, cut to size', () => {
    expect(cleanResult({ ...done, steps: 4, extra: 'x' })).toEqual({ objective: done.objective, app: 'Google Chrome', status: 'done', outcome: 'Filled Your name and Email.', found: done.found });
    expect(cleanResult({ ...done, outcome: 'x'.repeat(900) })?.outcome).toHaveLength(500);
    expect(cleanResult({ ...done, found: { 'first name': 'Ada', empty: '', n: 3 } })?.found).toEqual({ first_name: 'Ada' });
    expect(cleanResult({ ...done, found: undefined, items: [{ from: 'Ana', gist: 'invoice' }, null, { from: '' }] })).toEqual({ objective: done.objective, app: 'Google Chrome', status: 'done', outcome: 'Filled Your name and Email.', items: [{ from: 'Ana', gist: 'invoice' }] });
  });

  it('is null for anything but a finished task', () => {
    expect(cleanResult(null)).toBeNull();
    expect(cleanResult({ ...done, status: 'running' })).toBeNull();
    expect(cleanResult({ ...done, objective: ' ' })).toBeNull();
  });
});

describe('the result store', () => {
  it('keeps results for 30 minutes, across calls, oldest first', () => {
    let t = 0;
    const store = createResultStore({ now: () => t });
    expect(store.remember('acct-1', done)).toBe(true);
    t += 10 * 60_000;
    store.remember('acct-1', { ...done, objective: 'open the downloads folder', app: 'Finder', found: undefined });
    expect(store.recent('acct-1').map((r) => [r.app, r.minutes_ago])).toEqual([['Google Chrome', 10], ['Finder', 0]]);
    t += RESULTS_TTL_MS - 10 * 60_000;
    expect(store.recent('acct-1').map((r) => r.app)).toEqual(['Finder']);
    t += 10 * 60_000;
    expect(store.recent('acct-1')).toEqual([]);
  });

  it('keeps the latest few', () => {
    const store = createResultStore({ max: 2 });
    ['a', 'b', 'c'].forEach((o) => store.remember('acct-1', { ...done, objective: o }));
    expect(store.recent('acct-1').map((r) => r.objective)).toEqual(['b', 'c']);
  });

  it('forgets on sign-out, and never shows one account what another did', () => {
    const store = createResultStore();
    store.remember('acct-1', done);
    expect(store.recent('acct-2')).toEqual([]);
    // Back to the first account: it was dropped at the switch.
    expect(store.recent('acct-1')).toEqual([]);
    store.remember('acct-1', done);
    store.clear();
    expect(store.recent('acct-1')).toEqual([]);
  });

  it('refuses what is not a finished task', () => {
    const store = createResultStore();
    expect(store.remember('acct-1', { status: 'done' })).toBe(false);
    expect(store.recent('acct-1')).toEqual([]);
  });
});
