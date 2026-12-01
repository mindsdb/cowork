import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/* writeEnvFileAtomic is the atomic, lock-tolerant private writer. Stub it so
 * we can drive the "write still fails after retries" path deterministically.
 * The dotenv's own read is the real one. */
const writeEnvFileAtomic = vi.hoisted(() => vi.fn());
vi.mock('./private-files', async (importOriginal) => ({
  readOwnTextFileSync: (await importOriginal<typeof import('./private-files')>()).readOwnTextFileSync,
  writeEnvFileAtomic,
}));

import { scrubEnvCredentials, LOGOUT_ENV_KEYS } from './logout-env';
import { writeUsageEventsPref } from './analytics-env';

const KEYS = ['ANTON_ANTHROPIC_API_KEY', 'ANTON_OPENAI_API_KEY'];

describe('scrubEnvCredentials (ENG-1206)', () => {
  let dir: string;
  let envPath: string;

  beforeEach(() => {
    writeEnvFileAtomic.mockReset().mockResolvedValue(undefined);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logout-env-'));
    envPath = path.join(dir, '.env');
    for (const k of KEYS) process.env[k] = 'secret';
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    for (const k of KEYS) delete process.env[k];
  });

  it('scrubs the latest dotenv when a preference write is retrying', async () => {
    fs.writeFileSync(envPath, 'ANTON_OPENAI_API_KEY=test\n');
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    writeEnvFileAtomic.mockImplementationOnce(async (file, content) => {
      await held;
      fs.writeFileSync(file, content);
    }).mockImplementation(async (file, content) => { fs.writeFileSync(file, content); });

    const preference = writeUsageEventsPref(envPath, false);
    const logout = scrubEnvCredentials(envPath, KEYS);
    expect(writeEnvFileAtomic).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([preference, logout]);
    expect(fs.readFileSync(envPath, 'utf8').trim()).toBe('COWORK_USAGE_EVENTS=false');
  });

  it('runs a queued edit even if the previous write fails', async () => {
    writeEnvFileAtomic.mockRejectedValueOnce(new Error('failed to replace'));
    const failed = writeUsageEventsPref(envPath, false);
    const next = writeUsageEventsPref(envPath, true);
    await expect(failed).rejects.toThrow('failed to replace');
    await expect(next).resolves.toBeUndefined();
    expect(writeEnvFileAtomic).toHaveBeenCalledTimes(2);
  });

  it('rewrites the .env without the credential keys and clears process.env', async () => {
    fs.writeFileSync(envPath, [
      'ANTON_ANTHROPIC_API_KEY=sk-1',
      'ANTON_TERMS_CONSENT=1',
      'ANTON_OPENAI_API_KEY=sk-2',
    ].join('\n'));

    await scrubEnvCredentials(envPath, KEYS);

    // Non-credential lines survive; credential lines are stripped.
    expect(writeEnvFileAtomic).toHaveBeenCalledWith(envPath, 'ANTON_TERMS_CONSENT=1');
    for (const k of KEYS) expect(process.env[k]).toBeUndefined();
  });

  // A write that never lands surfaces as a rejection (so the caller can observe
  // it) — but process.env is still scrubbed via `finally`. The logout handler
  // treats this as best-effort and presses on: since ENG-941 the DB, not the
  // .env, is authoritative for sign-out, so a failed scrub is not a failed
  // sign-out — it only leaves stale keys for the standalone anton CLI.
  it('rejects when the atomic write fails, but still clears process.env', async () => {
    fs.writeFileSync(envPath, 'ANTON_ANTHROPIC_API_KEY=sk-1');
    writeEnvFileAtomic.mockRejectedValue(new Error('EPERM: operation not permitted'));

    await expect(scrubEnvCredentials(envPath, KEYS)).rejects.toThrow('EPERM');
    for (const k of KEYS) expect(process.env[k]).toBeUndefined();
  });

  it('clears process.env even when no .env file exists (no write attempted)', async () => {
    await scrubEnvCredentials(path.join(dir, 'missing.env'), KEYS);

    expect(writeEnvFileAtomic).not.toHaveBeenCalled();
    for (const k of KEYS) expect(process.env[k]).toBeUndefined();
  });

  // The one-time migration off a minted device key reads
  // `ANTON_MINDS_API_KEY` out of this file to decide whether it has already
  // run, and signing out is what clears it. If the scrub misses the line the
  // migration fires again on the next launch, and on every launch after that,
  // signing the user out each time.
  it('strips the line the boot migration uses as its marker, so it runs once', async () => {
    fs.writeFileSync(envPath, [
      'ANTON_MINDS_API_KEY=mdb_minted_by_an_older_build',
      'ANTON_TERMS_CONSENT=true',
    ].join('\n'));

    await scrubEnvCredentials(envPath);

    const written = writeEnvFileAtomic.mock.calls[0][1] as string;
    expect(written).not.toContain('ANTON_MINDS_API_KEY');
    // The consent line is what keeps the re-signed-in user out of the terms
    // step, so the migration must not take it with the credential.
    expect(written).toContain('ANTON_TERMS_CONSENT=true');
  });

  it('defaults to the canonical LOGOUT_ENV_KEYS list', () => {
    expect(LOGOUT_ENV_KEYS).toContain('ANTON_ANTHROPIC_API_KEY');
    expect(LOGOUT_ENV_KEYS).toContain('ANTON_MINDS_API_KEY');
    // Models are deliberately preserved (ENG-739).
    expect(LOGOUT_ENV_KEYS).not.toContain('ANTON_PLANNING_MODEL');
    expect(LOGOUT_ENV_KEYS).not.toContain('ANTON_CODING_MODEL');
    expect(LOGOUT_ENV_KEYS).not.toContain('ANTON_IMAGE_MODEL');
  });
});
