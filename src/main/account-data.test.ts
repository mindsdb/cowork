import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/* The real reader, except for the files a test names: there it fails as it
 * does where one owner read of a file in a Windows home outside the profile
 * fails while PowerShell runs, before the walk has checked the home. And the
 * real refusals, except for the folders a test names, whose judgment fails,
 * as a real path read that Windows denies fails it in a home another account
 * owns. */
const unread = vi.hoisted(() => new Set<string>());
const unjudged = vi.hoisted(() => new Set<string>());
/* The files whose reader runs as on Linux while each read of the mount table
 * fails (`tableUnread`), as one read fails with EMFILE where the process runs
 * out of descriptors, while every other check, a writer's included, reads it
 * as the host does. */
const tableUnread = vi.hoisted(() => ({ files: new Set<string>(), failing: false }));
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const readFileSync = ((...args: Parameters<typeof actual.readFileSync>) => {
    if (tableUnread.failing && args[0] === '/proc/self/mountinfo') throw Object.assign(new Error("EMFILE: too many open files, open '/proc/self/mountinfo'"), { code: 'EMFILE' });
    return actual.readFileSync(...args);
  }) as typeof actual.readFileSync;
  const mocked = { ...actual, readFileSync };
  return { ...mocked, default: mocked };
});
vi.mock('./private-files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./private-files')>();
  const readOwnTextFileSync: typeof actual.readOwnTextFileSync = (file, options) => {
    if (unread.has(file)) throw new actual.OwnerUnread(file);
    if (!tableUnread.files.has(file)) return actual.readOwnTextFileSync(file, options);
    tableUnread.failing = true;
    try {
      return actual.readOwnTextFileSync(file, { ...options, platform: 'linux' });
    } finally {
      tableUnread.failing = false;
    }
  };
  const judged = <T extends (folder: string, options?: { platform?: NodeJS.Platform }) => unknown>(refusal: T): T => ((folder: string, options?: { platform?: NodeJS.Platform }) => {
    if (unjudged.has(folder)) throw Object.assign(new Error(`EACCES: permission denied, realpath '${folder}'`), { code: 'EACCES' });
    return refusal(folder, options);
  }) as T;
  return { ...actual, readOwnTextFileSync, refusalOfHome: judged(actual.refusalOfHome), refusalOfFolderTree: judged(actual.refusalOfFolderTree) };
});

// This module decides which account's data a session reads, so the whole
// resolution table is enumerated below rather than sampled. Two cells carry the
// design and are called out where they appear: an account must never take data
// it cannot prove is its own, and a session that cannot name itself must not be
// sent away from data that already was.
import {
  accountDataHome,
  adoptDefaultRootAsIncumbent,
  claimDefaultRoot,
  clearActiveAccountRecord,
  claimForRecordedIncumbent,
  clearOrganizationQuarantine,
  markActiveAccountUnresolved,
  markOrganizationUnresolvedInMemory,
  hadPreExistingData,
  isOwnershipSettled,
  isReachedThroughAnotherAccountsLink,
  knownAccountRoots,
  knownOrgRoots,
  needsOwnershipDecision,
  observePreExistingData,
  recordedIncumbent,
  rendererAccountSession,
  settleOwnership,
  claimOrgRoot,
  readActiveOrg,
  writeActiveOrgSync,
  orgStoreEnv,
  orgStoreRoot,
  ORGS_DIR,
  readAccountClaim,
  readActiveAccount,
  readOrgClaim,
  resolveAccountRoot,
  sidecarEnvForSession,
  sweepStaleQuarantineRoots,
  writeActiveAccount,
  writeActiveAccountSync,
} from './account-data';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

const signedIn = (accountId: string) => ({ kind: 'signed-in' as const, accountId });
const signedOut = (lastAccountId: string | null) => ({
  kind: 'signed-out' as const,
  lastAccountId,
});
const NEVER = { kind: 'unknown' as const };

let home: string;

/** An install that already held data when this build first ran. */
const upgraded = () => {
  fs.writeFileSync(path.join(home, 'cowork.db'), 'x', 'utf-8');
  observePreExistingData(home);
};
/** A fresh install: the observation happens before any database exists. */
const fresh = () => observePreExistingData(home);

const accountRoot = (id: string) => path.join(home, 'accounts', id);
const makeAccountRoot = (id: string) => fs.mkdirSync(accountRoot(id), { recursive: true });

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-account-'));
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe('observing whether the install already had data', () => {
  it('records false for a fresh install', () => {
    fresh();
    expect(hadPreExistingData(home)).toBe(false);
  });

  it('records true for an install that already had a database', () => {
    upgraded();
    expect(hadPreExistingData(home)).toBe(true);
  });

  it('does not change its mind once the sidecar creates a database', () => {
    // The whole point: after the first server start every install looks like it
    // has data, so a live test would ask a brand-new user whose data theirs is.
    fresh();
    fs.writeFileSync(path.join(home, 'cowork.db'), 'x', 'utf-8');
    observePreExistingData(home);
    expect(hadPreExistingData(home)).toBe(false);
  });

  it('reads an unrecorded answer as "had data", which is the safe direction', () => {
    expect(hadPreExistingData(home)).toBe(true);
  });

  // The database alone was too narrow. An install whose onboarding stored
  // provider keys but whose sidecar never started successfully has none, so it
  // recorded as empty and the first account to sign in would have claimed it
  // and inherited the keys and the connector vault with nobody asked.
  it('records true for provider keys in the dotenv and no database', () => {
    fs.writeFileSync(
      path.join(home, '.env'),
      'ANTON_TERMS_CONSENT=1\nANTON_ANTHROPIC_API_KEY=sk-not-a-real-key\n',
      'utf-8',
    );
    observePreExistingData(home);
    expect(hadPreExistingData(home)).toBe(true);
  });

  /* Read as no file, such a dotenv would let the record say this install
   * had no data, and the first account to sign in would take its keys. */
  it.each([
    ['Windows could not report it', (env: string) => unread.add(env)],
    ['the Linux mount table could not be read at its read', (env: string) => tableUnread.files.add(env)],
  ])('records true for provider keys in a dotenv whose owner Cowork could not check, as where %s, and no database', (_case, uncheck) => {
    const env = path.join(home, '.env');
    fs.writeFileSync(env, 'ANTON_ANTHROPIC_API_KEY=sk-not-a-real-key\n', 'utf-8');
    uncheck(env);
    try {
      observePreExistingData(home);
    } finally {
      unread.clear();
      tableUnread.files.clear();
    }
    expect(hadPreExistingData(home)).toBe(true);
  });

  it('records true for a connector vault and no database', () => {
    fs.mkdirSync(path.join(home, 'data-vault'), { recursive: true });
    fs.writeFileSync(path.join(home, 'data-vault', 'postgres.json'), '{}', 'utf-8');
    observePreExistingData(home);
    expect(hadPreExistingData(home)).toBe(true);
  });

  it('records true for a provider state file and no database', () => {
    fs.writeFileSync(path.join(home, 'state.json'), '{"preferences":{}}', 'utf-8');
    observePreExistingData(home);
    expect(hadPreExistingData(home)).toBe(true);
  });

  it('records true for user files and no database', () => {
    fs.mkdirSync(path.join(home, 'projects', 'a-project'), { recursive: true });
    observePreExistingData(home);
    expect(hadPreExistingData(home)).toBe(true);
  });

  // The other half of the rule, and the reason none of the above is a bare
  // existence check: an install that only ever reached the sign-in screen has a
  // dotenv holding a generated auth token and consent flag, and the store
  // directories the sidecar mkdirs at startup. Counting those would ask a
  // brand-new user whose data theirs is.
  it('records false for an install that only ever reached the sign-in screen', () => {
    fs.writeFileSync(
      path.join(home, '.env'),
      '# generated\nCOWORK_AUTH_TOKEN=generated-at-first-start\nANTON_TERMS_CONSENT=1\n',
      'utf-8',
    );
    for (const dir of ['projects', 'files', 'memory', 'skills', 'data-vault']) {
      fs.mkdirSync(path.join(home, dir), { recursive: true });
    }
    observePreExistingData(home);
    expect(hadPreExistingData(home)).toBe(false);
  });

  it('records false for a credential key present but empty', () => {
    fs.writeFileSync(path.join(home, '.env'), 'ANTON_ANTHROPIC_API_KEY=\n', 'utf-8');
    observePreExistingData(home);
    expect(hadPreExistingData(home)).toBe(false);
  });

  it('does not read a commented-out credential as data', () => {
    fs.writeFileSync(
      path.join(home, '.env'),
      '# ANTON_ANTHROPIC_API_KEY=sk-not-a-real-key\n',
      'utf-8',
    );
    observePreExistingData(home);
    expect(hadPreExistingData(home)).toBe(false);
  });

  it('records false for a folder at the dotenv name, which holds no credential', () => {
    fs.mkdirSync(path.join(home, '.env'));
    observePreExistingData(home);
    expect(hadPreExistingData(home)).toBe(false);
  });
});

