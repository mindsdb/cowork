/* The Agents list with an agent in every state its row draws, and the
   coordinator in the state `coordinator` names, so Playwright can measure
   the row's columns. `cost` turns Show cost on. */
import { FactoryAgentsView } from '../../src/renderer/cowork/factory/agents/FactoryAgentsView';
import { agent, ask, snapshot, workItem, workItemUuid } from '../../src/renderer/cowork/factory/inbox/inboxFixtures';
import type { InboxAgent, SessionCost } from '../../src/renderer/cowork/factory/inbox/inboxModel';

const params = new URLSearchParams(location.search);
const nothing = () => undefined;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const HOUR = 60;

const args = (fields: Partial<InboxAgent['line_args']>): InboxAgent['line_args'] => ({
  exit_code: null, background_tasks: 0, recurring_crons: 0, reason: null, until: null, cause: null, trust_folder: null, more_folders: 0, answerable_any: false, ...fields,
});

/* Each state of the row, by the session's id. */
const STATES: Readonly<Record<string, Partial<InboxAgent>>> = {
  working: { state_since: ago(6) },
  asks: { state: 'needs_you', group: 'needs_you', line_code: 'needs_you', state_since: ago(34), pick: { model: 'claude-opus-5-5', effort: 'xhigh', launch_mode: 'own_login', ultracode: true } },
  pausing: { state: 'stopping', line_code: 'stopping_wrap_up', action_code: 'stop_now', state_since: ago(0) },
  unfinished: { state: 'stopping', line_code: 'stop_wrap_up_unfinished', action_code: 'stop_now', state_since: ago(3), line_args: args({ cause: 'dialog' }) },
  'waits-ask': { state: 'needs_you', group: 'needs_you', line_code: 'stop_wrap_up_waits_ask', action_code: 'stop_now', state_since: ago(2) },
  paused: { state: 'stopped', group: 'stopped', line_code: 'stopped_wrote_note', action_code: 'resume', state_since: ago(9 * HOUR), unread_mail: 2, mail_badge: 'stopped' },
  'no-note': { state: 'stopped', group: 'stopped', line_code: 'stopped_no_note', action_code: 'resume', state_since: ago(9 * HOUR) },
  failed: { state: 'failed', group: 'stopped', line_code: 'failed_exit', action_code: 'resume', state_since: ago(30 * HOUR), line_args: args({ exit_code: 1 }) },
  stopping: { line_code: 'stopping_now', state_since: ago(4) },
  escaped: { line_code: 'stop_force_offered', action_code: 'force_stop', state_since: ago(1) },
  idle: { state: 'idle', group: 'idle', line_code: 'idle', state_since: ago(17) },
  limited: { state: 'limit_reached', line_code: 'limit_reached', state_since: ago(5 * HOUR), last_signal_at: ago(90), harness: 'codex_engine',
    pick: { model: 'gpt-6.1-sol', effort: 'high' }, permission_mode: 'full_access' },
  'started-plain': { state_since: ago(6), tools_cause: 'sideload_flags', line_code: 'waiting_outside', state: 'waiting_outside', line_args: args({ reason: 'CI on PR #815' }) },
  gone: { state: 'stopped', group: 'stopped', line_code: 'transcript_missing', action_code: 'resume', state_since: ago(2 * HOUR) },
};
const COORDINATORS: Readonly<Record<string, Partial<InboxAgent>>> = {
  working: { state_since: ago(12) },
  pausing: { state: 'stopping', line_code: 'stop_wrap_up_unfinished', action_code: 'stop_now', state_since: ago(3), line_args: args({ cause: 'dialog' }) },
  paused: { state: 'stopped', group: 'stopped', line_code: 'stopped_wrote_note', action_code: 'resume', state_since: ago(9 * HOUR) },
};

const ids = Object.keys(STATES);
const at = (id: string) => workItemUuid(ids.indexOf(id) + 1);
/* An earlier attempt of the working agent's step. */
const ATTEMPT = agent('attempt', at('working'), { state: 'done', group: 'ended', line_code: 'done', state_since: ago(50) });
const COORDINATOR = agent('coordinator', null, {
  name: 'coordinator', flow_agent: 'coordinator', ...COORDINATORS[params.get('coordinator') ?? 'working'],
});
const COSTS: SessionCost[] = [...ids, 'attempt'].map((session_id, index) => ({
  session_id, usd_priced: 310_000 * (index + 1), unpriced_requests: 0, usd_list: 310_000 * (index + 1), working_seconds: 600,
  served_by: [], cost_unavailable: session_id === 'idle',
}));

const STATE = snapshot({
  work_items: ids.map((id, index) => workItem(index + 1, { title: `Work item: ${id}`, flow_step: 'build', agent_step: 'code',
    session_ids: id === 'working' ? ['attempt', id] : [id] })),
  sessions: [COORDINATOR, ATTEMPT, ...ids.map(id => agent(id, at(id), STATES[id]))],
  open_asks: [
    ask('plan', { kind: 'plan_review', source: 'hook', session_id: 'asks', work_item_id: at('asks'), opened_seq: 1 }),
    ask('question', { kind: 'question', source: 'mcp', session_id: 'waits-ask', work_item_id: at('waits-ask'), opened_seq: 2 }),
  ],
  session_costs: COSTS,
});
const LOAD = { snapshot: STATE, loading: false, failed: false, stale: false, live: true, syncedAt: null, retry: nothing };

if (params.has('cost')) {
  const network = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (pathname.endsWith('/factory/agents/preferences')) return Response.json({ work_item_id: null, harness: null, show_cost: true });
    return network(input, init);
  };
}

export function AgentRows() {
  return <FactoryAgentsView load={LOAD as never} pendingMoves={{ moves: new Map(), stopping: new Set() }} storeKey="fixture" serverOnline={params.has('cost')}
    models={undefined} projectName={() => 'general'} canOpenCoordinator={() => true} onOpenCoordinator={nothing}
    onOpenAgent={nothing} onOpenPage={nothing} onOpenArtifact={nothing} onOpenWorkItem={nothing} />;
}
