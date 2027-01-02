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
  noteTeamSkillFolderWritten(written.source_id);
  return written;
}

/* Tells the folder status readers that a source's folder changed, as after a
   save whose answer was lost but whose text a later read finds on disk. */
export function noteTeamSkillFolderWritten(sourceId: string): void {
  for (const listener of [...writtenListeners]) listener(sourceId);
}

/* The skill folder's place on this computer, as the editor's sub-line names
   it: the source's folder, then the skill's path in it. A skill at the
   folder's root (`skill_path` of `.`) is the source's folder itself. A
   Windows folder keeps its own separator. */
export function teamSkillFolderPath(repository: string, skillPath: string): string {
  const root = repository.replace(/[\\/]+$/, '') || repository;
  if (skillPath === '' || skillPath === '.') return root;
  const windows = root.includes('\\') && !root.includes('/');
  return windows ? `${root}\\${skillPath.replaceAll('/', '\\')}` : `${root}/${skillPath}`;
}

/* What a team source's group line says. Null when the source holds
   nothing to say. A Git URL source has no folder status, so its line says
   only "Update available". */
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
   history regain the applied commit, the person can fix a folder Cowork
   couldn't write (permission, a read-only volume, a full disk), a Git read
   of the folder status can answer next time, and an unreachable sidecar can
   start. Every other refusal answers the same to a resend.
   skill_file_changed takes Reload, not Retry, skill_source_unavailable takes
   Project settings (reconnectsInProjectSettings), and skill_folder_unreadable
   says to fix the folder's access and then reopen the editor, for a read, or
   save again, for a save, whose Save stays on and keeps the person's text. */
export const RETRY_CAN_LAND: ReadonlySet<TeamSkillFolderFailure> = new Set<TeamSkillFolderFailure>([
  'skill_folder_unavailable', 'skill_file_unwritable', 'skill_folder_git_unreadable', 'other',
]);

/* The call a failure answered: a read of the folder or its status, or a
   save. skill_file_invalid says a different thing for each. */
export type TeamSkillFolderCall = 'read' | 'save';

/* Whether the failure is fixed in Project settings, where the person
   reconnects a source whose clone in Cowork is gone. Such a failure offers
   Open Project settings in place of Retry. */
export function reconnectsInProjectSettings(failure: TeamSkillFolderFailure): boolean {
  return failure === 'skill_source_unavailable';
}

/* The refusals whose sentence names the next step of the call it answered,
   so a read and a save each get their own. */
const SENTENCE_PER_CALL: ReadonlySet<SkillFolderRefusal> = new Set<SkillFolderRefusal>([
  'skill_file_invalid', 'skill_folder_unreadable',
]);

/* The library namespace's key for a folder refusal's sentence. A source
   whose clone is gone says what the group of such a source says. */
export function folderRefusalKey(failure: SkillFolderRefusal, call: TeamSkillFolderCall): string {
  if (failure === 'skill_source_unavailable') return 'skills.team.sourceUnavailable';
  return SENTENCE_PER_CALL.has(failure)
    ? `skills.team.refusal.${failure}_${call}` : `skills.team.refusal.${failure}`;
}

export function teamSkillFolderFailure(reason: unknown): TeamSkillFolderFailure {
  const code = codingErrorCode(reason);
  return isSkillFolderRefusal(code) ? code : 'other';
}

export function reasonText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