describe('resolveAccountRoot - signed in', () => {
  it('claimed by this account -> the default root', () => {
    fresh();
    claimDefaultRoot(home, A);
    expect(resolveAccountRoot(home, signedIn(A))).toBeNull();
  });

  it('claimed by another -> its own root', () => {
    fresh();
    claimDefaultRoot(home, A);
    expect(resolveAccountRoot(home, signedIn(B))).toBe(B);
  });

  it('unclaimed with no old data -> the default root', () => {
    fresh();
    expect(resolveAccountRoot(home, signedIn(A))).toBeNull();
  });

  it('unclaimed WITH old data -> its own root, and it gets asked', () => {
    // Nothing on disk says whose that data is. Taking it is the reported bug.
    upgraded();
    expect(resolveAccountRoot(home, signedIn(A))).toBe(A);
    expect(needsOwnershipDecision(home, signedIn(A))).toBe(true);
  });

  it('unreadable claim -> its own root', () => {
    fresh();
    fs.writeFileSync(path.join(home, '.account'), 'corrupt', 'utf-8');
    expect(resolveAccountRoot(home, signedIn(A))).toBe(A);
  });

  it('an unusable recorded id quarantines instead of throwing', () => {
    // Three callers in server-process.ts are not inside a try, so throwing here
    // would stop the sidecar starting on every launch with no way back.
    fresh();
    expect(resolveAccountRoot(home, signedIn('../escape'))).toMatch(/^_unresolved-/);
  });
});

describe('resolveAccountRoot - signed out', () => {
  it('follows the account it last was, not the owner of the default root', () => {
    // Otherwise sign-out scrubs the OWNER's credentials and provider picks.
    fresh();
    claimDefaultRoot(home, A);
    expect(resolveAccountRoot(home, signedOut(B))).toBe(B);
  });

  it('the owner signed out stays on the default root', () => {
    fresh();
    claimDefaultRoot(home, A);
    expect(resolveAccountRoot(home, signedOut(A))).toBeNull();
  });

  it('unclaimed with no old data -> the default root', () => {
    fresh();
    expect(resolveAccountRoot(home, signedOut(A))).toBeNull();
  });

  it('unclaimed with old data -> its own root', () => {
    upgraded();
    expect(resolveAccountRoot(home, signedOut(B))).toBe(B);
  });

  it('unreadable claim -> its own root', () => {
    fresh();
    fs.writeFileSync(path.join(home, '.account'), 'corrupt', 'utf-8');
    expect(resolveAccountRoot(home, signedOut(B))).toBe(B);
  });
});

describe('resolveAccountRoot - never signed in', () => {
  it('keeps its own data when nobody has ever been partitioned here', () => {
    // A desktop on local provider keys that never signed in to MindsHub. There
    // is no second identity to leak to, so it stays where it always was.
    upgraded();
    expect(resolveAccountRoot(home, NEVER)).toBeNull();
    expect(resolveAccountRoot(home, signedOut(null))).toBeNull();
  });

  it('is quarantined once another account has a root here', () => {
    // Now there IS someone to leak to, and we cannot show the data is ours.
    upgraded();
    makeAccountRoot(A);
    expect(resolveAccountRoot(home, NEVER)).toMatch(/^_unresolved-/);
  });

  it('is not fooled by a leftover quarantine root', () => {
    // Counting those as occupants would strand an install permanently after one
    // launch that could not name its account.
    upgraded();
    makeAccountRoot('_unresolved-deadbeef');
    expect(resolveAccountRoot(home, NEVER)).toBeNull();
  });

  it('is quarantined when someone owns the default root', () => {
    fresh();
    claimDefaultRoot(home, A);
    expect(resolveAccountRoot(home, NEVER)).toMatch(/^_unresolved-/);
  });

  it('is quarantined when the claim is unreadable', () => {
    fresh();
    fs.writeFileSync(path.join(home, '.account'), 'corrupt', 'utf-8');
    expect(resolveAccountRoot(home, NEVER)).toMatch(/^_unresolved-/);
  });

  it('a fresh install with no data at all stays on the default root', () => {
    fresh();
    expect(resolveAccountRoot(home, NEVER)).toBeNull();
  });
});

describe('resolveAccountRoot writes nothing', () => {
  it('so the probe and spawn paths cannot disagree', () => {
    upgraded();
    const before = fs.readdirSync(home).sort();
    resolveAccountRoot(home, signedIn(A));
    resolveAccountRoot(home, NEVER);
    resolveAccountRoot(home, signedOut(B));
    expect(fs.readdirSync(home).sort()).toEqual(before);
  });
});

describe('the sidecar environment', () => {
  it('is empty for the account on the default root', () => {
    // Which is what keeps a single-account install byte-identical to today,
    // including prod's legacy ~/.anton/.env fallback, dropped only when
    // COWORK_HOME is set.
    fresh();
    claimDefaultRoot(home, A);
    expect(sidecarEnvForSession(home, signedIn(A))).toEqual({});
    expect(accountDataHome(home, signedIn(A))).toBe(home);
  });

  it('is the account root and the shared home, both absolute, for any other account', () => {
    // cowork-server derives every store, the master key and the dotenv chain
    // from COWORK_HOME; test_cowork_home.py pins that. COWORK_SHARED_HOME is
    // Cowork data to it as well, so this account can't pick the default
    // account's folders.
    fresh();
    claimDefaultRoot(home, A);
    const env = sidecarEnvForSession(home, signedIn(B));
    expect(env).toEqual({ COWORK_HOME: accountRoot(B), COWORK_SHARED_HOME: home });
    expect(Object.values(env).every((value) => path.isAbsolute(value))).toBe(true);
    expect(accountDataHome(home, signedIn(B))).toBe(accountRoot(B));
  });
});

describe('claiming the default root', () => {
  it('a fresh install claims it at sign-in', () => {
    fresh();
    expect(claimDefaultRoot(home, A)).toEqual({ kind: 'claimed', accountId: A });
  });

  it('a sign-in cannot take a root that held pre-existing data', () => {
    upgraded();
    expect(claimDefaultRoot(home, B)).toEqual({ kind: 'unclaimed' });
    expect(fs.existsSync(path.join(home, '.account'))).toBe(false);
  });

  it('only the answered dialog can hand that root over', () => {
    upgraded();
    expect(adoptDefaultRootAsIncumbent(home, A)).toEqual({ kind: 'claimed', accountId: A });
    expect(resolveAccountRoot(home, signedIn(A))).toBeNull();
    expect(needsOwnershipDecision(home, signedIn(A))).toBe(false);
  });

  it('never steals a claim, and never overwrites one', () => {
    fresh();
    claimDefaultRoot(home, A);
    expect(claimDefaultRoot(home, B)).toEqual({ kind: 'claimed', accountId: A });
    expect(adoptDefaultRootAsIncumbent(home, B)).toEqual({ kind: 'claimed', accountId: A });
    expect(readAccountClaim(home)).toEqual({ kind: 'claimed', accountId: A });
  });

  it('reports unreadable when the claim cannot be written', () => {
    fresh();
    fs.mkdirSync(path.join(home, '.account'));
    expect(claimDefaultRoot(home, A)).toEqual({ kind: 'unreadable' });
  });
});

