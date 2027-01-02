/*
 * The work item's branch, as the window, desktop main and the sidecar share
 * it. The first start of an agent that writes code makes one branch, under one
 * name, in each of the work item's repositories. Desktop main asks the
 * sidecar's branch route to make it after the launch checks and before the go
 * check, so the session record the go check writes carries the name. The
 * next-agent ask asks the branch-check route while it shows, so a name that is
 * taken keeps Start off before the user clicks it.
 *
 * The routes are cowork-server's work item branch routes; the bodies and
 * answers below are theirs, field for field. The window reads the branch-run
 * route itself: it names how far the branch route has got in each repository
 * while it runs, and carries no Git words.
 */

import {
  CODE_FIRST_FLOW_AGENTS, isOneOf, type AUTO_DECLINED, type CODEX_START_LINE_SHELL, type FlowAgent, type WorkKind,
} from './factory-contract';

/* Whether this agent's first start takes the work item's branch: Build's and
   Debug's new one, or the PR's head branch for a Fix my PR Review. Mirrored as
   makes_branch in cowork-server's cowork/factory/work_item_contracts.py. */
export function makesBranch(agent: string, workKind: WorkKind | null | undefined): boolean {
  return (CODE_FIRST_FLOW_AGENTS as readonly string[]).includes(agent) || (agent === 'review' && workKind === 'pr_fix');
}

/* Why an agent that writes code has no repository to work in: the Project has
   none (no_repository), its folders have no remote (no_remote_repository), or
   the work item names none while its Project has more than one a branch can go
   in (no_repository_selected). Mirrors NoRepositoryReason in
   cowork.factory.work_item_branch. */
export const NO_REPOSITORY_REASONS = ['no_repository', 'no_remote_repository', 'no_repository_selected'] as const;
export type NoRepositoryReason = (typeof NO_REPOSITORY_REASONS)[number];

export function isNoRepositoryReason(value: unknown): value is NoRepositoryReason {
  return (NO_REPOSITORY_REASONS as readonly unknown[]).includes(value);
}

export const BRANCH_CHECK_PATH = '/api/v1/factory/work-items/{work_item_id}/branch-check';
export const BRANCH_PATH = '/api/v1/factory/work-items/{work_item_id}/branch';
export const BRANCH_RUN_PATH = '/api/v1/factory/work-items/{work_item_id}/branch-run';

/* The Factory API marker of a sidecar that answers `failures` for a branch Git
   couldn't make, refuses a work item that names no repository, serves
   BRANCH_RUN_PATH, and lets a repository with no branch leave a work item
   whose other repositories have theirs. */
export const WORK_ITEM_BRANCH_RUN_MARKER = 'work-item-branch-run';

/* The longest name desktop main takes from a window over IPC, so a window
   can't send main a body of any size. The sidecar applies Git's own rules
   and the file system's limit. */
export const BRANCH_NAME_MAX_CHARS = 255;

/* Mirrored as CheckState and CreateState in cowork-server's
   cowork/factory/work_item_branch.py.
   free: no ref holds the name. taken: a ref on the remote, a local ref or a
   worktree holds it, or a ref sits on a leading path of it or under it.
   unreachable: the remote didn't answer, so Start checks again. missing: the
   repository is no longer in the Project, or has no checkout on this
   computer, so Start stays off until the Project changes. own: the work
   item's own branch. created: this call made it. Fix my PR's Review takes
   the PR's head branch in the user's checkout, where three more apply:
   behind, a local branch the PR has moved past, which Start moves up to the
   PR; checked_out, one a folder has checked out; and diverged, one with
   commits the PR lacks. The last two keep Start off, and Cowork changes
   neither. */
