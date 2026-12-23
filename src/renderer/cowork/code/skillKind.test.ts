import { describe, expect, it } from 'vitest';

import type { StandardKind } from '../../../shared/factory-contract';
import { sharedTranslator } from '../../lib/i18n';
import type { SkillLibraryItem } from './api';
import { kindLabel } from './skillKind';

const KINDS: readonly (readonly [Pick<SkillLibraryItem, 'kind' | 'standard'>, string])[] = [
  [{ kind: 'skill' }, 'Skill'],
  [{ kind: 'instructions', standard: null }, 'Instructions'],
  [{ kind: 'workflow' }, 'Workflow'],
  [{ kind: 'standard', standard: 'coding' }, 'Coding standards'],
  [{ kind: 'standard', standard: 'writing' }, 'Writing register'],
  [{ kind: 'standard', standard: 'review' }, 'Review rules'],
  [{ kind: 'standard', standard: 'testing' as StandardKind }, 'Standard'],
];

describe('kindLabel', () => {
  it.each(['code', 'factory'])('names each kind, and a standard by its own name, from the %s namespace', (namespace) => {
    const t = sharedTranslator(namespace);
    for (const [item, label] of KINDS) expect(kindLabel(item, t)).toBe(label);
  });
});
