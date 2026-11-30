/*
 * The work a saved Claude Code task's delete would lose, for its delete
 * prompt: uncommitted changes in the task's worktree, and commits that no
 * other local or remote-tracking branch holds. A check that failed says so,
 * so it never reads as nothing to lose.
 */
import { useTranslation } from '../../lib/i18n';

const FILES_SHOWN = 10;

export function DeleteTaskWork({ check }) {
  const { t } = useTranslation('app');
  if (check === null) return <span>{t('deleteTask.checkingWork')}</span>;
  if (!check.ok) return <span className="text-danger">{t('deleteTask.checkFailed', { reason: check.reason })}</span>;

  const { uncommitted, unheldCommits, unheldCommitCount } = check.work;
  if (uncommitted.length === 0 && unheldCommitCount === 0) return null;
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
    </div>
  );
}
