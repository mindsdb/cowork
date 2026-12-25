import { describe, expect, it } from 'vitest';

import type { FactoryAsk } from '../asks/types';
import { agent, ask, minutesAgo, snapshot } from '../inbox/inboxFixtures';
import type { InboxSnapshot } from '../inbox/inboxModel';
import { factoryCountsOf, hasCount, waitingCoordinatorProject } from './counts';

const inbox = (openAskCount: number, loaded: InboxSnapshot | null) => ({
  openAskCount,
  load: {
    snapshot: loaded, loading: false, failed: false, stale: false, live: true, syncedAt: null, fileRead: 0, retry: () => {}, followUsage: () => () => {},
  },
});

describe('Factory counts', () => {
  it('reads the open-ask count and the running agents from the Inbox', () => {
    const loaded = snapshot({
      sessions: [
        agent('a1', '00000001-0000-4000-8000-000000000001', { state: 'needs_you', group: 'needs_you' }),
        agent('b1', '00000002-0000-4000-8000-000000000002'),
        agent('c1', '00000003-0000-4000-8000-000000000003', { state: 'stopped', group: 'stopped' }),
        agent('k1', null, { name: 'Coordinator', flow_agent: 'coordinator' }),
      ],
    });
    expect(factoryCountsOf(inbox(2, loaded))).toEqual({ openAsks: 2, agents: 2, agentsWaiting: 1 });
  });

  it('shows no dot and no Inbox count with no open ask', () => {
    const counts = factoryCountsOf(inbox(0, snapshot({ sessions: [agent('b1', '00000002-0000-4000-8000-000000000002')] })));
    expect(hasCount(counts.openAsks)).toBe(false);
    expect(counts.agents).toBe(1);
    expect(counts.agentsWaiting).toBe(0);
  });

  it('has no agents count before the first snapshot', () => {
    expect(factoryCountsOf(inbox(0, null))).toEqual({ openAsks: 0, agents: null, agentsWaiting: null });
  });

  it('shows a count above 0 only', () => {
    expect([1, 0, -1, null, undefined].map(hasCount)).toEqual([true, false, false, false, false]);
  });
});

describe('the project whose coordinator waits on the user', () => {
  const runs = () => true;
  const coordinator = (project: string, fields: Parameters<typeof agent>[2] = {}) =>
    agent('coord-' + project, null, { name: 'coord-' + project, flow_agent: 'coordinator', project_id: project, ...fields });
  const request = (project: string, fields: Partial<FactoryAsk> = {}) =>
    ask('ask-' + project, { project_id: project, session_id: 'coord-' + project, ...fields });

  it.each<[string, Partial<FactoryAsk>]>([
    ['Replace', { kind: 'coordinator_replace' }],
    ['Restart', { kind: 'coordinator_restart' }],
    ['change card', { kind: 'work_item_change' }],
    ['request to end', { kind: 'session_close' }],
    ['page question', { kind: 'question', session_id: null, page_id: 'page-1' }],
  ])('is the project of an open %s, which leaves its coordinator out of Needs you', (_, fields) => {
    const waits = snapshot({ sessions: [coordinator('auth', { state: 'idle', group: 'idle' })], open_asks: [request('auth', fields)] });
    expect(waitingCoordinatorProject(waits, runs, 'other')).toBe('auth');
    const answered = { ...waits, open_asks: [request('auth', { ...fields, state: 'answered' })] };
    expect(waitingCoordinatorProject(answered, runs, 'auth')).toBeNull();
    const owned = { ...waits, open_asks: [request('auth', { ...fields, work_item_id: 'w1' })] };
    expect(waitingCoordinatorProject(owned, runs, 'auth')).toBeNull();
  });

  it.each<[string, Partial<FactoryAsk>]>([
    ['change card', { kind: 'work_item_change' }],
    ['request to end', { kind: 'session_close' }],
    ['page question', { kind: 'question', session_id: null, page_id: 'page-1' }],
  ])("leaves the dot off once the user's answer to a %s is sent", (_, fields) => {
    const sent = snapshot({ sessions: [coordinator('auth', { state: 'idle', group: 'idle' })], open_asks: [request('auth', { ...fields, sent_at: minutesAgo(1) })] });
    expect(waitingCoordinatorProject(sent, runs, 'auth')).toBeNull();
  });

  it('is the project of a coordinator in Needs you, such as one at the folder trust prompt, which opens no ask', () => {
    const trust = snapshot({ sessions: [coordinator('auth', { state: 'waiting_on_trust', group: 'needs_you' }), coordinator('billing')] });
    expect(waitingCoordinatorProject(trust, runs)).toBe('auth');
  });

  it('follows an allowed permission by the prompt, and leaves the dot off while its command runs', () => {
    const sent = request('auth', { kind: 'permission', sent_at: minutesAgo(1), decision: 'allow_once' });
    const showing = snapshot({ sessions: [coordinator('auth', { state: 'needs_you', group: 'needs_you' })],
      open_asks: [{ ...sent, answerable_in: ['tab'], terminal_reason: 'still_asks' }] });
    expect(waitingCoordinatorProject(showing, runs)).toBe('auth');
    expect(waitingCoordinatorProject(snapshot({ sessions: [coordinator('auth')], open_asks: [sent] }), runs)).toBeNull();
  });

  /* Replace's click sends the ask, which then waits on the note, and once
     the note is written on the user's review of it. */
  it("waits through a Replace's review, and not while its note is being written", () => {
    const sent = request('auth', { kind: 'coordinator_replace', sent_at: minutesAgo(1) });
    expect(waitingCoordinatorProject(snapshot({ open_asks: [{ ...sent, coordinator_writing: true }] }), runs)).toBeNull();
    expect(waitingCoordinatorProject(snapshot({ open_asks: [sent] }), runs)).toBe('auth');
  });

  it("leaves out a work item's agent, whose own row shows its wait", () => {
    const working = snapshot({
      sessions: [agent('build', 'w1', { project_id: 'auth', state: 'needs_you', group: 'needs_you' })],
      open_asks: [request('auth', { kind: 'session_close', session_id: 'build' })],
    });
    expect(waitingCoordinatorProject(working, runs, 'auth')).toBeNull();
  });

  it('prefers the project the user came from, then the one that waits longest, among those Cowork can run', () => {
    const waits = snapshot({
      sessions: [coordinator('trust', { state: 'waiting_on_trust', group: 'needs_you', state_since: minutesAgo(20) })],
      open_asks: [
        request('new', { kind: 'coordinator_restart', opened_at: minutesAgo(3) }),
        request('old', { kind: 'coordinator_replace', opened_at: minutesAgo(5) }),
        { ...request('old', { kind: 'work_item_change', opened_at: minutesAgo(30) }), ask_id: 'older' },
      ],
    });
    expect(waitingCoordinatorProject(waits, runs, 'new')).toBe('new');
    expect(waitingCoordinatorProject(waits, runs, 'quiet')).toBe('old');
    expect(waitingCoordinatorProject(waits, project => project !== 'old', 'quiet')).toBe('trust');
    expect(waitingCoordinatorProject(waits, project => project !== 'new', 'new')).toBe('old');
    expect(waitingCoordinatorProject(waits, () => false, 'new')).toBeNull();
  });

  it('is none before the first snapshot', () => {
    expect(waitingCoordinatorProject(null, runs, 'auth')).toBeNull();
  });
});
