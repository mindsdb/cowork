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

it('reads a tray send’s thread address, and keeps line and heading addresses as they were', () => {
  const page = 'pg_' + '0123456789abcdef'.repeat(2);
  const send = 'snd_' + 'fedcba9876543210'.repeat(2);
  expect(parseLibraryHref(`library:${page}#${send}`)).toEqual({ pageId: page, line: null, sendId: send });
  expect(parseLibraryHref('#' + send, page)).toEqual({ pageId: page, line: null, sendId: send });
  for (const fragment of ['snd_x', 'snd_' + 'A'.repeat(32), 'snd_' + 'a'.repeat(31), 'snd_' + 'a'.repeat(33)]) {
    expect(parseLibraryHref(`library:${page}#${fragment}`)).toBeNull();
  }
  expect(parseLibraryHref(`library:${page}#L12`)).toEqual({ pageId: page, line: 12 });
  expect(parseLibraryHref(`library:${page}#doc-cause`)).toEqual({ pageId: page, line: null, heading: 'doc-cause' });
  expect(parseLibraryHref(`library:${page}`)).toEqual({ pageId: page, line: null });
});
