/* What adapting a Factory built-in sends to cowork-server's
   `POST /skills/{label}/adapt`, and how the editor starts the body for each
   form. The thin form's header line is mirrored by cowork-server's adapt
   route, which answers 422 to a thin body that doesn't start with it. */

import type { CoworkSkill, SkillAdaptForm } from './skillsStore';

/** The first line of a thin adaptation. Its body lists only the user's
 *  changes under this line, and the built-in's later fixes still reach it.
 *  cowork-server mirrors it as THIN_HEADER in cowork/services/skill_adaptation.py,
 *  and each side's test pins the same line. */
export const ADAPT_THIN_HEADER = 'Follow `replaced/built-in.md`, with these changes:';

/** Factory's packaged built-ins carry this prefix in the Skills library; the
 *  user's own version of one drops it. */
const FACTORY_PREFIX = 'cowork-factory:';

/** The name a built-in and the user's version of it share. */
export function builtinSkillName(label: string): string {
  return label.startsWith(FACTORY_PREFIX) ? label.slice(FACTORY_PREFIX.length) : label;
}

/** The body the adapt editor opens with: the header line and a blank line
 *  for the thin form, the built-in's whole text for a full copy. */
export function adaptStartBody(form: SkillAdaptForm, builtin: Pick<CoworkSkill, 'declarative'>): string {
  return form === 'thin' ? `${ADAPT_THIN_HEADER}\n\n` : builtin.declarative ?? '';
}