describe('the ownership question', () => {
  it('is not asked on a fresh install', () => {
    fresh();
    expect(needsOwnershipDecision(home, signedIn(A))).toBe(false);
  });

  it('is not asked of a session that is not signed in', () => {
    upgraded();
    expect(needsOwnershipDecision(home, signedOut(A))).toBe(false);
    expect(needsOwnershipDecision(home, NEVER)).toBe(false);
  });

  it('is not asked of an account id that cannot name a folder', () => {
    upgraded();
    expect(needsOwnershipDecision(home, signedIn('../escape'))).toBe(false);
  });

  it('stops being asked after "start fresh", and leaves the data alone', () => {
    upgraded();
    settleOwnership(home);
    expect(isOwnershipSettled(home)).toBe(true);
    expect(needsOwnershipDecision(home, signedIn(B))).toBe(false);
    expect(fs.existsSync(path.join(home, 'cowork.db'))).toBe(true);
  });

  it('is final for EVERY account once anyone has answered', async () => {
    // The hole this closes: the marker used to be per account, so after B
    // disclaimed the data A was still offered it — and so was any other account
    // that signed in afterwards. One person owns the data, so one answer
    // settles it.
    upgraded();
    settleOwnership(home);
    await writeActiveAccount(home, B);
    expect(needsOwnershipDecision(home, signedIn(B))).toBe(false);
    expect(needsOwnershipDecision(home, signedIn(A))).toBe(false);
  });

  it('is not asked at all when the surviving session named an incumbent', () => {
    // The common upgrade. Nobody is asked, because the account that was signed
    // in on the build that made the data is known.
    fs.writeFileSync(path.join(home, 'cowork.db'), 'x', 'utf-8');
    observePreExistingData(home, A);

    expect(needsOwnershipDecision(home, signedIn(A))).toBe(false);
    expect(needsOwnershipDecision(home, signedIn(B))).toBe(false);
  });

  it('is not asked of a SECOND account even if the incumbent claim never landed', () => {
    // The claim is what everything else reads, so a failed write must not fall
    // back to offering the data to whoever signs in next.
    fs.writeFileSync(path.join(home, 'cowork.db'), 'x', 'utf-8');
    observePreExistingData(home, A);
    expect(readAccountClaim(home)).toEqual({ kind: 'unclaimed' });

    expect(needsOwnershipDecision(home, signedIn(B))).toBe(false);
  });
});

describe('the recorded incumbent', () => {
  it('is the account the surviving session named, alongside the data', () => {
    fs.writeFileSync(path.join(home, 'cowork.db'), 'x', 'utf-8');
    observePreExistingData(home, A);
    expect(recordedIncumbent(home)).toBe(A);
  });

  it('is not recorded on a fresh install, which has nothing to attribute', () => {
    observePreExistingData(home, A);
    expect(recordedIncumbent(home)).toBeNull();
    expect(hadPreExistingData(home)).toBe(false);
  });

  it('is not recorded when no session survived', () => {
    fs.writeFileSync(path.join(home, 'cowork.db'), 'x', 'utf-8');
    observePreExistingData(home, null);
    expect(recordedIncumbent(home)).toBeNull();
    expect(hadPreExistingData(home)).toBe(true);
  });

  it('refuses an account id that is not usable as a path segment', () => {
    fs.writeFileSync(path.join(home, 'cowork.db'), 'x', 'utf-8');
    observePreExistingData(home, '../../etc');
    expect(recordedIncumbent(home)).toBeNull();
  });

  it('reads as none when the observation was never made', () => {
    // No marker at all, so the read throws rather than parsing. None is the
    // safe answer: it means nobody is handed the root without being asked.
    expect(recordedIncumbent(home)).toBeNull();
  });

  it('reads as none when the record is not JSON', () => {
    fs.writeFileSync(path.join(home, '.pre-existing-data'), 'not json', 'utf-8');
    expect(recordedIncumbent(home)).toBeNull();
  });

  it('is observed once, so a later sign-in cannot become the incumbent', () => {
    fs.writeFileSync(path.join(home, 'cowork.db'), 'x', 'utf-8');
    observePreExistingData(home, A);
    observePreExistingData(home, B);
    expect(recordedIncumbent(home)).toBe(A);
  });
});

describe('handing the root to its incumbent', () => {
  it('claims it for them, so every other account resolves to its own root', () => {
    fs.writeFileSync(path.join(home, 'cowork.db'), 'x', 'utf-8');
    observePreExistingData(home, A);

    expect(claimForRecordedIncumbent(home)).toBe(A);

    expect(readAccountClaim(home)).toEqual({ kind: 'claimed', accountId: A });
    expect(resolveAccountRoot(home, signedIn(A))).toBeNull();
    expect(resolveAccountRoot(home, signedIn(B))).toBe(B);
  });

  it('takes a root the ordinary sign-in path is forbidden to claim', () => {
    // claimDefaultRoot refuses data it cannot attribute, on purpose. The
    // incumbent record is the attribution, which is why this bypasses it.
    fs.writeFileSync(path.join(home, 'cowork.db'), 'x', 'utf-8');
    observePreExistingData(home, A);
    expect(claimDefaultRoot(home, A)).toEqual({ kind: 'unclaimed' });

    expect(claimForRecordedIncumbent(home)).toBe(A);
  });

  it('does nothing when no incumbent was recorded', () => {
    upgraded();
    expect(claimForRecordedIncumbent(home)).toBeNull();
    expect(readAccountClaim(home)).toEqual({ kind: 'unclaimed' });
  });

  it('never overrides a claim that already exists', () => {
    fs.writeFileSync(path.join(home, 'cowork.db'), 'x', 'utf-8');
    observePreExistingData(home, A);
    adoptDefaultRootAsIncumbent(home, B); // the person answered first

    expect(claimForRecordedIncumbent(home)).toBe(B);
    expect(readAccountClaim(home)).toEqual({ kind: 'claimed', accountId: B });
  });

  it('serves the incumbent its own data on an OFFLINE launch', () => {
    // The regression this guards: the claim lands at boot, but the account
    // record needs a token refresh to succeed. With no network there is no
    // record, so the session cannot name itself, and quarantining that would
    // show the install's only user an empty app on every offline launch.
    fs.writeFileSync(path.join(home, 'cowork.db'), 'x', 'utf-8');
    observePreExistingData(home, A);
    claimForRecordedIncumbent(home);

    expect(readActiveAccount(home)).toEqual(NEVER);
    expect(resolveAccountRoot(home, NEVER)).toBeNull();
    expect(resolveAccountRoot(home, signedOut(null))).toBeNull();
  });

  it('still quarantines a nameless session when the claim is somebody ELSE\'s', () => {
    // No incumbent was recorded, so the claim came from the dialog. That
    // account has to sign in to reach its data; a session that cannot name
    // itself is not it.
    upgraded();
    adoptDefaultRootAsIncumbent(home, B);

    expect(resolveAccountRoot(home, NEVER)).toMatch(/^_unresolved-/);
  });

  it('reports nothing, and does not throw, when the claim cannot be written', () => {
    // The guard behind the boot call: a claim that cannot land must leave the
    // root unowned rather than half-owned, and needsOwnershipDecision then
    // keeps a SECOND account from being offered it.
    fs.writeFileSync(path.join(home, 'cowork.db'), 'x', 'utf-8');
    observePreExistingData(home, A);
    fs.chmodSync(home, 0o500); // readable, not writable
    try {
      expect(claimForRecordedIncumbent(home)).toBeNull();
      expect(needsOwnershipDecision(home, signedIn(B))).toBe(false);
    } finally {
      fs.chmodSync(home, 0o700);
    }
  });

  it('reports nothing when the claim cannot be read at all', () => {
    fs.writeFileSync(path.join(home, 'cowork.db'), 'x', 'utf-8');
    observePreExistingData(home, A);
    // A directory where the claim file goes: readable as neither absent nor a
    // record, which is the 'unreadable' state.
    fs.mkdirSync(path.join(home, '.account'), { recursive: true });
    expect(readAccountClaim(home)).toEqual({ kind: 'unreadable' });
    expect(claimForRecordedIncumbent(home)).toBeNull();
  });

  it('is idempotent across boots', () => {
    fs.writeFileSync(path.join(home, 'cowork.db'), 'x', 'utf-8');
    observePreExistingData(home, A);
    expect(claimForRecordedIncumbent(home)).toBe(A);
    expect(claimForRecordedIncumbent(home)).toBe(A);
    expect(readAccountClaim(home)).toEqual({ kind: 'claimed', accountId: A });
  });
});

