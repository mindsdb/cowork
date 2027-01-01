/*
 * Desktop main's calls to the sidecar's work item branch routes.
 *
 * - check: while a next-agent ask for Build, Debug or Fix my PR's Review shows, and after each
 *   edit of its name. The sidecar runs `git ls-remote` and reads the local
 *   refs and worktrees of each repository, and creates nothing.
 * - create: at Start, after the launch checks and before the go check
 *   (launcher.ts), so the session record the go check writes carries the
 *   work item's branch. The sidecar checks the name again, fetches every
 *   repository's base branch, and only then makes the branch in each
 *   repository that has none yet, with no checkout.
 *
 * Both send the environment the worktree prepare sends, factoryAgentEnv()
 * (login-shell-env.ts), so Git finds the user's own credential helpers and SSH
 * agent. The sidecar sets GIT_TERMINAL_PROMPT=0 over it. The create also
 * names the ask the start answers, and the sidecar makes the branch only for
 * the agent and work item that ask proposes. The calls go only to the
 * sidecar this app started and proved (launchSidecarTarget() in
 * launch-wiring.ts), with the bearer token, the window proof and the app
 * secret, through postToSidecar() in worktrees.ts.
 *
 * Any answer this module can't read becomes `unavailable`, never a free name
 * or a made branch: the ask then leaves Start to try again, and Start never
 * passes a check that failed.
 */

import { diagnostic } from '../../shared/diagnostics';
import {
  BRANCH_CHECK_PATH,
  BRANCH_CHECK_STATES,
  BRANCH_CREATE_STATES,
  BRANCH_NAME_MAX_CHARS,
  BRANCH_PATH,
  branchFailures,
  isBranchBlockedError,
  isNoRepositoryReason,
  type BranchCheck,
  type BranchCheckAnswer,
  type BranchCreateAnswer,
  type BranchRefusal,
  type BranchRepository,
  type BranchRepositoryState,
  type BranchResult,
  type BranchTarget,
} from '../../shared/factory-branch';
import {
  AUTO_DECLINED, CODEX_START_LINE_SHELL, FLOW_AGENTS, WORK_KINDS, isOneOf, type FlowAgent,
} from '../../shared/factory-contract';
import { WORK_ITEM_ID_PATTERN } from '../../shared/factory-worktree';
import { FACTORY_SIGNED_IN_HEADER } from '../../shared/server-launch';
import type { LaunchAnswer } from '../../shared/factory-launch';
import type { SidecarTarget } from './launch-client';
import type { FactoryAgentEnv } from './login-shell-env';
import type { SidecarAnswer, SidecarPost } from './worktrees';

/* How long main waits for each route.

   The sidecar gives each `git ls-remote` 20 seconds and each `git fetch` 120
   seconds (cowork-server's GIT_TIMEOUT_SECONDS and FETCH_TIMEOUT_SECONDS), and
   asks a remote that failed once more after half a second. A check therefore
   takes a repository up to 40.5 seconds. A create checks again, may ask for an
   earlier branch's commits (20 seconds), and fetches (120 seconds): 180.5
   seconds.

   The sidecar works in at most eight checkouts at once (its
   CHECKOUTS_AT_ONCE), two repositories on one checkout take turns, and an
   answer doesn't say which ones share it. So a deadline allows the time each
   repository of the work item needs, one after another, as the last answer for
   that work item counted them. That is the longest a run can take, whichever
   checkouts the repositories share.

   The fixed values are the floor, and the whole deadline for a work item with
   no answer yet. They cover sixteen repositories on separate checkouts, and two
   that share one. The check's also covers Fix my PR, whose check fetches the
   PR's branch, and the create's covers one repository whose earlier commits
   don't fetch before its base does (300.5 seconds). A call that timed out
   doubles the next one's deadline, to at most BRANCH_DEADLINE_MAX_GROWTH times
   the usual one, which covers a work item with no answer yet and more
   repositories. */
export const BRANCH_CHECK_MS_PER_REPOSITORY = 45_000;
export const BRANCH_CREATE_MS_PER_REPOSITORY = 190_000;
export const BRANCH_CHECK_DEADLINE_MS = 130_000;
export const BRANCH_CREATE_DEADLINE_MS = 2 * BRANCH_CREATE_MS_PER_REPOSITORY;
export const BRANCH_DEADLINE_MAX_GROWTH = 4;

const LOGGER = 'main.factory.branch';

/* The body both routes take, as BranchRequest in cowork-server's
   cowork/factory/branch_routes.py names it. */
export interface BranchBody {
  readonly flow_agent: FlowAgent;
  readonly name: string | null;
  readonly environment: Readonly<Record<string, string>>;
}

/* The create's body, as BranchCreateRequest names it: a check's, and the ask
   the start answers. */
export interface BranchCreateBody extends BranchBody {
  readonly ask_id: string;
  readonly approval?: LaunchAnswer;
  readonly resume_opened_seq?: number;
}

