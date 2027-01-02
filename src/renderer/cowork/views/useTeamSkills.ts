/*
 * The Skills page's team skills for Factory's picked Project. It reads only
 * on the desktop, with the account's skill scope (the caller's
 * SkillScopeContext), and only from a sidecar that lists the team skill
 * folders marker (TEAM_SKILL_FOLDERS_MARKER); anywhere else it answers
 * `off`, and the page keeps the look it had before. With no picked Project
 * it reads nothing and answers `noProject`.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';

import { codingApi, type ProjectSkillSource } from '../code/api';
import { TEAM_SKILL_FOLDERS_MARKER } from '../code/skillFolderContract';
import { useSkillLibrary } from '../code/useSkillLibrary';
import { servesFactoryApiMarker } from '../factory/factoryVersion';
import { useFactoryVersion } from '../factory/useFactoryVersion';
import { teamSkillGroups, type TeamSkillGroup } from './teamSkillGroups';

export type TeamSkillsView =
  /* Not on this build or sidecar: the page draws no team group and no line. */
  | { readonly status: 'off' }
  /* No Project is picked in Factory: the page says to pick one. */
  | { readonly status: 'noProject' }
  | {
    readonly status: 'ready';
    readonly projectId: string;
    /* The Project's name, which each team row shows; null until the
       Project's read answers, or when it failed. */
    readonly projectName: string | null;
    /* Empty while the first reads are on their way. */
    readonly groups: readonly TeamSkillGroup[];
    /* Why the library or the Project couldn't be read, when no answer is
       held to show instead. */
    readonly error: string | null;
    /* Reads the library and the Project again. */
    readonly retry: () => void;
  };

export interface TeamSkillsOptions {
  /* Factory's picked Project, or null when none is picked. */
  readonly projectId: string | null;
  /* False reads nothing and answers `off`, as on web. */
  readonly enabled: boolean;
}

/* One read of the Project's bindings, for the Project it read. */
interface BindingsRead {
  readonly projectId: string;
  /* Null when the read failed. */
  readonly bindings: readonly ProjectSkillSource[] | null;
  readonly name: string | null;
  readonly error: string | null;
}

function reasonText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

export function useTeamSkills({ projectId, enabled }: TeamSkillsOptions): TeamSkillsView {
  const { result: version } = useFactoryVersion({ enabled });
  const served = enabled && servesFactoryApiMarker(version, TEAM_SKILL_FOLDERS_MARKER);
  const reading = served && projectId !== null;
  const library = useSkillLibrary(projectId, { enabled: reading });
  const [reads, setReads] = useState(0);
  const [read, setRead] = useState<BindingsRead | null>(null);

  useEffect(() => {
    if (!reading || projectId === null) return undefined;
    let current = true;
    codingApi.project(projectId).then(
      (project) => {
        if (current) setRead({ projectId, bindings: project.skill_sources ?? [], name: project.name, error: null });
      },
      (reason) => {
        if (!current) return;
        /* A failed read again keeps the bindings held for the same Project. */
        setRead((held) => (held?.projectId === projectId && held.bindings
          ? held : { projectId, bindings: null, name: null, error: reasonText(reason) }));
      },
    );
    return () => { current = false; };
  }, [reading, projectId, reads]);

  const { reload } = library;
  const retry = useCallback(() => {
    setReads((count) => count + 1);
    /* reload settles its own failure into the library's error, so it never rejects. */
    void reload();
  }, [reload]);

  const held = read?.projectId === projectId ? read : null;
  const { page } = library;
  const groups = useMemo(
    () => (projectId === null ? [] : teamSkillGroups(page, held?.bindings ?? null, projectId)),
    [page, held, projectId],
  );

  if (!served) return { status: 'off' };
  if (projectId === null) return { status: 'noProject' };
  /* The library keeps its last page through a failed refresh, so its error
     shows only when it holds no source. */
  const libraryError = library.error && page.sources.length === 0 ? library.error : null;
  return {
    status: 'ready', projectId, projectName: held?.name ?? null, groups, error: libraryError ?? held?.error ?? null, retry,
  };
}
