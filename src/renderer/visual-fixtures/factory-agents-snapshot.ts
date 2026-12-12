/* The Agents list's rows as the canvas draws them, for the workspace fixture's
   ?agents cases. `list` is R9-Agents: the coordinator, two agents waiting on
   the user, two working, one idle, one stopped and nine ended. `deleted` is
   D-Delete: the coordinator and two stopped agents, the second with its
   records deleted. Times count back from the page's load, as the list reads
   them against the clock. */
import { agent, snapshot, workItem } from '../cowork/factory/inbox/inboxFixtures';
import type { InboxSnapshot, InboxWorkItem } from '../cowork/factory/inbox/inboxModel';
import { shortWorkItemId } from '../../shared/factory-worktree';

export type AgentsCase = 'list' | 'deleted';

const LOADED = Date.now();

function ago(minutes: number): string {
  return new Date(LOADED - minutes * 60_000).toISOString();
}

/* An agent's launch name on a work item, as cowork-server names it: the
   kind, then the item's short ID, then `-b` to `-z` for each later launch
   of that kind. */
function handle(kind: string, item: InboxWorkItem, launch = 0): string {
  return kind + '-' + shortWorkItemId(item.id) + (launch ? '-' + String.fromCharCode(97 + launch) : '');
}

function coordinator() {
  return agent('coord', null, {
    name: 'coordinator', flow_agent: 'coordinator', group: 'needs_you', state: 'needs_you', line_code: 'needs_you',
    pick: { model: 'claude-opus-5-5' }, launched_at: ago(160), state_since: ago(3),
  });
}

function list(): InboxSnapshot {
  const login = workItem(1, { title: 'Fix the flaky login test' });
  const sync = workItem(2, { title: 'Add retry to the sync job' });
  const suite = workItem(3, { title: 'Speed up the test suite' });
  const tray = workItem(4, { title: 'Document the Library tray' });
  const sessions = workItem(5, { title: 'How do we store user sessions today?' });
  const exports = workItem(6, { title: 'The export times out on big projects' });
  const ended = Array.from({ length: 9 }, (_, index) => agent('e' + index, sessions.id, {
    name: handle('build', sessions, index), group: 'ended', state: 'done', line_code: 'done', state_since: ago(600 + index),
  }));
  return snapshot({
    work_items: [login, sync, suite, tray, sessions, exports],
    sessions: [
      coordinator(),
      agent('n1', login.id, { name: handle('build', login), group: 'needs_you', state: 'needs_you', line_code: 'needs_you',
        state_since: ago(17), pick: { model: 'claude-opus-5-5', effort: 'high' } }),
      agent('n2', sync.id, { name: handle('build', sync), group: 'needs_you', state: 'needs_you', line_code: 'needs_you',
        state_since: ago(2), pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true } }),
      agent('w1', suite.id, { name: handle('review', suite), flow_agent: 'review', harness: 'codex_engine', permission_mode: 'full_access',
        state_since: ago(49), pick: { model: 'gpt-6.1-sol', effort: 'high' } }),
      agent('w2', tray.id, { name: handle('start-work', tray), flow_agent: 'start_work', state_since: ago(31),
        pick: { model: 'claude-sonnet-5-5', effort: 'medium' } }),
      agent('i1', sessions.id, { name: handle('answer', sessions), flow_agent: 'answer', group: 'idle', state: 'idle', line_code: null,
        state_since: ago(12), pick: { model: 'claude-sonnet-5-5', effort: null } }),
      agent('s1', exports.id, { name: handle('debug', exports), flow_agent: 'debug', group: 'stopped', state: 'stopped', line_code: 'stopped',
        state_since: ago(60 * 24 * 3), pick: { model: 'claude-sonnet-5-5', effort: 'high' } }),
      ...ended,
    ],
  });
}

function deleted(): InboxSnapshot {
  const sync = workItem(2, { title: 'Add retry to the sync job' });
  const key = workItem(7, { title: 'Rotate the staging deploy key' });
  return snapshot({
    work_items: [sync, key],
    sessions: [
      coordinator(),
      agent('s1', sync.id, { name: handle('build', sync), group: 'stopped', state: 'stopped', line_code: 'stopped',
        state_since: ago(90), pick: { model: 'claude-opus-5-5', effort: 'xhigh' } }),
      agent('s2', key.id, { name: handle('start-work', key), flow_agent: 'start_work', harness: 'codex_engine',
        permission_mode: 'full_access', group: 'stopped', state: 'stopped', line_code: null, state_since: ago(40),
        pick: { model: 'gpt-6.1-sol', effort: 'medium' }, records_deleted: true }),
    ],
  });
}

export function agentsSnapshot(which: AgentsCase): InboxSnapshot {
  return which === 'list' ? list() : deleted();
}
