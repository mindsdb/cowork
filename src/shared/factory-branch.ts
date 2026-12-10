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
 * answers below are theirs, field for field.
 */

import { CODE_FIRST_FLOW_AGENTS, type CODEX_START_LINE_SHELL, type CodeFirstFlowAgent, type FlowAgent } from './factory-contract';

export function makesBranch(agent: string): agent is CodeFirstFlowAgent {
  return (CODE_FIRST_FLOW_AGENTS as readonly string[]).includes(agent);
}

/* Why a Project gives an agent that writes code no repository: it has none,
   or its folders have no remote. Mirrors NoRepositoryReason in
   cowork.factory.work_item_branch. */
export const NO_REPOSITORY_REASONS = ['no_repository', 'no_remote_repository'] as const;
export type NoRepositoryReason = (typeof NO_REPOSITORY_REASONS)[number];

export function isNoRepositoryReason(value: unknown): value is NoRepositoryReason {
  return (NO_REPOSITORY_REASONS as readonly unknown[]).includes(value);
}

export const BRANCH_CHECK_PATH = '/api/v1/factory/work-items/{work_item_id}/branch-check';
export const BRANCH_PATH = '/api/v1/factory/work-items/{work_item_id}/branch';

/* The longest name desktop main takes from a window over IPC, so a window
   can't send main a body of any size. The sidecar applies Git's own rules
   and the file system's limit. */
export const BRANCH_NAME_MAX_CHARS = 255;

/* free: no ref holds the name. taken: a ref on the remote, a local ref or a
   worktree holds it, or a ref sits on a leading path of it or under it.
   unreachable: the remote didn't answer, so Start checks again. missing: the
   repository is no longer in the Project, or has no checkout on this
   computer, so Start stays off until the Project changes. own: the work
   item's own branch. created: this call made it. */
export type BranchRepositoryState = 'free' | 'taken' | 'unreachable' | 'missing' | 'own' | 'created';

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
   proposed one. */
export interface BranchTarget {
  readonly workItemId: string;
  readonly flowAgent: FlowAgent;
  readonly name: string | null;
}

/* invalid_branch_name: Git refuses the name. unavailable: no answer desktop
   main could read, from an older shell, a sidecar that isn't ready or a call
   that failed. */
export type BranchCheckAnswer =
  | { readonly ok: true; readonly check: BranchCheck }
  | { readonly ok: false; readonly error: 'invalid_branch_name' | 'unavailable' };

/* Why the branch route made no branch. branch_taken, repository_missing,
   the NoRepositoryReason codes and invalid_branch_name keep Start off until the name or the
   Project changes. git_failed and unavailable leave Start on, since Start
   tries again. ask_changed: the ask no longer proposes this agent for this
   work item, so the launch reads as a changed go. codex_start_line_shell:
   the hand-off's Codex tab start line opens with `!`, which Codex would run
   as a shell command (CODEX_START_LINE_SHELL), so the launch reads as a
   refused start line. */
export type BranchRefusal =
  | { readonly error: 'branch_taken'; readonly repositories: readonly BranchRepository[] }
  | { readonly error: 'repository_missing'; readonly repositories: readonly BranchRepository[] }
  | { readonly error: 'ask_changed' }
  | { readonly error: 'code_worktree_unavailable' }
  | { readonly error: typeof CODEX_START_LINE_SHELL }
  | { readonly error: NoRepositoryReason }
  | { readonly error: 'invalid_branch_name' }
  | { readonly error: 'git_failed'; readonly resource_id: string | null; readonly repo: string | null; readonly git: string }
  | { readonly error: 'unavailable' };

export type BranchCreateAnswer =
  | { readonly ok: true; readonly result: BranchResult }
  | { readonly ok: false; readonly refusal: BranchRefusal };

export function branchRefusalHoldsStart(refusal: BranchRefusal): boolean {
  return refusal.error === 'branch_taken' || refusal.error === 'repository_missing' || isNoRepositoryReason(refusal.error)
    || refusal.error === 'invalid_branch_name';
}