export type BranchRepositoryState = 'free' | 'taken' | 'unreachable' | 'missing' | 'own' | 'behind' | 'checked_out' | 'diverged' | 'created';
export const BRANCH_CHECK_STATES = [
  'free', 'taken', 'unreachable', 'missing', 'own', 'behind', 'checked_out', 'diverged',
] as const satisfies readonly BranchRepositoryState[];
export const BRANCH_CREATE_STATES = ['created', 'own'] as const satisfies readonly BranchRepositoryState[];

/* Mirrored as BlockedError in cowork-server's cowork/factory/work_item_branch.py.
   The branch route's 409 when a repository keeps the branch from the agent:
   one holds the name, has the PR's branch checked out in a folder, has the
   PR's branch with commits the PR lacks, or is no longer usable. */
export const BRANCH_BLOCKED_ERRORS = ['branch_taken', 'branch_checked_out', 'branch_diverged', 'repository_missing'] as const;
export type BranchBlockedError = (typeof BRANCH_BLOCKED_ERRORS)[number];

export function isBranchBlockedError(value: unknown): value is BranchBlockedError {
  return (BRANCH_BLOCKED_ERRORS as readonly unknown[]).includes(value);
}

export interface BranchRepository {
  readonly resource_id: string;
  readonly repo: string;
  readonly state: BranchRepositoryState;
  /* Git's words, trimmed, when Git said something, or Cowork's own sentence
     for a state Cowork found without Git: a branch another one blocks, or a
     missing repository. */
  readonly git: string | null;
}

/* The branch-check route's answer. `name` is the proposed name when the
   request sent none, and the work item's own branch once it has one. */
export interface BranchCheck {
  readonly name: string;
  readonly own: boolean;
  readonly refusal: NoRepositoryReason | null;
  readonly startable: boolean;
  readonly repositories: readonly BranchRepository[];
}

/* The branch route's answer. `branch` stays null only for an agent that makes
   no branch, on a work item that has none. */
export interface BranchResult {
  readonly branch: string | null;
  readonly repositories: readonly BranchRepository[];
}

/* What the window sends to check or make a branch. A null name asks for the
   proposed one. `workKind` is the work item's kind of work, which decides
   with the agent whether its start takes a branch (makesBranch): the go names
   no kind, so desktop main reads it here; a target without one reads as a
   work item with no kind. The routes send only the agent and the name, and
   the sidecar reads the kind from the work item itself. */
export interface BranchTarget {
  readonly workItemId: string;
  readonly flowAgent: FlowAgent;
  readonly workKind?: WorkKind | null;
  readonly name: string | null;
}

/* invalid_branch_name: Git refuses the name. unavailable: no answer desktop
   main could read, from an older shell, a sidecar that isn't ready or a call
   that failed. */
export type BranchCheckAnswer =
  | { readonly ok: true; readonly check: BranchCheck }
  | { readonly ok: false; readonly error: 'invalid_branch_name' | 'unavailable' };

/* A repository Git failed in, with Git's words: an entry of
   GitFailedRefusal.failures in cowork-server's cowork/factory/branch_routes.py. */
export interface BranchFailure {
  readonly resource_id: string;
  readonly repo: string;
  readonly git: string;
}

/* At least one failure, in the work item's order. */
export type BranchFailures = readonly [BranchFailure, ...BranchFailure[]];

/* The failures that a `git_failed` refusal names, or null when it names none or
   holds anything else. A sidecar or a desktop main from before the list stops at
   the first repository that failed and names that one in the refusal itself. */
export function branchFailures(refusal: Readonly<Record<string, unknown>>): BranchFailures | null {
  const named = refusal.failures === undefined ? [refusal] : refusal.failures;
  if (!Array.isArray(named)) return null;
  const failures: BranchFailure[] = [];
  for (const entry of named as unknown[]) {
    if (!isRecord(entry)) return null;
    const { resource_id, repo, git } = entry;
    if (typeof resource_id !== 'string' || typeof repo !== 'string' || typeof git !== 'string') return null;
    failures.push({ resource_id, repo, git });
  }
  const [first, ...rest] = failures;
  return first ? [first, ...rest] : null;
}

