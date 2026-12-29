/* A stage's steps as the kind's page changes them. Every change sends the
   whole order (KindStageWrite), so each one starts from the steps shown. */
import type { FlowAgent, KindStage, KindStageStep, StageStepWrite } from '../../../../shared/factory-contract';

/* The agents whose own plan and sign-off Auto can approve
   (cowork-server's cowork/factory/auto_mode.py). */
const AUTO_APPROVES: ReadonlySet<FlowAgent> = new Set(['build', 'debug', 'review']);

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
  return isFactoryStep(stage, step) && AUTO_APPROVES.has(stage.flow_agent) ? 'person_or_auto' : 'person';
}

export function canEditStep(stage: KindStage, step: KindStageStep): boolean {
  return stage.steps_lock === null && (step.label !== null || stage.rename_steps.includes(step.id));
}

export function canRemoveStep(stage: KindStage, step: KindStageStep): boolean {
  return !isFactoryStep(stage, step) || stage.remove_steps.includes(step.id);
}

function write(step: KindStageStep): StageStepWrite {
  return step.label === null ? { id: step.id } : { id: step.id, label: step.label, waits: step.kind === 'stop' };
}

export function withStepAdded(stage: KindStage, slot: number, { label, waits }: StepDraft): StageStepWrite[] {
  const steps = stage.steps.map(write);
  steps.splice(slot, 0, { label: label.trim(), waits });
  return steps;
}

/* `factoryName` is the name the window shows for Factory's own step, and a
   step back on it goes as Factory's, which follows the reader's language. */
export function withStepChanged(stage: KindStage, id: string, { label, waits }: StepDraft, factoryName: string): StageStepWrite[] {
  return stage.steps.map((step) => {
    if (step.id !== id) return write(step);
    if (isFactoryStep(stage, step)) return label.trim() === factoryName ? { id } : { id, label: label.trim(), waits: false };
    return { id, label: label.trim(), waits };
  });
}

export function withStepRemoved(stage: KindStage, id: string): StageStepWrite[] {
  return stage.steps.filter(step => step.id !== id).map(write);
}
