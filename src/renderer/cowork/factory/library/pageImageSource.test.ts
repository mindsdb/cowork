import { describe, expect, it } from 'vitest';

import { pageImageSource, pageImageUrl } from './pageImageSource';

const PAGE_ID = 'pg_0123456789abcdef0123456789abcdef';
const PAGE = `findings/2026-12-03-trace-${PAGE_ID}.md`;
const BASE = 'http://127.0.0.1:26866/api/v1';

/* The artifact draft loader's cases (draftImages.test.js), moved to a page
   that sits one folder below its project's Library folder: `..` reaches the
   project's other folders, and an escape starts at `../../`. */
describe('pageImageSource', () => {
  it.each([
    ['the page\'s own image folder', '../images/ci-trace.png', 'images/ci-trace.png'],
    ['a file beside the page', 'x.png', 'findings/x.png'],
    ['a file named through ./', './x.png', 'findings/x.png'],
    ['a file with a fragment', 'x.png#top', 'findings/x.png'],
    ['a file with a query', 'x.png?v=2', 'findings/x.png'],
    ['an encoded space', 'Revenue%20chart.png', 'findings/Revenue chart.png'],
    ['an encoded dot pair inside the project', '%2e%2e/images/x.png', 'images/x.png'],
    ['another folder of the project', '../other/secret.png', 'other/secret.png'],
    ['a doubly encoded dot pair, as a literal name', '%252e%252e/x.png', 'findings/%2e%2e/x.png'],
    ['full-width dots, as a literal name', '．．/x.png', 'findings/．．/x.png'],
  ])('loads %s', (_label, src, path) => {
    expect(pageImageSource(src, PAGE)).toEqual({ kind: 'file', path });
  });

  it.each([
    ['an https image', 'https://example.com/x.png'],
    ['an https image without slashes', 'https:example.com/x.png'],
  ])('shows %s as remote, which sends nothing', (_label, src) => {
    expect(pageImageSource(src, PAGE)).toEqual({ kind: 'remote' });
  });

  // Sanitize drops an image's src whose scheme isn't lower case, so the reader
  // never hands this one over and shows it as refused (LibraryImage.test.tsx).
  it('classifies an upper-case https source as remote', () => {
    expect(pageImageSource('HTTPS://example.com/x.png', PAGE)).toEqual({ kind: 'remote' });
  });

  it.each([
    ['an encoded separator', '..%2f..%2fcowork.db'],
    ['encoded dot pairs past the project', '%2e%2e/%2e%2e/cowork.db'],
    ['an encoded separator between dot pairs', '%2e%2e%2f%2e%2e%2fcowork.db'],
    ['a climb past the project', '../../x.png'],
    ['a climb into another page\'s route', '../../../pg_other/files/x.png'],
    ['an absolute path', '/etc/hosts'],
    ['a root path to a route', '/api/v1/settings/raw'],
    ['an encoded backslash', '..%5cother.png'],
    ['a backslash', '..\\other.png'],
    ['backslashes', '..\\other\\secret.png'],
    ['a leading backslash', '\\\\host\\share\\x.png'],
    ['a control character', 'x\u0000.png'],
    ['an encoded control character', '../images/a%00b.png'],
    ['a segment that does not decode', 'x%zz.png'],
    ['a dot', '.'],
    ['a dot pair', '..'],
    ['a folder', '../images/'],
    ['the page itself', `2026-12-03-trace-${PAGE_ID}.md`],
    ['an empty src', ''],
    ['a blank src', '   '],
    ['a fragment alone', '#top'],
    ['no src', undefined],
    ['a file: URL', 'file:///etc/hosts'],
    ['a data: URL', 'data:image/png;base64,AAAA'],
    ['a blob: URL', 'blob:http://127.0.0.1:26866/0b6f'],
    ['a javascript: URL', 'javascript:alert(1)'],
    ['a library: address', `library:${PAGE_ID}`],
    ['a loopback http URL', 'http://127.0.0.1:26866/api/v1/health'],
    ['an upper-case http URL', 'HTTP://127.0.0.1:26866/api/v1/health'],
    ['an http URL without slashes', 'http:127.0.0.1:26866/x'],
    ['a decimal loopback host', 'http://2130706433:26866/x'],
    ['a hex loopback host', 'http://0x7f000001:26866/x'],
    ['a short loopback host', 'http://127.1:26866/x'],
    ['localhost', 'http://localhost:26866/x'],
    ['an IPv6 loopback host', 'http://[::1]:26866/x'],
    ['an http image on another site', 'http://example.com/x.png'],
    ['a protocol-relative loopback URL', '//127.0.0.1:26866/api/v1/settings/raw'],
    ['a protocol-relative URL', '//example.com/x.png'],
  ])('refuses %s', (_label, src) => {
    expect(pageImageSource(src, PAGE)).toEqual({ kind: 'refused' });
  });

  /* A page the listing found in a project's own Library folder sits at its
     own path, at any depth, so its images resolve against its own folder: a
     top-level README.md's `..` leaves the Library folder, and a deep note's
     `../..` stays inside it. */
  it.each([
    ['README.md', 'logo.png', { kind: 'file', path: 'logo.png' }],
    ['README.md', '../logo.png', { kind: 'refused' }],
    ['reports/2026-12-04-login-flake.md', 'parser.png', { kind: 'file', path: 'reports/parser.png' }],
    ['archive/2025/q4/n9.md', '../../img/a.png', { kind: 'file', path: 'archive/img/a.png' }],
    ['archive/2025/q4/n9.md', '../../../../a.png', { kind: 'refused' }],
  ] as const)('resolves an image in the folder page %s named %s', (page, src, source) => {
    expect(pageImageSource(src, page)).toEqual(source);
  });
});

describe('pageImageUrl', () => {
  it('builds the page-file route on the API base', () => {
    expect(pageImageUrl(BASE, PAGE_ID, 'images/ci-trace.png'))
      .toBe(`${BASE}/factory/library/pages/${PAGE_ID}/files/images/ci-trace.png`);
  });

  it('encodes each segment, so a name never acts as a separator or a dot segment', () => {
    expect(pageImageUrl(BASE, PAGE_ID, 'findings/%2e%2e/a b?#.png'))
      .toBe(`${BASE}/factory/library/pages/${PAGE_ID}/files/findings/%252e%252e/a%20b%3F%23.png`);
  });

  it.each([
    ['an empty page id', '', 'images/x.png'],
    ['a page id of ..', '..', 'images/x.png'],
    ['a page id of .', '.', 'images/x.png'],
    ['an empty path', PAGE_ID, ''],
    ['a name holding a lone surrogate', PAGE_ID, 'findings/\ud800.png'],
  ])('refuses %s', (_label, pageId, path) => {
    expect(pageImageUrl(BASE, pageId, path)).toBeNull();
  });
});
