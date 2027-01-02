/*
 * A small stand-in for the sidecar's kind-stages routes: each kind's stages in
 * one Project, with the changes a save makes to them. Debug's Plan has a step
 * "Design spec" of the person's, and Feature's Review runs their own
 * team-review-checklist. The other scenes add a team's steps under the
 * person's, a team's version of Feature under theirs whose Build runs a skill
 * of the team's, an organization that
 * manages Debug, one whose skill a team's Feature runs in Build, a Plan that
 * runs the person's own copy of start-work, a version of Debug that is off or
 * limited to other Projects, and one that can't be read. All data is
 * synthetic.
 */
import {
  WORK_KINDS, type FactoryKindStages, type FlowAgent, type KindStage, type KindStages, type KindStageStep, type KindStageWrite,
  type KindVersion, type StageSkill, type WorkKind,
} from '../../shared/factory-contract';
import { stepsFor } from '../cowork/factory/agentSteps';
import { flowFor } from '../cowork/factory/flow';
import { AGENT_SKILLS, KIND_SKILLS } from '../cowork/factory/skills/skillLayerFixtures';

export const KIND_SCENES = [
  'mine', 'layers', 'team-version', 'managed', 'managed-pick', 'own-copy', 'version-off', 'version-elsewhere', 'unreadable',
] as const;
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

/* The sidecar's places for a new step (step_slots in stage_steps.py): ahead of
   any step, one of the user's own too, but never past the sign-off or ahead of
   Build's plan. */
function slotsOf(agent: FlowAgent, steps: readonly KindStageStep[]): number[] {
  return steps.flatMap((step, index) => (step.id !== 'create_ticket' && !(agent === 'build' && step.id === 'plan') ? [index] : []));
}

/* The person's version of Debug changes nothing here. */
const UNUSED: Partial<Record<KindScene, KindVersion['applies']>> = { 'version-off': 'off', 'version-elsewhere': 'other_projects' };

/* Why a save is refused, as the sidecar's `detail`. */
export class KindSaveRefused extends Error {}

export interface KindStagesScenario {
  read(projectId: string | null): FactoryKindStages;
  save(projectId: string | null, kind: WorkKind, agent: FlowAgent, write: KindStageWrite): FactoryKindStages;
  reset(projectId: string | null, kind: WorkKind): FactoryKindStages;
}

export function kindStagesScenario(first: KindScene = 'mine'): KindStagesScenario & {
  /* What another window, Skills or the organization changed meanwhile. */
  become(scene: KindScene): void;
} {
  let scene = first;
  const plan = factorySteps('start_work', 'debug');
  let own: OwnKinds = {
    debug: { start_work: { steps: scene === 'own-copy'
      ? [DESIGN_SPEC, { id: 'draft', label: 'Read the logs', kind: 'work' }, ...plan.slice(1)] : [DESIGN_SPEC, ...plan] } },
    feature: { review: { skill: yours('team-review-checklist') } },
  };
  function stage(kind: WorkKind, flowAgent: FlowAgent): KindStage {
    const mine = kind === 'debug' && (UNUSED[scene] || scene === 'unreadable') ? undefined : own[kind]?.[flowAgent];
    const pickedForMe = scene === 'managed-pick' && kind === 'feature' && flowAgent === 'build';
    const managed = scene === 'managed' && kind === 'debug';
    const ownText = scene === 'own-copy' && flowAgent === 'start_work';
    const teamPick = scene === 'team-version' && kind === 'feature' && flowAgent === 'build';
    const skill = pickedForMe ? { ...builtIn('acme-build'), layer: 'managed' as const }
      : teamPick ? { ...builtIn('team-build'), layer: 'team' as const, source_name: 'factory-skills' } : mine?.skill ?? (ownText ? { ...yours('start-work'), replaced: ['built_in'] as const } : builtIn(AGENT_SKILLS[flowAgent]));
    const factory = factorySteps(flowAgent, kind);
    const declared: readonly KindStageStep[] = skill.name === 'team-review-checklist'
      ? factory.flatMap(step => (step.id === 'push_fixes' ? [step, { id: 'checklist', label: 'Run the checklist', kind: 'work' } as const] : [step])) : factory;
    const steps = managed && flowAgent === 'start_work' ? [{ id: 'risk-check', label: 'Risk check', kind: 'stop' } as const, ...factory]
      : mine?.steps ?? declared;
    const steps_lock = pickedForMe ? 'managed' : CUSTOMIZABLE.has(flowAgent) ? null : 'factory';
    const editable = ownText && !managed ? factory.filter(step => step.kind === 'work').map(step => step.id) : [];
    return {
      flow_agent: flowAgent, skill, factory_skill: AGENT_SKILLS[flowAgent], steps,
      slots: steps_lock ? [] : slotsOf(flowAgent, steps),
      rename_steps: editable, remove_steps: editable.filter(id => !KEPT.has(id)),
      steps_from_kind: mine?.steps !== undefined || (managed && flowAgent === 'start_work'), steps_are_mine: !managed && mine?.steps !== undefined,
      steps_below: scene === 'layers' && flowAgent === 'start_work' ? 'team' : 'stage_skill', shared_kinds: 0,
      steps_invalid: false, steps_lock, skill_lock: pickedForMe ? 'managed' : null,
      send_back_to: flowAgent === 'pr_review' || flowAgent === 'answer' ? null
        : flowAgent !== 'review' ? flowAgent : kind === 'debug' ? 'debug' : kind === 'pr_fix' ? 'review' : 'build',
    };
  }
  function kindOf(work_kind: WorkKind): KindStages {
    const managed = scene === 'managed' && work_kind === 'debug';
    const unreadable = scene === 'unreadable' && work_kind === 'debug';
    const changed = !managed && !unreadable && own[work_kind] !== undefined;
    const applies = (work_kind === 'debug' && UNUSED[scene]) || 'yes';
    const overTeam = scene === 'team-version' && work_kind === 'feature';
    return {
      work_kind,
      skill: { ...builtIn(KIND_SKILLS[work_kind]), ...(managed && { layer: 'managed' as const }),
        ...(changed && applies === 'yes' && { layer: 'yours' as const, ...(overTeam && { replaced: ['team', 'built_in'] as const }) }),
        ...(unreadable && { layer: 'yours' as const, state: 'unavailable' as const }) },
      version: changed ? { form: 'thin', has_text: false, applies } : null, reset_deletes: changed || unreadable,
      lock: managed ? 'managed' : unreadable ? 'unavailable' : null,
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
    become(next) { scene = next; },
    save(projectId, kind, agent, write) {
      const now = kindOf(kind);
      const at = now.stages.find(item => item.flow_agent === agent);
      const lock = now.lock ?? ('skill' in write ? at?.skill_lock : at?.steps_lock);
      if (lock) throw new KindSaveRefused('locked_' + lock);
      if (now.version && now.version.applies !== 'yes') throw new KindSaveRefused('version_unused');
      if ('steps' in write && JSON.stringify(write.shown) !== JSON.stringify(at?.steps)) throw new KindSaveRefused('stage_changed');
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
      if (scene === 'unreadable') scene = 'mine';
      return read(projectId);
    },
  };
}