/* Why the branch route made no branch. The BranchBlockedError codes, the
   NoRepositoryReason codes and invalid_branch_name keep Start off until the
   name, the Project or the checkout changes. git_failed and unavailable leave Start on, since Start
   tries again. git_failed names every repository whose remote didn't answer
   the check, or whose base didn't fetch, and nothing was made then. It names
   one repository when making or recording the branch failed there. ask_changed: the ask no longer proposes this agent for this
   work item, so the launch reads as a changed go. auto_declined: Auto's
   start of an ask its rules don't cover, which reads the same and waits on
   the user's Start. codex_start_line_shell:
   the hand-off's Codex tab start line opens with `!`, which Codex would run
   as a shell command (CODEX_START_LINE_SHELL), so the launch reads as a
   refused start line. */
export type BranchRefusal =
  | { readonly error: BranchBlockedError; readonly repositories: readonly BranchRepository[] }
  | { readonly error: 'ask_changed' }
  | { readonly error: typeof AUTO_DECLINED }
  | { readonly error: 'code_worktree_unavailable' }
  | { readonly error: typeof CODEX_START_LINE_SHELL }
  | { readonly error: NoRepositoryReason }
  | { readonly error: 'invalid_branch_name' }
  | { readonly error: 'git_failed'; readonly failures: BranchFailures }
  | { readonly error: 'unavailable' };

export type BranchCreateAnswer =
  | { readonly ok: true; readonly result: BranchResult }
  | { readonly ok: false; readonly refusal: BranchRefusal };

export function branchRefusalHoldsStart(refusal: BranchRefusal): boolean {
  return isBranchBlockedError(refusal.error) || isNoRepositoryReason(refusal.error) || refusal.error === 'invalid_branch_name';
}

/* What the branch route does in a repository: it waits its turn, asks the
   remote whether the name is free, fetches the base, makes the branch, and is
   then done or failed. */
export const BRANCH_PHASES = ['waiting', 'checking', 'fetching', 'making', 'done', 'failed'] as const;
export type BranchPhase = (typeof BRANCH_PHASES)[number];

export interface BranchRunRepository {
  readonly resource_id: string;
  readonly repo: string;
  readonly phase: BranchPhase;
}

/* One run of the branch route for a work item. The sidecar keeps the last run
   in memory after it ends, and `id` grows with each run, so a reader tells a
   new Start's run from the one before it. A create refused for its ask, its
   branch name or having no repository starts no run. */
export interface BranchRun {
  readonly id: number;
  readonly ask_id: string;
  readonly running: boolean;
  readonly repositories: readonly BranchRunRepository[];
}

/* The branch-run route's answer: null while the sidecar ran no branch step for
   the work item since it started. */
export interface BranchRunAnswer {
  readonly run: BranchRun | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* `value` as a branch-run answer, or null for any other shape. An unknown
   phase makes the whole answer unreadable, so no reader draws a run it can't
   describe. */
export function parseBranchRunAnswer(value: unknown): BranchRunAnswer | null {
  if (!isRecord(value) || value.run === undefined) return null;
  if (value.run === null) return { run: null };
  if (!isRecord(value.run)) return null;
  const { id, ask_id, running, repositories } = value.run;
  if (!Number.isSafeInteger(id) || typeof ask_id !== 'string' || typeof running !== 'boolean' || !Array.isArray(repositories)) return null;
  const parsed: BranchRunRepository[] = [];
  for (const entry of repositories as unknown[]) {
    if (!isRecord(entry)) return null;
    const { resource_id, repo, phase } = entry;
    if (typeof resource_id !== 'string' || typeof repo !== 'string' || !isOneOf(BRANCH_PHASES, phase)) return null;
    parsed.push({ resource_id, repo, phase });
  }
  return { run: { id: id as number, ask_id, running, repositories: parsed } };
}
