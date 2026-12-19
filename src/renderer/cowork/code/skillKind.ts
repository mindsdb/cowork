import type { SkillLibraryItem } from './api';

type T = (key: string, values?: Record<string, unknown>) => string;

/* The word for a library item's kind, from the code namespace, so a list in
   any namespace names it as Code mode's Skills Library does. */
export function kindLabel(kind: SkillLibraryItem['kind'], t: T): string {
  if (kind === 'instructions') return t('code:skills.kind.instructions');
  if (kind === 'workflow') return t('code:skills.kind.workflow');
  return t('code:skills.kind.skill');
}
