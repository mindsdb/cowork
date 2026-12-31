import { describe, expect, it } from 'vitest';
import { mergeBase, wholeTextClash, type KnownVersions } from './mergeBase';
import type { PageVersion } from './pages';

/* A listed version saved from `base`, as the sidecar lists it. */
function saved(version: number, base: number | null): PageVersion {
  return {
    page_id: 'pg_1', version, sha256: 'sha-' + version, base_version: base,
    actor: { kind: 'session', id: 'build-12a' }, summary: null, restored_from: null, created_at: '2026-12-08T09:00:00Z',
  };
}

/* Versions 1 to `head`, each saved from the one before, newest first. */
function line(head: number): PageVersion[] {
  return Array.from({ length: head }, (_, index) => saved(head - index, head - index > 1 ? head - index - 1 : null));
}

/* What the window knows, with nothing in what a test leaves out. */
function known(facts: Partial<KnownVersions>): KnownVersions {
  return { joined: new Set(), ownParents: new Map(), ...facts };
}

describe('mergeBase', () => {
  it('answers the draft\'s base when the newer version builds on it', () => {
    const versions = [saved(6, 5), ...line(5)];
    expect(mergeBase(versions, 5, versions[0])).toBe(5);
  });

  it('answers the draft\'s base when the newer version builds on it through other versions', () => {
    const versions = [saved(8, 7), saved(7, 6), saved(6, 5), ...line(5)];
    expect(mergeBase(versions, 5, versions[0])).toBe(5);
  });

  it('answers the version before the user\'s own save when the newer version was saved from there', () => {
    /* The user's idle save made 6 from 5, and Build, which read 5, saved 7 from 5. */
    const versions = [saved(7, 5), saved(6, 5), ...line(5)];
    expect(mergeBase(versions, 6, versions[0])).toBe(5);
  });

  it('answers the version both builds on after the user\'s save raced Build\'s, and Build saves again from its own', () => {
    /* Build saved 6 from 5, the user's save made 7 from 5 and raced it, and Build saved 8 from its 6. */
    const versions = [saved(8, 6), saved(7, 5), saved(6, 5), ...line(5)];
    expect(mergeBase(versions, 7, versions[0])).toBe(5);
  });

  it('answers a restored draft\'s old base when the newer version descends from it', () => {
    expect(mergeBase(line(5), 3, line(5)[0])).toBe(3);
  });

  it('answers the draft\'s base when the list doesn\'t hold it, as long as the newer version names it', () => {
    expect(mergeBase([saved(6, 5)], 5, saved(6, 5))).toBe(5);
  });

  it('ends a chain at a base_version of null, and answers null when the two meet nowhere', () => {
    const versions = [saved(6, null), ...line(5)];
    expect(mergeBase(versions, 5, versions[0])).toBeNull();
  });

  it('ends a chain at a version the list doesn\'t hold, and answers null when the two meet nowhere', () => {
    /* Version 4 isn't listed, so neither chain reaches the other. */
    const versions = [saved(6, 4), saved(5, 3), saved(3, null)];
    expect(mergeBase(versions, 5, versions[0])).toBeNull();
  });

  it('ends at links that loop', () => {
    const versions = [saved(9, 8), saved(8, 7), saved(7, 8), saved(5, 4), saved(4, 5)];
    expect(mergeBase(versions, 5, versions[0])).toBeNull();
  });

  it('answers a version the window joined when the newer version was saved from it', () => {
    /* Build saved 6 from 5, the user's save made 7 from 5 and the window joined 6 into it. Build saved 8 from its 6. */
    const versions = [saved(8, 6), saved(7, 5), saved(6, 5), ...line(5)];
    expect(mergeBase(versions, 7, versions[0], known({ joined: new Set([6]) }))).toBe(6);
  });

  it('answers a version that a joined version builds on', () => {
    /* The window joined 7, which Build saved from its 6, and Build restored 6 and saved 9 from it. */
    const versions = [saved(9, 6), saved(8, 5), saved(7, 6), saved(6, 5), ...line(5)];
    expect(mergeBase(versions, 8, versions[0], known({ joined: new Set([7]) }))).toBe(6);
  });

  it('follows a save of this window that the list doesn\'t hold yet', () => {
    /* The window saved 7 from 5, and the list still ends at Build's 6. */
    const versions = [saved(6, 5), ...line(5)];
    expect(mergeBase(versions, 7, versions[0])).toBeNull();
    expect(mergeBase(versions, 7, versions[0], known({ ownParents: new Map([[7, 5]]) }))).toBe(5);
  });

  it('ends a chain at a save of this window whose parent it can\'t tell', () => {
    const versions = [saved(6, 5), ...line(5)];
    expect(mergeBase(versions, 7, versions[0], known({ ownParents: new Map([[7, null]]) }))).toBeNull();
  });

  it('takes the list\'s link where the list holds the version', () => {
    const versions = [saved(7, 6), saved(6, 5), ...line(5)];
    expect(mergeBase(versions, 7, saved(8, 5), known({ ownParents: new Map([[7, 4]]) }))).toBe(5);
  });
});

describe('wholeTextClash', () => {
  it('marks every line of each text, with or without a final line break, on an empty base', () => {
    expect(wholeTextClash('a\nb\n', 'x\r\ny\r\nz')).toEqual({ draft: { from: 1, to: 2 }, theirs: { from: 1, to: 3 }, base: '' });
  });

  it('marks an empty run before the first line of an empty text', () => {
    expect(wholeTextClash('', 'x\n')).toEqual({ draft: { from: 1, to: 0 }, theirs: { from: 1, to: 1 }, base: '' });
  });
});
