/*
 * ENG-6086's boards as a small stand-in for the sidecar's kind-stages routes:
 * each kind's stages in one Project, with the changes a save makes to them.
 * Debug's Plan has a step "Design spec" of the person's, and Feature's Review
 * runs their own team-review-checklist. The other scenes add a team's steps
 * under the person's, an organization that manages Debug, and a Plan that
 * runs the person's own copy of start-work. All data is synthetic.
 */
import {
  WORK_KINDS, type FactoryKindStages, type FlowAgent, type KindStage, type KindStages, type KindStageStep, type KindStageWrite,
  type StageSkill, type WorkKind,
} from '../../shared/factory-contract';
import { stepsFor } from '../cowork/factory/agentSteps';
import { flowFor } from '../cowork/factory/flow';
import { AGENT_SKILLS, KIND_SKILLS } from '../cowork/factory/skills/skillLayerFixtures';

export const KIND_SCENES = ['mine', 'layers', 'managed', 'own-copy'] as const;
export type KindScene = (typeof KIND_SCENES)[number];

const STOPS: ReadonlySet<string> = new Set(['plan', 'fix_plan', 'plan_fix', 'sign_off', 'create_ticket', 'post']);
const CUSTOMIZABLE: ReadonlySet<FlowAgent> = new Set(['start_work', 'build', 'review']);
/* The steps Factory looks up by id, so they can be renamed and not removed. */
const KEPT: ReadonlySet<string> = new Set(['code', 'push_fixes']);

export const DESIGN_SPEC: KindStageStep = { id: 'design-spec', label: 'Design spec', kind: 'stop' };

interface OwnStage {
  readonly skill?: StageSkill;
  readonly steps?: readonly KindStageStep[];
}
type OwnKinds = Partial<Record<WorkKind, Partial<Record<FlowAgent, OwnStage>>>>;

const builtIn = (name: string): StageSkill => ({ name, state: 'ready', layer: 'built_in', source_name: null, replaced: [] });
const yours = (name: string): StageSkill => ({ name, state: 'ready', layer: 'yours', source_name: null, replaced: [] });

export function factorySteps(agent: FlowAgent, kind: WorkKind): KindStageStep[] {
  return stepsFor(agent, kind).map(id => ({ id, label: null, kind: STOPS.has(id) ? 'stop' : 'work' }));
}

/* A new step goes beside one of Factory's own, before Plan's ticket, and
   never ahead of Build's plan. */
function slotsOf(agent: FlowAgent, steps: readonly KindStageStep[], factory: ReadonlySet<string>): number[] {
  return steps.flatMap((step, index) => (factory.has(step.id) && step.id !== 'create_ticket' && !(agent === 'build' && step.id === 'plan') ? [index] : []));
}

export interface KindStagesScenario {
  read(projectId: string | null): FactoryKindStages;
  save(projectId: string | null, kind: WorkKind, agent: FlowAgent, write: KindStageWrite): FactoryKindStages;
  reset(projectId: string | null, kind: WorkKind): FactoryKindStages;
}

