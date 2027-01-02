/*
 * How a rule card's items are counted and worded: rules, lessons and
 * repository facts apart, as one phrase in the reader's language, such as
 * "2 rules, 1 lesson, and 1 fact".
 */
import type { RuleItem } from './types';

/** A repository fact, a lesson, or a rule; a profile line counts as a rule. */
export type RuleItemKind = 'rule' | 'lesson' | 'fact';

export function ruleItemKind(rule: Pick<RuleItem, 'scope' | 'slot'>): RuleItemKind {
  if (rule.scope === 'repository') return 'fact';
  return rule.slot === 'lessons' ? 'lesson' : 'rule';
}

export interface RuleItemCounts {
  rules: number;
  lessons: number;
  facts: number;
}

export const NO_RULE_ITEMS: RuleItemCounts = { rules: 0, lessons: 0, facts: 0 };

const COUNT_OF: Record<RuleItemKind, keyof RuleItemCounts> = { rule: 'rules', lesson: 'lessons', fact: 'facts' };

/** `counts` with `items` added to it. */
export function addRuleItems(counts: RuleItemCounts, items: readonly Pick<RuleItem, 'scope' | 'slot'>[]): RuleItemCounts {
  const next = { ...counts };
  for (const item of items) next[COUNT_OF[ruleItemKind(item)]] += 1;
  return next;
}

export function ruleItemTotal(counts: RuleItemCounts): number {
  return counts.rules + counts.lessons + counts.facts;
}

type Translate = (key: string, vars?: Record<string, unknown>) => string;

const PHRASE_KEYS: readonly [keyof RuleItemCounts, string][] = [
  ['rules', 'rules.itemRules'], ['lessons', 'rules.itemLessons'], ['facts', 'rules.itemFacts'],
];

/** "2 rules and 1 lesson" from the `factoryInbox` translator; null with nothing to count. */
export function ruleItemsPhrase(t: Translate, counts: RuleItemCounts, locale: string): string | null {
  const parts = PHRASE_KEYS.filter(([kind]) => counts[kind] > 0).map(([kind, key]) => t(key, { count: counts[kind] }));
  return parts.length ? new Intl.ListFormat(locale, { type: 'conjunction' }).format(parts) : null;
}
