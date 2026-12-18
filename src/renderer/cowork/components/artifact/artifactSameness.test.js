import { describe, expect, it } from 'vitest';
import { isSameArtifact } from './artifactSameness';

const FULL = '0123456789abcdef0123456789abcdef';
const OTHER = 'fedcba9876543210fedcba9876543210';

describe('isSameArtifact', () => {
  it('is false when either side is missing', () => {
    expect(isSameArtifact(null, { id: FULL })).toBe(false);
    expect(isSameArtifact({ id: FULL }, undefined)).toBe(false);
  });

  it('matches a legacy chat card (8-character id + stableId) with the listed card', () => {
    expect(isSameArtifact({ id: '01234567', stableId: FULL, path: '/a/index.html' }, { id: FULL, path: '/b/index.html' })).toBe(true);
  });

  it('tells two identities apart even on the same path', () => {
    expect(isSameArtifact({ id: FULL, path: '/a' }, { id: OTHER, path: '/a' })).toBe(false);
  });

  it('falls back to the path when one side has no identity', () => {
    expect(isSameArtifact({ id: '01234567', path: '/a/index.html' }, { id: FULL, path: '/a/index.html' })).toBe(true);
    expect(isSameArtifact({ path: '/a/index.html' }, { path: '/b/index.html' })).toBe(false);
  });

  it('never matches two cards that both lack a path and an identity pair', () => {
    expect(isSameArtifact({ title: 'A' }, { title: 'B' })).toBe(false);
    expect(isSameArtifact({ id: FULL }, { title: 'B' })).toBe(false);
  });
});
