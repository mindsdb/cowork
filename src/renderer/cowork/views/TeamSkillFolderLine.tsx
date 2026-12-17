/*
 * The line under a folder source's group header on the Skills page: what
 * its folder holds that agents don't run yet ("Edits not committed",
 * "Update available"), the branch warning when the folder has another
 * branch checked out, and "Open Project settings", where Apply takes a
 * commit. Agents keep running the source's applied revision meanwhile. A
 * status read that fails with no status held says why, in the words each
 * folder refusal has, with Retry where a later read can answer, and the
 * group keeps its rows.
 */
import { useTranslation } from '../../lib/i18n';
import type { SkillLibrarySource } from '../code/api';
import { ListNotice } from '../components/collection';
import Button from '../components/ui/Button';
import { shortRevision } from '../lib/gitRevision';
import { folderStatusLine, RETRY_CAN_LAND } from './teamSkillFolder';
import type { SourceFolderRead } from './useSourceFolderStatus';

export interface TeamSkillFolderLineProps {
  source: SkillLibrarySource;
  /* The folder status read; undefined until the first one starts. */
  read: SourceFolderRead | undefined;
  /* Opens the picked Project's settings at Skills, or null where none can open. */
  onOpenProjectSettings: (() => void) | null;
  onRetry: () => void;
}

export function TeamSkillFolderLine({ source, read, onOpenProjectSettings, onRetry }: TeamSkillFolderLineProps) {
  const { t } = useTranslation('library');
  const status = read?.status ?? null;
  if (status === null && read?.error) {
    const { failure, reason } = read.error;
    return (
      <ListNotice>
        <p className="m-0 flex items-center gap-3 font-body text-sm text-ink-3" data-testid="team-folder-status">
          <span>{t('skills.team.status.readFailed', {
            error: failure === 'other' ? reason : t(`skills.team.refusal.${failure}`),
          })}</span>
          {RETRY_CAN_LAND.has(failure) && (
            <Button size="sm" variant="subtle" onClick={onRetry}>{t('skills.team.status.retry')}</Button>
          )}
        </p>
      </ListNotice>
    );
  }
  const line = folderStatusLine(source, status);
  if (line === null) return null;
  const states = [
    line.uncommittedCount > 0 ? t('skills.team.status.uncommitted', { count: line.uncommittedCount }) : null,
    line.updateAvailable ? t('skills.team.status.updateAvailable') : null,
  ].filter((state): state is string => state !== null);
  const revision = source.current_revision ? shortRevision(source.current_revision) : null;
  return (
    <ListNotice>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-body text-sm" data-testid="team-folder-status">
        {states.length > 0 && <strong className="font-medium text-ink">{states.join(' · ')}</strong>}
        {states.length > 0 && revision && (
          <span className="text-ink-3">{t('skills.team.status.agentsRun', { revision })}</span>
        )}
        {line.otherBranch !== undefined && (
          <span className="text-warning-text">
            {line.otherBranch === null
              ? t('skills.team.status.detached', { branch: source.branch })
              : t('skills.team.status.otherBranch', { current: line.otherBranch, branch: source.branch })}
          </span>
        )}
        {onOpenProjectSettings && (
          <Button size="sm" variant="default" className="ml-auto" onClick={onOpenProjectSettings}>
            {t('skills.team.status.openSettings')}
          </Button>
        )}
      </div>
    </ListNotice>
  );
}
