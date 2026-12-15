/* The Agents list's rows as the canvas draws them, for the workspace fixture's
   ?agents cases. `list` is R9-Agents: the coordinator, two agents waiting on
   the user, two working, one idle, one stopped and nine ended. `deleted` is
   D-Delete: the coordinator and two stopped agents, the second with its
   records deleted. Times count back from the page's load, as the list reads
   them against the clock. */
import { agent, snapshot, workItem } from '../cowork/factory/inbox/inboxFixtures';
import type { InboxSnapshot, InboxWorkItem } from '../cowork/factory/inbox/inboxModel';
import { shortWorkItemId } from '../../shared/factory-worktree';

export type AgentsCase = 'list' | 'deleted' | 'mail' | 'codex-cost';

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
  if (which === 'codex-cost') {
    const tray = workItem(4, { title: 'Document the Library tray' });
    return snapshot({
      work_items: [tray],
      sessions: [coordinator(), agent('codex-cost', tray.id, {
        name: handle('start-work', tray), harness: 'codex_tab', flow_agent: 'start_work',
        state: 'idle', group: 'idle', line_code: null, state_since: ago(31),
        pick: { model: 'gpt-6.1-sol', effort: 'low' }, codex_telemetry_missing: true,
      })],
      session_costs: [{ session_id: 'codex-cost', usd_priced: 210_000, unpriced_requests: 1, usd_list: null,
        working_seconds: 1860, served_by: [], cost_unavailable: false }],
      today: { since: ago(720), usd_priced: 210_000, unpriced_requests: 1, working_seconds: 1860 },
    });
  }
  if (which === 'mail') {
    const sync = workItem(2, { title: 'Add retry to the sync job' });
    const login = workItem(1, { title: 'Fix the flaky login test' });
    const suite = workItem(3, { title: 'Speed up the test suite' });
    return snapshot({ work_items: [sync, login, suite], sessions: [
      coordinator(),
      agent('build-mail', sync.id, { name: 'Build', group: 'idle', state: 'idle', line_code: null,
        unread_mail: 1, mail_badge: 'loop_stopped' }),
      agent('review-mail', login.id, { name: 'Review', flow_agent: 'review', group: 'idle', state: 'idle', line_code: null,
        unread_mail: 1, mail_badge: 'permission_class' }),
      agent('held-mail', suite.id, { name: 'Build', harness: 'codex_engine', group: 'stopped', state: 'stopped', line_code: 'stopped',
        unread_mail: 2, mail_badge: 'stopped' }),
      agent('anton-mail', sync.id, { name: 'Anton', flow_agent: 'answer', harness: 'anton', group: 'idle', state: 'idle', line_code: null,
        unread_mail: 1, mail_badge: 'no_wait' }),
    ] });
  }
  return which === 'list' ? list() : deleted();
}

export function mailHistory(sessionId: string) {
  const common = { kind: 'mail', chain_id: 'chain-1', wake_blocked_reason: null, read_at: null, announced_at: null };
  return [
    { ...common, id: 'm1', from_session: 'coord', from_name: 'Coordinator', to_session: 'build-mail', to_name: 'Build',
      created_at: ago(24), read_at: ago(22), subject: 'The test suite PR changed the sync fixtures', body: 'Use the fixtures from the test suite PR.' },
    { ...common, id: 'm2', from_session: 'build-mail', from_name: 'Build', to_session: 'review-mail', to_name: 'Review',
      created_at: ago(18), read_at: ago(16), subject: 'The plan is in the Library', body: 'The plan sets the retry limit.' },
    { ...common, id: 'm3', from_session: 'review-mail', from_name: 'Review', to_session: 'build-mail', to_name: 'Build',
      created_at: ago(12), wake_blocked_reason: 'loop_stopped', subject: 'Please confirm the retry limit', body: 'Is the total wait capped?' },
    { ...common, id: 'm4', from_session: 'review-mail', from_name: 'Review', to_session: 'build-mail', to_name: 'Build',
      created_at: ago(5), announced_at: ago(5), read_at: ago(5), subject: 'Which retry limit did you pick?',
      body: 'The plan says three tries with backoff. The fix plan I’m writing assumes the same. Did you cap the total wait, or only the tries?' },
    { ...common, id: 'm5', from_session: 'build-mail', from_name: 'Build', to_session: 'anton-mail', to_name: 'Anton',
      created_at: ago(25), subject: 'What retry limit do other sync jobs use?', body: 'Please check the nightly import and webhook sender.' },
  ].filter(message => message.from_session === sessionId || message.to_session === sessionId)
    .sort((left, right) => left.created_at.localeCompare(right.created_at));
}
