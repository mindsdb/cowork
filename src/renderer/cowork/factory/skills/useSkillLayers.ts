/*
 * Each Factory skill's layer, for the screens that label a skill with where
 * it comes from. It reads the sidecar only while the Factory lists the
 * skill-layers contract marker (SKILL_LAYERS_MARKER); on any other sidecar it
 * answers `unavailable`, and its callers keep the look they had before the
 * read existed. It reads again when the Project
 * changes, and on `reload`, which a caller calls after it changes a layer,
 * such as a save, an adapt or an applied team update. A failed read again
 * keeps the answer it holds for the same Project.
 */
import { useCallback, useEffect, useState } from 'react';
import { SKILL_LAYERS_MARKER, type FactorySkillLayers } from '../../../../shared/factory-contract';
import { servesFactoryApiMarker } from '../factoryVersion';
import { useFactoryVersion } from '../useFactoryVersion';
import { readSkillLayers } from './skillLayersApi';

export type SkillLayersLoad =
  /* The Factory's version, or the first read for this Project, is still on its way. */
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly layers: FactorySkillLayers }
  /* Not enabled; no Factory; a Factory without the skill-layers marker; or a read
     that failed, a 404 or a 403 among them, with no answer held for this
     Project. */
  | { readonly status: 'unavailable' };

export interface SkillLayersView {
  readonly load: SkillLayersLoad;
  /* Reads the layers again now. The answer held stays until the new one lands. */
  readonly reload: () => void;
}

export interface SkillLayersOptions {
  /* One Project's answer beside the default a new Project gets; null reads
     every Project the person sees. */
  readonly projectId: string | null;
  /* False reads nothing and answers `unavailable`. */
  readonly enabled: boolean;
}

/* The last read's outcome, for the Project it read. */
interface SkillLayersRead {
  readonly projectId: string | null;
  /* Null when the read failed and nothing loaded for this Project before it. */
  readonly layers: FactorySkillLayers | null;
}

export function useSkillLayers({ projectId, enabled }: SkillLayersOptions): SkillLayersView {
  const { result: version } = useFactoryVersion({ enabled });
  const readable = servesFactoryApiMarker(version, SKILL_LAYERS_MARKER);
  const [reads, setReads] = useState(0);
  const [read, setRead] = useState<SkillLayersRead | null>(null);

  useEffect(() => {
    if (!readable) return undefined;
    const controller = new AbortController();
    readSkillLayers(projectId, controller.signal).then(
      (layers) => { if (!controller.signal.aborted) setRead({ projectId, layers }); },
      () => {
        if (controller.signal.aborted) return;
        setRead((held) => (held?.projectId === projectId && held.layers ? held : { projectId, layers: null }));
      },
    );
    return () => controller.abort();
  }, [readable, projectId, reads]);

  const reload = useCallback(() => setReads((count) => count + 1), []);
  const current = read?.projectId === projectId ? read : null;
  const load: SkillLayersLoad = !enabled ? { status: 'unavailable' }
    : version === null ? { status: 'loading' }
      : !readable ? { status: 'unavailable' }
        : current?.layers ? { status: 'ready', layers: current.layers }
          : current ? { status: 'unavailable' } : { status: 'loading' };
  return { load, reload };
}
