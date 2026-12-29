/* What adapting a Factory built-in sends to cowork-server's
   `POST /skills/{label}/adapt`, and how the editor starts the body for each
   form. The thin form's header line is mirrored by cowork-server's adapt
   route, which answers 422 to a thin body that doesn't start with it.
   src/shared/factory-contract.test.ts checks the header, the forms, the
   states and the field names against the paired cowork-server checkout. */

import type { CoworkSkill } from './skillsStore';

/** How the caller's version holds the built-in: 'thin' follows it and lists
 *  only the caller's changes; 'copy' holds the whole text. cowork-server's
 *  AdaptedForm in cowork/schemas/skills.py, in its order. */
export const ADAPT_FORMS = ['thin', 'copy'] as const;
export type SkillAdaptForm = (typeof ADAPT_FORMS)[number];

/** Where the caller's version stands against the built-in now. A full copy
 *  goes to `update_available` when the built-in changes; a thin one, which
 *  already follows it, to `source_changed`. cowork-server's AdaptationState
 *  in cowork/schemas/skills.py, in its order. */
export const ADAPTATION_STATES = ['up_to_date', 'update_available', 'source_changed'] as const;
export type SkillAdaptationState = (typeof ADAPTATION_STATES)[number];

/** The first line of a thin adaptation. Its body lists only the user's
 *  changes under this line, and the built-in's later fixes still reach it.
 *  cowork-server mirrors it as THIN_HEADER in cowork/services/skill_adaptation.py,
 *  and each side's test pins the same line. */
export const ADAPT_THIN_HEADER = 'Follow `replaced/built-in.md`, with these changes:';

/** The first line of a thin adaptation of a team's skill, which follows the
 *  team's SKILL.md that Factory's bundle puts beside yours as
 *  `replaced/team.md`. cowork-server mirrors it as TEAM_THIN_HEADER in
 *  cowork/services/skill_adaptation.py. */
export const ADAPT_TEAM_THIN_HEADER = 'Follow `replaced/team.md`, with these changes:';

/** What an adaptation follows: a Factory built-in, or a team's skill from a
 *  Git URL source in Code's Skills Library. */
export type SkillAdaptOrigin = 'built-in' | 'team';

/** The thin form's first line for what the adaptation follows. */
export function adaptThinHeader(origin: SkillAdaptOrigin): string {
  return origin === 'team' ? ADAPT_TEAM_THIN_HEADER : ADAPT_THIN_HEADER;
}

/** cowork-server's refusal of a thin adaptation of a team skill whose
 *  SKILL.md claims no Factory skill's name: the adapt route's 422 carries it
 *  as its detail and in X-MindsHub-Error-Code (ADAPT_FORM_UNAVAILABLE in
 *  cowork/services/skill_adaptation.py). */
export const ADAPT_FORM_UNAVAILABLE = 'adapt_form_unavailable';

/** The adapt routes' refusals of a change to a person's copy of a team's
 *  skill, each with the statuses it answers. The routes send the code in
 *  X-MindsHub-Error-Code. cowork-server mirrors the codes as its AdaptRefusal
 *  StrEnum in cowork/services/skill_adaptation.py, and
 *  src/shared/factory-contract.test.ts checks them against a paired
 *  cowork-server checkout.
 *  - adapt_form_unavailable: a thin version of a skill that claims no
 *    Factory skill's name.
 *  - team_skill_mismatch: the team skill's name isn't the name adapted.
 *  - team_name_unusable: no skill in Skills may take the team skill's name.
 *  - team_skill_not_found: no team skill has that item id, or its source no
 *    longer holds it (404 on Adapt, 409 on Keep mine and the update view).
 *  - team_skill_unavailable: 409 when the source's clone is gone; 503 while
 *    an Apply moves the clone, or when the catalog or the skill can't be read.
 *  - team_skill_invalid: the team's SKILL.md isn't text Cowork can read, or
 *    has no frontmatter, or a full copy meets a file whose path it can't
 *    take, which the sidecar's detail names.
 *  - team_skill_too_large: the team skill's folder passes a cap a full copy
 *    holds (its bytes or its file count).
 *  - skill_name_taken: Skills already holds a skill of that name. */
export const ADAPT_REFUSAL_STATUSES = {
  [ADAPT_FORM_UNAVAILABLE]: [422],
  team_skill_mismatch: [422],
  team_name_unusable: [422],
  team_skill_not_found: [404, 409],
  team_skill_unavailable: [409, 503],
  team_skill_invalid: [422],
  team_skill_too_large: [422],
  skill_name_taken: [409],
} as const satisfies Record<string, readonly number[]>;

