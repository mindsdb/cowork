/*
 * The work a saved Claude Code task's delete would lose, for its delete
 * prompt: uncommitted changes in the task's worktree, commits that no other
 * local or remote-tracking branch holds, the worktree folder and branch the
 * delete removes, and the files git ignores in that worktree. A check that
 * failed says so, so it never reads as nothing to lose. This file also words
 * the warning a delete shows when its removal stopped partway.
 */
import { useTranslation } from '../../lib/i18n';

const FILES_SHOWN = 10;
/* How many paths or commits a warning after the delete names. */
const LISTED_IN_WARNING = 5;

/* The codes main gives a task folder it won't use. Their sentences live
   under codingFolder in app.json, each naming the path. */
const FOLDER_REFUSAL_KEYS = {
  link: 'codingFolder.link',
  missingProject: 'codingFolder.missingProject',
  notAFolder: 'codingFolder.notAFolder',
  badTaskId: 'codingFolder.badTaskId',
  badProjectPath: 'codingFolder.badProjectPath',
};

/* The sentences for the codes main gives a check that failed. The delete
   removes a folder git doesn't treat as a worktree with everything in it,
   so the prompt says so. */
const CHECK_FAILURE_KEYS = {
  ...FOLDER_REFUSAL_KEYS,
  notAWorktree: 'deleteTask.notAWorktree',
  gitFailed: 'deleteTask.gitFailed',
};

/* The sentences for the codes main gives a removal that stopped. A removal
   that stops leaves the folder where it is, so 'notAWorktree' says so. */
const REMOVAL_FAILURE_KEYS = {
  ...FOLDER_REFUSAL_KEYS,
  notAWorktree: 'deleteTask.notAWorktreeKept',
  gitFailed: 'deleteTask.gitFailed',
  stillRunning: 'deleteTask.stillRunning',
};

/* What a task confirms when its prompt showed no check for it: nothing, so
   main keeps whatever it finds in the worktree. */
const NOTHING_CONFIRMED = Object.freeze({
  worktree: null,
  branch: null,
  uncommitted: [],
  ignored: [],
  unheldCommits: [],
  unheldCommitCount: 0,
  unheldShas: [],
  head: null,
  branchTip: null,
});

/* Main's reason in the user's language: the app's sentence for a known code,
   naming its path, followed by `detail`, the raw git or OS text that no app
   string can translate. Main's own English shows only for a reason with no
   known code. */
function codedReasonText(t, keys, { reason, code, path, detail }) {
  if (!code || !Object.hasOwn(keys, code)) return reason;
  const sentence = t(keys[code], { path: path ?? '' });
  return detail ? `${sentence} ${detail}` : sentence;
}

/* Why main couldn't check a task's worktree, for the delete prompt. */
export function checkFailureText(t, check) {
  return codedReasonText(t, CHECK_FAILURE_KEYS, check);
}

/* Whether the prompt has anything to say about this task: a check that is
   still running or failed, work it would lose, or a worktree or branch it
   removes. A clean task with neither gets no note at all. */
export function hasTaskWorkNote(check) {
  if (check === null || !check.ok) return true;
  const { worktree, branch, uncommitted, unheldCommitCount, ignored } = check.work;
  return worktree !== null || branch !== null || uncommitted.length > 0 || unheldCommitCount > 0 || ignored.length > 0;
}

/* The work the user confirmed losing, which main compares with the worktree
   once the task's session stops: what the prompt named, or null when the
   prompt said its check failed and the user deleted anyway. */
export function confirmedTaskWork(check) {
  if (check?.ok === false) return null;
  return check?.ok ? check.work : NOTHING_CONFIRMED;
}

function listForWarning(t, items, total, separator) {
  const shown = items.slice(0, LISTED_IN_WARNING);
  const more = total - shown.length;
  return (more > 0 ? [...shown, t('deleteTask.andMore', { count: more })] : shown).join(separator);
}

/* Names the work that kept the worktree and branch: the files that changed
   after the user confirmed, the new entries git ignores, and the commits no
   other branch holds. Main describes only the newest of those commits, so
   the count can pass the list, and a list with no commit in it gives the
   count alone. */
function keptWorkSummary(t, newWork) {
  const { uncommitted, ignored, unheldCommits, unheldCommitCount } = newWork;
  const parts = [];
  if (uncommitted.length > 0) {
    parts.push(t('deleteTask.keptChanges', { count: uncommitted.length, paths: listForWarning(t, uncommitted, uncommitted.length, ', ') }));
  }
  if (ignored.length > 0) {
    parts.push(t('deleteTask.keptIgnored', { count: ignored.length, paths: listForWarning(t, ignored, ignored.length, ', ') }));
  }
  if (unheldCommitCount > 0 && unheldCommits.length === 0) {
    parts.push(t('deleteTask.keptCommitCount', { count: unheldCommitCount }));
  } else if (unheldCommitCount > 0) {
    const commits = unheldCommits.map((commit) => `${commit.sha} ${commit.subject}`);
    parts.push(t('deleteTask.keptCommits', {
      count: unheldCommitCount,
      commits: listForWarning(t, commits, unheldCommitCount, '; '),
    }));
  }
  return parts.length > 0 ? parts.join(' ') : undefined;
}

/* The task is gone from Cowork once its conversation is deleted, so each
   warning names the folder and branch that stay, or the user has no way to
   find them again. Without a known worktree, the warning names the branch,
   `taskBranch` when nothing else names it. */
