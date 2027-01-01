import { workItem } from '../cowork/factory/inbox/inboxFixtures';
import { holdsAgent } from '../cowork/factory/asks/types';
import { canMoveWorkItem, INACTIVE_SESSION_STATES, isOpenWorkItem, type InboxAgent, type InboxSnapshot } from '../cowork/factory/inbox/inboxModel';
import type { CloseCheck } from '../cowork/factory/inbox/workItemLifecycle';

export const CLOSE_BOARDS = ['R10-Close', 'R10-All', 'C-Done', 'R10-Select'];
export const dropSample = workItem(51, { title: 'Try a second login provider' });
export const doneSamples = ([
  ['Upgrade Electron to 39', 'dependency_update', 6, null], ['Renew the staging TLS certificate', 'ops', null, null],
  ['Show the build’s version in Settings', 'small_fix', 2, 2], ['Speed up the docs build', 'refactor', 5, 4],
] as const).map(([title, kind, took_hours, first_estimate_high_hours], index) => workItem(52 + index, {
  title, work_kind: kind, state: 'done', closed_reason: 'done', took_hours, first_estimate_high_hours,
}));
/* C-Done-Todo's TLS certificate is a Low to-do that Mark done ended from
   Draft, so it never had a kind, as the sidecar stores one. */
export const markedDoneSamples = doneSamples.map(item => (item.title === 'Renew the staging TLS certificate'
  ? { ...item, item_type: 'todo' as const, work_kind: null, flow_step: null, agent_step: null, priority: 4 as const } : item));

const undo = new Map<string, InboxSnapshot['work_items']>();
const receipts = new Map<string, CloseCheck>();
const stopStates = new Set(['working', 'needs_you', 'limit_reached', 'waiting_outside', 'idle']);

/* A replay of the local sidecar's work-item routes for the four lifecycle boards.
   Once a real renderer action posts, subsequent snapshot reads show its result. */