export type SkillAdaptRefusal = keyof typeof ADAPT_REFUSAL_STATUSES;

/** The library namespace's key for the sentence of a team skill whose
 *  source's clone is gone (team_skill_unavailable, 409), which the person
 *  reconnects in Project settings. */
export const TEAM_SKILL_GONE_KEY = 'skills.adapt.refusal.team_skill_gone';

/** The library namespace's key for an adapt refusal's sentence, from the
 *  failed request's code and status (api.js's responseError), or null for
 *  any other failure, which shows its own message. team_skill_unavailable
 *  says one thing for a clone that's gone and another for a wait. */
export function adaptRefusalKey(code: string | null | undefined, status: number | undefined): string | null {
  if (typeof code !== 'string' || !Object.hasOwn(ADAPT_REFUSAL_STATUSES, code)) return null;
  if (code === 'team_skill_unavailable') {
    return status === 409 ? TEAM_SKILL_GONE_KEY : 'skills.adapt.refusal.team_skill_busy';
  }
  return `skills.adapt.refusal.${code}`;
}

/** The ADAPTED_FROM prefix of an adaptation of a team's skill,
 *  `team:<source id>@<revision>`. */
const TEAM_ADAPTED_FROM_PREFIX = 'team:';

/** What a user's adapted skill follows, from its recorded `adaptedFrom`. */
export function adaptationOrigin(adaptedFrom: string | null | undefined): SkillAdaptOrigin {
  return adaptedFrom?.startsWith(TEAM_ADAPTED_FROM_PREFIX) ? 'team' : 'built-in';
}

/** Factory's packaged built-ins carry this prefix in the Skills library; the
 *  user's own version of one drops it. cowork-server names it
 *  FACTORY_CATALOG_PREFIX in cowork/services/skills.py. */
export const FACTORY_PREFIX = 'cowork-factory:';

/** The name a built-in and the user's version of it share. */
export function builtinSkillName(label: string): string {
  return label.startsWith(FACTORY_PREFIX) ? label.slice(FACTORY_PREFIX.length) : label;
}

/** A Factory built-in the caller can adapt, which offers Adapt where Edit
 *  would be. cowork-server sets `canAdapt` only on the caller's own copy of
 *  the built-in, under its bare name, while it is still as shipped. */
export function canAdaptSkill(skill: Pick<CoworkSkill, 'canAdapt'> | null | undefined): boolean {
  return skill?.canAdapt === true;
}

/** The body the adapt editor opens with: the header line and a blank line
 *  for the thin form, the built-in's or the team skill's whole text for a
 *  full copy. */
export function adaptStartBody(
  form: SkillAdaptForm, builtin: Pick<CoworkSkill, 'declarative'>, origin: SkillAdaptOrigin = 'built-in',
): string {
  return form === 'thin' ? `${adaptThinHeader(origin)}\n\n` : builtin.declarative ?? '';
}

/** Why cowork-server would refuse a thin body with 422, or null when it takes it. */
export type ThinBodyProblem = 'missing_header' | 'nothing_after_header';

/* The characters Python's str.strip() removes, which the server's check uses.
   JavaScript's `\s` differs: it holds U+FEFF and lacks U+001C to U+001F and U+0085. */
const PYTHON_SPACE = '\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const LEADING_SPACE = new RegExp(`^[${PYTHON_SPACE}]+`);
const TRAILING_SPACE = new RegExp(`[${PYTHON_SPACE}]+$`);
const NOT_SPACE = new RegExp(`[^${PYTHON_SPACE}]`);

/** cowork-server's thin rule: after a leading byte-order mark and leading
 *  whitespace, the first line, without its trailing whitespace or CR, is
 *  the origin's header (adaptThinHeader), and at least one line after it
 *  holds more than whitespace, unless the version changes one of Factory's
 *  settings (`changesSettings`). The server compares those with the shipped
 *  skill's and has the last word. */
export function thinBodyProblem(
  body: string, origin: SkillAdaptOrigin = 'built-in', { changesSettings = false }: { changesSettings?: boolean } = {},
): ThinBodyProblem | null {
  const text = body.replace(/^\ufeff/, '').replace(LEADING_SPACE, '');
  const newline = text.indexOf('\n');
  const first = newline === -1 ? text : text.slice(0, newline);
  if (first.replace(TRAILING_SPACE, '') !== adaptThinHeader(origin)) return 'missing_header';
  return changesSettings || newline !== -1 && NOT_SPACE.test(text.slice(newline + 1)) ? null : 'nothing_after_header';
}
