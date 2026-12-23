import { isOneOf, STANDARD_KINDS } from '../../../shared/factory-contract';
import type { SkillLibraryItem } from './api';

type T = (key: string, values?: Record<string, unknown>) => string;

/* Where a team source keeps its standards, as cowork-server's
   TEAM_STANDARD_FILES names them. */
export const STANDARD_PATHS: ReadonlySet<string> = new Set([
  'standards/coding-standards.md', 'standards/writing-register.md', 'standards/review-rules.md',
]);

/* The words for a library item's kind, so a list in any namespace names it as
   Code mode's Skills Library does. A standard takes the name that Settings ›
   Standards and learning gives it, such as "Coding standards", and one this
   build doesn't know, from a newer server, reads "Standard". */
export function kindLabel(item: Pick<SkillLibraryItem, 'kind' | 'standard'>, t: T): string {
  if (item.kind === 'standard') {
    return isOneOf(STANDARD_KINDS, item.standard) ? t(`factory:standards.${item.standard}.title`) : t('code:skills.kind.standard');
  }
  if (item.kind === 'instructions') return t('code:skills.kind.instructions');
  if (item.kind === 'workflow') return t('code:skills.kind.workflow');
  return t('code:skills.kind.skill');
}
