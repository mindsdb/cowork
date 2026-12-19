import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { orgStoreEnv } from '../account-data';
import { sidecarDatabasePath } from './sidecar-database';

describe('sidecarDatabasePath', () => {
  it('reads the organization store orgStoreEnv hands the sidecar', () => {
    /* A partitioned account root, so orgStoreEnv (the funnel's own resolver)
       moves org-b's stores into their subtree and sets DATABASE_URI. */
    const accountRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-db-account-'));
    try {
      fs.mkdirSync(path.join(accountRoot, 'orgs', 'org-a'), { recursive: true });
      const env = orgStoreEnv(accountRoot, 'org-b');
      expect(env.DATABASE_URI).toBeDefined();
      expect(sidecarDatabasePath(env)).toBe(path.join(accountRoot, 'orgs', 'org-b', 'cowork.db'));
    } finally {
      fs.rmSync(accountRoot, { recursive: true, force: true });
    }
  });

  it('prefers DATABASE_URI over COWORK_HOME, as the sidecar does', () => {
    expect(sidecarDatabasePath({
      DATABASE_URI: 'sqlite:////stores/org/cowork.db',
      COWORK_HOME: '/home/account',
    })).toBe('/stores/org/cowork.db');
  });

  it('uses COWORK_HOME when DATABASE_URI is unset', () => {
    expect(sidecarDatabasePath({ COWORK_HOME: '/Users/me/.cowork-dev' })).toBe('/Users/me/.cowork-dev/cowork.db');
  });

  it('falls back to the sidecar default home, ~/.cowork', () => {
    expect(sidecarDatabasePath({})).toBe(path.join(os.homedir(), '.cowork', 'cowork.db'));
    expect(sidecarDatabasePath({ COWORK_HOME: '' })).toBe(path.join(os.homedir(), '.cowork', 'cowork.db'));
  });

  it.each([
    ['another database', 'postgresql://db.internal/cowork'],
    ['an in-memory database', 'sqlite:///:memory:'],
    ['a relative path', 'sqlite:///cowork.db'],
    ['a query string', 'sqlite:////stores/cowork.db?mode=ro'],
    ['percent-escapes', 'sqlite:////stores/my%20data/cowork.db'],
    ['an empty value', ''],
  ])('names no file for %s', (_label, uri) => {
    expect(sidecarDatabasePath({ DATABASE_URI: uri })).toBeNull();
  });

  it('names no file for a relative COWORK_HOME', () => {
    expect(sidecarDatabasePath({ COWORK_HOME: '~/.cowork' })).toBeNull();
  });
});
