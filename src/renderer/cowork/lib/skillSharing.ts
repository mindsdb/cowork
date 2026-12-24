/* "Who can use it" on a person's own skill: only them, or everyone read-only.
   cowork-server decides whether the choice exists at all. A skill carries
   `capabilities.canShare`, and the skills list carries a top-level
   `canShare` for a skill that doesn't exist yet. Only a deployment where
   each person keeps their own skills grants either one. Hosted Cowork, the
   desktop app and a deployment whose skills everyone already shares never
   do, so the control never shows there. */

import { canUseSharedResource } from './sharedResourceAccess';
import i18n from '../../lib/i18n';
import type { CoworkSkill } from './skillsStore';

type Skill = Pick<CoworkSkill, 'shared' | 'capabilities'> | null | undefined;

const tr = (key: string) => i18n.t(`messages.skillSharing.${key}`, { ns: 'projects' });

export const skillSharingLabel = () => tr('label');

export const SKILL_SHARING_PRIVATE = 'private';
export const SKILL_SHARING_EVERYONE = 'everyone';

export const SKILL_SHARING_OPTIONS = [
  { value: SKILL_SHARING_PRIVATE, label: 'Only me', description: 'Only you see and use it.' },
  {
    value: SKILL_SHARING_EVERYONE,
    label: 'Everyone (read-only)',
    description: 'Everyone here can use it. Only you can change it.',
  },
];

/* The same options in the reader's language, for rendering. */
export const skillSharingOptions = () => [
  { value: SKILL_SHARING_PRIVATE, label: tr('private.label'), description: tr('private.description') },
  { value: SKILL_SHARING_EVERYONE, label: tr('everyone.label'), description: tr('everyone.description') },
];

export const skillSharingCreateHint = () => tr('createHint');

/* Deliberately not canUseSharedResource: that helper grants a missing key on
   the desktop, which would show the control against a server with no
   sharing route. A missing `canShare` is false on every build. */
export function canShareSkill(skill: Skill) {
  return skill?.capabilities?.canShare === true;
}

/* Whether a skill is shared with everyone. Only an explicit `shared: true`
   counts, the same rule the Shared badge, the hint and the note all follow. */
export function isSharedSkill(skill: Skill) {
  return skill?.shared === true;
}

/* The control's value for a skill. */
export function sharingValue(skill: Skill) {
  return isSharedSkill(skill) ? SKILL_SHARING_EVERYONE : SKILL_SHARING_PRIVATE;
}

/* The `shared` flag the API takes for a control value. */
export function sharedFromValue(value: string) {
  return value === SKILL_SHARING_EVERYONE;
}

/* The caller's own skill that others use: `shared: true` with the edit
   capability granted, since cowork-server grants a shared skill's capabilities
   only to its creator (_skill_response in cowork/api/v1/endpoints/skills.py).
   Others read the creator's copy live, `enabled` included (shared_turn_skills
   in cowork/services/skills.py), so the creator's switch and Remove reach
   them too. */
export function isOwnSharedSkill(skill: Skill) {
  return isSharedSkill(skill) && canUseSharedResource(skill, 'canEdit');
}
