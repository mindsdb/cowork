/* The Agents list's rows as the canvas draws them, for the workspace fixture's
   ?agents cases. `list` is R9-Agents: the coordinator, two agents waiting on
   the user, two working, one idle, one stopped and nine ended. `deleted` is
   D-Delete: the coordinator and two stopped agents, the second with its
   records deleted. `steps` is R9-Agents-Linear-v9: three open work items with
   their agents in step order, a question with its Answer, a finished work
   item, and steps that ran more than once, which makes eight open agents and
   nine ended ones. Times count back from the page's load, as the list reads them
   against the clock. */
import type { FactoryAsk } from '../cowork/factory/asks/types';
import { agent, ask, snapshot, workItem } from '../cowork/factory/inbox/inboxFixtures';
import type { InboxAgent, InboxSnapshot, InboxWorkItem, SessionCost } from '../cowork/factory/inbox/inboxModel';
import { shortWorkItemId } from '../../shared/factory-worktree';

export type AgentsCase = 'list' | 'deleted' | 'mail' | 'steps' | 'codex-cost';

const LOADED = Date.now();
const LOCAL_MIDNIGHT = new Date(new Date(LOADED).setHours(0, 0, 0, 0)).toISOString();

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
    pick: { model: 'claude-opus-5-5', launch_mode: 'own_login' }, launched_at: ago(160), state_since: ago(3),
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
        state_since: ago(17), pick: { model: 'claude-opus-5-5', effort: 'high', launch_mode: 'own_login' } }),
      agent('n2', sync.id, { name: handle('build', sync), group: 'needs_you', state: 'needs_you', line_code: 'needs_you',
        state_since: ago(2), pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true, launch_mode: 'own_login' } }),
      agent('w1', suite.id, { name: handle('review', suite), flow_agent: 'review', harness: 'codex_engine', permission_mode: 'full_access',
        state_since: ago(49), pick: { model: 'gpt-6.1-sol', effort: 'high' } }),
      agent('w2', tray.id, { name: handle('start-work', tray), flow_agent: 'start_work', state_since: ago(31),
        pick: { model: 'claude-sonnet-5-5', effort: 'medium', launch_mode: 'own_login' } }),
      agent('i1', sessions.id, { name: handle('answer', sessions), flow_agent: 'answer', group: 'idle', state: 'idle', line_code: null,
        state_since: ago(12), pick: { model: 'claude-sonnet-5-5', effort: null, launch_mode: 'own_login' } }),
      agent('s1', exports.id, { name: handle('debug', exports), flow_agent: 'debug', group: 'stopped', state: 'stopped', line_code: 'stopped',
        state_since: ago(60 * 24 * 3), pick: { model: 'claude-sonnet-5-5', effort: 'high', launch_mode: 'own_login' } }),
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
        state_since: ago(90), pick: { model: 'claude-opus-5-5', effort: 'xhigh', launch_mode: 'own_login' } }),
      agent('s2', key.id, { name: handle('start-work', key), flow_agent: 'start_work', harness: 'codex_engine',
        permission_mode: 'full_access', group: 'stopped', state: 'stopped', line_code: null, state_since: ago(40),
        pick: { model: 'gpt-6.1-sol', effort: 'medium' }, records_deleted: true }),
    ],
  });
}

const HOUR = 60;
const DAY = 24 * HOUR;
const login = workItem(1, { title: 'Fix the flaky login test', flow_step: 'review', agent_step: 'fix_plan' });
const sync = workItem(2, { title: 'Add retry to the sync job' });
const suite = workItem(3, { title: 'Speed up the test suite', agent_step: 'code' });
const backoff = workItem(4, { title: 'Fix the retry backoff', state: 'done', flow_step: 'review', agent_step: null, closed_reason: 'done' });
const question = workItem(5, { title: 'How do we store user sessions today?', work_kind: 'general', flow_step: 'answer', agent_step: 'answer' });

function ended(sessionId: string, item: InboxWorkItem, kind: 'start_work' | 'build' | 'review', minutes: number, launch = 0): InboxAgent {
  return agent(sessionId, item.id, { name: handle(kind.replace('_', '-'), item, launch), flow_agent: kind, group: 'ended', state: 'done',
    line_code: 'done', state_since: ago(minutes) });
}

function cost(sessionId: string, dollars: number, fields: Partial<SessionCost> = {}): SessionCost {
  return { session_id: sessionId, usd_priced: Math.round(dollars * 1_000_000), unpriced_requests: 0, usd_list: null,
    working_seconds: 600, served_by: [], cost_unavailable: false, ...fields };
}

