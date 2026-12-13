import { workItem } from '../cowork/factory/inbox/inboxFixtures';
import type { InboxSnapshot } from '../cowork/factory/inbox/inboxModel';
import type { CloseCheck } from '../cowork/factory/inbox/workItemLifecycle';

export const CLOSE_BOARDS = ['R10-Close', 'R10-All', 'C-Done', 'R10-Select'];
export const dropSample = workItem(51, { title: 'Try a second login provider' });
export const doneSamples = ([
  ['Upgrade Electron to 39', 'dependency_update'], ['Renew the staging TLS certificate', 'ops'],
  ['Show the build’s version in Settings', 'small_fix'], ['Speed up the docs build', 'refactor'],
] as const).map(([title, kind], index) => workItem(52 + index, { title, work_kind: kind, state: 'done', closed_reason: 'done' }));

/* A replay of the local sidecar's work-item routes for the four lifecycle boards.
   Once a real renderer action posts, subsequent snapshot reads show its result. */
export function closeResponse(path: string, init: RequestInit | undefined, snapshot: InboxSnapshot, dirty: boolean): Response | null {
  const match = /\/factory\/work-items\/(bulk|[^/]+)\/?(done|drop|reopen|undo)?$/.exec(path);
  if (!match) return null;
  const body = JSON.parse(String(init?.body ?? '{}'));
  const ids: string[] = match[1] === 'bulk'
    ? match[2] === 'undo' ? JSON.parse(body.undo_token) : body.ids
    : [match[1]];
  const action = match[2] ?? body.action;
  const selected = snapshot.work_items.filter(item => ids.includes(item.id));
  const withdrawn = snapshot.open_asks.filter(ask => ask.work_item_id && ids.includes(ask.work_item_id)
    && ask.kind !== 'rule_proposal' && (action === 'done' || (action === 'drop' && ask.kind === 'next_agent')));
  const checked: CloseCheck = {
    closed: false, dropped: false, needs_confirm: false, results: selected,
    open_asks: withdrawn.map(ask => ({
      ask_id: ask.ask_id, work_item_id: ask.work_item_id!, summary: ask.ask_id === 'plan' ? 'Build’s plan waits on you.' : ask.summary,
    })),
    running_agents: snapshot.sessions.filter(agent => agent.work_item_id && ids.includes(agent.work_item_id) && agent.state !== 'done')
      .map(agent => ({ session_id: agent.session_id, work_item_id: agent.work_item_id!, name: agent.flow_agent === 'build' ? 'Build' : agent.name,
        harness: agent.harness ?? 'claude_code', launch_seq: agent.launch_seq })),
    uncommitted_files: dirty && selected.length ? ['retry-sync', 'retry-sync-part-2'].map(branch => ({
      work_item_id: selected[0].id, repo: 'sync', branch, path: 'scratch.txt',
    })) : [],
    unpushed_branches: dirty && selected.length ? [{ work_item_id: selected[0].id, repo: 'sync', branch: 'retry-sync' }] : [],
    unavailable: [], confirmation_token: null, undo_token: null,
  };
  if (action === 'reopen' || action === 'undo') {
    selected.forEach(item => { item.state = 'in_progress'; item.closed_reason = null; });
  } else if (!body.confirm && (checked.open_asks.length || checked.running_agents.length || checked.uncommitted_files.length)) {
    checked.needs_confirm = true;
    checked.confirmation_token = 'fixture-only';
  } else {
    selected.forEach(item => { item.state = item.closed_reason = action === 'done' ? 'done' : 'dropped'; });
    snapshot.open_asks = snapshot.open_asks.filter(ask => !withdrawn.includes(ask));
    checked.closed = action === 'done';
    checked.dropped = action === 'drop';
    if (action === 'drop') checked.undo_token = JSON.stringify(ids);
  }
  if (!checked.needs_confirm) snapshot.as_of_seq++;
  return Response.json(checked);
}
