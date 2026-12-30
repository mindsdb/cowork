/* A replay of the local sidecar's routes for the scenes where Build starts on
   a work item whose repositories the user can still change: Plan's sign-off,
   the hand-off it opens, a save of the work item's repositories, which
   withdraws that hand-off and opens it again, and the branch check. Each
   request it takes lands in `window.fixtureRequests`, in the order it came. */
import { ask } from '../cowork/factory/inbox/inboxFixtures';
import type { FactoryAsk } from '../cowork/factory/asks/types';
import type { WorkItemRepository } from '../cowork/factory/workItems';
import type { BranchCheck } from '../../shared/factory-branch';
import type { Scene } from './factory-work-item-scenes';

/* 60 characters, the longest repository name the page is measured with. */
export const LONG_REPOSITORY = 'synchronization-integration-compatibility-and-migration-note';
const NAMES = ['anton', 'cowork', 'cowork-server', 'docs', 'factory-sample', 'factory-skills', 'mindshub_frontend', 'northwind-api',
  'ops-runbooks', 'pg-tools', 'sdk-js', 'sdk-python', 'status-page', 'widgets', 'worker', 'zapier-app'];
const repository = (name: string): WorkItemRepository => ({
  resource_id: 'res-' + name, repo: 'northwind/' + name, base_branch: 'main', branch_created_at: null, tier_key: 'github.com/northwind/' + name,
});
/* The Project's 17 repositories. */
export const START_REPOSITORIES = [...NAMES, LONG_REPOSITORY].map(repository);
export const picked = (...names: string[]) => names.map(repository);
const BRANCH = 'fix/flaky-login-test';

/* Plan's suggested picks, in the fields the sidecar sends and the window reads
   the suggestion from. */
const PLAN_SUGGESTS = { suggested_by: 'start_work', recommended_harness: 'claude_code', recommended_model: 'claude-opus-5-5', recommended_effort: 'low',
  recommended_ultracode: false };

/* Build's hand-off after Plan's sign-off. */
export function buildHandoff(sessionId: string, workItemId: string, seq: number, repositories: readonly WorkItemRepository[]): FactoryAsk {
  return ask('next-build', {
    kind: 'next_agent', source: 'sidecar', session_id: sessionId, work_item_id: workItemId, agent_name: 'Plan', opened_seq: seq,
    opened_at: new Date(2026, 11, 1, 11, 1).toISOString(), answerable_in: ['inbox'], summary: 'The plan returns no cookie when the header is empty.',
    handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
    proposal: { ...PLAN_SUGGESTS, flow_agent: 'build', harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'low', ultracode: false,
      work_kind: 'small_fix', proposed_by_session_id: null, proposed_by_name: null,
      start_line: `Build on work item ${workItemId.slice(0, 8)} (small fix). Read it with work_item_get for ${workItemId}, `
        + 'then load your skills (factory:kickoff-ticket) and follow them.',
      repositories: repositories.map(({ resource_id, repo, base_branch }) => ({ resource_id, repo, base_branch })) },
  });
}

const workItemOf = (scene: Scene) => scene.snapshot.work_items.find(item => item.id === scene.workItemId)!;
let served: Scene | null = null;

/* What the branch check answers for the scene's work item as it stands. */
export function startBranchCheck(): BranchCheck {
  const repositories = served ? workItemOf(served).repositories ?? [] : [];
  return { name: BRANCH, own: false, refusal: repositories.length > 0 ? null : 'no_repository_selected', startable: repositories.length > 0,
    repositories: repositories.map(({ resource_id, repo }) => ({ resource_id, repo, state: 'free', git: null })) };
}

interface FixtureRequest {
  method: string;
  path: string;
  body: Record<string, unknown>;
}
const fixtureRequests: FixtureRequest[] = [];
Object.assign(window, { fixtureRequests });

/* Serves the scene's writes; `moved` tells the page's stream that the store changed. */
export function startRepositoriesResponse(scene: Scene, path: string, init: RequestInit | undefined, moved: () => void): Response | null {
  if (!scene.startRepositories) return null;
  served = scene;
  const { snapshot, workItemId } = scene;
  const method = init?.method ?? 'GET';
  const answers = method === 'POST' && path.endsWith('/answer');
  if (!answers && !(method === 'PATCH' && path.endsWith('/factory/work-items/' + workItemId))) return null;
  const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
  fixtureRequests.push({ method, path, body });
  const item = workItemOf(scene);
  const open = snapshot.open_asks.find(row => row.work_item_id === workItemId);
  if (answers && open?.kind === 'sign_off' && open.session_id) {
    snapshot.as_of_seq += 2;
    snapshot.open_asks = [buildHandoff(open.session_id, workItemId, snapshot.as_of_seq, item.repositories ?? []),
      ...snapshot.open_asks.filter(row => row !== open)];
    snapshot.sessions = snapshot.sessions.map(row => (row.session_id === open.session_id
      ? { ...row, group: 'idle', state: 'idle', line_code: 'idle' } : row));
    Object.assign(item, { done_stage_session: open.session_id, changed_seq: snapshot.as_of_seq,
      start_sign_off: { session_id: open.session_id, linear_ticket_due: false } });
    moved();
    return Response.json({ ask_id: open.ask_id, state: 'answered' });
  }
  if (method === 'PATCH' && Array.isArray(body.repositories)) {
    const ids = (body.repositories as { resource_id: string }[]).map(row => row.resource_id);
    item.repositories = ids.flatMap(id => [...(item.repositories ?? []), ...START_REPOSITORIES].find(row => row.resource_id === id) ?? []);
    snapshot.as_of_seq += 2;
    const { repositories } = item;
    snapshot.open_asks = snapshot.open_asks.map(row => (row === open && row.kind === 'next_agent' && row.session_id
      ? { ...buildHandoff(row.session_id, workItemId, snapshot.as_of_seq, repositories), launch_failure_reason: 'repositories_changed' } : row));
    moved();
    return Response.json(item);
  }
  return Response.json({ detail: 'not_found' }, { status: 404 });
}
