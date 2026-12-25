/*
 * Suite G, the client's half (ENG-5836 request groups): the server's G cases (route and next, copied from
 * cowork-server's groups.jsonl and groups2.jsonl), with the decision each expects applied to the client's
 * group state (lib/voice/requestGroups.js). The server scores which decision it makes; this scores that the
 * client does the right thing with it: who runs in front, the backlog's cap and order, the epoch bump on
 * interrupt/reorder/drop/stop, a yes to "Next:" starting the prompted group, and "Next:" said once.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- the renderer's request groups are plain JS
import { BACKLOG_CAP, createRequestGroups } from '../../../src/renderer/cowork/lib/voice/requestGroups.js';

type Grp = { id: string; goal: string; after?: string };
type Groups = { active: { id: string } | null; backlog: { id: string; goal: string }[]; overflow: number; epoch: number; prompted?: string };
type Case = { id: string; level: number; job: 'route' | 'next'; request: { say?: string; groups: Groups; items?: { id: string; text?: string; ago_s?: number }[] | null; answer?: { finished?: string } }; expect: Record<string, unknown> };
const CASES: Case[] = readFileSync(join(__dirname, '../datasets/server/g-groups.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));

function play(c: Case) {
  const g = createRequestGroups({ now: () => 1_000_000 });
  g.load(c.request.groups, c.job === 'route' ? c.request.items || [] : []);
  return g;
}

/** Whether the client did right with the expected decision; a reason when not. */
function check(c: Case): string {
  const g = play(c);
  const front = () => g.active()?.id ?? null;
  if (c.job === 'next') {
    const said = g.nextToSay(undefined, (c.request.items || []).map((i) => ({ text: i.text, ago_s: i.ago_s })));
    if (c.expect.said_empty) return said === '' ? '' : `said "${said}"`;
    return said.toLowerCase().includes(String(c.expect.said_contains).toLowerCase()) ? '' : `said "${said}"`;
  }
  const want = c.expect as { decision_any: string[]; target?: string; order?: string[]; split_n?: number; split_after?: (number | null)[]; what_any?: string[] };
  const decision = want.decision_any[0];
  const split = want.split_n ? Array.from({ length: want.split_n }, (_, i) => ({ goal: `part ${i + 1}`, after: want.split_after?.[i] ?? null })) : undefined;
  const before = { epoch: g.epoch(), active: g.active()?.id ?? null, backlog: g.backlog().length };
  const out = g.apply({ decision, target: want.target, order: want.order ?? (decision === 'reorder' && want.target ? [want.target] : undefined), split, what: want.what_any?.[0] }, c.request.say || '');
  if (g.backlog().length > BACKLOG_CAP) return 'backlog over the cap';
  switch (decision) {
    case 'new':
      if (want.target && c.request.groups.prompted === want.target) return out.run === 'start' && g.active()?.id === want.target ? '' : 'the prompted group did not start';
      if (before.active) return g.active()?.id === before.active ? '' : 'replaced the group in front';
      if (out.run !== 'start') return 'nothing started';
      return want.split_n && g.backlog().filter((x: Grp) => x.after).length !== (want.split_after || []).filter((a) => a !== null).length ? 'split parts not chained' : '';
    case 'independent':
      return front() === before.active && !out.run ? '' : 'it ran instead of waiting';
    case 'related': case 'amend':
      return out.run === 'amend' && g.active()?.id === (before.active ?? g.active()?.id) && g.epoch() > before.epoch ? '' : 'not amended in place with an epoch bump';
    case 'reorder': {
      const head = want.order?.[0] ?? want.target;
      // "Bring back the one from earlier": an overflow item the case doesn't list; only the server can name it.
      if (!head) return !out.run && front() === before.active ? '' : 'moved without an order';
      return g.active()?.id === head && g.epoch() > before.epoch ? '' : `front is ${g.active()?.id}`;
    }
    case 'drop': {
      const target = want.target ?? before.active;
      const left = [g.active()?.id, ...g.backlog().map((x: Grp) => x.id), ...g.overflow().map((x: Grp) => x.id)];
      return !left.includes(target as string) && g.epoch() > before.epoch ? '' : 'still there';
    }
    case 'stop':
      return g.active() === null && g.epoch() > before.epoch ? '' : 'still running';
    case 'status':
      return typeof out.said === 'string' && out.said.length > 0 && !out.run && front() === before.active ? '' : 'no status line, or something ran';
    default:
      return `unknown decision ${decision}`;
  }
}