describe('the active-account record', () => {
  it('round-trips a signed-in account', async () => {
    expect(readActiveAccount(home)).toEqual(NEVER);
    await writeActiveAccount(home, A);
    expect(readActiveAccount(home)).toEqual(signedIn(A));
  });

  it('keeps the account across a sign-out', async () => {
    await writeActiveAccount(home, A);
    await writeActiveAccount(home, null);
    expect(readActiveAccount(home)).toEqual(signedOut(A));
  });

  it('keeps the account across a second sign-out', async () => {
    // Without it the account would fall back onto the owner's stores.
    await writeActiveAccount(home, A);
    await writeActiveAccount(home, null);
    await writeActiveAccount(home, null);
    expect(readActiveAccount(home)).toEqual(signedOut(A));
  });

  it('reads a corrupt record as never-signed-in', () => {
    fs.writeFileSync(path.join(home, 'active-account.json'), '{ broken', 'utf-8');
    expect(readActiveAccount(home)).toEqual(NEVER);
  });

  it('refuses to record an unsafe id', async () => {
    await expect(writeActiveAccount(home, '../escape')).rejects.toThrow(/unexpected account id/);
  });
});

// A session that IS signed in and cannot be named. It is a state of its own
// because the never-signed-in one is allowed to fall back onto the default root,
// and a real session taking that fallback is the leak this module exists for.
describe('an unresolvable session', () => {
  it('replaces the account the record used to name', async () => {
    await writeActiveAccount(home, A);
    markActiveAccountUnresolved(home);
    expect(readActiveAccount(home)).toEqual({ kind: 'unresolved' });
  });

  it('quarantines on the install whose incumbent owns the default root', () => {
    // The shape of every upgraded install of an existing user: the incumbent is
    // recorded at boot and its claim is written before anyone signs in. Read as
    // never-signed-in, this resolves to the DEFAULT root, so the sidecar
    // reconciliation would move this session onto the incumbent's data.
    fs.writeFileSync(path.join(home, 'cowork.db'), 'x', 'utf-8');
    observePreExistingData(home, A);
    expect(claimForRecordedIncumbent(home)).toBe(A);
    expect(resolveAccountRoot(home, NEVER)).toBeNull();

    markActiveAccountUnresolved(home);
    const root = resolveAccountRoot(home, readActiveAccount(home));
    expect(root).toMatch(/^_unresolved-/);
  });

  it('quarantines on a fresh install too, where nothing is claimed yet', () => {
    fresh();
    expect(resolveAccountRoot(home, NEVER)).toBeNull();
    markActiveAccountUnresolved(home);
    expect(resolveAccountRoot(home, readActiveAccount(home))).toMatch(/^_unresolved-/);
  });

  it('gets the sidecar pointed off the default root', () => {
    upgraded();
    adoptDefaultRootAsIncumbent(home, A);
    markActiveAccountUnresolved(home);
    const env = sidecarEnvForSession(home, readActiveAccount(home));
    expect(env.COWORK_HOME).toMatch(/accounts\/_unresolved-/);
  });

  it('is never asked who owns the data, having no name to answer as', () => {
    upgraded();
    markActiveAccountUnresolved(home);
    expect(needsOwnershipDecision(home, readActiveAccount(home))).toBe(false);
  });

  it('stays quarantined through a sign-out', async () => {
    // The record the sign-out would otherwise write carries no name, and a
    // nameless record resolves back onto the default root. Sign-out scrubs the
    // credentials and provider state of whatever root it lands on, so that is
    // the incumbent's `.env` destroyed by a session that was never theirs.
    fs.writeFileSync(path.join(home, 'cowork.db'), 'x', 'utf-8');
    observePreExistingData(home, A);
    claimForRecordedIncumbent(home);
    markActiveAccountUnresolved(home);

    await writeActiveAccount(home, null);

    expect(readActiveAccount(home)).toEqual({ kind: 'unresolved' });
    expect(resolveAccountRoot(home, readActiveAccount(home))).toMatch(/^_unresolved-/);
  });

  it('reports a failed write and leaves no temp file behind', () => {
    // The caller has to hear this: it falls back to removing the record, which
    // is weaker but still better than one naming somebody else.
    fs.mkdirSync(path.join(home, 'active-account.json'));

    expect(() => markActiveAccountUnresolved(home)).toThrow();

    const strays = fs.readdirSync(home).filter((name) => name.includes('.tmp-'));
    expect(strays).toEqual([]);
  });
});

// What the renderer is handed for its localStorage purge. Its correctness is
// the same question as the sidecar's root, one step later.
describe('the renderer session', () => {
  it('names the account that owns the default root, and keeps its cache', async () => {
    upgraded();
    adoptDefaultRootAsIncumbent(home, A);
    settleOwnership(home);
    await writeActiveAccount(home, A);
    expect(rendererAccountSession(home)).toEqual({ accountId: A, legacyState: 'keep' });
  });

  it('purges for an account resolved onto its own root', async () => {
    upgraded();
    adoptDefaultRootAsIncumbent(home, A);
    settleOwnership(home);
    await writeActiveAccount(home, B);
    expect(rendererAccountSession(home)).toEqual({ accountId: B, legacyState: 'purge' });
  });

  it('defers while the ownership question is open', async () => {
    upgraded();
    await writeActiveAccount(home, B);
    expect(rendererAccountSession(home)).toEqual({ accountId: B, legacyState: 'undecided' });
  });

  it('gives an unnameable session the quarantine name, so its cache is purged too', () => {
    // Without a name the renderer purge is a no-op, and the previous account's
    // drafts stay on screen for a session the sidecar has already been
    // quarantined away from that account's database.
    upgraded();
    claimDefaultRoot(home, A);
    markActiveAccountUnresolved(home);

    const session = rendererAccountSession(home);
    expect(session.accountId).toMatch(/^_unresolved-/);
    expect(session.legacyState).toBe('purge');
  });

  it('names nobody on an install that has never signed in', () => {
    fresh();
    expect(rendererAccountSession(home)).toEqual({ accountId: null, legacyState: 'keep' });
  });
});

