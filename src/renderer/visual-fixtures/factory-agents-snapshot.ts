/* The Agents list's rows as the canvas draws them, for the workspace fixture's
   ?agents cases. `list` is R9-Agents: the coordinator, two agents waiting on
   the user, two working, one idle, one stopped and nine ended. `deleted` is
   D-Delete: the coordinator and two stopped agents, the second with its
   records deleted. Times count back from the page's load, as the list reads
   them against the clock. */
import { agent, snapshot, workItem } from '../cowork/factory/inbox/inboxFixtures';
import type { InboxSnapshot } from '../cowork/factory/inbox/inboxModel';

export type AgentsCase = 'list' | 'deleted';

const LOADED = Date.now();

function ago(minutes: number): string {
  return new Date(LOADED - minutes * 60_000).toISOString();
}

function coordinator() {
  return agent('coord', null, {
    name: 'coordinator', flow_agent: 'coordinator', group: 'needs_you', state: 'needs_you', line_code: 'needs_you',
    pick: { model: 'claude-opus-5-5' }, launched_at: ago(160), state_since: ago(3),
  });
}

function list(): InboxSnapshot {
  const ended = Array.from({ length: 9 }, (_, index) => agent('e' + index, 'wi_5', {
    name: 'build-5-' + index, group: 'ended', state: 'done', line_code: 'done', state_since: ago(600 + index),
  }));
  return snapshot({
    work_items: [
      workItem(1, { title: 'Fix the flaky login test' }), workItem(2, { title: 'Add retry to the sync job' }),
      workItem(3, { title: 'Speed up the test suite' }), workItem(4, { title: 'Document the Library tray' }),
      workItem(5, { title: 'How do we store user sessions today?' }),
      workItem(6, { title: 'The export times out on big projects' }),
    ],
    sessions: [
      coordinator(),
      agent('n1', 'wi_1', { name: 'build-1', group: 'needs_you', state: 'needs_you', line_code: 'needs_you',
        state_since: ago(17), pick: { model: 'claude-opus-5-5', effort: 'high' } }),
      agent('n2', 'wi_2', { name: 'build-2', group: 'needs_you', state: 'needs_you', line_code: 'needs_you',
        state_since: ago(2), pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true } }),
      agent('w1', 'wi_3', { name: 'review-3', flow_agent: 'review', harness: 'codex_engine', permission_mode: 'full_access',
        state_since: ago(49), pick: { model: 'gpt-6.1-sol', effort: 'high' } }),
      agent('w2', 'wi_4', { name: 'start-work-4', flow_agent: 'start_work', state_since: ago(31),
        pick: { model: 'claude-sonnet-5-5', effort: 'medium' } }),
      agent('i1', 'wi_5', { name: 'answer-5', flow_agent: 'answer', group: 'idle', state: 'idle', line_code: null,
        state_since: ago(12), pick: { model: 'claude-sonnet-5-5', effort: null } }),
      agent('s1', 'wi_6', { name: 'debug-6', flow_agent: 'debug', group: 'stopped', state: 'stopped', line_code: 'stopped',
        state_since: ago(60 * 24 * 3), pick: { model: 'claude-sonnet-5-5', effort: 'high' } }),
      ...ended,
    ],
  });
}

function deleted(): InboxSnapshot {
  return snapshot({
    work_items: [workItem(2, { title: 'Add retry to the sync job' }), workItem(7, { title: 'Rotate the staging deploy key' })],
    sessions: [
      coordinator(),
      agent('s1', 'wi_2', { name: 'build-2', group: 'stopped', state: 'stopped', line_code: 'stopped',
        state_since: ago(90), pick: { model: 'claude-opus-5-5', effort: 'xhigh' } }),
      agent('s2', 'wi_7', { name: 'start-work-7', flow_agent: 'start_work', harness: 'codex_engine',
        permission_mode: 'full_access', group: 'stopped', state: 'stopped', line_code: null, state_since: ago(40),
        pick: { model: 'gpt-6.1-sol', effort: 'medium' }, records_deleted: true }),
    ],
  });
}

export function agentsSnapshot(which: AgentsCase): InboxSnapshot {
  return which === 'list' ? list() : deleted();
}
