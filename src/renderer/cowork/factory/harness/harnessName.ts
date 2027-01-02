import { START_HARNESSES, isOneOf } from '../../../../shared/factory-contract';
import { harnessNameEntry } from './harnessOptions';

type Translate = (key: string, vars?: Record<string, unknown>) => string;

/*
 * The one name Factory shows for the harness an agent or a pick runs on, from
 * the harness menu's own entries in the `factory` catalog: "Claude ·
 * MindsHub", "Claude · your sign-in", "Codex · MindsHub", "Codex · your
 * sign-in" or "Anton". Claude Code with no launch path reads "Claude". A
 * harness this build doesn't name keeps its id, and no harness reads as null.
 * `t` may belong to any namespace.
 */
export function harnessName(t: Translate, harness: string | null | undefined, mode?: 'own_login' | 'mindshub' | null): string | null {
  if (!harness) return null;
  if (!isOneOf(START_HARNESSES, harness)) return harness;
  return t('harnessMenu.' + harnessNameEntry(harness, mode), { ns: 'factory' });
}
