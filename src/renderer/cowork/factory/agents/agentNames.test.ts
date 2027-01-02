import { describe, expect, it } from 'vitest';
import { sharedTranslator } from '../../../lib/i18n';
import { agent, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import { agentNameOf, agentNamesTogether, agentNumber, holderNames } from './agentNames';

const t = sharedTranslator('factory');
const build = agent('b1', workItemUuid(1), { name: 'build-8cb51212' });
const second = agent('b2', workItemUuid(1), { name: 'build-8cb51212-b' });
const elsewhere = agent('b3', workItemUuid(2), { name: 'build-11aa22bb' });
const inbox = snapshot({
  sessions: [build, second, elsewhere, agent('c1', null, { name: 'coord-docs', flow_agent: 'coordinator' }),
    agent('n1', workItemUuid(1), { name: 'plan-8cb51212', flow_agent: 'newer_kind' as never })],
  work_items: [workItem(1, { title: 'Fix login' }), workItem(2, { title: 'Retry sync' })],
});
const ref = (row: { session_id: string; name: string }) => ({ sessionId: row.session_id, name: row.name });

describe('agentNameOf', () => {
  it.each([
    ['its session', { sessionId: 'b1', name: 'build-8cb51212' }, 'Build'],
    ['its session name alone', { name: 'build-8cb51212' }, 'Build'],
    ['a coordinator’s session name', { name: 'coord-docs' }, 'Coordinator'],
    ['the kind the answer carries, with no row', { name: 'review-99999999', flowAgent: 'review' }, 'Review'],
    ['a kind this build doesn’t know', { sessionId: 'n1', name: 'plan-8cb51212' }, 'plan-8cb51212'],
    ['an agent the snapshot doesn’t list', { sessionId: 'gone', name: 'debug-99999999' }, 'debug-99999999'],
    ['a name from another project', { name: 'build-8cb51212', projectId: 'p2' }, 'build-8cb51212'],
    ['nothing', { name: '' }, ''],
  ])('names an agent by %s', (_, agentRef, name) => {
    expect(agentNameOf(t, inbox.sessions, agentRef)).toBe(name);
  });
});

it.each([
  ['build-8cb51212', 1], ['build-8cb51212-b', 2], ['start-work-8cb51212-z', 26], ['build-8cb51212-27', 27],
  ['coord-docs', null], ['build-12', null],
])('reads the number of %s', (name, number) => {
  expect(agentNumber(name)).toBe(number);
});

it('names each holder of a folder by its kind, and tells two of one kind apart', () => {
  expect(holderNames(t, inbox, 'build-8cb51212')).toBe('Build');
  expect(holderNames(t, inbox, 'build-8cb51212, build-8cb51212-b, gone-99999999')).toBe('Build, Build 2, gone-99999999');
});

describe('agentNamesTogether', () => {
  it('numbers two of one kind on one work item', () => {
    expect(agentNamesTogether(t, inbox, [build, second].map(ref))).toEqual(['Build', 'Build 2']);
  });

  it('keeps the bare kind for an agent alone, whatever its number, and for one listed twice', () => {
    expect(agentNamesTogether(t, inbox, [ref(second)])).toEqual(['Build']);
    expect(agentNamesTogether(t, inbox, [build, build].map(ref))).toEqual(['Build', 'Build']);
  });

  it('adds the work item’s title across work items, and its short ID when the titles match too', () => {
    expect(agentNamesTogether(t, inbox, [build, elsewhere].map(ref))).toEqual(['Build · Fix login', 'Build · Retry sync']);
    const twins = { ...inbox, work_items: [workItem(1, { title: 'Fix login' }), workItem(2, { title: 'Fix login' })] };
    const names = agentNamesTogether(t, twins, [build, elsewhere].map(ref));
    expect(names).toEqual([`Build · ${workItemUuid(1).slice(0, 8)}`, `Build · ${workItemUuid(2).slice(0, 8)}`]);
    expect(new Set(names).size).toBe(2);
  });
});

/* The sidecar gives a name out again once its launch ends. */
describe('agents that share a session name', () => {
  const first = agent('b1', workItemUuid(1), { name: 'build-8cb51212', launched_at: '2026-12-16T09:00:00Z', group: 'ended', state: 'done' });
  const later = agent('b2', workItemUuid(1), { name: 'build-8cb51212', launched_at: '2026-12-16T10:00:00Z' });
  const shared = { ...inbox, sessions: [later, first] };

  it('numbers them in the order they started, whichever a list holds first', () => {
    expect(agentNamesTogether(t, shared, [ref(first), ref(later)])).toEqual(['Build', 'Build 2']);
    expect(agentNamesTogether(t, shared, [ref(later), ref(first)])).toEqual(['Build 2', 'Build']);
    expect(agentNamesTogether(t, shared, [ref(later)])).toEqual(['Build']);
  });

  it('numbers none that a list names by the shared name alone', () => {
    expect(agentNamesTogether(t, shared, [{ name: 'build-8cb51212' }, ref(later)])).toEqual(['Build', 'Build 2']);
  });

  it('numbers a project’s coordinators too, which have no work item', () => {
    const coordinators = ['c1', 'c2'].map((id, index) => agent(id, null, { name: 'coord-docs', flow_agent: 'coordinator', launched_at: `2026-12-16T1${index}:00:00Z` }));
    expect(agentNamesTogether(t, { sessions: coordinators, work_items: [] }, coordinators.map(ref))).toEqual(['Coordinator', 'Coordinator 2']);
  });
});
