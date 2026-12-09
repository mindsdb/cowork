import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { codexHookFingerprint } from './codex-args';
import { codexTrustMarker } from './codex-trust';

describe('the trust marker', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'codex-trust-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const env = { CODEX_HOME: '/Users/me/.codex' };

  it('opens the trust step on the first Codex go, and not after it records the fingerprint', async () => {
    const marker = codexTrustMarker(join(root, 'cowork'), '/Users/me');
    const fingerprint = codexHookFingerprint('/Users/me/.cowork/accounts/a1');
    expect(await marker.trusted(env, fingerprint)).toBe(false);
    await marker.remember(env, fingerprint);
    expect(await marker.trusted(env, fingerprint)).toBe(true);
    expect((await stat(join(root, 'cowork', 'factory', 'codex-hook-trust.json'))).mode & 0o777).toBe(0o600);
  });

  it('opens it again for account A after account B trusted its own definitions', async () => {
    const marker = codexTrustMarker(join(root, 'cowork'), '/Users/me');
    const a = codexHookFingerprint('/Users/me/.cowork/accounts/a');
    const b = codexHookFingerprint('/Users/me/.cowork/accounts/b');
    await marker.remember(env, a);
    await marker.remember(env, b);
    expect(await marker.trusted(env, a)).toBe(false);
    expect(await marker.trusted(env, b)).toBe(true);
  });

  it('keys the marker on the Codex home, so another one opens the step', async () => {
    const marker = codexTrustMarker(join(root, 'cowork'), '/Users/me');
    const fingerprint = codexHookFingerprint('/Users/me/.cowork/accounts/a1');
    await marker.remember(env, fingerprint);
    expect(await marker.trusted({ CODEX_HOME: '/Users/me/other-codex' }, fingerprint)).toBe(false);
    /* With CODEX_HOME unset, ~/.codex is that same home. */
    expect(await marker.trusted({}, fingerprint)).toBe(true);
  });

  it('reads a marker it can’t parse as empty', async () => {
    const marker = codexTrustMarker(join(root, 'cowork'), '/Users/me');
    await marker.remember(env, 'x');
    await rm(join(root, 'cowork', 'factory', 'codex-hook-trust.json'));
    expect(await marker.trusted(env, 'x')).toBe(false);
    await marker.remember(env, 'x');
    expect(JSON.parse(await readFile(join(root, 'cowork', 'factory', 'codex-hook-trust.json'), 'utf8'))).toEqual({ '/Users/me/.codex': 'x' });
  });
});