describe('stale quarantine roots', () => {
  it('an empty one is removed', () => {
    makeAccountRoot('_unresolved-deadbeef');
    sweepStaleQuarantineRoots(home);
    expect(fs.existsSync(accountRoot('_unresolved-deadbeef'))).toBe(false);
  });

  it('one holding work is left for a support path, not tidied away', () => {
    makeAccountRoot('_unresolved-deadbeef');
    fs.writeFileSync(path.join(accountRoot('_unresolved-deadbeef'), 'cowork.db'), 'x', 'utf-8');
    sweepStaleQuarantineRoots(home);
    expect(fs.existsSync(path.join(accountRoot('_unresolved-deadbeef'), 'cowork.db'))).toBe(true);
  });

  /* A sweep that took such a dotenv as none would remove the keys in it
   * with the root. */
  it.each([
    ['Windows could not report it', (env: string) => unread.add(env)],
    ['the Linux mount table could not be read at its read', (env: string) => tableUnread.files.add(env)],
  ])('one whose dotenv holds provider keys is left where Cowork could not check who owns that dotenv, as where %s', (_case, uncheck) => {
    makeAccountRoot('_unresolved-deadbeef');
    const env = path.join(accountRoot('_unresolved-deadbeef'), '.env');
    fs.writeFileSync(env, 'ANTON_ANTHROPIC_API_KEY=sk-not-a-real-key\n', 'utf-8');
    uncheck(env);
    try {
      sweepStaleQuarantineRoots(home);
    } finally {
      unread.clear();
      tableUnread.files.clear();
    }
    expect(fs.existsSync(env)).toBe(true);
  });

  it('a real account root is never swept', () => {
    makeAccountRoot(B);
    sweepStaleQuarantineRoots(home);
    expect(fs.existsSync(accountRoot(B))).toBe(true);
    expect(knownAccountRoots(home)).toContain(B);
  });

  /* A sweep that skips a folder loses nothing, so a folder whose refusal
   * can't be judged is left, and the rest is still swept. */
  it('one whose refusal cannot be judged is left, with the folder it cannot list, and the rest is swept', () => {
    makeAccountRoot('_unresolved-deadbeef');
    makeAccountRoot('_unresolved-feedface');
    const unlisted = path.join(home, ORGS_DIR);
    fs.mkdirSync(path.join(unlisted, '_unresolved-0ddba11'), { recursive: true });
    unjudged.add(accountRoot('_unresolved-deadbeef'));
    unjudged.add(unlisted);
    try {
      sweepStaleQuarantineRoots(home);
    } finally {
      unjudged.clear();
    }
    expect(fs.existsSync(accountRoot('_unresolved-deadbeef'))).toBe(true);
    expect(fs.existsSync(path.join(unlisted, '_unresolved-0ddba11'))).toBe(true);
    expect(fs.existsSync(accountRoot('_unresolved-feedface'))).toBe(false);
  });

  /* The lstat of an account root's `orgs`, which comes before the sweep
   * lists it, fails in a root the user may not search: the sweep leaves that
   * root's organizations, and sweeps the rest. */
  it('skips the organizations of an account root whose orgs it cannot look at, and sweeps the rest', () => {
    makeAccountRoot(B);
    makeAccountRoot('_unresolved-feedface');
    fs.chmodSync(accountRoot(B), 0o000);
    try {
      expect(() => sweepStaleQuarantineRoots(home)).not.toThrow();
    } finally {
      fs.chmodSync(accountRoot(B), 0o700);
    }
    expect(fs.existsSync(accountRoot(B))).toBe(true);
    expect(fs.existsSync(accountRoot('_unresolved-feedface'))).toBe(false);
  });
});

describe('the fail-safes, when the disk will not cooperate', () => {
  it('a blank account id is refused by both claim paths', () => {
    fresh();
    expect(claimDefaultRoot(home, '   ')).toEqual({ kind: 'unreadable' });
    expect(adoptDefaultRootAsIncumbent(home, '  ')).toEqual({ kind: 'unreadable' });
    expect(readAccountClaim(home)).toEqual({ kind: 'unclaimed' });
  });

  it('an unusable id cannot be adopted, even by the dialog', () => {
    upgraded();
    expect(() => adoptDefaultRootAsIncumbent(home, '../escape')).toThrow(/unexpected account id/);
  });

  it('the observation does not throw when it cannot be written', () => {
    // A file where the home directory belongs. Losing the observation is
    // survivable — it reads as "had data", which asks rather than assumes.
    const blocked = path.join(home, 'blocked');
    fs.writeFileSync(blocked, 'not a directory', 'utf-8');
    expect(() => observePreExistingData(path.join(blocked, 'home'))).not.toThrow();
    expect(hadPreExistingData(path.join(blocked, 'home'))).toBe(true);
  });

  /* A file where `accounts` belongs fails the lstat of a root below it
   * (ENOTDIR), as the look that follows fails too, so no link is found. */
  it('an account root it cannot look at is reached through no link of another account', () => {
    fs.writeFileSync(path.join(home, 'accounts'), 'not a directory', 'utf-8');
    expect(isReachedThroughAnotherAccountsLink(home, accountRoot(A))).toBe(false);
    expect(isReachedThroughAnotherAccountsLink(home, home)).toBe(false);
  });

  it('the sweep does not throw when a root cannot be removed', () => {
    makeAccountRoot('_unresolved-deadbeef');
    fs.chmodSync(path.join(home, 'accounts'), 0o500);
    try {
      expect(() => sweepStaleQuarantineRoots(home)).not.toThrow();
    } finally {
      fs.chmodSync(path.join(home, 'accounts'), 0o700);
    }
  });

  it('recording the ownership choice does not throw when it cannot be written', () => {
    // A directory where the marker file goes. The write fails, and the path
    // still reads as settled, so the question stops rather than being offered
    // to the next account — the data is stranded, which is the safe direction.
    fs.mkdirSync(path.join(home, '.ownership-settled'), { recursive: true });
    expect(() => settleOwnership(home)).not.toThrow();
    expect(isOwnershipSettled(home)).toBe(true);
  });

  it('the synchronous record write is the same shape as the async one', () => {
    writeActiveAccountSync(home, A);
    expect(readActiveAccount(home)).toEqual(signedIn(A));
    writeActiveAccountSync(home, null);
    expect(readActiveAccount(home)).toEqual(signedOut(A));
  });

  it('a quarantined session still gets a usable environment', () => {
    // It says so in the log, but it must not fail to start.
    upgraded();
    makeAccountRoot(A);
    const env = sidecarEnvForSession(home, NEVER);
    expect(env.COWORK_HOME).toMatch(/_unresolved-/);
    expect(env).toEqual({ COWORK_HOME: accountDataHome(home, NEVER), COWORK_SHARED_HOME: home });
    expect(Object.values(env).every((value) => path.isAbsolute(value))).toBe(true);
  });
});

describe('a record write that cannot land', () => {
  // A directory where the record file belongs, so the rename cannot succeed.
  const blockTheRename = () => fs.mkdirSync(path.join(home, 'active-account.json'));
  const strayTemps = () =>
    fs.readdirSync(home).filter((n) => n.startsWith('active-account.json.tmp-'));

  it('surfaces, and leaves no temp file holding a half-written record', async () => {
    blockTheRename();
    await expect(writeActiveAccount(home, A)).rejects.toThrow();
    expect(strayTemps()).toEqual([]);
  });

  it('does the same synchronously', () => {
    blockTheRename();
    expect(() => writeActiveAccountSync(home, A)).toThrow();
    expect(strayTemps()).toEqual([]);
  });
});

