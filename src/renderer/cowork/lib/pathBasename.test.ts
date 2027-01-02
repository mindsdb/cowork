import { expect, it } from 'vitest';
import { pathBasename } from './pathBasename';

it('reads the last part of a path, ignoring trailing separators', () => {
  expect(pathBasename('/Users/me/Projects/api')).toBe('api');
  expect(pathBasename('/tmp/')).toBe('tmp');
  expect(pathBasename('C:\\work\\api')).toBe('api');
  // A backslash splits even on macOS, where it can be part of a folder's name.
  expect(pathBasename('/Users/me/a\\b')).toBe('b');
  expect(pathBasename('/bin/zsh')).toBe('zsh');
  expect(pathBasename('/')).toBe('/');
  expect(pathBasename('notes.md')).toBe('notes.md');
  expect(pathBasename('')).toBe('');
});
