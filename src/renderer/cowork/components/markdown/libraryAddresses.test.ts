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

it('reads any other fragment as a heading slug, the way a Markdown file links its own headings', () => {
  expect(parseRelativeLibraryHref('setup.md#install')).toEqual({ path: 'setup.md', line: null, heading: 'doc-install' });
  expect(parseLibraryHref('#install', 'pg_setup')).toEqual({ pageId: 'pg_setup', line: null, heading: 'doc-install' });
  expect(parseLibraryHref('library:pg_setup#install')).toEqual({ pageId: 'pg_setup', line: null, heading: 'doc-install' });
  // Decoded once, as the heading's id holds the letters themselves.
  expect(parseRelativeLibraryHref('../Setup%20guide.md#caf%C3%A9--co')).toEqual({
    path: '../Setup%20guide.md', line: null, heading: 'doc-café--co',
  });
  expect(parseLibraryHref('#install-1', 'pg_setup')?.heading).toBe('doc-install-1');
  expect(parseLibraryHref('#l12', 'pg_setup')?.heading).toBe('doc-l12');
  // A line keeps its meaning.
  expect(parseRelativeLibraryHref('setup.md#L4')).toEqual({ path: 'setup.md', line: 4 });
});

/* rehype-slug gives "## Doc tools" the reader's id doc-doc-tools, and GitHub
   the slug doc-tools. */
it('reads a Markdown link\'s doc- fragment as a slug first, with the reader\'s id as written for a page that lacks that heading', () => {
  expect(parseRelativeLibraryHref('setup.md#doc-install')).toStrictEqual({
    path: 'setup.md', line: null, heading: 'doc-doc-install', fallbackHeading: 'doc-install',
  });
  expect(parseLibraryHref('#doc-tools', 'pg_setup')).toStrictEqual({
    pageId: 'pg_setup', line: null, heading: 'doc-doc-tools', fallbackHeading: 'doc-tools',
  });
  expect(parseLibraryHref('#doc-', 'pg_setup')).toStrictEqual({ pageId: 'pg_setup', line: null, heading: 'doc-doc-', fallbackHeading: 'doc-' });
  // A slug that doesn't start with "doc-" has no second reading.
  expect(parseLibraryHref('#tools', 'pg_setup')).toStrictEqual({ pageId: 'pg_setup', line: null, heading: 'doc-tools' });
});

it('reads a library: address\'s doc- fragment as the reader\'s id the app wrote, with no other reading', () => {
  expect(parseLibraryHref('library:pg_setup#doc-tools')).toStrictEqual({ pageId: 'pg_setup', line: null, heading: 'doc-tools' });
  expect(parseLibraryHref('library:pg_setup#doc-')).toStrictEqual({ pageId: 'pg_setup', line: null, heading: 'doc-' });
});

it('names a heading the page then lacks for a fragment with characters no slug holds, and nothing for whitespace, "#" or a bad escape', () => {
  for (const [fragment, heading] of [['Install', 'doc-Install'], ['a.b', 'doc-a.b'], ['a:b', 'doc-a:b'], ['a%22b', 'doc-a"b'],
    ['100%25', 'doc-100%'], ['L12-L20', 'doc-L12-L20']]) {
    expect(parseRelativeLibraryHref('setup.md#' + fragment)?.heading).toBe(heading);
    expect(parseLibraryHref('#' + fragment, 'pg_setup')?.heading).toBe(heading);
  }
  for (const fragment of ['', 'two%20words', 'a%09b', 'a%0Ab', 'a%23b', '%FF', '%E2%82']) {
    expect(parseRelativeLibraryHref('setup.md#' + fragment)).toBeNull();
    expect(parseLibraryHref('#' + fragment, 'pg_setup')).toBeNull();
    expect(parseLibraryHref('library:pg_setup#' + fragment)).toBeNull();
  }
});

it('reads a tray send’s thread address, and keeps line and heading addresses as they were', () => {
  const page = 'pg_' + '0123456789abcdef'.repeat(2);
  const send = 'snd_' + 'fedcba9876543210'.repeat(2);
  expect(parseLibraryHref(`library:${page}#${send}`)).toEqual({ pageId: page, line: null, sendId: send });
  expect(parseLibraryHref('#' + send, page)).toEqual({ pageId: page, line: null, sendId: send });
  // Only a send's exact id is a send. A fragment near one is a heading slug, as any other fragment is.
  for (const fragment of ['snd_x', 'snd_' + 'A'.repeat(32), 'snd_' + 'a'.repeat(31), 'snd_' + 'a'.repeat(33)]) {
    expect(parseLibraryHref(`library:${page}#${fragment}`)).toStrictEqual({ pageId: page, line: null, heading: 'doc-' + fragment });
  }
  expect(parseLibraryHref(`library:${page}#L12`)).toEqual({ pageId: page, line: 12 });
  expect(parseLibraryHref(`library:${page}#doc-cause`)).toEqual({ pageId: page, line: null, heading: 'doc-cause' });
  expect(parseLibraryHref(`library:${page}`)).toEqual({ pageId: page, line: null });
});
