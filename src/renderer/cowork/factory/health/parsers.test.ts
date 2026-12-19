import { describe, expect, it } from 'vitest';

import {
  ENGINEER_HARNESSES,
  FACTORY_COVERAGE_PATH,
  HARNESSES,
  LAUNCH_PATHS,
  ANTON_PAYERS,
  MAKERS,
  TELEMETRY_STATES,
  TURN_SOURCES,
  UNPRICED_REASONS,
  parseFactoryCoverage,
} from './coverage';
import { parseHealthSnapshot } from './snapshot';

const SESSION = {
  session_id: 's-1',
  harness: 'claude_code',
  pick: { launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false },
  name: 'Start work',
  flow_agent: 'start_work',
  work_item_id: 'wi-1',
  state: 'working',
  watch_level: 'full',
  last_signal_at: '2026-12-08T15:42:00Z',
};

/* A group that parses; each failure case below changes one field. */
const ANTON_GROUP = {
  agent: 'anton', user_id: 'u-1', launch_path: 'anton', source: 'anton', turns: 1, turns_with_requests: 0, incomplete_turns: 0,
  priced_requests: 0,
};

describe('the coverage contract', () => {
  it('mirrors the sidecar contract module, value for value', () => {
    /* cowork-server's tests/factory/test_factory_coverage_contract.py pins
       the same values on the other side. */
    expect(FACTORY_COVERAGE_PATH).toBe('/factory/coverage');
    expect(TELEMETRY_STATES).toEqual(['on', 'off_user_exporter', 'off_nothing_arriving', 'codex_not_arriving', 'not_used']);
    expect(LAUNCH_PATHS).toEqual(['claude_own_login', 'claude_mindshub', 'codex_tab', 'codex_engine', 'anton']);
    expect(TURN_SOURCES).toEqual(['hook', 'engine', 'anton', 'agent_view']);
    expect(MAKERS).toEqual(['session', 'subagent', 'workflow']);
    /* Harness in cowork/factory/ask_records.py, which asks use too. */
    expect(HARNESSES).toEqual(['claude_code', 'codex_tab', 'codex_engine', 'anton']);
    /* EngineerCount.harness in cowork/factory/schemas.py. */
    expect(ENGINEER_HARNESSES).toEqual(['claude_code', 'codex', 'anton']);
    /* CountedUnpricedReason in cowork/factory/schemas.py: UnpricedReason in
       cowork/factory/prices.py, with ProxyMiss's two, plus `unknown`, which a
       stored reason that is NULL or outside that list reads as. */
    expect(UNPRICED_REASONS).toEqual(['no_row', 'price_ambiguous', 'fast_tier', 'tier_unknown', 'served_unknown', 'not_proxied', 'unknown']);
    expect(ANTON_PAYERS).toEqual(['mindshub']);
  });

  it('reads a full body, with two groups apart only by their user', () => {
    const body = {
      groups: [{
        agent: 'claude_code', user_id: 'u-1', launch_path: 'claude_own_login', harness_version: '2.1.322', source: 'hook',
        turns: 4, turns_with_requests: 0, incomplete_turns: 1, requests_by_maker: {},
        priced_requests: 0, unpriced_requests_by_reason: {}, anton_requests_by_payer: {},
      }, {
        agent: 'claude_code', user_id: 'u-2', launch_path: 'claude_own_login', harness_version: '2.1.322', source: 'hook',
        turns: 10, turns_with_requests: 10, incomplete_turns: 0, requests_by_maker: { session: 31, subagent: 6 },
        priced_requests: 35, unpriced_requests_by_reason: { no_row: 1, served_unknown: 1 }, anton_requests_by_payer: {},
      }],
      engineers: [{ harness: 'codex', engineers: 1, per_path: { codex_engine: 1, codex_tab: 0 } }],
      sessions: [{ session_id: 's-1', hook_turn_share: 0.98, telemetry: 'off_user_exporter' }],
    };

    expect(parseFactoryCoverage(body)).toEqual(body);
  });

  it('reads missing lists as empty and a missing version as null', () => {
    expect(parseFactoryCoverage({})).toEqual({ groups: [], engineers: [], sessions: [] });
    expect(parseFactoryCoverage({
      groups: [{ ...ANTON_GROUP, anton_requests_by_payer: { mindshub: 2 } }],
    })?.groups[0]).toMatchObject({
      harness_version: null, requests_by_maker: {}, unpriced_requests_by_reason: {}, anton_requests_by_payer: { mindshub: 2 },
    });
  });

  it('keeps Codex hook coverage when a request has no measured service tier', () => {
    const group = {
      agent: 'codex_tab', user_id: 'u-1', launch_path: 'codex_tab', harness_version: '0.177.4', source: 'hook',
      turns: 1, turns_with_requests: 1, incomplete_turns: 0, requests_by_maker: { session: 2 },
      priced_requests: 1, unpriced_requests_by_reason: { tier_unknown: 1 }, anton_requests_by_payer: {},
    };
    expect(parseFactoryCoverage({ groups: [group] })?.groups).toEqual([group]);
  });

  it('keeps a group whose unpriced requests carry a reason the sidecar reads as unknown', () => {
    const group = { ...ANTON_GROUP, harness_version: null, requests_by_maker: { session: 2 }, unpriced_requests_by_reason: { unknown: 2 },
      anton_requests_by_payer: { mindshub: 2 } };
    expect(parseFactoryCoverage({ groups: [group] })?.groups).toEqual([group]);
  });

  it.each([
    ['an unknown telemetry code', { sessions: [{ session_id: 's', hook_turn_share: 0.5, telemetry: 'maybe' }] }],
    ['a share above one', { sessions: [{ session_id: 's', hook_turn_share: 1.5, telemetry: 'on' }] }],
    ['a negative count', { groups: [{ ...ANTON_GROUP, turns: -1 }] }],
    ['an unknown maker', { groups: [{ ...ANTON_GROUP, requests_by_maker: { robot: 1 } }] }],
    ['an unknown unpriced reason', { groups: [{ ...ANTON_GROUP, unpriced_requests_by_reason: { cheap: 1 } }] }],
    ['an unknown payer', { groups: [{ ...ANTON_GROUP, anton_requests_by_payer: { someone: 1 } }] }],
    ['a group without its priced count', { groups: [{ ...ANTON_GROUP, priced_requests: undefined }] }],
    ['a group without a user', { groups: [{ ...ANTON_GROUP, user_id: undefined }] }],
    ['a group with an empty user', { groups: [{ ...ANTON_GROUP, user_id: '' }] }],
    ['an unknown harness', { groups: [{ ...ANTON_GROUP, agent: 'gemini' }] }],
    ['an unknown engineer harness', { engineers: [{ harness: 'codex_tab', engineers: 1 }] }],
    ['a list that is an object', { sessions: {} }],
    ['a body that is not an object', []],
  ])('reads %s as a failed read, never as no data', (_case, body) => {
    expect(parseFactoryCoverage(body)).toBeNull();
  });

  it('reads the group the failure cases start from', () => {
    expect(parseFactoryCoverage({ groups: [ANTON_GROUP] })?.groups).toHaveLength(1);
  });
});

