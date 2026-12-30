/*
 * The sidecar and desktop main for the wi-start-build scene: Build's start
 * from the click on "Start build" to its end. The scene opens on Plan's
 * sign-off, and the page's own code does the rest. `window.fixtureStart`
 * moves the two along, so a suite can stop at each moment of the start: the
 * sign-off's answer waits until `answer()`, the branch-run read serves
 * `run`, and the launch waits until `end()`. A repository the page removes
 * leaves the work item, and Build's ask opens again. A launch that started
 * Build closes the ask, and Build's session joins the work item. The bridge imports this
 * file before platform/host reads the bridge, so it imports none of the app's
 * own modules.
 */
import { BRANCH_RUN_PATH, WORK_ITEM_BRANCH_RUN_MARKER, type BranchPhase, type BranchRepository, type BranchRunAnswer } from '../../shared/factory-branch';
import { REPOSITORIES_CHANGED_REOPEN } from '../../shared/factory-contract';
import type { FactoryLaunchBridge, LaunchResult } from '../../shared/factory-launch';
import type { Scene } from './factory-work-item-scenes';

const SIGN_OFF_ROUTE = /\/factory\/asks\/([^/]+)\/answer$/;

export interface FixtureStart {
  /* The sidecar records Plan's Sign off and opens Build's ask. */
  answer(): void;
  /* Each repository's phase, in the work item's order, or null for no run. */
  run(phases: readonly BranchPhase[] | null): void;
  /* Desktop main's launch answers. The repositories Git failed in read as
     unreachable in the branch check from then on. */
  end(result: LaunchResult): void;
  /* How often the page read the run, and how many launches it asked for. */
  readonly counts: { reads: number; launches: number };
}

let recordSignOff: (() => void) | null = null;
let endLaunch: ((result: LaunchResult) => void) | null = null;
let served: Scene | null = null;
let phases: readonly BranchPhase[] | null = null;
let unreachable: readonly BranchRepository[] = [];
const counts = { reads: 0, launches: 0 };

const fixtureStart: FixtureStart = {
  answer: () => recordSignOff?.(),
  run: next => { phases = next; },
  end: result => {
    unreachable = !result.ok && result.refusal.code === 'branch_refused' && result.refusal.refusal.error === 'git_failed'
      ? result.refusal.refusal.failures.map(({ resource_id, repo, git }) => ({ resource_id, repo, git, state: 'unreachable' })) : [];
    if (result.ok && endLaunch) joinAgent();
    endLaunch?.(result);
    endLaunch = null;
  },
  counts,
};
Object.assign(window, { fixtureStart });

/* The page reads the snapshot again. */
function stateChanged(): void {
  window.dispatchEvent(new Event('fixture:state-changed'));
}

/* The sidecar's store once Build runs on its branch. */
function joinAgent(): void {
  if (!served?.nextAsk || !served.startedAgent) return;
  const { nextAsk, snapshot, startedAgent, workItemId } = served;
  snapshot.open_asks = snapshot.open_asks.filter(ask => ask.ask_id !== nextAsk.ask_id);
  snapshot.sessions = [startedAgent, ...snapshot.sessions];
  snapshot.work_items = snapshot.work_items.map(row => (row.id !== workItemId ? row : { ...row, flow_step: 'build', agent_step: 'plan',
    branch: 'fix/flaky-login-test', session_ids: [startedAgent.session_id, ...row.session_ids],
    repositories: row.repositories?.map(repository => ({ ...repository, branch_created_at: '2026-12-01T16:02:00Z' })) ?? null }));
  stateChanged();
}

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

/** What desktop main answers about Build's start: the launch waits for the
 * suite's `end()`. */
export const startLaunch: Pick<FactoryLaunchBridge, 'launch' | 'checkBranch' | 'readPermission'> = {
  launch: () => {
    counts.launches += 1;
    return new Promise(resolve => { endLaunch = resolve; });
  },
  checkBranch: async () => ({ ok: true, check: { name: 'fix/flaky-login-test', own: false, refusal: null, startable: true, repositories: unreachable } }),
  readPermission: async () => ({ harness: 'claude_code', unreadable: null, autoModeDisabled: false, configDirFromEnv: false }),
};

/** The sidecar's answer on `path`, or null where the scene has none of its own. */
export function buildStartResponse(scene: Scene, path: string, init?: RequestInit): Promise<Response> | null {
  const { nextAsk, snapshot, workItemId } = scene;
  const item = snapshot.work_items.find(row => row.id === workItemId);
  if (!nextAsk || !item?.repositories) return null;
  served = scene;
  if (path.endsWith('/factory/version')) {
    return Promise.resolve(json({ factory_api_version: '0123456789ab', factory_api_markers: ['skill-dependencies', 'sign-off-next-start', WORK_ITEM_BRANCH_RUN_MARKER] }));
  }
  if (path.endsWith('/factory/skill-dependencies')) return Promise.resolve(json({ roots: [], skills: [], warnings: [], refusal: null }));
  if (path.endsWith(BRANCH_RUN_PATH.replace('{work_item_id}', workItemId))) {
    counts.reads += 1;
    const { repositories } = item;
    return Promise.resolve(json({ run: phases && {
      id: counts.launches, ask_id: nextAsk.ask_id, running: endLaunch !== null,
      repositories: repositories.map(({ resource_id, repo }, index) => ({ resource_id, repo, phase: phases?.[index] ?? 'waiting' })),
    } } satisfies BranchRunAnswer));
  }
  if (init?.method === 'POST' && SIGN_OFF_ROUTE.test(path)) {
    const askId = decodeURIComponent(SIGN_OFF_ROUTE.exec(path)![1]);
    return new Promise(resolve => {
      recordSignOff = () => {
        recordSignOff = null;
        snapshot.open_asks = [nextAsk, ...snapshot.open_asks.filter(ask => ask.ask_id !== askId)];
        resolve(json({ ask_id: askId, state: 'answered' }));
        stateChanged();
      };
    });
  }
  if (init?.method === 'PATCH' && path.endsWith('/factory/work-items/' + workItemId)) {
    const { repositories } = JSON.parse(String(init.body)) as { repositories: { resource_id: string }[] };
    const kept = item.repositories.filter(row => repositories.some(({ resource_id }) => resource_id === row.resource_id));
    snapshot.work_items = snapshot.work_items.map(row => (row === item ? { ...item, repositories: kept } : row));
    snapshot.open_asks = snapshot.open_asks.map(ask => (ask.ask_id !== nextAsk.ask_id ? ask : { ...ask, opened_seq: (ask.opened_seq ?? 0) + 1,
      launch_failure_reason: REPOSITORIES_CHANGED_REOPEN, proposal: ask.proposal && { ...ask.proposal, repositories: kept } }));
    stateChanged();
    return Promise.resolve(json({ ...item, repositories: kept }));
  }
  return null;
}
