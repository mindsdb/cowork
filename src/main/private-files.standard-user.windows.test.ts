/* The owner-only list and the removal of a grant below it, run by a local
 * standard account: one with no administrator rights, which holds only what
 * its own folders grant it, as most people run Cowork. The
 * windows-project-privacy job makes such an account, runs this file as that
 * account in a child process, and names the folder the cases work in
 * (`COWORK_STANDARD_USER_DIR`); it then reads the lists there itself. The
 * job's own account is elevated, so no other Windows case shows what a
 * standard account may do. Everywhere else these cases skip. */
import { execFileSync } from 'child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkPrivateTreeOnce, privateTreeMarkers, readWindowsOwners, restrictToOwnerOnWindows } from './private-files';

const workDir = process.env.COWORK_STANDARD_USER_DIR;

/* System32 tools by their full paths, as the app runs them. */
const SYSTEM32 = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
const ICACLS = path.win32.join(SYSTEM32, 'icacls.exe');
const WHOAMI = path.win32.join(SYSTEM32, 'whoami.exe');

const ADMINISTRATORS_SID = 'S-1-5-32-544';

/* LOCAL SERVICE: an account other than the user, Administrators and SYSTEM. */
const ANOTHER_ACCOUNT = '*S-1-5-19';

/* `entry`'s own list in SDDL, as `icacls /save` writes it after the entry's name. */
function listOf(entry: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-acl-test-'));
  try {
    const saved = path.join(dir, 'acl');
    execFileSync(ICACLS, [entry, '/save', saved, '/L', '/Q']);
    return fs.readFileSync(saved).toString('utf16le').split('\r\n')[1];
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* The SID each entry of the SDDL list `sddl` grants or denies, as SDDL writes it. */
function sidsOf(sddl: string): string[] {
  return [...sddl.matchAll(/\(([^()]*)\)/g)].map(([, entry]) => entry.split(';')[5]);
}

describe.skipIf(process.platform !== 'win32' || workDir === undefined)('as a standard account', () => {
  it('runs with no administrator rights', () => {
    expect(execFileSync(WHOAMI, ['/groups', '/fo', 'csv', '/nh'], { encoding: 'utf8' })).not.toContain(ADMINISTRATORS_SID);
  });

  it('replaces the private folder’s list whole, and removes a grant to another account placed on a file below it', { timeout: 60_000 }, async () => {
    const mindshub = path.join(workDir!, '.claude-mindshub');
    const config = path.join(mindshub, 'config');
    const settings = path.join(config, 'settings.json');
    fs.mkdirSync(config, { recursive: true });
    fs.mkdirSync(path.join(mindshub, 'tasks'));
    fs.writeFileSync(settings, '{}');
    execFileSync(ICACLS, [mindshub, '/grant', `${ANOTHER_ACCOUNT}:(OI)(CI)F`]);
    execFileSync(ICACLS, [settings, '/grant', `${ANOTHER_ACCOUNT}:R`]);

    const checkList = () => restrictToOwnerOnWindows(mindshub, {
      entries: ['config', 'tasks'],
      alsoRead: privateTreeMarkers(config),
      verifyList: true,
      deferMarker: true,
    });
    const listed = await checkList();
    expect(listed.recordChecked).toBeTypeOf('function');
    const tree = await checkPrivateTreeOnce(config, { ownershipRecorded: listed.ownershipRecorded, closedThisRun: listed.closedThisRun, markerOwners: listed.ownersAfterList });

    expect(tree).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
    listed.recordChecked?.();
    const next = await checkList();
    expect(next.closedThisRun).toBe(false);
    expect(next.recordChecked).toBeUndefined();
    const { user } = await readWindowsOwners([mindshub]);
    expect(listOf(mindshub)).toMatch(/^D:P(?:AI)?\(/);
    for (const entry of [mindshub, settings]) {
      const sids = sidsOf(listOf(entry));
      expect(sids).toContain(user);
      expect(sids.filter((sid) => !['SY', 'BA', user].includes(sid))).toEqual([]);
    }
    expect(fs.readFileSync(settings, 'utf8')).toBe('{}');
  });
});