describe('the state snapshot parts', () => {
  it('reads a snapshot with no sessions or work items part as both left out', () => {
    expect(parseHealthSnapshot({ as_of_seq: 4, epoch: 1, open_asks: [] })).toEqual({ sessions: [], agents: null, workItemTitles: null });
  });

  it('reads open agents and work item titles', () => {
    const parsed = parseHealthSnapshot({
      as_of_seq: 4,
      epoch: 1,
      sessions: [SESSION, { ...SESSION, session_id: 's-2', state: 'done' }],
      work_items: [{ id: 'wi-1', title: 'Add retry to the sync job', state: 'in_progress' }],
    });

    expect(parsed?.agents).toEqual([{
      session_id: 's-1', harness: 'claude_code', launch_mode: 'own_login', flow_agent: 'start_work', name: 'Start work', work_item_id: 'wi-1', project_id: '',
      launched_at: null, state: 'working', watch_level: 'full', last_signal_at: '2026-12-08T15:42:00Z',
    }]);
    expect(parsed?.workItemTitles?.get('wi-1')).toBe('Add retry to the sync job');
    expect(parsed?.sessions.map(session => session.session_id)).toEqual(['s-1', 's-2']);
  });

  it('reads an ended agent of a kind or harness this build doesn’t know without failing the read', () => {
    expect(parseHealthSnapshot({ sessions: [{ session_id: 's-3', state: 'done', harness: 'gemini', name: null }] }))
      .toMatchObject({ agents: [], sessions: [{ session_id: 's-3', name: '', flow_agent: '' }] });
  });

  it('reads an empty sessions part as no open agents, not as a left-out part', () => {
    expect(parseHealthSnapshot({ sessions: [] })?.agents).toEqual([]);
  });

  it.each([
    ['an unknown watch level', { sessions: [{ ...SESSION, watch_level: 'some' }] }],
    ['an unknown state', { sessions: [{ ...SESSION, state: 'sleeping' }] }],
    ['an unknown harness', { sessions: [{ ...SESSION, harness: 'gemini' }] }],
    ['a bad timestamp', { sessions: [{ ...SESSION, last_signal_at: 'yesterday' }] }],
    ['a work item without a title', { sessions: [], work_items: [{ id: 'wi-1' }] }],
  ])('reads %s as a failed read', (_case, body) => {
    expect(parseHealthSnapshot(body)).toBeNull();
  });
});