function keptNewWorkTitle(t, worktree, branch, taskBranch) {
  if (worktree !== null && branch !== null) return t('deleteTask.keptNewWork', { worktree, branch });
  if (worktree !== null) return t('deleteTask.keptNewWorkWorktree', { worktree });
  return t('deleteTask.keptNewWorkBranch', { branch: branch ?? taskBranch });
}

/* The worktree and branch a removal that stopped at the worktree step
   keeps, as far as anything knows them: main's answer first, then the work
   the prompt's check named, and for the worktree, the folder a failed check
   found git doesn't treat as a worktree. Each is null when the task has
   none, and undefined when nothing knows, so the warning never names a
   folder or a branch the task may not have. */
function keptAtWorktreeStep(result, check) {
  const named = check?.ok ? check.work : undefined;
  const notAWorktree = check?.ok === false && check.code === 'notAWorktree' ? check.path : undefined;
  return {
    worktree: result.worktree !== undefined ? result.worktree : named ? named.worktree : notAWorktree,
    branch: result.branch !== undefined ? result.branch : named?.branch,
  };
}

/* A task known to have no worktree gets no worktree in its title, and one
   whose worktree and branch nothing names gets a title that names
   neither. */
function worktreeNotRemovedTitle(t, worktree, branch) {
  if (worktree && branch) return t('deleteTask.worktreeNotRemoved', { worktree, branch });
  if (worktree) return t('deleteTask.worktreeNotRemovedNoBranch', { worktree });
  if (branch && worktree === null) return t('deleteTask.branchNotRemoved', { branch });
  if (branch) return t('deleteTask.worktreeAndBranchNotRemoved', { branch });
  return t('deleteTask.cleanupStopped');
}

/* The warning after a deleted task's removal stopped partway, one for each
   step that stopped it. Main's answer names the worktree and branch that
   stay; when a worktree step's answer doesn't, `check`, the check the
   prompt showed, names them. `taskBranch` is the task's branch name for a
   kept branch that a new-work or branch step's answer doesn't name. */
export function removalWarning(t, result, check, taskBranch) {
  switch (result.step) {
    case 'newWork': {
      const { worktree, branch } = result.newWork;
      return { title: keptNewWorkTitle(t, worktree, branch, taskBranch), description: keptWorkSummary(t, result.newWork) };
    }
    case 'branch': {
      const branch = result.branch ?? taskBranch;
      if (result.code === 'branchHasUnheldCommits') {
        return { title: t('deleteTask.keptBranchUnheld', { branch, count: result.count ?? 0 }) };
      }
      return { title: t('deleteTask.branchNotRemoved', { branch }), description: codedReasonText(t, REMOVAL_FAILURE_KEYS, result) };
    }
    case 'updateDesktop':
      return { title: t('deleteTask.leftForUpdate') };
    default: {
      const { worktree, branch } = keptAtWorktreeStep(result, check);
      return { title: worktreeNotRemovedTitle(t, worktree, branch), description: codedReasonText(t, REMOVAL_FAILURE_KEYS, result) };
    }
  }
}

function removesLine(t, worktree, branch) {
  if (worktree !== null && branch !== null) return t('deleteTask.removesWorktreeAndBranch', { worktree, branch });
  if (worktree !== null) return t('deleteTask.removesWorktree', { worktree });
  return t('deleteTask.removesBranch', { branch });
}

export function DeleteTaskWork({ check }) {
  const { t } = useTranslation('app');
  if (check === null) return <span>{t('deleteTask.checkingWork')}</span>;
  if (!check.ok) {
    if (check.code === 'updateDesktop') return <span>{t('deleteTask.updateDesktopToCheck')}</span>;
    return <span className="text-danger">{t('deleteTask.checkFailed', { reason: checkFailureText(t, check) })}</span>;
  }
  if (!hasTaskWorkNote(check)) return null;

  const { worktree, branch, uncommitted, ignored, unheldCommits, unheldCommitCount } = check.work;
  return (
    <div className="grid gap-2" data-testid="delete-task-work">
      {uncommitted.length > 0 && (
        <div>
          <div className="text-danger">{t('deleteTask.uncommitted', { count: uncommitted.length })}</div>
          <ul className="m-0 pl-4 font-mono text-[12px] break-all">
            {uncommitted.slice(0, FILES_SHOWN).map((file) => <li key={file}>{file}</li>)}
          </ul>
          {uncommitted.length > FILES_SHOWN && <div>{t('deleteTask.andMore', { count: uncommitted.length - FILES_SHOWN })}</div>}
        </div>
      )}
      {unheldCommitCount > 0 && (
        <div>
          <div className="text-danger">{t('deleteTask.unheldCommits', { count: unheldCommitCount })}</div>
          <ul className="m-0 pl-4 font-mono text-[12px] break-all">
            {unheldCommits.map((commit) => <li key={commit.sha}>{commit.sha} {commit.subject}</li>)}
          </ul>
          {unheldCommitCount > unheldCommits.length && <div>{t('deleteTask.andMore', { count: unheldCommitCount - unheldCommits.length })}</div>}
        </div>
      )}
      {(worktree !== null || branch !== null) && <div className="break-all">{removesLine(t, worktree, branch)}</div>}
      {ignored.length > 0 && (
        <div>
          <div>{t('deleteTask.ignored', { count: ignored.length })}</div>
          <ul className="m-0 pl-4 font-mono text-[12px] break-all">
            {ignored.slice(0, FILES_SHOWN).map((entry) => <li key={entry}>{entry}</li>)}
          </ul>
          {ignored.length > FILES_SHOWN && <div>{t('deleteTask.andMore', { count: ignored.length - FILES_SHOWN })}</div>}
        </div>
      )}
    </div>
  );
}
