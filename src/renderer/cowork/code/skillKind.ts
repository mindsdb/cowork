import type { SkillLibraryItem } from './api';

type T = (key: string, values?: Record<string, unknown>) => string;

/* The words for a library item's kind, so a list in any namespace names it as
   Code mode's Skills Library does. A standard takes the name that Settings ›
   Standards and learning gives it, such as "Coding standards". */
export function kindLabel(item: Pick<SkillLibraryItem, 'kind' | 'standard'>, t: T): string {
  if (item.kind === 'standard' && item.standard) return t(`factory:standards.${item.standard}.title`);
  if (item.kind === 'instructions') return t('code:skills.kind.instructions');
  if (item.kind === 'workflow') return t('code:skills.kind.workflow');
  return t('code:skills.kind.skill');
}
