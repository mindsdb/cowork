import type { RefusalError } from '../../api';

/* Mirrored as ProjectLocationRefusal in cowork-server's
   cowork/schemas/projects.py. Why POST /projects refused the folder chosen as
   a project's Location, which its 400 names in X-MindsHub-Error-Code, with the
   folder's resolved path in X-MindsHub-Error-Folder.
   location_agent_config: the folder is, holds or sits inside a folder with the
   user's agent settings or keys, such as ~/.ssh or ~/.claude; the home folder
   holds them. location_cowork_data: the folder is, holds or sits inside a
   folder where Cowork keeps its own data and keys, such as ~/.anton.
   location_project_folder: the folder is, holds or sits inside another
   project's folder or extra folder, or the folder Factory keeps worktrees in. */
export const PROJECT_LOCATION_REFUSALS = [
  'location_agent_config', 'location_cowork_data', 'location_project_folder',
] as const;
export type ProjectLocationRefusal = (typeof PROJECT_LOCATION_REFUSALS)[number];

/* A refused Location: why, and the folder the server named, or null when the
   answer named none. */
export interface LocationRefusal {
  readonly code: ProjectLocationRefusal;
  readonly folder: string | null;
}

function isLocationRefusal(code: string | null | undefined): code is ProjectLocationRefusal {
  return (PROJECT_LOCATION_REFUSALS as readonly string[]).includes(code ?? '');
}

/* The Location refusal a failed create carries, or null for any other
   failure. */
export function locationRefusalOf(reason: unknown): LocationRefusal | null {
  if (!(reason instanceof Error)) return null;
  const { status, header_code: code, header_folder: folder } = reason as Partial<RefusalError>;
  if (status !== 400 || !isLocationRefusal(code)) return null;
  return { code, folder: folder ?? null };
}
