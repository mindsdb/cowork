import { describe, expect, it } from 'vitest';

import { cn } from './cn';

describe('cn', () => {
  it('keeps text-13 beside a text colour', () => {
    expect(cn('text-13', 'text-ink')).toBe('text-13 text-ink');
    expect(cn('text-ink', 'text-13')).toBe('text-ink text-13');
  });

  it('lets a later font size replace text-13', () => {
    expect(cn('text-13', 'text-sm')).toBe('text-sm');
    expect(cn('text-sm', 'text-13')).toBe('text-13');
  });
});
