import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

type AxeResults = Awaited<ReturnType<AxeBuilder['analyze']>>;

export interface AxeViolation {
  id: string;
  targets: AxeResults['violations'][number]['nodes'][number]['target'][];
}

/** Scans the parts of the page that `selectors` match for WCAG 2.0 and 2.1
 *  level A violations. Each violation keeps only its rule and the elements that
 *  break it, so a failed `toEqual([])` names both. */
export async function axeViolations(page: Page, ...selectors: string[]): Promise<AxeViolation[]> {
  let scan = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag21a']);
  for (const selector of selectors) scan = scan.include(selector);
  const { violations } = await scan.analyze();
  return violations.map(({ id, nodes }) => ({ id, targets: nodes.map(({ target }) => target) }));
}
