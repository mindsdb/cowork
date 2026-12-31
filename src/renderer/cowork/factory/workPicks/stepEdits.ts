/* A stage's steps as the kind's page changes them. Every change sends the
   whole order (KindStageWrite), so each one starts from the steps shown. */
import { AUTO_SIGN_OFF_AGENTS, isOneOf, type KindStage, type KindStageStep, type StageStepWrite } from '../../../../shared/factory-contract';

export interface StepDraft {
  readonly label: string;
  readonly waits: boolean;
}

/* One of Factory's steps, under its own name or the person's. */
export function isFactoryStep(stage: KindStage, step: KindStageStep): boolean {
  return step.label === null || stage.rename_steps.includes(step.id);
}

/* Who a step waits for: the person alone, the person or Auto, or nobody. */
export function approvalOf(stage: KindStage, step: KindStageStep): 'person' | 'person_or_auto' | null {
  if (step.kind !== 'stop') return null;
  return isFactoryStep(stage, step) && isOneOf(AUTO_SIGN_OFF_AGENTS, stage.flow_agent) ? 'person_or_auto' : 'person';
}

export function canEditStep(stage: KindStage, step: KindStageStep): boolean {
  return stage.steps_lock === null && (step.label !== null || stage.rename_steps.includes(step.id));
}

export function canRemoveStep(stage: KindStage, step: KindStageStep): boolean {
  return !isFactoryStep(stage, step) || stage.remove_steps.includes(step.id);
}

/* The label as it is saved: the sidecar takes no space but the plain one,
   and a Japanese keyboard types another. */
function typed(label: string): string {
  return label.replace(/\s/gu, ' ').trim();
}

function write(step: KindStageStep): StageStepWrite {
  return step.label === null ? { id: step.id } : { id: step.id, label: step.label, waits: step.kind === 'stop' };
}

/* The person's steps stand in place of the ones a team's version sets. */
export function replacesTeamSteps(stage: KindStage): boolean {
  return stage.steps_are_mine && stage.steps_below === 'team';
}

/* A place in a stage's list: one of its steps, or the gap ahead of the step
   `before`, which null puts after them all. It names a step and not a number,
   so it stays where it is while the steps around it come and go. */
export type StepPlace = { readonly step: string } | { readonly before: string | null };

/* The gap at `slot`, which is an index in the stage's steps. */
export function gapAt(stage: KindStage, slot: number): StepPlace {
  return { before: stage.steps[slot]?.id ?? null };
}

export function isSamePlace(a: StepPlace, b: StepPlace): boolean {
  return 'step' in a ? 'step' in b && a.step === b.step : 'before' in b && a.before === b.before;
}

/* Where an editor opened at `place` stands in the stage as it is now, or null
   when it has to close. A new step whose neighbor went takes the last gap, so
   what the person typed stays. */
export function placeNow(stage: KindStage, place: StepPlace): StepPlace | null {
  if (stage.steps_lock !== null) return null;
  if ('step' in place) return stage.steps.some(step => step.id === place.step && canEditStep(stage, step)) ? place : null;
  const gaps = stage.slots.map(slot => gapAt(stage, slot));
  return gaps.find(gap => isSamePlace(gap, place)) ?? gaps.at(-1) ?? null;
}

export function withStepAdded(stage: KindStage, slot: number, { label, waits }: StepDraft): StageStepWrite[] {
  const steps = stage.steps.map(write);
  steps.splice(slot, 0, { label: typed(label), waits });
  return steps;
}

/* `factoryName` is the name the window shows for Factory's own step, and a
   step back on it goes as Factory's, which follows the reader's language. */
export function withStepChanged(stage: KindStage, id: string, { label, waits }: StepDraft, factoryName: string): StageStepWrite[] {
  const saved = typed(label);
  return stage.steps.map((step) => {
    if (step.id !== id) return write(step);
    if (isFactoryStep(stage, step)) return saved === factoryName ? { id } : { id, label: saved, waits: false };
    return { id, label: saved, waits };
  });
}

export function withStepRemoved(stage: KindStage, id: string): StageStepWrite[] {
  return stage.steps.filter(step => step.id !== id).map(write);
}
