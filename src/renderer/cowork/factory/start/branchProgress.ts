import type { BranchPhase, BranchRun, BranchRunRepository } from '../../../../shared/factory-branch';
import type { WorkItemRepository } from '../workItems';

/*
 * What a start's lines show of the branch step, made from each read of the
 * branch run (branchRun.ts). The sidecar checks every remote before it
 * fetches any base, and it fetches every base before it makes the first
 * branch. A repository therefore reads `waiting` between two steps too, and
 * the run doesn't say which step it finished last. These lines remember it.
 */

/* The steps the start's first line names, in the order the sidecar takes them. */
export type BranchStep = Extract<BranchPhase, 'checking' | 'fetching' | 'making'>;

export interface RepositoryProgress extends BranchRunRepository {
  /* How full the repository's bar is, 0 to 1, or null for no bar. */
  readonly bar: number | null;
}

export interface BranchProgress {
  readonly run_id: number;
  /* The furthest step any repository has reached. */
  readonly step: BranchStep;
  /* How many repositories that step is for. */
  readonly count: number;
  readonly repositories: readonly RepositoryProgress[];
}

const STEPS: readonly BranchStep[] = ['checking', 'fetching', 'making'];
const BARS: Readonly<Record<Exclude<BranchPhase, 'waiting' | 'failed'>, number>> = { checking: 0.25, fetching: 0.5, making: 0.75, done: 1 };
/* The least a waiting repository has done while another one is at each step. */
const WAITING_BARS: Readonly<Record<BranchStep, number>> = { checking: 0, fetching: 0.25, making: 0.5 };

function repositoryProgress(entry: BranchRunRepository, step: BranchStep, last: RepositoryProgress | undefined): RepositoryProgress {
  const { phase } = entry;
  if (phase === 'failed') return { ...entry, bar: null };
  return { ...entry, bar: phase === 'waiting' ? Math.max(WAITING_BARS[step], last?.bar ?? 0) : BARS[phase] };
}

/** The lines for `run`, after the lines `last` that the start's reads before
 * it gave, or null for none. A step never goes back, and once every
 * repository is done the first line stays as it was. */
export function branchProgress(run: Pick<BranchRun, 'id' | 'repositories'>, last: BranchProgress | null): BranchProgress {
  const before = last?.run_id === run.id ? last : null;
  const phases = run.repositories.map(entry => entry.phase);
  const step = STEPS.filter(name => before?.step === name || phases.includes(name)).at(-1) ?? 'checking';
  /* On a Retry, a repository that has its branch already reads `done` from
     the first read, and no step is for it. */
  const left = phases.filter(phase => phase !== 'done').length;
  return {
    run_id: run.id, step, count: left || (before?.count ?? phases.length),
    repositories: run.repositories.map(entry => repositoryProgress(entry, step, before?.repositories.find(row => row.resource_id === entry.resource_id))),
  };
}

/** The lines from a start's click until a read finds its run: each repository
 * waits, but for one that has its branch already, as on a Retry. Null where
 * none is left to get one. */
export function progressBeforeRun(repositories: readonly WorkItemRepository[]): BranchProgress | null {
  if (repositories.every(({ branch_created_at }) => branch_created_at !== null)) return null;
  return branchProgress({ id: 0, repositories: repositories.map(({ resource_id, repo, branch_created_at }) => (
    { resource_id, repo, phase: branch_created_at === null ? 'waiting' : 'done' })) }, null);
}

/* What one start's reads gave so far: the last run before the start, or null
   while no read said, and the start's own lines. */
export interface RunWatch {
  readonly start_id: string;
  readonly before: number | null;
  readonly progress: BranchProgress | null;
}

/* What the window knew of the start as a read went out and as it answered. */
export interface RunRead {
  readonly start_id: string;
  /* The ask the start answers, or null until the sign-off opens it. */
  readonly ask_id: string | null;
  /* The start had not asked the sidecar yet when the read answered, so the
     run it read is an earlier one. */
  readonly early: boolean;
}

/** The watch after a read of the work item's branch run. The run is the
 * start's own when it is for the start's ask and newer than the last run
 * before the start. Where no read came before the start asked the sidecar, as
 * on a page that opened since, only a run that still goes can be the start's:
 * one ended run of the ask reads like another. */
export function watchRun(watch: RunWatch | null, run: BranchRun | null, read: RunRead): RunWatch {
  const current = watch?.start_id === read.start_id ? watch : { start_id: read.start_id, before: null, progress: null };
  if (read.early) return { ...current, before: run?.id ?? 0 };
  if (!run) return current;
  const own = run.id === current.progress?.run_id
    || (run.ask_id === read.ask_id && (current.before === null ? run.running : run.id > current.before));
  return own ? { ...current, progress: branchProgress(run, current.progress) } : current;
}
