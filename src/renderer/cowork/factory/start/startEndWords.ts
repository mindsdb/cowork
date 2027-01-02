import { isNoRepositoryReason, type BranchBlockedError, type BranchFailures, type BranchRefusal, type BranchRepositoryState } from '../../../../shared/factory-branch';
import { GO_REFUSALS, isOneOf } from '../../../../shared/factory-contract';
import type { QueuedStartHold } from '../../../../shared/factory-queued-start';
import { repositoryName } from '../asks/repositoryName';
import { ASK_REOPEN_REASONS } from '../asks/types';
import { heldChecksLine, launchRefusalLine, type LaunchHarness } from '../launch/LaunchChecks';
import { needsRepositories, startWaits, type StartEnd } from './handoffStart';
import type { AnswerRefusedWhy, HeldBy } from './startRecord';

/*
 * Why a start ended without its agent, in one sentence, for the work item's
 * stage row and each copy of the ask's row. The words are the ones the Start
 * card shows for the same reason, and a card's title where the card says more
 * than a line holds.
 */

type Translate = (key: string, options?: Record<string, unknown>) => string;

function gateLine(hold: Extract<HeldBy, { by: 'gate' }>['hold'], agent: string, t: Translate): string {
  switch (hold) {
    case 'shell': return t('agentStart.held.shell', { agent });
    case 'folder_unread': return t('agentStart.held.readFailed', { agent });
    case 'holder_busy': return t('launch.refusals.worktree_busy');
    case 'settings_unknown': return t('launch.refusals.launch_failed', { agent, reason: t('launch.failed.config_unreadable') });
  }
}

/* The words for a work item that names no repository, whether the sender or
   the branch route found it so. */
const SELECT_REPOSITORY = 'worktree.refused.noRepository';
const HELD_REPOSITORIES: Readonly<Record<Extract<HeldBy, { by: 'repositories' }>['status'], string>> = {
  remote: 'startBox.cloneRequired', failed: 'startBox.projectReadFailed', unselected: SELECT_REPOSITORY,
};

const HELD_SKILLS: Readonly<Record<Extract<HeldBy, { by: 'skills' }>['gate'], string>> = {
  refused: 'agentStart.held.skillsRefused', warned: 'agentStart.held.skillsWarned', changed: 'launch.refusals.skill_warnings_changed',
};

/* The card's own words for an answer the sidecar refused. */
const REFUSED_ANSWERS: Readonly<Record<AnswerRefusedWhy, string>> = {
  sign_in: 'startBox.errors.signIn', cost_records: 'mindsHubLaunch.costPending', go_changed: 'startBox.proposalChanged',
  worktree: 'handoff.worktreeUnavailable', start_line: 'handoff.invalidStartLine',
};

/* What the start waits on while the window's sender tries again by itself:
   nothing here asks the person for a click. Null where the words of the hold
   itself ask for none. */
function waitingLine(held: HeldBy, agent: string, t: Translate): string | null {
  if (held.by === 'gate' && held.hold === 'holder_busy') return t('agentStart.waiting.folder', { agent });
  if (held.by === 'read_failed' || (held.by === 'gate' && held.hold === 'folder_unread')) return t('agentStart.waiting.read', { agent });
  return held.by === 'not_sent' ? t('agentStart.waiting.notSent', { agent }) : null;
}

function heldLine(held: HeldBy, agent: string, t: Translate): string {
  switch (held.by) {
    case 'repositories': return t(HELD_REPOSITORIES[held.status]);
    case 'checks': return heldChecksLine(held.checks, agent, t);
    case 'skills': return t(HELD_SKILLS[held.gate], { agent });
    case 'gate': return gateLine(held.hold, agent, t);
    case 'read_failed': return t('agentStart.held.readFailed', { agent });
    case 'not_sent': return t('startBox.answerFailed');
    case 'answer_refused': return t(held.why ? REFUSED_ANSWERS[held.why] : 'startBox.answerFailed');
    case 'reopened': return t('agentStart.held.reopened', { agent });
    case 'removed': return t('agentStart.held.removed', { agent });
  }
}

/* A blocked repository's words. The card's own name the branch too, which the
   refusal doesn't carry. */
const BLOCKED_LINES: Readonly<Record<BranchBlockedError, string>> = {
  branch_taken: 'agentStart.blocked.taken', branch_checked_out: 'agentStart.blocked.checkedOut', branch_diverged: 'agentStart.blocked.diverged',
  repository_missing: 'branch.missing',
};
const BLOCKED_STATES: Readonly<Record<BranchBlockedError, BranchRepositoryState>> = {
  branch_taken: 'taken', branch_checked_out: 'checked_out', branch_diverged: 'diverged', repository_missing: 'missing',
};

const OTHER_LINES: Partial<Readonly<Record<BranchRefusal['error'], string>>> = {
  unavailable: 'branch.unanswered', invalid_branch_name: 'branch.invalid', code_worktree_unavailable: 'handoff.worktreeUnavailable',
  codex_start_line_shell: 'handoff.invalidStartLine',
};

/** The Start card's title for the repositories Git failed in. */
export function branchFailureTitle(failures: BranchFailures, t: Translate): string {
  return failures.length === 1 ? t('agentStart.failed.titleOne', { repo: repositoryName(failures[0].repo, []) })
    : t('agentStart.failed.title', { count: failures.length });
}

