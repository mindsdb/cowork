import { expect, it } from 'vitest';
import { parseLibraryHref, parseRelativeLibraryHref } from './libraryAddresses';

it('accepts only representable line numbers for direct and relative Library addresses', () => {
  const largest = Number.MAX_SAFE_INTEGER;
  expect(parseLibraryHref('library:report#L' + largest)?.line).toBe(largest);
  expect(parseRelativeLibraryHref('report.md#L' + largest)?.line).toBe(largest);
  for (const value of [String(largest + 1), '9'.repeat(400)]) {
    expect(parseLibraryHref('library:report#L' + value)).toBeNull();
    expect(parseRelativeLibraryHref('report.md#L' + value)).toBeNull();
  }
});
