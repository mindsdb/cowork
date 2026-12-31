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
import { refusedStepsCode } from '../skills/skillDependencies';
import { useFactoryVersion } from '../useFactoryVersion';
import { readKindStages, saveKindStage } from './kindStagesApi';
import { useWriteGate, type WriteGate } from './pickSettings';

export type KindStagesLoad =
  | { readonly status: 'loading' | 'unsupported' }
  /* `error` is a factory catalog key, or one with its namespace. */
  | { readonly status: 'failed'; readonly error: string }
  /* `revision` counts the answers held, so a read that follows from the
     stages runs again after each one. */
  | { readonly status: 'ready'; readonly stages: FactoryKindStages; readonly revision: number };

export const STALE_ERROR = 'kindPages.staleError';

/* The refusals that mean the page is behind what another window, Skills or a
   team source holds now, so it reads the stages again. */
const STALE_REFUSALS: readonly (string | null)[] = ['stage_changed', 'version_unused', 'skill_unavailable'];
function isStale(detail: string | null): boolean {
  return STALE_REFUSALS.includes(detail) || detail?.startsWith('locked_') === true;
}

/* The catalog key of the sentence for a failed read or save. */
export function stagesErrorKey(cause: unknown, action: 'read' | 'save'): string {
  if (cause instanceof FactoryReadFailed) {
    if (cause.status === 401 || cause.status === 403) return 'workPicks.accessError';
    if (cause.detail === 'team_sources_unreadable') return 'kindPages.teamSourcesError';
    const steps = refusedStepsCode(cause.detail);
    if (steps) return 'kindPages.stepErrors.' + steps;
    if (action === 'save' && isStale(cause.detail)) return STALE_ERROR;
  }
  return action === 'save' ? 'workPicks.saveError' : 'kindPages.readError';
}

export interface KindStagesView {
  readonly load: KindStagesLoad;
  readonly reload: () => void;
  /* Takes the answer of a write made elsewhere, such as a kind's reset. */
  readonly accept: (stages: FactoryKindStages) => void;
  /* The page's writes, picks and reset included, one at a time. It outlives
     the page, so a kind closed and opened again still waits for a write. */
  readonly writes: WriteGate;
}

export function useKindStages(projectId: string | null): KindStagesView {
  const { result: version } = useFactoryVersion({ enabled: true });
  const served = servesFactoryApiMarker(version, KIND_STAGES_MARKER);
  /* Each belongs to the Project it was read for, so another shows neither. */
  const [held, setHeld] = useState<{ projectId: string | null; stages: FactoryKindStages; revision: number } | null>(null);
  const [failed, setFailed] = useState<{ projectId: string | null; error: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const writes = useWriteGate();
  const hold = useCallback((projectId: string | null, stages: FactoryKindStages) => {
    setHeld(current => ({ projectId, stages, revision: (current?.revision ?? 0) + 1 }));
    setFailed(null);
  }, []);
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
      answer => { if (current()) hold(projectId, answer); },
      (cause: unknown) => { if (current()) setFailed({ projectId, error: stagesErrorKey(cause, 'read') }); },
    );
    return () => controller.abort();
  }, [served, projectId, attempt, hold]);
  const reload = useCallback(() => setAttempt(count => count + 1), []);
  const accept = useCallback((answer: FactoryKindStages) => {
    /* The write made, changed or deleted the person's version of a kind's
       skill, which "Your copies" lists from the shared skills. */
    void reloadSkills({ afterCurrent: true });
    if (projectId !== shown.current) {
      /* The write was made for another Project, and a kind's version is
         every Project's, so what this one's read answered can be behind. */
      reload();
      return;
    }
    newest.current += 1;
    hold(projectId, answer);
  }, [projectId, hold, reload]);
  const load: KindStagesLoad = version === null ? { status: 'loading' }
    : !served ? { status: 'unsupported' }
      : held?.projectId === projectId ? { status: 'ready', stages: held.stages, revision: held.revision }
        : failed?.projectId === projectId ? { status: 'failed', error: failed.error } : { status: 'loading' };
  return { load, reload, accept, writes };
}

export interface StageWrite {
  /* The stage whose save failed, and its sentence's catalog key. */
  readonly failure: { readonly agent: FlowAgent; readonly error: string } | null;
  /* Answers whether the save went through. */
  readonly save: (agent: FlowAgent, write: KindStageWrite) => Promise<boolean>;
  readonly clear: () => void;
}

/* Saves one change to one stage of `kind`, on the page's gate. */
export function useStageWrite(projectId: string | null, kind: WorkKind,
  { accept, reload, writes }: Pick<KindStagesView, 'accept' | 'reload' | 'writes'>): StageWrite {
  const [failure, setFailure] = useState<StageWrite['failure']>(null);
  const save = async (agent: FlowAgent, write: KindStageWrite) => {
    let saved = false;
    await writes.run(async () => {
      setFailure(null);
      try {
        accept(await saveKindStage(projectId, kind, agent, write));
        saved = true;
      } catch (cause) {
        setFailure({ agent, error: stagesErrorKey(cause, 'save') });
        if (cause instanceof FactoryReadFailed && isStale(cause.detail)) reload();
      }
    });
    return saved;
  };
  return { failure, save, clear: () => setFailure(null) };
}