/** Why the branch route made no branch. For Git's failures it says how many
 * repositories failed, and FailedRepositories holds Git's words. */
export function branchRefusalLine(refusal: BranchRefusal, t: Translate): string {
  if (refusal.error === 'git_failed') {
    const { failures } = refusal;
    return failures.length === 1 ? t('agentStart.failed.lineOne', { repo: repositoryName(failures[0].repo, []) })
      : t('agentStart.failed.line', { count: failures.length });
  }
  if ('repositories' in refusal) {
    const { error, repositories } = refusal;
    const blocked = repositories.find(({ state }) => state === BLOCKED_STATES[error]) ?? repositories.at(0);
    return t(BLOCKED_LINES[error], { repo: blocked?.repo ?? '' });
  }
  if (refusal.error === 'no_repository_selected') return t(SELECT_REPOSITORY);
  if (isNoRepositoryReason(refusal.error)) return t('branch.noRepository.title');
  return t(OTHER_LINES[refusal.error] ?? 'startBox.proposalChanged');
}

/** Why the last start of the ask ended without its agent. */
export function startEndLine(end: StartEnd, agent: string, harness: LaunchHarness, t: Translate): string {
  if (end.kind === 'held') return (startWaits(end) ? waitingLine(end.held, agent, t) : null) ?? heldLine(end.held, agent, t);
  return end.refusal.code === 'branch_refused' ? branchRefusalLine(end.refusal.refusal, t) : launchRefusalLine(end.refusal, agent, harness, t);
}

/* A branch refusal of a queued Start, whose hold names the error alone. The
   branch line of the ask's Details names the repository. */
function branchHoldLine(error: string | null, t: Translate): string {
  if (error === 'no_repository_selected') return t(SELECT_REPOSITORY);
  if (isNoRepositoryReason(error)) return t('branch.noRepository.title');
  if (error === 'ask_changed' || error === 'auto_declined') return t('startBox.proposalChanged');
  return t(OTHER_LINES[error as BranchRefusal['error']] ?? 'branch.unanswered');
}

/** Why desktop main started no agent for a queued Start, in the words a
 * direct Start's refusal shows. The hold keeps the refusal's codes and its
 * checks, so a refusal whose words name a folder, a skill or MindsHub's own
 * reason takes its general line. */
export function queueHoldLine(hold: QueuedStartHold, agent: string, harness: LaunchHarness, t: Translate): string {
  if (hold.checks.length > 0) return heldChecksLine(hold.checks, agent, t);
  switch (hold.code) {
    case 'branch_refused': return branchHoldLine(hold.reason, t);
    case 'start_answer_refused': return t('startBox.proposalChanged');
    case 'go_refused':
      if (hold.go === 'skill_missing' || hold.go === 'skill_cycle') return t('agentStart.held.skillsRefused', { agent });
      return isOneOf(GO_REFUSALS, hold.go) ? launchRefusalLine({ code: 'go_refused', go: hold.go }, agent, harness, t) : t('startBox.answerFailed');
    case 'launch_failed':
      return isOneOf(ASK_REOPEN_REASONS, hold.reason) ? launchRefusalLine({ code: 'launch_failed', reason: hold.reason }, agent, harness, t)
        : t('startBox.answerFailed');
    case 'checks':
    case 'spawn_checks':
    case 'mindshub_unavailable':
    case 'library_folder_overlaps_config': return t('startBox.answerFailed');
    default: return t(`launch.refusals.${hold.code}`, { agent });
  }
}

/** Whether the button beside the words of `end` reads Start and not Retry:
 * they ask the person to click Start, or to pick a repository for it, or the
 * start only waits. */
export function endAsksForStart(end: StartEnd): boolean {
  if (needsRepositories(end) || startWaits(end)) return true;
  if (end.kind === 'held') return end.held.by === 'reopened' || (end.held.by === 'answer_refused' && end.held.why === 'go_changed');
  const { refusal } = end;
  if (refusal.code === 'branch_refused') return refusal.refusal.error === 'ask_changed' || refusal.refusal.error === 'auto_declined';
  return refusal.code === 'start_answer_refused' || (refusal.code === 'go_refused' && (refusal.go === 'go_changed' || refusal.go === 'go_auto_own_login'));
}

/** Whether a refused branch's own Start can go through as it is the next time,
 * so the button of the card that shows the refusal reads Retry. */
export function branchRefusalRetries(refusal: BranchRefusal | null): boolean {
  return refusal?.error === 'git_failed' || refusal?.error === 'unavailable';
}

/** Whether the card's Start reads Retry after the hand-off's last start ended
 * on `end`, by the rule of the ask's row (endAsksForStart). A launch's refusal
 * brings a Retry of its own on the card, so Start keeps its name beside it. */
export function endRetriesOnCard(end: StartEnd): boolean {
  return !endAsksForStart(end) && (end.kind === 'held' || end.refusal.code === 'branch_refused');
}

/** Whether a settings file that didn't read ended the start, which holds only
 * until the file reads again. */
export function endReadsSettings(end: StartEnd | null): boolean {
  return end?.kind === 'refused' && end.refusal.code === 'launch_failed' && end.refusal.reason === 'config_unreadable';
}