describe('records that were hand-edited or written by an older build', () => {
  const write = (name: string, value: unknown) =>
    fs.writeFileSync(path.join(home, name), JSON.stringify(value), 'utf-8');

  it('a non-string account id reads as never-signed-in, not as an id', () => {
    write('active-account.json', { accountId: 42 });
    expect(readActiveAccount(home)).toEqual(NEVER);
  });

  it('a non-string last account reads as signed out with none', () => {
    write('active-account.json', { accountId: null, lastAccountId: 42 });
    expect(readActiveAccount(home)).toEqual(signedOut(null));
  });

  it('a non-string claim id reads as unreadable, never as free', () => {
    write('.account', { accountId: 42 });
    expect(readAccountClaim(home)).toEqual({ kind: 'unreadable' });
  });

  it('a link at the claim name that leads nowhere reads as unreadable, never as free, and no claim is written through it', () => {
    fresh();
    const target = path.join(home, 'elsewhere');
    fs.symlinkSync(target, path.join(home, '.account'));
    expect(readAccountClaim(home)).toEqual({ kind: 'unreadable' });
    expect(claimDefaultRoot(home, A)).toEqual({ kind: 'unreadable' });
    expect(fs.existsSync(target)).toBe(false);
  });

  it('a non-boolean observation reads as "had data"', () => {
    // Anything but an explicit false keeps an account off a root we cannot
    // vouch for, which is the safe direction.
    write('.pre-existing-data', { hadData: 'yes' });
    expect(hadPreExistingData(home)).toBe(true);
    write('.pre-existing-data', {});
    expect(hadPreExistingData(home)).toBe(true);
  });

  it('an explicit false is the only thing that means "fresh"', () => {
    write('.pre-existing-data', { hadData: false });
    expect(hadPreExistingData(home)).toBe(false);
  });
});

// A claim or account record whose one owner read fails while PowerShell runs,
// in a Windows home outside the profile that the walk has not checked yet, or,
// on Linux, whose reader can't read the mount table. An unreadable claim keeps every
// account off the default root. No writer may replace it.
describe('a claim or record whose owner Cowork could not check', () => {
  let accounts: typeof import('./account-data');
  let files: typeof import('./private-files');
  const claimFile = () => path.join(home, '.account');
  const recordFile = () => path.join(home, 'active-account.json');
  // The account record an earlier launch left.
  const recorded = (value: { accountId: string | null; lastAccountId: string | null }) => fs.writeFileSync(recordFile(), `${JSON.stringify(value)}\n`, 'utf-8');

  beforeEach(async () => {
    vi.resetModules();
    accounts = await import('./account-data');
    files = await import('./private-files');
  });

  afterEach(() => {
    unread.clear();
  });

  it('keeps the default root unavailable when its owner check fails, even on a single-account install', () => {
    accounts.observePreExistingData(home);
    accounts.claimDefaultRoot(home, A);
    recorded({ accountId: A, lastAccountId: A });
    makeAccountRoot('_unresolved-deadbeef');
    unread.add(claimFile());

    expect(accounts.accountDataHome(home, accounts.readActiveAccount(home))).toBe(accountRoot(A));
    // Signing in again as the account the record names changes no account.
    accounts.writeActiveAccountSync(home, A);
    expect(accounts.accountDataHome(home, accounts.readActiveAccount(home))).toBe(accountRoot(A));
    // Every reader takes the claim as unreadable, and no writer replaces it.
    expect(accounts.readAccountClaim(home)).toEqual({ kind: 'unreadable' });
    expect(accounts.claimDefaultRoot(home, B)).toEqual({ kind: 'unreadable' });
    expect(JSON.parse(fs.readFileSync(claimFile(), 'utf-8'))).toEqual({ accountId: A });
  });

  it('routes the claim as unreadable once a second account has a root, so each account stays on its own', () => {
    accounts.observePreExistingData(home);
    accounts.claimDefaultRoot(home, A);
    recorded({ accountId: B, lastAccountId: B });
    makeAccountRoot(B);
    unread.add(claimFile());

    expect(accounts.accountDataHome(home, accounts.readActiveAccount(home))).toBe(accountRoot(B));
    expect(accounts.resolveAccountRoot(home, NEVER)).toMatch(/^_unresolved-/);
  });

  it('keeps a new account off the default root after a restart, even before it has its own folder', async () => {
    accounts.observePreExistingData(home);
    accounts.claimDefaultRoot(home, A);
    recorded({ accountId: null, lastAccountId: A });
    unread.add(claimFile());
    expect(accounts.accountDataHome(home, accounts.readActiveAccount(home))).toBe(accountRoot(A));

    accounts.writeActiveAccountSync(home, B);

    expect(accounts.accountDataHome(home, accounts.readActiveAccount(home))).toBe(accountRoot(B));

    // The process stops after recording B but before creating B's folder.
    // Even an error listing accounts on the next launch grants no access.
    fs.writeFileSync(path.join(home, 'accounts'), 'not a directory');
    vi.resetModules();
    const restarted = await import('./account-data');
    expect(restarted.accountDataHome(home, restarted.readActiveAccount(home))).toBe(accountRoot(B));
    expect(JSON.parse(fs.readFileSync(claimFile(), 'utf-8'))).toEqual({ accountId: A });
  });

  it('counts a sign-in over a record it could not read as a change of account, so that account stays off the default root', () => {
    accounts.observePreExistingData(home);
    accounts.claimDefaultRoot(home, A);
    recorded({ accountId: null, lastAccountId: A });
    unread.add(claimFile());
    unread.add(recordFile());

    accounts.writeActiveAccountSync(home, B);
    unread.delete(recordFile()); // the sign-in replaced it with the user's own

    expect(accounts.readActiveAccount(home)).toEqual(signedIn(B));
    expect(accounts.accountDataHome(home, signedIn(B))).toBe(accountRoot(B));
  });

  it('writes nothing at a sign-out over a record it could not read, which may still name the account signing out', () => {
    recorded({ accountId: B, lastAccountId: B });
    const before = fs.readFileSync(recordFile(), 'utf-8');
    unread.add(recordFile());

    expect(accounts.readActiveAccount(home)).toEqual(NEVER);
    expect(() => accounts.writeActiveAccountSync(home, null)).toThrow(files.OwnerUnread);
    expect(fs.readFileSync(recordFile(), 'utf-8')).toBe(before);
    expect(fs.readdirSync(home).filter((n) => n.startsWith('active-account.json.tmp-'))).toEqual([]);
  });

  /* On Linux the record's reader refuses where it can't read the mount table,
   * and the sign-out's own write reads the table again a moment later, which
   * may work: read as no record, the sign-out would write one that names no
   * account, and the next sign-in would fall onto the default root's stores. */
  it('writes nothing at a sign-out over a record whose reader could not read the Linux mount table', () => {
    recorded({ accountId: B, lastAccountId: B });
    const before = fs.readFileSync(recordFile(), 'utf-8');
    tableUnread.files.add(recordFile());
    try {
      expect(accounts.readActiveAccount(home)).toEqual(NEVER);
      expect(() => accounts.writeActiveAccountSync(home, null)).toThrow(files.OwnerUnread);
    } finally {
      tableUnread.files.clear();
    }
    expect(fs.readFileSync(recordFile(), 'utf-8')).toBe(before);
    expect(accounts.readActiveAccount(home)).toEqual(signedIn(B));
    expect(fs.readdirSync(home).filter((n) => n.startsWith('active-account.json.tmp-'))).toEqual([]);
  });
});

describe('a record that could not be written', () => {
  it('is removed, so the session cannot resolve onto the previous account', () => {
    // Leaving the previous account's name in place is worse than having no
    // record: every check downstream compares against the same stale value and
    // agrees, so the new account is served the old account's database.
    fresh();
    claimDefaultRoot(home, A);
    fs.writeFileSync(
      path.join(home, 'active-account.json'),
      JSON.stringify({ accountId: null, lastAccountId: A }),
      'utf-8',
    );
    expect(resolveAccountRoot(home, readActiveAccount(home))).toBeNull();

    clearActiveAccountRecord(home);

    expect(readActiveAccount(home)).toEqual(NEVER);
    expect(resolveAccountRoot(home, readActiveAccount(home))).toMatch(/^_unresolved-/);
  });

  it('is safe to clear when there is nothing to clear', () => {
    expect(() => clearActiveAccountRecord(home)).not.toThrow();
  });
});