describe('suite G, client half: the expected group decision applied to the client state', () => {
  const results = CASES.map((c) => ({ c, why: check(c) }));
  it('passes every route and next case of the server split', () => {
    const failed = results.filter((r) => r.why).map((r) => `${r.c.id} (G${r.c.level}): ${r.why}`);
    expect(failed).toEqual([]);
  });
  it('covers every level', () => {
    expect(new Set(CASES.map((c) => c.level))).toEqual(new Set([1, 2, 3, 4, 5, 6].filter((l) => CASES.some((c) => c.level === l))));
    expect(CASES.length).toBeGreaterThanOrEqual(150);
  });
});

describe('request groups', () => {
  it('overflows the oldest past the cap into the store, and recalls it', () => {
    const events: unknown[] = [];
    const g = createRequestGroups({ now: () => 5, store: (e: unknown) => events.push(e) });
    g.begin('Polish the deck');
    for (let i = 1; i <= 7; i += 1) g.apply({ decision: 'independent' }, `job ${i}`);
    expect(g.backlog().map((x: Grp) => x.goal)).toEqual(['job 3', 'job 4', 'job 5', 'job 6', 'job 7']);
    expect(events).toEqual([
      { kind: 'group', by: 'planner', group: expect.objectContaining({ goal: 'job 1', state: 'overflow' }) },
      { kind: 'group', by: 'planner', group: expect.objectContaining({ goal: 'job 2', state: 'overflow' }) },
    ]);
    expect(g.apply({ decision: 'status', what: 'overflow' }).said).toBe('Earlier you also asked: job 1; job 2.');
    expect(g.snapshot()).toMatchObject({ overflow: 2, backlog: expect.any(Array), active: expect.objectContaining({ goal: 'Polish the deck' }) });
  });
  it('asks "Next:" once when a group finishes, never starts it, and starts it on a yes', () => {
    let t = 0;
    const g = createRequestGroups({ now: () => t });
    const first = g.begin('Reply to Sofia');
    g.apply({ decision: 'independent' }, 'Archive the invoices');
    expect(g.finish(first.id)).toEqual({ ask: true });
    expect(g.active()).toBeNull();
    expect(g.nextToSay()).toBe('Next: archive the invoices, or something else?');
    t = 5_000;
    expect(g.nextToSay()).toBe('');
    const target = g.prompted()?.target;
    expect(g.apply({ decision: 'new', target }, 'yes')).toMatchObject({ run: 'start', group: { goal: 'Archive the invoices' } });
    t = 100_000;
    expect(g.prompted()).toBeNull();
  });
  it('runs a split\'s dependent part after the first, as one request', () => {
    const g = createRequestGroups({ now: () => 1 });
    const out = g.apply({ decision: 'new', split: [{ goal: 'Open the report', after: null }, { goal: 'Email it to Kenji', after: 0 }] }, '');
    expect(out).toMatchObject({ run: 'start', group: { goal: 'Open the report' } });
    expect(g.finish(out.group!.id)).toMatchObject({ run: 'start', group: { goal: 'Email it to Kenji' } });
  });
  it('draft.13: a compound request\'s parts keep their tier, and the agent part takes the first part\'s result', () => {
    const g = createRequestGroups({ now: () => 1 });
    const out = g.apply({ decision: 'new', split: [{ goal: 'Read the weekly summary in Slack', tier: 'act' }, { goal: 'Build a widget of it', tier: 'agent', after: 0, input: 'result' }] }, '');
    expect(out).toMatchObject({ run: 'start', group: { goal: 'Read the weekly summary in Slack', tier: 'act' } });
    expect(g.finish(out.group!.id)).toMatchObject({ run: 'start', group: { goal: 'Build a widget of it', tier: 'agent', input: 'result' } });
  });
});