export interface FactoryBranchDeps {
  readonly sidecar: () => SidecarTarget | null;
  readonly send: (post: SidecarPost<BranchBody | BranchCreateBody>) => Promise<SidecarAnswer>;
  readonly agentEnv: () => Promise<FactoryAgentEnv>;
}

/* The create's refusal of a queued Start's click while its folder isn't free
   (QUEUED_GO_REFUSALS). Only desktop main hears it, and a later pass tries the
   start again (queued-start.ts). */
interface BranchQueueWaits {
  readonly error: 'queue_waits';
}

export type BranchCreated =
  | Extract<BranchCreateAnswer, { readonly ok: true }>
  | { readonly ok: false; readonly refusal: BranchRefusal | BranchQueueWaits };

/* `maySend` answers whether the call may still go: false once the store
   changed or the app quits, so a call that waited on the shell read posts
   nothing to another store's sidecar. `signal` ends the wait for a create's
   answer, for a queued Start the user canceled. */
export interface FactoryBranch {
  check(target: BranchTarget, maySend: () => boolean): Promise<BranchCheckAnswer>;
  create(target: BranchTarget, askId: string, maySend: () => boolean, approval?: LaunchAnswer | number, signal?: AbortSignal): Promise<BranchCreated>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* The target a window sent over IPC, or null when it isn't one. The work
   item ID must be canonical, as the worktree checks in launch-wiring.ts
   require. */
export function parseBranchTarget(value: unknown): BranchTarget | null {
  if (!isRecord(value)) return null;
  const { workItemId, flowAgent, workKind, name } = value;
  if (typeof workItemId !== 'string' || !WORK_ITEM_ID_PATTERN.test(workItemId)) return null;
  if (typeof flowAgent !== 'string' || !(FLOW_AGENTS as readonly string[]).includes(flowAgent)) return null;
  if (workKind !== undefined && workKind !== null && !isOneOf(WORK_KINDS, workKind)) return null;
  if (name !== null && (typeof name !== 'string' || name.length > BRANCH_NAME_MAX_CHARS)) return null;
  return { workItemId, flowAgent: flowAgent as FlowAgent, ...(workKind !== undefined && { workKind }), name };
}

const CHECK_STATES: readonly BranchRepositoryState[] = BRANCH_CHECK_STATES;
const CREATE_STATES: readonly BranchRepositoryState[] = BRANCH_CREATE_STATES;

function parseRepository(value: unknown, states: readonly BranchRepositoryState[]): BranchRepository | null {
  if (!isRecord(value)) return null;
  const { resource_id, repo, state, git } = value;
  if (typeof resource_id !== 'string' || typeof repo !== 'string') return null;
  if (typeof state !== 'string' || !(states as readonly string[]).includes(state)) return null;
  if (git !== null && typeof git !== 'string') return null;
  return { resource_id, repo, state: state as BranchRepositoryState, git };
}

function parseRepositories(value: unknown, states: readonly BranchRepositoryState[]): BranchRepository[] | null {
  if (!Array.isArray(value)) return null;
  const repositories: BranchRepository[] = [];
  for (const entry of value) {
    const parsed = parseRepository(entry, states);
    if (!parsed) return null;
    repositories.push(parsed);
  }
  return repositories;
}

export function parseBranchCheck(body: unknown): BranchCheck | null {
  if (!isRecord(body)) return null;
  const { name, own, refusal, startable } = body;
  if (typeof name !== 'string' || typeof own !== 'boolean' || typeof startable !== 'boolean') return null;
  if (refusal !== null && !isNoRepositoryReason(refusal)) return null;
  const repositories = parseRepositories(body.repositories, CHECK_STATES);
  if (!repositories) return null;
  return { name, own, refusal, startable, repositories };
}

export function parseBranchResult(body: unknown): BranchResult | null {
  if (!isRecord(body)) return null;
  const { branch } = body;
  if (branch !== null && typeof branch !== 'string') return null;
  const repositories = parseRepositories(body.repositories, CREATE_STATES);
  if (!repositories) return null;
  return { branch, repositories };
}

/* The refusal a failed create answer names, or null for any other answer. */
export function parseBranchRefusal(status: number, body: unknown): BranchRefusal | BranchQueueWaits | null {
  if (!isRecord(body)) return null;
  if (status === 409 && isBranchBlockedError(body.error)) {
    const repositories = parseRepositories(body.repositories, CHECK_STATES);
    return repositories ? { error: body.error, repositories } : null;
  }
  if (status === 409 && isNoRepositoryReason(body.error)) return { error: body.error };
  if (status === 409 && body.error === 'code_worktree_unavailable') return { error: 'code_worktree_unavailable' };
  if (status === 409 && body.error === 'ask_changed') return { error: 'ask_changed' };
  if (status === 409 && body.error === 'queue_waits') return { error: 'queue_waits' };
  if (status === 409 && body.error === AUTO_DECLINED) return { error: AUTO_DECLINED };
  if (status === 422 && body.error === 'invalid_branch_name') return { error: 'invalid_branch_name' };
  /* The route's request model refuses the approval's Codex start line before
     Git runs, so FastAPI names the refusal in its validation detail. */
  if (status === 422 && Array.isArray(body.detail) && body.detail.some((entry) => isRecord(entry) && entry.type === CODEX_START_LINE_SHELL)) {
    return { error: CODEX_START_LINE_SHELL };
  }
  if (status === 503 && body.error === 'git_failed') {
    const failures = branchFailures(body);
    return failures && { error: 'git_failed', failures };
  }
  return null;
}

function routePath(template: string, workItemId: string): string {
  return template.replace('{work_item_id}', encodeURIComponent(workItemId));
}

export function createFactoryBranch(deps: FactoryBranchDeps): FactoryBranch {
  /* Each work item's repository count, from its last readable answer. */
  const repositoryCounts = new Map<string, number>();
  /* Each work item's deadline growth after calls that timed out. */
  const growth = new Map<string, number>();

  function deadline(workItemId: string, floorMs: number, perRepositoryMs: number): number {
    const base = Math.max(floorMs, (repositoryCounts.get(workItemId) ?? 0) * perRepositoryMs);
    return base * (growth.get(workItemId) ?? 1);
  }

  function noteTimeout(workItemId: string, answer: SidecarAnswer | null): void {
    if (answer?.kind !== 'timed_out') return;
    growth.set(workItemId, Math.min(BRANCH_DEADLINE_MAX_GROWTH, (growth.get(workItemId) ?? 1) * 2));
  }

  /* The sidecar's answer, or null when no proven sidecar runs or the call may no longer go. */
  async function post(
    template: string, target: BranchTarget, deadlineMs: number, maySend: () => boolean, askId?: string, approval?: LaunchAnswer | number,
    signal?: AbortSignal,
  ): Promise<SidecarAnswer | null> {
    const agentEnv = await deps.agentEnv();
    /* Read after the shell read, which can take 11 seconds: the store may
       have changed meanwhile, and its sidecar holds other work items. */
    if (!maySend()) return null;
    const sidecar = deps.sidecar();
    if (!sidecar) return null;
    const check: BranchBody = { flow_agent: target.flowAgent, name: target.name, environment: agentEnv.env };
    const body: BranchBody | BranchCreateBody = askId === undefined ? check : {
      ...check, ask_id: askId, ...(typeof approval === 'number' ? { resume_opened_seq: approval } : approval && { approval }),
    };
    const headers = approval === undefined ? sidecar.headers : { ...sidecar.headers, [FACTORY_SIGNED_IN_HEADER]: '1' };
    return deps.send({ url: sidecar.origin + routePath(template, target.workItemId), headers, body, deadlineMs, ...(signal && { signal }) });
  }

  function unreadable(event: string, answer: SidecarAnswer | null): void {
    if (answer?.kind === 'answered') diagnostic(LOGGER, 'WARNING', event, { status: answer.status });
    else diagnostic(LOGGER, 'WARNING', event, { kind: answer?.kind ?? 'no_sidecar' });
  }

  return {
    async check(target, maySend) {
      const deadlineMs = deadline(target.workItemId, BRANCH_CHECK_DEADLINE_MS, BRANCH_CHECK_MS_PER_REPOSITORY);
      const answer = await post(BRANCH_CHECK_PATH, target, deadlineMs, maySend);
      noteTimeout(target.workItemId, answer);
      if (answer?.kind === 'answered') {
        if (answer.status === 200) {
          const check = parseBranchCheck(answer.body);
          if (check) {
            repositoryCounts.set(target.workItemId, check.repositories.length);
            growth.delete(target.workItemId);
            return { ok: true, check };
          }
        }
        if (answer.status === 422 && isRecord(answer.body) && answer.body.error === 'invalid_branch_name') {
          return { ok: false, error: 'invalid_branch_name' };
        }
      }
      unreadable('factory_branch_check_unanswered', answer);
      return { ok: false, error: 'unavailable' };
    },
    async create(target, askId, maySend, approval, signal) {
      const deadlineMs = deadline(target.workItemId, BRANCH_CREATE_DEADLINE_MS, BRANCH_CREATE_MS_PER_REPOSITORY);
      const answer = await post(BRANCH_PATH, target, deadlineMs, maySend, askId, approval, signal);
      noteTimeout(target.workItemId, answer);
      if (answer?.kind === 'answered') {
        if (answer.status === 200) {
          const result = parseBranchResult(answer.body);
          if (result) {
            growth.delete(target.workItemId);
            return { ok: true, result };
          }
        }
        const refusal = parseBranchRefusal(answer.status, answer.body);
        if (refusal) {
          /* Only a blocked refusal (BranchBlockedError) names its repositories. */
          if ('repositories' in refusal) {
            repositoryCounts.set(target.workItemId, refusal.repositories.length);
          }
          return { ok: false, refusal };
        }
      }
      unreadable('factory_branch_create_unanswered', answer);
      return { ok: false, refusal: { error: 'unavailable' } };
    },
  };
}