describe('claiming leaves no temp file behind', () => {
  it('cleans up after itself', () => {
    fresh();
    claimDefaultRoot(home, A);
    expect(fs.readdirSync(home).filter((n) => n.startsWith('.account.tmp-'))).toEqual([]);
  });
});

// Which organization's stores a session reads, inside one account's root. The
// account root itself belongs to the organization that claimed it, so an
// existing install keeps its data exactly where it is and nothing is moved.
describe('resolving an organization store root', () => {
  const ORG_A = 'org-aaaa';
  const ORG_B = 'org-bbbb';
  let root: string;

  beforeEach(() => {
    root = accountRoot(A);
    makeAccountRoot(A);
  });

  const orgRoot = (id: string) => path.join(root, ORGS_DIR, id);

  it('keeps an install that never partitioned on its account root', () => {
    // The upgrade case. No claim, no orgs/ directory, so there is no second
    // organization to leak to and the data stays where the install left it.
    expect(orgStoreRoot(root, ORG_A)).toBe(root);
    expect(orgStoreEnv(root, ORG_A)).toEqual({});
  });

  it('keeps the claiming organization on the account root', () => {
    claimOrgRoot(root, ORG_A);
    expect(orgStoreRoot(root, ORG_A)).toBe(root);
    expect(orgStoreEnv(root, ORG_A)).toEqual({});
  });

  it('gives every other organization its own subtree', () => {
    claimOrgRoot(root, ORG_A);
    expect(orgStoreRoot(root, ORG_B)).toBe(orgRoot(ORG_B));
  });

  it('never steals a claim that is already held', () => {
    claimOrgRoot(root, ORG_A);
    expect(claimOrgRoot(root, ORG_B)).toEqual({ kind: 'claimed', orgId: ORG_A });
    expect(readOrgClaim(root)).toEqual({ kind: 'claimed', orgId: ORG_A });
  });

  it('sends an organization away from a root it cannot read the owner of', () => {
    fs.writeFileSync(path.join(root, '.organization'), '{ not json', 'utf-8');
    expect(readOrgClaim(root)).toEqual({ kind: 'unreadable' });
    expect(orgStoreRoot(root, ORG_A)).toBe(orgRoot(ORG_A));
  });

  it('sends an organization away once the root has been partitioned', () => {
    fs.mkdirSync(orgRoot(ORG_B), { recursive: true });
    expect(orgStoreRoot(root, 'org-cccc')).toBe(orgRoot('org-cccc'));
  });

  it('ignores a quarantine bucket when asking whether the root was partitioned', () => {
    // A quarantined subtree the sidecar wrote to is never reaped, so counting it
    // would strand the owning organization in an empty subtree for good.
    fs.mkdirSync(path.join(root, ORGS_DIR, '_unresolved-dead'), { recursive: true });
    expect(knownOrgRoots(root)).toEqual([]);
    expect(orgStoreRoot(root, ORG_A)).toBe(root);
  });

  it('quarantines a session that cannot name its organization once someone owns the root', () => {
    claimOrgRoot(root, ORG_A);
    expect(orgStoreRoot(root, null)).toContain('_unresolved-');
  });

  it('leaves an unclaimed unpartitioned root to a session that cannot name itself', () => {
    expect(orgStoreRoot(root, null)).toBe(root);
  });

  it('refuses an organization id that is not a safe path segment', () => {
    expect(orgStoreRoot(root, '../escape')).toContain('_unresolved-');
    expect(claimOrgRoot(root, '../escape')).toEqual({ kind: 'unreadable' });
  });

  it('points every store at the organization subtree', () => {
    claimOrgRoot(root, ORG_A);
    const env = orgStoreEnv(root, ORG_B);
    // A missing store override would share that store across organizations.
    expect(Object.keys(env).sort()).toEqual([
      'ANTON_COWORK_STATE_DIR',
      'ANTON_SKILLS_ROOT_DIR',
      'COWORK_CODING_DIR',
      'COWORK_FILES_DIR',
      'COWORK_LIBRARY_DIR',
      'COWORK_MEMORY_DIR',
      'COWORK_PROJECTS_DIR',
      'COWORK_SITE_LESSONS_DIR',
      'COWORK_SKILLS_DIR',
      'COWORK_STREAMS_DIR',
      'COWORK_VAULT_DIR',
      'DATABASE_URI',
    ]);
    expect(env.COWORK_LIBRARY_DIR).toBe(path.join(orgRoot(ORG_B), 'library'));
    for (const [key, value] of Object.entries(env)) {
      const bare = key === 'DATABASE_URI' ? value.replace('sqlite:///', '') : value;
      expect(bare.startsWith(orgRoot(ORG_B))).toBe(true);
    }
  });

  it('does not move COWORK_HOME, so the .env and provider config stay shared', () => {
    claimOrgRoot(root, ORG_A);
    expect(orgStoreEnv(root, ORG_B)).not.toHaveProperty('COWORK_HOME');
  });

  it('builds a database URI cowork-server parses back to the same path', () => {
    claimOrgRoot(root, ORG_A);
    const uri = orgStoreEnv(root, ORG_B).DATABASE_URI;
    expect(uri.startsWith('sqlite:///')).toBe(true);
    expect(uri.replace('sqlite:///', '')).toBe(path.join(orgRoot(ORG_B), 'cowork.db'));
  });
});

describe('recording which organization a session is operating as', () => {
  let root: string;
  beforeEach(() => {
    root = accountRoot(A);
    makeAccountRoot(A);
  });

  it('reads back what it recorded', () => {
    writeActiveOrgSync(root, 'org-aaaa');
    expect(readActiveOrg(root)).toBe('org-aaaa');
  });

  it('reads null before anything was recorded, so an upgrade stays on its root', () => {
    expect(readActiveOrg(root)).toBeNull();
    expect(orgStoreRoot(root, readActiveOrg(root))).toBe(root);
  });

  it('reads null while the organization is quarantined, and the record again once it is lifted', () => {
    writeActiveOrgSync(root, 'org-aaaa');
    markOrganizationUnresolvedInMemory();
    try {
      expect(readActiveOrg(root)).toBeNull();
    } finally {
      clearOrganizationQuarantine();
    }
    expect(readActiveOrg(root)).toBe('org-aaaa');
  });

  it('reads null from a corrupt record rather than naming an organization', () => {
    fs.writeFileSync(path.join(root, 'active-org.json'), '{ not json', 'utf-8');
    expect(readActiveOrg(root)).toBeNull();
  });

  it('reads null from a record that is not a safe path segment', () => {
    fs.writeFileSync(path.join(root, 'active-org.json'), JSON.stringify({ orgId: '../escape' }), 'utf-8');
    expect(readActiveOrg(root)).toBeNull();
  });

  it('removes the record when told there is no organization', () => {
    writeActiveOrgSync(root, 'org-aaaa');
    writeActiveOrgSync(root, null);
    expect(readActiveOrg(root)).toBeNull();
    expect(fs.existsSync(path.join(root, 'active-org.json'))).toBe(false);
  });

  it('THROWS rather than silently losing the record', () => {
    // Swallowing this is the failure that matters: the record would keep naming
    // the previous organization, every check downstream would compare against
    // it and agree, and a switch would report success having moved nothing.
    fs.chmodSync(root, 0o500);
    try {
      expect(() => writeActiveOrgSync(root, 'org-aaaa')).toThrow();
    } finally {
      fs.chmodSync(root, 0o700);
    }
  });

  it('refuses an organization id that is not a safe path segment', () => {
    expect(() => writeActiveOrgSync(root, '../escape')).toThrow();
  });

  it('is a no-op when asked to remove a record that was never written', () => {
    // Sign-out and the rollback path both clear unconditionally; a missing file
    // is the ordinary case there, not a failure.
    expect(() => writeActiveOrgSync(root, null)).not.toThrow();
    expect(readActiveOrg(root)).toBeNull();
  });

  it('reads null from a record whose orgId is not a string', () => {
    // Valid JSON, wrong shape — a hand-edited or truncated-then-rewritten file.
    fs.writeFileSync(path.join(root, 'active-org.json'), JSON.stringify({ orgId: 42 }), 'utf-8');
    expect(readActiveOrg(root)).toBeNull();
  });

  it('refuses a blank organization id rather than claiming for one', () => {
    expect(claimOrgRoot(root, '   ')).toEqual({ kind: 'unreadable' });
    expect(readOrgClaim(root)).toEqual({ kind: 'unclaimed' });
  });

  it('reads no organization while one the disk would not record is held in memory, and the record again once that is lifted', () => {
    writeActiveOrgSync(root, 'org-aaaa');
    markOrganizationUnresolvedInMemory();
    try {
      expect(readActiveOrg(root)).toBeNull();
      expect(path.relative(root, orgStoreRoot(root, 'org-aaaa'))).toMatch(/^orgs[\\/]_unresolved-/);
    } finally {
      clearOrganizationQuarantine();
    }
    expect(readActiveOrg(root)).toBe('org-aaaa');
    expect(orgStoreRoot(root, 'org-aaaa')).toBe(root);
  });
});

