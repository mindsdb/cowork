/*
 * The first line inside a team source's group box on the Skills page: what
 * the source holds that agents don't run yet, as Factory's amber update tag
 * ("Edits not committed · 2 files", "Update available"), with "Open Project
 * settings", where Apply takes a commit, at the line's end. A second line
 * warns when the folder has another branch checked out. Agents keep running
 * the source's applied revision meanwhile. A Git URL source has no folder,
 * so its line shows only "Update available". A folder status read that
 * fails with no status held says why, in the words each folder refusal
 * has, with Retry where a later read can answer, and the group keeps its
 * rows. TeamSkillSourceGoneLine is the line of a source whose copy Cowork
 * can't read. A status read that finds the clone gone shows it too, in
 * place of any status an earlier read holds.
 */
import { useTranslation } from '../../lib/i18n';
import type { SkillLibrarySource } from '../code/api';
import { ListNotice } from '../components/collection';
import Button from '../components/ui/Button';
import '../factory/workPicks/work-picks.css';
import { folderRefusalKey, folderStatusLine, reconnectsInProjectSettings, RETRY_CAN_LAND } from './teamSkillFolder';
import type { SourceFolderRead } from './useSourceFolderStatus';

export interface TeamSkillFolderLineProps {
  source: SkillLibrarySource;
  /* The folder status read of a folder source; undefined for a Git URL
     source, and until a folder source's first read starts. */
  read: SourceFolderRead | undefined;
  /* Opens the picked Project's settings at Skills, or null where none can open. */
  onOpenProjectSettings: (() => void) | null;
  onRetry: () => void;
}

/* "Open Project settings" at a line's end: the replaced row's link look. */
function OpenSettingsLink({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation('library');
  return (
    <button
      type="button"
      onClick={onOpen}
      className="ml-auto shrink-0 cursor-pointer border-0 bg-transparent p-0 font-body text-[12.5px] text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >{t('skills.team.status.openSettings')}</button>
  );
}

export function TeamSkillFolderLine({ source, read, onOpenProjectSettings, onRetry }: TeamSkillFolderLineProps) {
  const { t } = useTranslation('library');
  const status = read?.status ?? null;
  /* The source's clone went after the library listed it: the line of a
     source whose copy Cowork can't read, in place of the status, even one
     an earlier read holds, since that status is of a clone that's gone. */
  if (read?.error && reconnectsInProjectSettings(read.error.failure)) {
    return <TeamSkillSourceGoneLine onOpenProjectSettings={onOpenProjectSettings} />;
  }
  if (status === null && read?.error) {
    const { failure, reason } = read.error;
    return (
      <ListNotice>
        <p className="m-0 flex items-center gap-3 font-body text-[12.5px] text-ink-3" data-testid="team-folder-status">
          <span>{failure === 'other'
            ? t('skills.team.status.readFailed', { error: reason })
            : t(folderRefusalKey(failure, 'read'))}</span>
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
  return (
    <ListNotice>
      <div className="grid gap-1 font-body text-[12.5px]" data-testid="team-folder-status">
        <div className="flex min-h-5 flex-wrap items-center gap-2">
          {states.map((state) => <span key={state} className="work-picks-copy-badge !ml-0">{state}</span>)}
          {onOpenProjectSettings && <OpenSettingsLink onOpen={onOpenProjectSettings} />}
        </div>
        {line.otherBranch !== undefined && (
          <p className="m-0 text-warning-text">
            {line.otherBranch === null
              ? t('skills.team.status.detached', { branch: source.branch })
              : t('skills.team.status.otherBranch', { current: line.otherBranch, branch: source.branch })}
          </p>
        )}
      </div>
    </ListNotice>
  );
}

/* The one line of a group whose source's copy Cowork can't read: the
   sentence in Project settings' problem look, and "Open Project settings",
   where the source reconnects, at its end. */
export function TeamSkillSourceGoneLine({ onOpenProjectSettings }: Pick<TeamSkillFolderLineProps, 'onOpenProjectSettings'>) {
  const { t } = useTranslation('library');
  return (
    <ListNotice>
      <div className="flex flex-wrap items-center gap-2 font-body text-[12.5px]" data-testid="team-source-gone">
        <span className="text-[12px] text-danger-text">{t('skills.team.sourceUnavailable')}</span>
        {onOpenProjectSettings && <OpenSettingsLink onOpen={onOpenProjectSettings} />}
      </div>
    </ListNotice>
  );
}
