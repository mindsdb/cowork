/*
 * The team skill folder contract with the sidecar. cowork-server's
 * cowork/coding/skill_folder_contract.py holds the same refusal codes in
 * its SkillFolderRefusal StrEnum and the same statuses in
 * SKILL_FOLDER_REFUSAL_STATUS, and cowork/coding/skill_models.py holds the
 * bodies that api.ts types. skillFolderContract.test.ts pins these values,
 * and checks them against a paired cowork-server checkout.
 */
/* The contract marker the sidecar lists once it serves a source's `kind`,
   the folder status read and the team skill folder read and write. A file
   of this name sits in the window's src/renderer/cowork/factory/api-markers
   and in cowork-server's cowork/factory/api_markers. Without it, the Skills
   page reads none of them and keeps the look it had before. */
export const TEAM_SKILL_FOLDERS_MARKER = 'team-skill-folders';

/* The routes, as the sidecar's coding router names them, under
   /api/v1/coding. The folder status read takes the source's id. */
export const SKILL_SOURCE_FOLDER_PATH = '/skills/sources/{source_id}/folder';
export const TEAM_SKILL_FOLDER_PATH = '/skills/library/folder';

export function skillSourceFolderPath(sourceId: string): string {
  return SKILL_SOURCE_FOLDER_PATH.replace('{source_id}', encodeURIComponent(sourceId));
}

/* A team source's kind: `folder` for a source whose repository is a folder
   on this computer, `git` for one cloned from a Git URL. */
export const SKILL_SOURCE_KINDS = ['folder', 'git'] as const;
export type SkillSourceKind = (typeof SKILL_SOURCE_KINDS)[number];

/* Why the sidecar refused a folder status read, a folder read or a folder
   write, with the status it answers. The code comes in the
   X-MindsHub-Error-Code header; the body's detail holds the sidecar's
   sentence. */
export const SKILL_FOLDER_REFUSAL_STATUS = {
  /* No team source has that id. */
  skill_source_not_found: 404,
  /* The source's clone in Cowork is gone, so Cowork can't read the source
     until the person reconnects it in Project settings. */
  skill_source_unavailable: 409,
  /* No library item has that id, or it isn't a team skill. */
  skill_item_not_found: 404,
  /* The source is a Git URL source, whose clone Cowork never edits. */
  skill_source_not_folder: 409,
  /* The folder is gone, isn't a Git working tree, or its history lacks the
     source's applied revision. */
  skill_folder_unavailable: 409,
  /* The folder walk or the file read failed for a reason other than a
     missing entry or a link, such as no permission or an I/O error. The
     person fixes the folder, then reopens the editor. */
  skill_folder_unreadable: 409,
  /* A Git read in the folder status failed. A later read can answer. */
  skill_folder_git_unreadable: 503,
  /* The path isn't one of the read's files, leaves the skill folder, or
     holds a dot segment or a link. */
  skill_file_not_listed: 404,
  /* The file on disk no longer matches the write's base_sha256. */
  skill_file_changed: 409,
  /* The content isn't UTF-8, holds a NUL, or passes 512,000 bytes. */
  skill_file_invalid: 422,
  /* The write failed in the folder itself: no permission, a read-only
     volume or a full disk. A later write can land once the folder is fixed. */
  skill_file_unwritable: 409,
} as const;

export type SkillFolderRefusal = keyof typeof SKILL_FOLDER_REFUSAL_STATUS;

export const SKILL_FOLDER_REFUSALS = Object.keys(SKILL_FOLDER_REFUSAL_STATUS) as readonly SkillFolderRefusal[];

/* Whether a failed call's code (codingErrorCode in api.ts) is one of the
   folder refusals; any other failure, such as a sidecar that can't be
   reached, carries none. */
export function isSkillFolderRefusal(code: string | undefined | null): code is SkillFolderRefusal {
  return typeof code === 'string' && Object.hasOwn(SKILL_FOLDER_REFUSAL_STATUS, code);
}
