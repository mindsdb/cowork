import { describe, expect, it, vi } from 'vitest';
import {
  FACTORY_COORDINATOR_REPLACEMENT_HOLD_PATH,
  FACTORY_COORDINATOR_REPLACEMENTS_PATH,
  type ReadyReplacement,
} from '../../shared/factory-contract';
import type { ResumePreview, ResumeTarget } from '../../shared/factory-resume';
import type { ContinuationResult } from './agent-resume';
import type { StopConnection } from './agent-stop';
import { createReplacementStarter, holdFor } from './coordinator-replacement';

const ORIGIN = 'http://127.0.0.1:26866';
const old: ResumeTarget = {
  session_id: 'coord-1', project_id: 'project', work_item_id: null, name: 'coord-mindsdb', flow_agent: 'coordinator',
  harness: 'claude_code', state: 'stopped', stopped_at: '2026-12-29T17:44:00Z', hook_ready: false, harness_session_id: null,
  launch_seq: 3, turn_seq: 4, pid: null, launch_mode: 'own_login', conversation_empty: false,
  input: 'Continue from your resume card.', note: { page_id: 'page', markdown: 'Pick up the review', version: 5,
    written_at: '2026-12-29T17:44:00Z', writer_kind: 'session', writer_name: 'coord-mindsdb', changed_since_stop: false },
};
const preview: ResumePreview = { revision: 'rev-1', agent: old, coordinator: null };
const ready: ReadyReplacement = {
  project_id: 'project', ask_id: 'ask-1', session_id: 'coord-1', harness: 'claude_code', page_id: 'page', version: 5,
  accepted: { acknowledged_warnings: [], skill_warning_revision: null, codex_checkouts: [] },
};

function harness({ list = [ready], launch = async () => ({ sessionId: 'coord-2', launchSeq: 1, turnSeq: 0 }) as ContinuationResult }:
  { list?: readonly unknown[]; launch?: () => Promise<ContinuationResult> } = {}) {
  let current = true;
  const connection: StopConnection = { origin: ORIGIN, headers: { Authorization: 'Bearer local' }, generation: 'g1', storeKey: 'store',
    current: () => current };
  const holds: unknown[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const path = String(url).slice(ORIGIN.length);
    if (path === FACTORY_COORDINATOR_REPLACEMENTS_PATH) return Response.json({ replacements: list });
    if (path === '/api/v1/factory/sessions/coord-1/resume') return Response.json(preview);
    if (path === FACTORY_COORDINATOR_REPLACEMENT_HOLD_PATH) {
      holds.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  });
  const launchSpy = vi.fn(launch);
  const starter = createReplacementStarter({ connect: () => connection, fetch, launch: launchSpy });
  return { starter, fetch, launch: launchSpy, holds, stop: () => { current = false; } };
}

describe('the coordinator replacement starter', () => {
  it('starts each listed Replace from the preview it reads', async () => {
    const h = harness();
    await h.starter.ready();
    expect(h.launch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ storeKey: 'store' }), preview, ready);
    expect(h.holds).toEqual([]);
  });

  it('starts nothing when the sidecar lists nothing or answers with rows out of shape', async () => {
    for (const list of [[], [{ ...ready, version: 0 }], [{ ...ready, harness: 'anton' }], [{ ...ready, accepted: null }]]) {
      const h = harness({ list });
      await h.starter.ready();
      expect(h.launch).not.toHaveBeenCalled();
    }
  });

  it('runs one start per Replace while snapshots arrive, and reads the list again after the pass', async () => {
    let finish!: (result: ContinuationResult) => void;
    const h = harness({ launch: () => new Promise(resolve => { finish = resolve; }) });
    const first = h.starter.ready();
    await vi.waitFor(() => expect(h.launch).toHaveBeenCalledTimes(1));
    void h.starter.ready();
    void h.starter.ready();
    expect(h.launch).toHaveBeenCalledTimes(1);
    finish({ ok: false, reason: 'stale' });
    await vi.waitFor(() => expect(h.launch).toHaveBeenCalledTimes(2));
    finish({ ok: false, reason: 'stale' });
    await first;
    expect(h.launch).toHaveBeenCalledTimes(2);
    expect(h.holds).toEqual([]);
  });

  it('holds a start the launch checks refused, with the checks the launch showed', async () => {
    const warning = { code: 'claude_below_2_1_337' as const, level: 'warning' as const, detail: { version: '2.1.300' } };
    const h = harness({ launch: async () => ({ ok: false, reason: 'launch_refused', refusal: { code: 'checks', checks: [warning] } }) });
    await h.starter.ready();
    expect(h.holds).toEqual([{ project_id: 'project', session_id: 'coord-1', ask_id: 'ask-1',
      hold: { code: 'checks', go: null, checks: [warning] } }]);
  });

  it.each([
    ['a pending launch', { ok: false, reason: 'stale' }],
    ['an open trust dialog', { ok: false, reason: 'open_terminal', session_id: 'coord-2' }],
    ['a lost call', null],
    ['another launch of the ask', { ok: false, reason: 'launch_refused', refusal: { code: 'launch_running' } }],
  ] as const)('holds nothing for %s', async (_case, result) => {
    const h = harness({ launch: async () => result as ContinuationResult });
    await h.starter.ready();
    expect(h.launch).toHaveBeenCalledOnce();
    expect(h.holds).toEqual([]);
  });

  it('holds nothing once the connection stopped being current', async () => {
    const h = harness();
    h.launch.mockImplementationOnce(async () => {
      h.stop();
      return { ok: false, reason: 'launch_refused', refusal: { code: 'go_unanswered' } };
    });
    await h.starter.ready();
    expect(h.holds).toEqual([]);
  });

  it('names a go refusal and a failed step in the hold', () => {
    expect(holdFor({ code: 'go_refused', go: 'coordinator_running' })).toEqual({ code: 'go_refused', go: 'coordinator_running', reason: null, checks: [] });
    expect(holdFor({ code: 'launch_failed', reason: 'spawn_failed' })).toEqual({ code: 'launch_failed', go: null, reason: 'spawn_failed', checks: [] });
    expect(holdFor({ code: 'spawn_checks', checks: [{ code: 'codex_missing', level: 'refusal' }] }))
      .toEqual({ code: 'checks', go: null, checks: [{ code: 'codex_missing', level: 'refusal' }] });
    expect(holdFor({ code: 'row_pending', sessionId: 'coord-2' })).toBeNull();
  });
});