function steps(): InboxSnapshot {
  return snapshot({
    work_items: [login, sync, suite, backoff, question],
    open_asks: [
      ask('review-ask', { session_id: 'login-review', work_item_id: login.id, agent_name: 'Review', summary: 'Run npm test?', opened_at: ago(34) }),
      ask('build-ask', { session_id: 'sync-build', work_item_id: sync.id, opened_at: ago(2) }),
    ],
    sessions: [
      { ...coordinator(), pick: { model: 'claude-opus-5-5', effort: 'high', launch_mode: 'own_login' }, state_since: ago(6) },
      agent('login-start', login.id, { name: handle('start-work', login), flow_agent: 'start_work', group: 'idle', state: 'idle', line_code: null,
        state_since: ago(3 * DAY) }),
      agent('login-build', login.id, { name: handle('build', login), group: 'idle', state: 'idle', line_code: null, state_since: ago(52),
        pick: { model: 'claude-sonnet-5-5', effort: 'high', launch_mode: 'own_login' } }),
      ended('login-review-1', login, 'review', 95),
      agent('login-review', login.id, { name: handle('review', login, 1), flow_agent: 'review', group: 'needs_you', state: 'needs_you',
        line_code: 'needs_you', state_since: ago(34) }),
      ended('sync-start', sync, 'start_work', DAY + 2 * HOUR),
      agent('sync-build', sync.id, { name: handle('build', sync), group: 'needs_you', state: 'needs_you', line_code: 'needs_you',
        state_since: ago(2), pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true, launch_mode: 'own_login' } }),
      agent('suite-start', suite.id, { name: handle('start-work', suite), flow_agent: 'start_work', group: 'stopped', state: 'stopped',
        line_code: 'stopped', action_code: 'resume', state_since: ago(DAY + 3 * HOUR), pick: { model: 'claude-sonnet-5-5', effort: 'high', launch_mode: 'own_login' },
        conversation_count: 2 }),
      ended('suite-build-1', suite, 'build', DAY + HOUR),
      ended('suite-build-2', suite, 'build', 14, 1),
      agent('suite-build', suite.id, { name: handle('build', suite, 2), harness: 'codex_engine', permission_mode: 'full_access',
        state_since: ago(12), pick: { model: 'gpt-6.1-sol', effort: 'high' } }),
      ended('backoff-start', backoff, 'start_work', 6 * HOUR),
      ended('backoff-build-1', backoff, 'build', 5 * HOUR + 30),
      ended('backoff-build', backoff, 'build', 5 * HOUR, 1),
      ended('backoff-review-1', backoff, 'review', 4 * HOUR + 30),
      ended('backoff-review', backoff, 'review', 4 * HOUR, 1),
      agent('question-start', question.id, { name: handle('start-work', question), flow_agent: 'start_work', group: 'idle', state: 'idle',
        line_code: null, state_since: ago(9), pick: { model: 'claude-sonnet-5-5', effort: 'high', launch_mode: 'own_login' } }),
      agent('question-answer', question.id, { name: handle('answer', question), flow_agent: 'answer', harness: 'anton', state_since: ago(4),
        pick: { model: 'claude-sonnet-5-5', effort: null } }),
    ],
    session_costs: [
      cost('login-start', 0.62), cost('login-build', 0.21), cost('login-review-1', 0.37), cost('login-review', 1.33),
      cost('sync-start', 0.58), cost('sync-build', 3.1), cost('question-start', 0.06),
      cost('suite-start', 0.45, { served_by: ['claude-sonnet-5-5'] }), cost('suite-build-1', 0.42), cost('suite-build-2', 0.84),
      cost('suite-build', 0.21), cost('backoff-start', 0.41), cost('backoff-build-1', 0.3), cost('backoff-build', 1.12),
      cost('backoff-review-1', 0.2), cost('backoff-review', 0.48), cost('question-answer', 0.08),
    ],
    /* The totals count from the local midnight before the page's load, as the sidecar's do. */
    today: { since: LOCAL_MIDNIGHT, usd_priced: 5_620_000, unpriced_requests: 0,
      working_seconds: 147 * 60, agents_without_cost: 0 },
  });
}

/* The closed hand-off asks of `steps`, as the answers route lists them: they
   say why each earlier attempt was replaced. The first Build of the test
   suite ended with no hand-off, the user sent the second one back with a
   note, which opened the redo that names it, and the first Review of the
   login test was run again. */
export function stepsAnswers(workItemId: string): FactoryAsk[] {
  const closed = (id: string, item: InboxWorkItem, sessionId: string, seq: number, minutes: number, fields: Partial<FactoryAsk>) =>
    ask(id, { session_id: sessionId, work_item_id: item.id, source: 'sidecar', state: 'answered', opened_seq: seq,
      opened_at: ago(minutes + 1), answered_at: ago(minutes), closed_at: ago(minutes), answerable_in: ['inbox'], ...fields });
  return [
    closed('suite-ended', suite, 'suite-build-1', 21, DAY + HOUR, { kind: 'next_agent', decision: 'rerun', summary: 'Build ended without a hand-off',
      handoff: { kind: 'ended', flow_agent: 'build', report_written: false } }),
    closed('suite-sent-back', suite, 'suite-build-2', 22, 13, { kind: 'sign_off', decision: 'send_back', summary: 'Sign off Build’s plan?',
      handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true, note: 'Keep the slow tests in their own job.' } }),
    closed('suite-redo', suite, 'suite-build-2', 23, 12, { kind: 'next_agent', decision: 'start', summary: '',
      handoff: { kind: 'next', flow_agent: 'build', report_written: true, redo_of: 'suite-build-2' } }),
    closed('login-signed', login, 'login-review-1', 24, 94, { kind: 'sign_off', decision: 'sign_off', summary: 'Sign off Review’s fix plan?',
      handoff: { kind: 'sign_off', flow_agent: 'review', report_written: true } }),
  ].filter(row => row.work_item_id === workItemId);
}

export function agentsSnapshot(which: AgentsCase): InboxSnapshot {
  if (which === 'steps') return steps();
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
      today: { since: LOCAL_MIDNIGHT, usd_priced: 210_000, unpriced_requests: 1, working_seconds: 1860, agents_without_cost: 0 },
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
