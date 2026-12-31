import { expect, it } from 'vitest';
import type { KindStage, KindStageStep } from '../../../../shared/factory-contract';
import { approvalOf, canEditStep, canRemoveStep, gapAt, placeNow, withStepAdded, withStepChanged, withStepRemoved } from './stepEdits';

const plan: KindStageStep = { id: 'plan', label: null, kind: 'stop' };
const code: KindStageStep = { id: 'code', label: null, kind: 'work' };
const signOff: KindStageStep = { id: 'sign_off', label: null, kind: 'stop' };
const mine: KindStageStep = { id: 'risks', label: 'Risks', kind: 'stop' };
const build: KindStage = {
  flow_agent: 'build', skill: { name: 'kickoff-ticket', state: 'ready', layer: 'built_in', source_name: null, replaced: [] },
  factory_skill: 'kickoff-ticket', steps: [plan, mine, code, signOff], slots: [1, 2, 3], rename_steps: [], remove_steps: [],
  steps_from_kind: true, steps_are_mine: true, steps_below: 'stage_skill', shared_kinds: 1, steps_invalid: false,
  steps_lock: null, skill_lock: null, send_back_to: 'build',
};
/* Build on the person's own copy of its skill, which renamed Code. */
const renamed: KindStageStep = { id: 'code', label: 'Implement', kind: 'work' };
const ownCopy: KindStage = { ...build, steps: [plan, renamed, signOff], rename_steps: ['code'] };

it("names who a step waits for: Auto answers Factory's own stops on Build, and never mine", () => {
  expect(build.steps.map(step => approvalOf(build, step))).toEqual(['person_or_auto', 'person', null, 'person_or_auto']);
  const start = { ...build, flow_agent: 'start_work' as const };
  expect(approvalOf(start, signOff)).toBe('person');
});

it('saves a plain space for any other space in a label', () => {
  expect(withStepAdded(build, 1, { label: '\u3000設計\u3000仕様\u00a0v2\t', waits: true })[1]).toEqual({ label: '設計 仕様 v2', waits: true });
  expect(withStepChanged(build, 'risks', { label: 'Risks\u2009first', waits: false }, '')[1]).toEqual({ id: 'risks', label: 'Risks first', waits: false });
  expect(withStepChanged(ownCopy, 'code', { label: 'Write\u00a0code ', waits: false }, 'Write code')[1]).toEqual({ id: 'code' });
});

it('keeps an open editor beside the step it was opened at, and closes it when its step goes', () => {
  const gap = gapAt(build, 2);
  expect(gap).toEqual({ before: 'code' });
  const more = { ...build, steps: [plan, mine, { ...mine, id: 'legal' }, code, signOff], slots: [1, 2, 3, 4] };
  expect(placeNow(more, gap)).toEqual(gap);
  /* Its neighbor went, so it takes the last place there is. */
  expect(placeNow(more, { before: 'gone' })).toEqual({ before: 'sign_off' });
  expect(placeNow(build, { step: 'risks' })).toEqual({ step: 'risks' });
  expect(placeNow({ ...build, steps: [plan, code, signOff], slots: [1, 2] }, { step: 'risks' })).toBeNull();
  expect(placeNow({ ...build, steps_lock: 'managed' }, gap)).toBeNull();
  expect(placeNow({ ...build, slots: [] }, gap)).toBeNull();
});

it("edits my steps, and Factory's only where the stage takes it", () => {
  expect(build.steps.map(step => canEditStep(build, step))).toEqual([false, true, false, false]);
  expect(ownCopy.steps.map(step => canEditStep(ownCopy, step))).toEqual([false, true, false]);
  expect(canRemoveStep(ownCopy, renamed)).toBe(false);
  expect(canRemoveStep({ ...ownCopy, remove_steps: ['code'] }, renamed)).toBe(true);
  expect(canEditStep({ ...build, steps_lock: 'managed' }, mine)).toBe(false);
});

it('sends the whole order, with a new step’s id left to the sidecar', () => {
  expect(withStepAdded(build, 2, { label: ' Bench ', waits: false })).toEqual([
    { id: 'plan' }, { id: 'risks', label: 'Risks', waits: true }, { label: 'Bench', waits: false }, { id: 'code' }, { id: 'sign_off' },
  ]);
  expect(withStepChanged(build, 'risks', { label: 'Risk check', waits: false }, '')[1]).toEqual({ id: 'risks', label: 'Risk check', waits: false });
  expect(withStepRemoved(build, 'risks')).toEqual([{ id: 'plan' }, { id: 'code' }, { id: 'sign_off' }]);
});

it("sends a renamed Factory step as work whatever the draft says, and as Factory's again under its own name", () => {
  expect(withStepChanged(ownCopy, 'code', { label: 'Write it', waits: true }, 'Code')[1]).toEqual({ id: 'code', label: 'Write it', waits: false });
  expect(withStepChanged(ownCopy, 'code', { label: ' Code ', waits: false }, 'Code')[1]).toEqual({ id: 'code' });
});
