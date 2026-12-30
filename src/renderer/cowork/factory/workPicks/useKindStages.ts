/*
 * Every kind's stages for one Project, and the person's changes to them. The
 * read runs only on a sidecar that lists the kind-stages marker. A failed
 * read again keeps the answer it holds.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { KIND_STAGES_MARKER, type FactoryKindStages, type FlowAgent, type KindStageWrite, type WorkKind } from '../../../../shared/factory-contract';
import { reloadSkills } from '../../lib/skillsStore';
import { FactoryReadFailed } from '../factoryRead';
import { servesFactoryApiMarker } from '../factoryVersion';
import { refusedStepsReasonKey } from '../skills/skillDependencies';
import { useFactoryVersion } from '../useFactoryVersion';
import { readKindStages, saveKindStage } from './kindStagesApi';

export type KindStagesLoad =
  | { readonly status: 'loading' | 'unsupported' }
  /* `error` is a factory catalog key, or one with its namespace. */
  | { readonly status: 'failed'; readonly error: string }
  | { readonly status: 'ready'; readonly stages: FactoryKindStages };

/* The refusals that mean the page is behind what Skills or a team source
   holds now, so it reads the stages again. */
function isStale(detail: string | null): boolean {
  return detail !== null && (detail.startsWith('locked_') || detail === 'skill_unavailable');
}

/* The catalog key of the sentence for a failed read or save. */
export function stagesErrorKey(cause: unknown, action: 'read' | 'save'): string {
  if (cause instanceof FactoryReadFailed) {
    if (cause.status === 401 || cause.status === 403) return 'workPicks.accessError';
    if (cause.detail === 'team_sources_unreadable') return 'kindPages.teamSourcesError';
    const steps = refusedStepsReasonKey(cause.detail);
    if (steps) return 'factorySkills:' + steps;
    if (action === 'save' && isStale(cause.detail)) return 'kindPages.staleError';
  }
  return action === 'save' ? 'workPicks.saveError' : 'kindPages.readError';
}

export interface KindStagesView {
  readonly load: KindStagesLoad;
  readonly reload: () => void;
  /* Takes the answer of a write made elsewhere, such as a kind's reset. */
  readonly accept: (stages: FactoryKindStages) => void;
}

export function useKindStages(projectId: string | null): KindStagesView {
  const { result: version } = useFactoryVersion({ enabled: true });
  const served = servesFactoryApiMarker(version, KIND_STAGES_MARKER);
  /* Each belongs to the Project it was read for, so another shows neither. */
  const [held, setHeld] = useState<{ projectId: string | null; stages: FactoryKindStages } | null>(null);
  const [failed, setFailed] = useState<{ projectId: string | null; error: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  /* A read that started before a write can answer after it with what the
     write replaced, so only the newest one counts. */
  const newest = useRef(0);
  const shown = useRef(projectId);
  useEffect(() => { shown.current = projectId; }, [projectId]);
  useEffect(() => {
    if (!served) return undefined;
    const controller = new AbortController();
    const mine = ++newest.current;
    const current = () => !controller.signal.aborted && mine === newest.current;
    readKindStages(projectId, controller.signal).then(
      answer => { if (current()) { setHeld({ projectId, stages: answer }); setFailed(null); } },
      (cause: unknown) => { if (current()) setFailed({ projectId, error: stagesErrorKey(cause, 'read') }); },
    );
    return () => controller.abort();
  }, [served, projectId, attempt]);
  const reload = useCallback(() => setAttempt(count => count + 1), []);
  const accept = useCallback((answer: FactoryKindStages) => {
    /* The write made, changed or deleted the person's version of a kind's
       skill, which "Your copies" lists from the shared skills. */
    void reloadSkills({ afterCurrent: true });
    if (projectId !== shown.current) return;
    newest.current += 1;
    setHeld({ projectId, stages: answer });
    setFailed(null);
  }, [projectId]);
  const load: KindStagesLoad = version === null ? { status: 'loading' }
    : !served ? { status: 'unsupported' }
      : held?.projectId === projectId ? { status: 'ready', stages: held.stages }
        : failed?.projectId === projectId ? { status: 'failed', error: failed.error } : { status: 'loading' };
  return { load, reload, accept };
}

export interface StageWrite {
  readonly busy: boolean;
  /* The stage whose save failed, and its sentence's catalog key. */
  readonly failure: { readonly agent: FlowAgent; readonly error: string } | null;
  /* Answers whether the save went through. */
  readonly save: (agent: FlowAgent, write: KindStageWrite) => Promise<boolean>;
  readonly clear: () => void;
}

/* Saves one change to one stage of `kind` at a time. */
export function useStageWrite(projectId: string | null, kind: WorkKind, { accept, reload }: Pick<KindStagesView, 'accept' | 'reload'>): StageWrite {
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<StageWrite['failure']>(null);
  const save = async (agent: FlowAgent, write: KindStageWrite) => {
    if (locked.current) return false;
    locked.current = true;
    setBusy(true);
    setFailure(null);
    try {
      accept(await saveKindStage(projectId, kind, agent, write));
      return true;
    } catch (cause) {
      setFailure({ agent, error: stagesErrorKey(cause, 'save') });
      if (cause instanceof FactoryReadFailed && isStale(cause.detail)) reload();
      return false;
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  return { busy, failure, save, clear: () => setFailure(null) };
}