export function kindStagesScenario(scene: KindScene = 'mine'): KindStagesScenario {
  const plan = factorySteps('start_work', 'debug');
  let own: OwnKinds = {
    debug: { start_work: { steps: scene === 'own-copy'
      ? [DESIGN_SPEC, { id: 'draft', label: 'Read the logs', kind: 'work' }, ...plan.slice(1)] : [DESIGN_SPEC, ...plan] } },
    feature: { review: { skill: yours('team-review-checklist') } },
  };
  function stage(kind: WorkKind, flowAgent: FlowAgent): KindStage {
    const mine = own[kind]?.[flowAgent];
    const managed = scene === 'managed' && kind === 'debug';
    const ownText = scene === 'own-copy' && flowAgent === 'start_work';
    const skill = mine?.skill ?? (ownText ? { ...yours('start-work'), replaced: ['built_in'] as const } : builtIn(AGENT_SKILLS[flowAgent]));
    const factory = factorySteps(flowAgent, kind);
    const declared: readonly KindStageStep[] = skill.name === 'team-review-checklist'
      ? factory.flatMap(step => (step.id === 'push_fixes' ? [step, { id: 'checklist', label: 'Run the checklist', kind: 'work' } as const] : [step])) : factory;
    const steps = managed && flowAgent === 'start_work' ? [{ id: 'risk-check', label: 'Risk check', kind: 'stop' } as const, ...factory]
      : mine?.steps ?? declared;
    const steps_lock = CUSTOMIZABLE.has(flowAgent) ? null : 'factory';
    const editable = ownText && !managed ? factory.filter(step => step.kind === 'work').map(step => step.id) : [];
    return {
      flow_agent: flowAgent, skill, factory_skill: AGENT_SKILLS[flowAgent], steps,
      slots: steps_lock ? [] : slotsOf(flowAgent, steps, new Set(factory.map(step => step.id))),
      rename_steps: editable, remove_steps: editable.filter(id => !KEPT.has(id)),
      steps_from_kind: mine?.steps !== undefined || (managed && flowAgent === 'start_work'), steps_are_mine: !managed && mine?.steps !== undefined,
      steps_below: scene === 'layers' && flowAgent === 'start_work' ? 'team' : 'stage_skill', shared_kinds: 0,
      steps_invalid: false, steps_lock, skill_lock: null,
      send_back_to: flowAgent === 'pr_review' || flowAgent === 'answer' ? null
        : flowAgent !== 'review' ? flowAgent : kind === 'debug' ? 'debug' : kind === 'pr_fix' ? 'review' : 'build',
    };
  }
  function kindOf(work_kind: WorkKind): KindStages {
    const managed = scene === 'managed' && work_kind === 'debug';
    const changed = !managed && own[work_kind] !== undefined;
    return {
      work_kind,
      skill: { ...builtIn(KIND_SKILLS[work_kind]), ...(managed && { layer: 'managed' as const }), ...(changed && { layer: 'yours' as const }) },
      version: changed ? { form: 'thin', has_text: false, applies: 'yes' } : null, lock: managed ? 'managed' : null,
      stages: flowFor(work_kind).map(agent => stage(work_kind, agent)),
    };
  }
  function read(project_id: string | null): FactoryKindStages {
    const kinds = WORK_KINDS.map(kindOf);
    const sharing = (from: KindStage) => kinds.flatMap(kind => kind.stages)
      .filter(({ flow_agent, skill, steps_from_kind }) => flow_agent === from.flow_agent && skill.name === from.skill.name && !steps_from_kind).length;
    return { project_id, kinds: kinds.map(kind => ({ ...kind, stages: kind.stages.map(item => ({ ...item, shared_kinds: sharing(item) })) })) };
  }
  return {
    read,
    save(projectId, kind, agent, write) {
      const { [agent]: before, ...rest } = own[kind] ?? {};
      const held: OwnStage = 'skill' in write
        ? { ...before, skill: write.skill === null || write.skill === AGENT_SKILLS[agent] ? undefined : yours(write.skill) }
        : { ...before, steps: write.steps?.map((step): KindStageStep => ('label' in step
          ? { id: step.id ?? step.label.toLowerCase().replaceAll(' ', '-'), label: step.label, kind: step.waits ? 'stop' : 'work' }
          : { id: step.id, label: null, kind: STOPS.has(step.id) ? 'stop' : 'work' })) };
      const next = held.skill || held.steps ? { ...rest, [agent]: held } : rest;
      const { [kind]: _dropped, ...others } = own;
      own = Object.keys(next).length > 0 ? { ...others, [kind]: next } : others;
      return read(projectId);
    },
    reset(projectId, kind) {
      const { [kind]: _dropped, ...others } = own;
      own = others;
      return read(projectId);
    },
  };
}
