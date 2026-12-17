/*
 * A folder source's team skills on the Skills page: the write of one file of
 * a team skill's folder, what the group's line says from the folder status
 * read, and which failure each folder refusal is. The write tells every
 * folder status reader in the window (useSourceFolderStatus) that its
 * source's folder changed, so the group's line reads the folder again after
 * any save, whichever editor made it.
 */
import {
  codingApi, codingErrorCode, type SkillLibrarySource, type SkillSourceFolderStatus, type TeamSkillFolderDocument,
  type TeamSkillFolderWrite,
} from '../code/api';
import { isSkillFolderRefusal, type SkillFolderRefusal } from '../code/skillFolderContract';

type WrittenListener = (sourceId: string) => void;

const writtenListeners = new Set<WrittenListener>();

/* Calls `listener` with a source's id after each write into its folder.
   Answers the function that stops the calls. */
export function onTeamSkillFolderWritten(listener: WrittenListener): () => void {
  writtenListeners.add(listener);
  return () => { writtenListeners.delete(listener); };
}

/* Writes one listed file of a team skill's folder, then tells the folder
   status readers that the source's folder changed. A refusal rejects with
   the sidecar's code (codingErrorCode) and tells no one, since the folder
   holds what it held. */
export async function writeTeamSkillFile(write: TeamSkillFolderWrite): Promise<TeamSkillFolderDocument> {
  const written = await codingApi.writeTeamSkillFolder(write);
  for (const listener of [...writtenListeners]) listener(written.source_id);
  return written;
}

/* What a folder source's group line says. Null when the folder holds
   nothing to say. */
export interface FolderStatusLine {
  /* The paths with uncommitted changes under the source's team skill
     folders, before the status read's cap; 0 for none. */
  readonly uncommittedCount: number;
  /* The source's branch holds a commit that Apply hasn't taken: the
     listing's fetched update, or a commit in the folder itself. */
  readonly updateAvailable: boolean;
  /* The branch the folder has checked out, when it isn't the source's: a
     name, or null for a detached HEAD. Undefined while it is the source's. */
  readonly otherBranch?: string | null;
}

export function folderStatusLine(
  source: Pick<SkillLibrarySource, 'update_available'>, status: SkillSourceFolderStatus | null,
): FolderStatusLine | null {
  const uncommittedCount = status?.uncommitted_count ?? 0;
  const updateAvailable = source.update_available || status?.unapplied_commit === true;
  const onSourceBranch = status === null || status.on_source_branch;
  if (uncommittedCount === 0 && !updateAvailable && onSourceBranch) return null;
  return onSourceBranch
    ? { uncommittedCount, updateAvailable }
    : { uncommittedCount, updateAvailable, otherBranch: status?.branch ?? null };
}

/* Why a team skill folder read or write failed: one of the sidecar's folder
   refusals, or `other` for any other failure, such as a sidecar that can't
   be reached, which names its own reason. */
export type TeamSkillFolderFailure = SkillFolderRefusal | 'other';

/* The failures a later try can get past. The folder can come back, or its
   history regain the applied commit, and an unreachable sidecar can start.
   Every other refusal answers the same to a resend, and skill_file_changed
   takes Reload, not Retry. */
export const RETRY_CAN_LAND: ReadonlySet<TeamSkillFolderFailure> = new Set<TeamSkillFolderFailure>([
  'skill_folder_unavailable', 'other',
]);

export function teamSkillFolderFailure(reason: unknown): TeamSkillFolderFailure {
  const code = codingErrorCode(reason);
  return isSkillFolderRefusal(code) ? code : 'other';
}

export function reasonText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
