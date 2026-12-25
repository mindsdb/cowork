import { describe, expect, it } from 'vitest';

import { isRelativeSource, namesPageFile, pagePathKey, relativePageTarget, resolveLibraryPath, samePagePath } from './relativePage';

/* The sidecar's library_read follows a page's links by the same rule, and
   its tests carry the same cases: cowork-server's
   tests/factory/test_library_links.py. A case added here belongs there too,
   but for a link to an image: only the window opens one. */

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

  /* A file the listing found in a project's own Library folder keeps its own
     name, at any depth, so the link names its path and no id. */
  it.each([
    ['a file beside the source', 'notes.md', 'findings/notes.md'],
    ['a file in another folder', '../plan/notes.md', 'plan/notes.md'],
    ['a nested file with an encoded space', '../design/2026/Session%20store.md', 'design/2026/Session store.md'],
    ['a file whose name ends in .MD', '../README.MD', 'README.MD'],
    ['a path with empty and dot segments', '..//plan/./notes.md', 'plan/notes.md'],
    ['an encoded dot pair', '%2e%2e/plan/notes.md', 'plan/notes.md'],
    ['an encoded accented name', 'r%C3%A9sum%C3%A9.md', 'findings/r\u00e9sum\u00e9.md'],
  ])('resolves %s to its stored path alone', (_label, href, path) => {
    expect(relativePageTarget(SOURCE, href)).toEqual({ id: null, path });
  });

  it.each([
    ['a PNG beside the source', 'login.png', 'findings/login.png'],
    ['an image in another folder, its name in capitals', '../shots/Login%20page.PNG', 'shots/Login page.PNG'],
    ['a JPEG', '../shots/login.jpg', 'shots/login.jpg'],
    ['a JPEG by its long suffix', '../shots/login.jpeg', 'shots/login.jpeg'],
    ['a GIF', '../shots/login.gif', 'shots/login.gif'],
    ['a WebP', '../shots/login.webp', 'shots/login.webp'],
  ])('resolves %s to its stored path, as the Library lists it', (_label, href, path) => {
    expect(relativePageTarget(SOURCE, href)).toEqual({ id: null, path });
    expect(namesPageFile(href)).toBe(true);
  });

  it('resolves a link from a nested folder page against its own folder', () => {
    expect(relativePageTarget('archive/2025/q4/n9.md', '../../2026/n1.md')).toEqual({ id: null, path: 'archive/2026/n1.md' });
    expect(relativePageTarget('archive/2025/q4/n9.md', `../../../findings/x-${ID}.md`)).toEqual({ id: ID, path: `findings/x-${ID}.md` });
    expect(relativePageTarget('archive/2025/q4/n9.md', '../../../../n1.md')).toBeNull();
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
    ['a file the Library doesn\'t list', '../plan/notes.txt'],
    ['an image of a type the Library doesn\'t list', '../plan/logo.svg'],
    ['a folder', '../plan/'],
    ['a page name followed by a dot segment', `../plan/2026-12-03-linked-${ID}.md/.`],
    ['a page name followed by a slash', `../plan/2026-12-03-linked-${ID}.md/`],
    ['a page name followed by a dot pair', '../plan/notes.md/..'],
    ['a protocol-relative URL', '//host/notes.md'],
    ['a leading backslash', '\\notes.md'],
    ['a scheme without slashes', 'file:notes.md'],
    ['a backslash inside the path', 'plan\\notes.md'],
    ['a C1 control character', '../plan/notes%C2%85.md'],
    ['a short escape', '../plan/notes%2.md'],
    ['bytes that are not UTF-8', '../plan/%ff.md'],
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

/* Each key as the sidecar's path_key (cowork/factory/library_contracts.py)
   makes it from the same path. */
describe('pagePathKey', () => {
  it.each([
    ['Reports/R\u00c9SUM\u00c9.md', 'reports/r\u00e9sum\u00e9.md'],
    ['reports/Re\u0301sume\u0301.md', 'reports/r\u00e9sum\u00e9.md'],
    ['Notes/Stra\u00dfe.md', 'notes/strasse.md'],
    ['NOTES/STRA\u1e9eE.md', 'notes/strasse.md'],
    ['notes/\u0131.md', 'notes/\u0131.md'],
    ['notes/I.md', 'notes/i.md'],
    ['Notes/\u039f\u0394\u039f\u03a3.md', 'notes/\u03bf\u03b4\u03bf\u03c3.md'],
    ['notes/\u03bf\u03b4\u03bf\u03c2.md', 'notes/\u03bf\u03b4\u03bf\u03c3.md'],
    ['notes/\uab70.md', 'notes/\u13a0.md'],
    ['Q4 Review/\ufb01le.MD', 'q4 review/file.md'],
  ])('keys %s as %s', (path, key) => {
    expect(pagePathKey(path)).toBe(key);
  });
});

describe('samePagePath', () => {
  it('matches a name in any case and either Unicode normalization, as the sidecar\'s path_key keys it', () => {
    expect(samePagePath('reports/Re\u0301sume\u0301.md', 'reports/R\u00e9sum\u00e9.md')).toBe(true);
    expect(samePagePath('reports/notes.md', 'Reports/NOTES.md')).toBe(true);
    expect(samePagePath('reports/notes.md', 'reports/n\u00f6tes.md')).toBe(false);
  });
});