export function closeResponse(path: string, init: RequestInit | undefined, snapshot: InboxSnapshot, dirty: boolean): Response | null {
  if (init?.method !== 'POST') return null;
  const match = /\/factory\/work-items\/(bulk|[^/]+)(?:\/(done|drop|reopen|undo))?$/.exec(path);
  if (!match) return null;
  const body = JSON.parse(String(init.body ?? '{}'));
  const action = match[2] ?? body.action;
  if (action === 'undo') {
    const original = undo.get(body.undo_token);
    if (!original) return new Response(null, { status: 409 });
    for (const previous of original) {
      const item = snapshot.work_items.find(row => row.id === previous.id);
      if (item) Object.assign(item, previous, { changed_seq: ++snapshot.as_of_seq, updated_at: new Date().toISOString() });
    }
    undo.delete(body.undo_token);
    receipts.delete(body.undo_token);
    return Response.json({ results: snapshot.work_items.filter(item => original.some(row => row.id === item.id)) });
  }
  const ids: string[] = match[1] === 'bulk' ? body.ids : [match[1]];
  if (!Array.isArray(ids)) return new Response(null, { status: 422 });
  const selected = snapshot.work_items.filter(item => ids.includes(item.id));
  if (action === 'reopen') {
    /* Reopen sends a to-do back to Draft, as the sidecar does, a dropped work item to the state it was dropped
       from, and any other work item to In progress. */
    selected.forEach(item => {
      item.state = item.item_type === 'todo' ? 'draft' : item.state === 'dropped' && item.dropped_from ? item.dropped_from : 'in_progress';
      item.closed_reason = null;
      item.dropped_from = null;
      item.changed_seq = ++snapshot.as_of_seq;
    });
    return Response.json({ results: selected });
  }
  if (action !== 'done' && action !== 'drop') return null;
  const receipt = receipts.get(body.operation_id);
  if (receipt) return Response.json(receipt);
  const withdrawn = snapshot.open_asks.filter(ask => ask.kind !== 'rule_proposal' && selected.some(item =>
    item.project_id === ask.project_id && (item.id === ask.work_item_id ||
      (ask.work_item_id == null && ask.session_id !== null && item.session_ids.includes(ask.session_id)))) && (action === 'done' || ask.kind === 'next_agent'));
  /* The selected work items as the answer carries them, as they stand when it reads them. */
  const rows = () => selected.map(item => ({ ...item, dropped_from: item.dropped_from ?? null }));
  /* An open ask of the agent's own holds it for the user. An Idle agent that none holds is at rest, so the
     close ends it and lists it nowhere. */
  const waits = (agent: InboxAgent) => snapshot.open_asks.some(ask => holdsAgent(ask, agent.session_id));
  const checked: CloseCheck = {
    kind: 'transition', closed: false, dropped: false, needs_confirm: false, results: rows(),
    open_asks: withdrawn.filter(ask => action === 'done' && !(ask.kind === 'next_agent' && ask.handoff && !ask.handoff.redo_of)).map(ask => ({
      ask_id: ask.ask_id, work_item_id: ask.work_item_id ?? selected.find(item => ask.session_id !== null && item.session_ids.includes(ask.session_id))!.id,
      session_id: ask.session_id, summary: ask.ask_id === 'plan' ? 'Build’s plan needs you.' : ask.summary,
    })),
    running_agents: selected.flatMap<CloseCheck['running_agents'][number]>(item => snapshot.sessions.filter(agent => agent.project_id === item.project_id &&
      item.session_ids.includes(agent.session_id) && (agent.work_item_id === null || agent.work_item_id === item.id) &&
      agent.state && !INACTIVE_SESSION_STATES.has(agent.state) && (agent.state !== 'idle' || waits(agent))).map(agent => ({
        session_id: agent.session_id, work_item_id: item.id, name: agent.flow_agent === 'build' ? 'Build' : agent.name,
        harness: agent.harness ?? 'claude_code', launch_seq: agent.launch_seq,
        stop_capability: agent.launch_seq && agent.state && stopStates.has(agent.state) ? 'graceful' : null,
        doing: agent.group === 'needs_you' || waits(agent) ? 'needs_you' : 'working',
      }))),
    uncommitted_files: dirty && selected.length ? ['retry-sync', 'retry-sync-part-2'].map(branch => ({
      work_item_id: selected[0].id, repo: 'sync', branch, path: 'scratch.txt',
    })) : [],
    session_files: [],
    /* ?offline draws the branch Cowork couldn't compare, as R10-Close-unpushed's second frame does. */
    unpushed_branches: dirty && selected.length ? [new URLSearchParams(window.location.search).has('offline')
      ? { work_item_id: selected[0].id, repo: 'sync', branch: 'retry-sync', commits: 0, compare_error: 'remote_unreachable' as const }
      : { work_item_id: selected[0].id, repo: 'sync', branch: 'retry-sync', commits: 2, compare_error: null }] : [],
    /* ?missing draws a deleted project's checkout that Cowork can't find. */
    missing_checkouts: selected.length && new URLSearchParams(window.location.search).has('missing') ? [{
      work_item_id: selected[0].id, repo: 'acme/sync', branch: 'retry-sync', path: '/Users/alex/Projects/sync',
      folder: '/Users/alex/.cowork/factory/worktrees/workspaces/bw_3f9a1c2e/sync',
    }] : [],
    unavailable: [], confirmation_token: null, undo_token: null, undo_until: null,
  };
  if (body.replay_only || (body.pending && !selected.every(item =>
    body.pending.reason === item.pending_close && body.pending.changed_seq === item.changed_seq))) {
    return Response.json({ ...checked, kind: 'stale', results: [] });
  }
  if (ids.length !== selected.length || !selected.every(item => canMoveWorkItem(item, action))) return new Response(null, { status: 409 });
  if (!body.confirm && (checked.open_asks.length || checked.running_agents.length || checked.uncommitted_files.length
    || checked.missing_checkouts.length)) {
    checked.needs_confirm = true;
    checked.confirmation_token = 'fixture-only';
  } else {
    undo.set(body.operation_id, structuredClone(selected));
    selected.forEach(item => {
      /* A Drop keeps the open state it leaves, as the sidecar does. */
      item.dropped_from = action === 'drop' && isOpenWorkItem(item) ? item.state : null;
      item.state = item.closed_reason = action === 'done' ? 'done' : 'dropped';
      item.updated_at = new Date().toISOString();
      item.changed_seq = ++snapshot.as_of_seq;
    });
    checked.results = rows();
    snapshot.open_asks = snapshot.open_asks.filter(ask => !withdrawn.includes(ask));
    checked.closed = action === 'done';
    checked.dropped = action === 'drop';
    checked.undo_token = body.operation_id;
    /* The sidecar keeps a close's folders 15 seconds for its Undo. */
    checked.undo_until = new Date(Date.now() + 15_000).toISOString();
    receipts.set(body.operation_id, structuredClone(checked));
  }
  return Response.json(checked);
}
