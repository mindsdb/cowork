import { describe, expect, it } from 'vitest';

import { isRelativeSource, relativePageTarget, resolveLibraryPath } from './relativePage';

const ID = 'pg_0123456789abcdef0123456789abcdef';
const SOURCE = 'findings/2026-12-03-trace-pg_ffffffffffffffffffffffffffffffff.md';

describe('relativePageTarget', () => {
  it.each([
    ['a page in another kind folder', `../plan/2026-12-03-linked-${ID}.md`, 'plan/2026-12-03-linked-' + ID + '.md'],
    ['a page beside the source', `2026-12-03-linked-${ID}.md`, 'findings/2026-12-03-linked-' + ID + '.md'],
    ['a page named through ./', `./2026-12-03-linked-${ID}.md`, 'findings/2026-12-03-linked-' + ID + '.md'],
    ['an encoded name', `../plan/2026-12-03-a%20b-${ID}.md`, 'plan/2026-12-03-a b-' + ID + '.md'],
  ])('resolves %s to its id and stored path', (_label, href, path) => {
    expect(relativePageTarget(SOURCE, href)).toEqual({ id: ID, path });
  });

  it.each([
    ['an empty link', ''],
    ['a root path', `/plan/2026-12-03-linked-${ID}.md`],
    ['a scheme', `https://example.com/2026-12-03-linked-${ID}.md`],
    ['a climb past the project folder', `../../plan/2026-12-03-linked-${ID}.md`],
    ['an encoded separator', `..%2fplan%2f2026-12-03-linked-${ID}.md`],
    ['an encoded backslash', `..%5c2026-12-03-linked-${ID}.md`],
    ['a control character', `../plan/2026-12-03-linked-${ID}%00.md`],
    ['a segment that does not decode', `../plan%zz/2026-12-03-linked-${ID}.md`],
    ['a file that is not a page', '../plan/notes.md'],
    ['a page name followed by a dot segment', `../plan/2026-12-03-linked-${ID}.md/.`],
    ['a page name followed by a slash', `../plan/2026-12-03-linked-${ID}.md/`],
  ])('refuses %s', (_label, href) => {
    expect(relativePageTarget(SOURCE, href)).toBeNull();
  });
});

describe('isRelativeSource', () => {
  it.each(['x.png', './x.png', '../images/x.png', '%2e%2e/x.png', 'images/run:42.png'])('keeps %s', (href) => {
    expect(isRelativeSource(href)).toBe(true);
  });

  it.each([
    ['an empty source', ''],
    ['a scheme', 'https://example.com/x.png'],
    ['an upper-case scheme', 'HTTP://127.0.0.1:26866/x'],
    ['a scheme without slashes', 'library:pg_1'],
    ['a root path', '/etc/hosts'],
    ['a protocol-relative URL', '//127.0.0.1:26866/x'],
    ['a leading backslash', '\\\\host\\share\\x.png'],
  ])('refuses %s', (_label, href) => {
    expect(isRelativeSource(href)).toBe(false);
  });
});

describe('resolveLibraryPath', () => {
  it('keeps the last segment as written, so a caller can tell a file from a folder', () => {
    expect(resolveLibraryPath(SOURCE, '../images/')).toEqual({ parts: ['images'], last: '' });
    expect(resolveLibraryPath(SOURCE, '../images/..')).toEqual({ parts: [], last: '..' });
    expect(resolveLibraryPath(SOURCE, '../images/x.png')).toEqual({ parts: ['images', 'x.png'], last: 'x.png' });
  });

  it('decodes each segment once, so a doubly encoded dot pair stays a literal name', () => {
    expect(resolveLibraryPath(SOURCE, '%252e%252e/x.png')).toEqual({ parts: ['findings', '%2e%2e', 'x.png'], last: 'x.png' });
  });
});
