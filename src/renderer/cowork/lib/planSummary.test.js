import { describe, expect, it } from 'vitest';
import { planSummary } from './planSummary';

describe('planSummary (ENG-5492)', () => {
  it('reads the first line that says something, as plain text', () => {
    expect(planSummary('## Plan\n\n**Goal:** Rebuild the [landing page](https://x.y) in `MindsHub` style\n- step')).toBe('Rebuild the landing page in MindsHub style');
    expect(planSummary('- First, read the site\n- Then write it')).toBe('First, read the site');
    expect(planSummary('# A dark, editorial landing page')).toBe('A dark, editorial landing page');
  });

  it('is empty for nothing to say', () => {
    expect(planSummary('')).toBe('');
    expect(planSummary('## Plan\n\n---\n')).toBe('');
    expect(planSummary(null)).toBe('');
  });
});