describe('reaping quarantined organization subtrees', () => {
  const quarantined = (root: string, name: string) => {
    fs.mkdirSync(path.join(root, ORGS_DIR, name), { recursive: true });
    return path.join(root, ORGS_DIR, name);
  };

  it('reaps one under the default root, which is the single-account case', () => {
    // The account that owns the default root has no accounts/<id> directory, so
    // its organization subtrees sit at <home>/orgs and a sweep that only walks
    // accounts/* would never reach them.
    const dead = quarantined(home, '_unresolved-dead');
    sweepStaleQuarantineRoots(home);
    expect(fs.existsSync(dead)).toBe(false);
  });

  it('reaps one under a named account root', () => {
    makeAccountRoot(A);
    const dead = quarantined(accountRoot(A), '_unresolved-dead');
    sweepStaleQuarantineRoots(home);
    expect(fs.existsSync(dead)).toBe(false);
  });

  it('keeps one that holds data, and says so', () => {
    const dead = quarantined(home, '_unresolved-has-data');
    fs.writeFileSync(path.join(dead, 'cowork.db'), 'x', 'utf-8');
    sweepStaleQuarantineRoots(home);
    expect(fs.existsSync(dead)).toBe(true);
  });

  it('leaves a real organization subtree alone', () => {
    const live = quarantined(home, 'org-aaaa');
    sweepStaleQuarantineRoots(home);
    expect(fs.existsSync(live)).toBe(true);
  });
});

// The ticket's acceptance criteria, exercised through the real resolution
// rather than through a helper that models it. Each one names the criterion it
// covers, so a future reader can tell what removing it would give up.
describe('organization switching, end to end', () => {
  const ORG_A = 'org-aaaa';
  const ORG_B = 'org-bbbb';
  let root: string;

  beforeEach(() => {
    root = accountRoot(A);
    makeAccountRoot(A);
  });

  const storesFor = (orgId: string) => orgStoreRoot(root, orgId);
  const seed = (dir: string, marker: string) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'cowork.db'), marker, 'utf-8');
  };

  it('shows the other organization nothing of the first, and gives it back on the way home', () => {
    // "Switching back to Organization A shows its data only after an explicit
    // switch back" — so the data must be SEPARATED, never deleted.
    claimOrgRoot(root, ORG_A);
    writeActiveOrgSync(root, ORG_A);
    seed(storesFor(ORG_A), 'org-a-data');

    writeActiveOrgSync(root, ORG_B);
    const bStores = storesFor(ORG_B);
    expect(bStores).not.toBe(storesFor(ORG_A));
    expect(fs.existsSync(path.join(bStores, 'cowork.db'))).toBe(false);
    seed(bStores, 'org-b-data');

    writeActiveOrgSync(root, ORG_A);
    expect(fs.readFileSync(path.join(storesFor(ORG_A), 'cowork.db'), 'utf-8')).toBe('org-a-data');
    // And the first organization's work did not disturb the second's.
    expect(fs.readFileSync(path.join(bStores, 'cowork.db'), 'utf-8')).toBe('org-b-data');
  });

  it('cannot resolve the previous organization\'s stores while another is active', () => {
    // "Direct navigation or refresh cannot restore Organization A data while
    // Organization B is active." A refresh re-reads the record; it must keep
    // answering with B.
    claimOrgRoot(root, ORG_A);
    seed(root, 'org-a-data');
    writeActiveOrgSync(root, ORG_B);

    for (let refresh = 0; refresh < 3; refresh += 1) {
      const stores = orgStoreRoot(root, readActiveOrg(root));
      expect(stores).toBe(path.join(root, ORGS_DIR, ORG_B));
      expect(stores).not.toBe(root);
    }
  });

  it('every store moves together, so none is left behind shared', () => {
    // "Chat history, tasks and responses, traces, artifacts, projects, skills
    // or memory" — the ticket lists them, and one left behind is the bug.
    claimOrgRoot(root, ORG_A);
    const env = orgStoreEnv(root, ORG_B);
    const subtree = path.join(root, ORGS_DIR, ORG_B);
    expect(env.DATABASE_URI).toContain(subtree);       // chats, tasks, responses
    expect(env.COWORK_PROJECTS_DIR).toBe(path.join(subtree, 'projects'));
    expect(env.COWORK_FILES_DIR).toBe(path.join(subtree, 'files'));
    expect(env.COWORK_SKILLS_DIR).toBe(path.join(subtree, 'skills'));
    expect(env.COWORK_MEMORY_DIR).toBe(path.join(subtree, 'memory'));
    expect(env.COWORK_VAULT_DIR).toBe(path.join(subtree, 'data-vault'));
    expect(env.COWORK_CODING_DIR).toBe(path.join(subtree, 'coding'));
    expect(env.COWORK_SITE_LESSONS_DIR).toBe(path.join(subtree, 'site_lessons'));
    expect(env.ANTON_COWORK_STATE_DIR).toBe(subtree);  // publish history
    expect(env.ANTON_SKILLS_ROOT_DIR).toBe(path.join(subtree, 'anton', 'skills'));
  });

  it('keeps an upgraded install on its data, under the organization it was in', () => {
    // The regression that matters most: this is the one that could break for
    // every existing user. The organization the token already named claims the
    // root, so a ranked default preferring a different one cannot take it.
    seed(root, 'existing-history');
    expect(orgStoreRoot(root, readActiveOrg(root))).toBe(root);

    claimOrgRoot(root, ORG_A);                 // the organization already in use
    writeActiveOrgSync(root, ORG_A);
    expect(orgStoreRoot(root, readActiveOrg(root))).toBe(root);
    expect(fs.readFileSync(path.join(root, 'cowork.db'), 'utf-8')).toBe('existing-history');

    // A different organization does NOT inherit it.
    writeActiveOrgSync(root, ORG_B);
    expect(orgStoreRoot(root, readActiveOrg(root))).toBe(path.join(root, ORGS_DIR, ORG_B));
  });

  it('leaves a single-organization install on exactly the paths it had', () => {
    claimOrgRoot(root, ORG_A);
    writeActiveOrgSync(root, ORG_A);
    expect(orgStoreEnv(root, readActiveOrg(root))).toEqual({});
  });
});
