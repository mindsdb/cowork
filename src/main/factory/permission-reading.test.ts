import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const diagnosticMock = vi.hoisted(() => vi.fn());
vi.mock('../../shared/diagnostics', () => ({ diagnostic: diagnosticMock }));

import { readFileSync, writeFileSync } from 'node:fs';
import {
  bridgeReadsPermission, CLAUDE_AGENTS, CLAUDE_CELLS, CLAUDE_CODE_VERSION, claudeCellReading, claudeSkipsAsks, CODEX_AGENTS, CODEX_CELLS,
  codexCellReading, codexTabLaunches, launchCell, launchText, layOut, type LaunchCapture, type Launched,
} from '../../../tests/helpers/permissionBothWays';
import { hostedAgentsRun } from '../../shared/factory-launch';
import {
  classifyPermission, readingSkipsAsks, settingsStopStart, type PermissionReading, type PermissionReadRequest,
} from '../../shared/factory-permission';
import { diskConfigFiles, type ConfigFiles } from './permission-keys';
import {
  codexLocations,
  codexPermissionKeys,
  parsePermissionReadRequest,
  readPermissionReading,
  type PermissionReadingSources,
} from './permission-reading';

/* A file's text, or the errno code its read fails with. */
type FakeFile = string | { readonly code: string };

/* Injected files that count every path opened, so no test reads the real home. */
function fakeFiles(files: Readonly<Record<string, FakeFile>>): ConfigFiles & { readonly opened: string[] } {
  const opened: string[] = [];
  return {
    opened,
    async readText(path) {
      opened.push(path);
      const file: FakeFile = Object.hasOwn(files, path) ? files[path] : { code: 'ENOENT' };
      if (typeof file === 'string') return file;
      throw Object.assign(new Error(file.code), { code: file.code });
    },
    async listDirectory(path) {
      opened.push(path);
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    },
  };
}

const json = (value: unknown): string => JSON.stringify(value);

const HOME = '/Users/tester';
const WORKTREE = '/w/repo-wt';
const MAIN = '/w/repo';
const MANAGED = '/Library/Application Support/ClaudeCode';
const USER_SETTINGS = `${HOME}/.claude/settings.json`;
const PROJECT_SETTINGS = `${WORKTREE}/.claude/settings.json`;
const LOCAL_SETTINGS = `${MAIN}/.claude/settings.local.json`;
const CODEX_CONFIG = `${HOME}/.codex/config.toml`;
const SENTINEL = 'Bash(echo cowork-sentinel-4417)';

/* No repository holds a file at any ref unless a test says so. */
const noBlob: PermissionReadingSources['readGitBlob'] = async () => {
  throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
};

function sources(files: ConfigFiles, overrides: Partial<PermissionReadingSources> = {}): PermissionReadingSources {
  return {
    env: { HOME, PATH: '/usr/bin' },
    homeDir: '/nonexistent-home',
    managedDir: MANAGED,
    mainCheckoutRoot: vi.fn(async () => MAIN),
    readGitBlob: vi.fn(noBlob),
    claudeVersion: vi.fn(async () => '2.1.337'),
    files,
    ...overrides,
  };
}

function readClaude(
  files: Readonly<Record<string, FakeFile>>,
  overrides: Partial<PermissionReadingSources> = {},
  request: Partial<PermissionReadRequest> = {},
): Promise<PermissionReading> {
  return readPermissionReading({ harness: 'claude_code', workingFolder: WORKTREE, ...request }, sources(fakeFiles(files), overrides));
}

function readCodex(files: Readonly<Record<string, FakeFile>>, overrides: Partial<PermissionReadingSources> = {}): Promise<PermissionReading> {
  return readPermissionReading({ harness: 'codex_tab', workingFolder: WORKTREE }, sources(fakeFiles(files), overrides));
}

beforeEach(() => {
  diagnosticMock.mockReset();
});

describe('the Claude Code reading', () => {
  const claudeReading = (fields: object) => ({
    harness: 'claude_code', defaultMode: null, source: 'builtin', refusedBypassFallback: false, notApplied: null, unreadable: null,
    sharedSettingsUnread: false, userAllowRules: false, claudeVersion: '2.1.337', settingsFile: USER_SETTINGS, configDirFromEnv: false,
    ...fields,
  });

  it.each([
    ['bypassPermissions', 'skips_asks'],
    ['dontAsk', 'dont_ask'],
    ['auto', 'auto'],
  ])('reads a user %s default', async (mode, kind) => {
    const reading = await readClaude({ [USER_SETTINGS]: json({ permissions: { defaultMode: mode } }) });
    expect(reading).toEqual(claudeReading({ defaultMode: mode, source: 'user' }));
    expect(classifyPermission(reading)).toMatchObject({ setting: { kind } });
  });

  it('records a project auto default as not applied and reads the next scope', async () => {
    const reading = await readClaude({
      [PROJECT_SETTINGS]: json({ permissions: { defaultMode: 'auto' } }),
      [USER_SETTINGS]: json({ permissions: { defaultMode: 'acceptEdits' } }),
    });
    expect(reading).toEqual(claudeReading({ defaultMode: 'acceptEdits', source: 'user', notApplied: { mode: 'auto', scope: 'project' } }));
    const alone = await readClaude({ [PROJECT_SETTINGS]: json({ permissions: { defaultMode: 'auto' } }) });
    expect(alone).toEqual(claudeReading({ notApplied: { mode: 'auto', scope: 'project' } }));
    expect(classifyPermission(alone)).toMatchObject({ setting: { kind: 'builtin' }, notApplied: { mode: 'auto', scope: 'project' } });
  });

  it('reads no default anywhere as the built-in default', async () => {
    const reading = await readClaude({ [USER_SETTINGS]: json({ permissions: { allow: ['Read'] } }) });
    expect(reading).toEqual(claudeReading({ userAllowRules: true }));
    expect(classifyPermission(reading)).toMatchObject({ setting: { kind: 'builtin' } });
  });

  it('says whether the user’s settings file has allow rules, counting a file it couldn’t read, and never what they are', async () => {
    const rules = (text: FakeFile | undefined) => readClaude(text === undefined ? {} : { [USER_SETTINGS]: text });
    expect(await rules(json({ permissions: { allow: [SENTINEL] } }))).toMatchObject({ userAllowRules: true });
    expect(JSON.stringify(await rules(json({ permissions: { allow: [SENTINEL] } })))).not.toContain('cowork-sentinel-4417');
    for (const none of [json({ permissions: { allow: [] } }), json({ permissions: { defaultMode: 'plan' } }), undefined]) {
      expect(await rules(none)).toMatchObject({ userAllowRules: false });
    }
    for (const unread of ['{', { code: 'EACCES' }] as const) expect(await rules(unread)).toMatchObject({ userAllowRules: true });
  });

  it('reads a lone project bypassPermissions as default from that file, which Claude Code starts in', async () => {
    const reading = await readClaude({ [PROJECT_SETTINGS]: json({ permissions: { defaultMode: 'bypassPermissions' } }) });
    expect(reading).toEqual(claudeReading({
      defaultMode: 'default', source: 'project', refusedBypassFallback: true, notApplied: { mode: 'bypassPermissions', scope: 'project' },
    }));
    expect(classifyPermission(reading)).toMatchObject({ setting: { kind: 'mode', mode: 'default' }, outranksUserFile: null });
  });

  it.each([['2.1.250', '2.1.250'], ['an unread version', null]])(
    'warns on a project bypassPermissions on %s, which applies it', async (_case, version) => {
      const reading = await readClaude({
        [PROJECT_SETTINGS]: json({ permissions: { defaultMode: 'bypassPermissions' } }),
        [USER_SETTINGS]: json({ permissions: { defaultMode: 'plan' } }),
      }, { claudeVersion: vi.fn(async () => version) });
      expect(reading).toEqual(claudeReading({ defaultMode: 'bypassPermissions', source: 'project', claudeVersion: version }));
      expect(readingSkipsAsks(reading)).toBe(true);
    },
  );

  it('asks for the Claude Code version with the tab’s environment', async () => {
    const claudeVersion = vi.fn(async () => '2.1.336');
    expect(await readClaude({}, { claudeVersion })).toMatchObject({ claudeVersion: '2.1.336' });
    expect(claudeVersion).toHaveBeenCalledWith({ HOME, PATH: '/usr/bin' });
  });

  it.each([
    ['not JSON', '{"permissions": ', 'not_json'],
    ['the wrong shape', json({ permissions: ['Read'] }), 'bad_shape'],
    ['unreadable', { code: 'EACCES' }, 'unreadable'],
    ['a link the read refuses', { code: 'ELOOP' }, 'unreadable'],
  ] as const)('reads a settings file that is %s as unknown, names it, and keeps the rest', async (_case, file, problem) => {
    const reading = await readClaude({
      [PROJECT_SETTINGS]: file,
      [USER_SETTINGS]: json({ permissions: { defaultMode: 'acceptEdits' } }),
    });
    expect(reading).toEqual(claudeReading({ defaultMode: 'acceptEdits', source: 'user', unreadable: { scope: 'project', problem } }));
    expect(classifyPermission(reading)).toMatchObject({ setting: { kind: 'unknown' }, unreadable: { scope: 'project', problem } });
  });

  it('names the highest-precedence own file it couldn’t read', async () => {
    const reading = await readClaude({ [USER_SETTINGS]: '{', [LOCAL_SETTINGS]: json({ permissions: 'all' }) });
    expect(reading).toMatchObject({ unreadable: { scope: 'local', problem: 'bad_shape' } });
  });

  describe('a settings file as Claude Code parses it', () => {
    it('reads a user bypassPermissions saved with a byte-order mark, and warns', async () => {
      const reading = await readClaude({ [USER_SETTINGS]: `\uFEFF${json({ permissions: { defaultMode: 'bypassPermissions' } })}` });
      expect(reading).toEqual(claudeReading({ defaultMode: 'bypassPermissions', source: 'user' }));
      expect(classifyPermission(reading)).toMatchObject({ setting: { kind: 'skips_asks' } });
    });

    it.each([['', 'an empty file'], ['\n  \n', 'a whitespace-only file']])('reads %j, %s, as no settings, never as unknown', async (text) => {
      const reading = await readClaude({ [PROJECT_SETTINGS]: text, [LOCAL_SETTINGS]: text, [USER_SETTINGS]: json({ permissions: { defaultMode: 'plan' } }) });
      expect(reading).toEqual(claudeReading({ defaultMode: 'plan', source: 'user' }));
    });

    it.each([
      ['bypassPermissions', 'skips_asks'],
      ['dontAsk', 'dont_ask'],
    ])('names a project defaultMode the schema rejects, and keeps the user’s %s warning', async (mode, kind) => {
      for (const rejected of ['Plan', 'acceptedits', 5]) {
        const reading = await readClaude({
          [PROJECT_SETTINGS]: json({ permissions: { defaultMode: rejected } }),
          [USER_SETTINGS]: json({ permissions: { defaultMode: mode } }),
        });
        expect(reading).toEqual(claudeReading({ defaultMode: mode, source: 'user', unreadable: { scope: 'project', problem: 'bad_shape' } }));
        expect(classifyPermission(reading).setting).toEqual({ kind });
      }
    });

    it('reads manual as default', async () => {
      const reading = await readClaude({ [USER_SETTINGS]: json({ permissions: { defaultMode: 'manual' } }) });
      expect(reading).toEqual(claudeReading({ defaultMode: 'default', source: 'user' }));
      expect(classifyPermission(reading).setting).toEqual({ kind: 'mode', mode: 'default' });
    });

    it.each([
      ['at the top', { disableAutoMode: true, permissions: { defaultMode: 'plan' } }],
      ['under permissions', { permissions: { defaultMode: 'plan', disableAutoMode: 'off' } }],
    ])('names a file whose disableAutoMode %s is anything but "disable", which Claude Code skips', async (_case, file) => {
      const reading = await readClaude({ [USER_SETTINGS]: json(file) });
      expect(reading).toEqual(claudeReading({ unreadable: { scope: 'user', problem: 'bad_shape' }, userAllowRules: true }));
      expect(classifyPermission(reading).setting).toEqual({ kind: 'unknown' });
    });

    it('reads the mode of a file whose enabledPlugins has the wrong shape, and names the file', async () => {
      const reading = await readClaude({ [USER_SETTINGS]: json({ enabledPlugins: ['x'], permissions: { defaultMode: 'bypassPermissions' } }) });
      expect(reading).toEqual(claudeReading({ defaultMode: 'bypassPermissions', source: 'user', unreadable: { scope: 'user', problem: 'bad_shape' } }));
      expect(classifyPermission(reading).setting).toEqual({ kind: 'skips_asks' });
    });
  });

  it('reads the built-in mode as default where any settings file, managed included, turns auto mode off', async () => {
    expect(await readClaude({ [`${MANAGED}/managed-settings.json`]: json({ disableAutoMode: 'disable' }) }))
      .toEqual(claudeReading({ defaultMode: 'default' }));
    expect(await readClaude({ [USER_SETTINGS]: json({ permissions: { defaultMode: 'auto', disableAutoMode: 'disable' } }) }))
      .toEqual(claudeReading({ defaultMode: 'default', source: 'user' }));
  });

  it('is not unknown over a managed file or .claude.json it could not read, and leaves managed settings’ mode out', async () => {
    const reading = await readClaude({
      [`${MANAGED}/managed-settings.json`]: json({ permissions: { defaultMode: 'bypassPermissions' } }),
      [`${MANAGED}/managed-mcp.json`]: '{',
      [`${HOME}/.claude.json`]: '{',
      [USER_SETTINGS]: json({ permissions: { defaultMode: 'plan' } }),
    });
    expect(reading).toEqual(claudeReading({ defaultMode: 'plan', source: 'user' }));
  });

  it('opens only the settings files: no .claude.json, .mcp.json or plugin file', async () => {
    const files = fakeFiles({});
    await readPermissionReading({ harness: 'claude_code', workingFolder: WORKTREE, baseRef: null }, sources(files));
    expect(files.opened.filter((path) => !path.startsWith(MANAGED)).sort()).toEqual(
      [LOCAL_SETTINGS, `${WORKTREE}/.claude/settings.local.json`, PROJECT_SETTINGS, USER_SETTINGS].sort(),
    );
  });

  it('reads a worktree’s local file from the main checkout’s root, over the worktree’s own', async () => {
    const mainCheckoutRoot = vi.fn(async () => MAIN);
    const reading = await readClaude({
      [LOCAL_SETTINGS]: json({ permissions: { defaultMode: 'plan' } }),
      [`${WORKTREE}/.claude/settings.local.json`]: json({ permissions: { defaultMode: 'dontAsk' } }),
      [USER_SETTINGS]: json({ permissions: { defaultMode: 'acceptEdits' } }),
    }, { mainCheckoutRoot });
    expect(reading).toEqual(claudeReading({ defaultMode: 'plan', source: 'local' }));
    expect(mainCheckoutRoot).toHaveBeenCalledWith(WORKTREE, { HOME, PATH: '/usr/bin' });
    expect(await readClaude({ [`${WORKTREE}/.claude/settings.local.json`]: json({ permissions: { defaultMode: 'dontAsk' } }) }))
      .toEqual(claudeReading({ defaultMode: 'dontAsk', source: 'local' }));
  });

  it('reads a Project folder that is the home folder once, as the user’s own file, with no note that contradicts it', async () => {
    const reading = await readClaude({ [USER_SETTINGS]: json({ permissions: { defaultMode: 'auto' } }) },
      { mainCheckoutRoot: vi.fn(async () => null) }, { workingFolder: HOME });
    expect(reading).toEqual(claudeReading({ defaultMode: 'auto', source: 'user' }));
  });

  describe('the shared settings file at the base ref', () => {
    const blobs = (text: string) => vi.fn<PermissionReadingSources['readGitBlob']>(async () => text);

    it('reads the file the worktree will hold, not the checkout’s, so a base dontAsk warns', async () => {
      const readGitBlob = blobs(json({ permissions: { defaultMode: 'dontAsk' } }));
      const reading = await readClaude({ [PROJECT_SETTINGS]: json({ permissions: { allow: ['Read'] } }) }, { readGitBlob }, { baseRef: 'main' });
      expect(reading).toEqual(claudeReading({ defaultMode: 'dontAsk', source: 'project' }));
      expect(classifyPermission(reading).setting).toEqual({ kind: 'dont_ask' });
      expect(readGitBlob).toHaveBeenCalledWith(WORKTREE, 'main', '.claude/settings.json', expect.any(Number), { HOME, PATH: '/usr/bin' });
    });

    it('shows no warning for a checkout dontAsk the base branch doesn’t have', async () => {
      const files = { [PROJECT_SETTINGS]: json({ permissions: { defaultMode: 'dontAsk' } }) };
      expect(readingSkipsAsks(await readClaude(files))).toBe(true);
      expect(readingSkipsAsks(await readClaude(files, { readGitBlob: blobs(json({ permissions: {} })) }, { baseRef: 'main' }))).toBe(false);
      expect(await readClaude(files, {}, { baseRef: 'main' })).toEqual(claudeReading({}));
    });

    it.each([
      ['a failed git read', new Error('git exited 128')],
      ['a base ref that names no commit yet', Object.assign(new Error('The base ref names no commit'), { code: 'ENOREF' })],
    ])('says %s went unread, apart from the files that stop Start, and keeps the user’s warning', async (_case, failure) => {
      const readGitBlob = vi.fn<PermissionReadingSources['readGitBlob']>(async () => { throw failure; });
      const reading = await readClaude({ [USER_SETTINGS]: json({ permissions: { defaultMode: 'dontAsk' } }) }, { readGitBlob }, { baseRef: 'main' });
      expect(reading).toEqual(claudeReading({ defaultMode: 'dontAsk', source: 'user', sharedSettingsUnread: true }));
      expect(classifyPermission(reading)).toMatchObject({ setting: { kind: 'dont_ask' }, unreadable: null });
    });

    it('still names a base file that isn’t JSON or is too large, which the worktree’s copy would stop Start on', async () => {
      expect(await readClaude({}, { readGitBlob: blobs('{"permissions": ') }, { baseRef: 'main' }))
        .toEqual(claudeReading({ unreadable: { scope: 'project', problem: 'not_json' } }));
      const tooLarge = vi.fn<PermissionReadingSources['readGitBlob']>(async () => { throw Object.assign(new Error('EFBIG'), { code: 'EFBIG' }); });
      expect(await readClaude({}, { readGitBlob: tooLarge }, { baseRef: 'main' }))
        .toEqual(claudeReading({ unreadable: { scope: 'project', problem: 'unreadable' } }));
    });

    it.each([
      'main', 'release/2.1', 'feature/a_b-c.d', 'feat+x', 'jörg/eng-1-foo', 'user@x', '0123456789abcdef0123456789abcdef01234567',
      `refs/heads/${'x'.repeat(255)}`,
    ])('reads the base ref %s through git', async (baseRef) => {
      const readGitBlob = blobs(json({ permissions: { defaultMode: 'dontAsk' } }));
      expect(await readClaude({}, { readGitBlob }, { baseRef })).toEqual(claudeReading({ defaultMode: 'dontAsk', source: 'project' }));
      expect(readGitBlob).toHaveBeenCalledWith(WORKTREE, baseRef, '.claude/settings.json', expect.any(Number), { HOME, PATH: '/usr/bin' });
    });

    it.each([
      ['an option', '-main'],
      ['an option to git', '--output=/tmp/x'],
      ['a path inside the ref', 'main:.claude/settings.json'],
      ['a range', 'main..evil'],
      ['a space', 'main branch'],
      ['a control character', 'main\u0001'],
      ['a reflog selector', 'main@{1}'],
      ['a part that starts with a dot', 'feat/.hidden'],
      ['a part that ends in .lock', 'feat.lock/x'],
      ['an empty part', 'feat//x'],
      ['a trailing dot', 'main.'],
      ['HEAD', 'HEAD'],
      ['an empty ref', ''],
      ['a ref past the limit', `refs/heads/${'x'.repeat(256)}`],
    ])('reads the user’s files and says the shared file went unread for %s, with no git run', async (_case, baseRef) => {
      const readGitBlob = blobs(json({ permissions: { defaultMode: 'plan' } }));
      const reading = await readClaude({ [USER_SETTINGS]: json({ permissions: { defaultMode: 'bypassPermissions' } }) }, { readGitBlob }, { baseRef });
      expect(reading).toEqual(claudeReading({ defaultMode: 'bypassPermissions', source: 'user', sharedSettingsUnread: true }));
      expect(readGitBlob).not.toHaveBeenCalled();
    });
  });

  it('reads only the user’s and managed files for a private folder, which holds no project settings', async () => {
    const files = fakeFiles({
      [USER_SETTINGS]: json({ permissions: { defaultMode: 'dontAsk' } }),
      [PROJECT_SETTINGS]: json({ permissions: { defaultMode: 'plan' } }),
      [LOCAL_SETTINGS]: json({ permissions: { defaultMode: 'plan' } }),
    });
    const mainCheckoutRoot = vi.fn(async () => MAIN);
    const reading = await readPermissionReading({ harness: 'claude_code', workingFolder: null }, sources(files, { mainCheckoutRoot }));
    expect(reading).toEqual(claudeReading({ defaultMode: 'dontAsk', source: 'user' }));
    expect(mainCheckoutRoot).not.toHaveBeenCalled();
    // No folder's project files at all, wherever a wrong folder might point.
    expect(files.opened.filter(path => path !== USER_SETTINGS && (path.endsWith('/.claude/settings.json')
      || path.endsWith('/.claude/settings.local.json') || path.endsWith('/.mcp.json')))).toEqual([]);
  });

  it('reads the settings file in CLAUDE_CONFIG_DIR from the login shell, and names it', async () => {
    const reading = await readClaude({
      '/cfg/settings.json': json({ permissions: { defaultMode: 'default' } }),
      [USER_SETTINGS]: json({ permissions: { defaultMode: 'bypassPermissions' } }),
    }, { env: { HOME, CLAUDE_CONFIG_DIR: '/cfg' } });
    expect(reading).toEqual(claudeReading({ defaultMode: 'default', source: 'user', settingsFile: '/cfg/settings.json', configDirFromEnv: true }));
  });

  it('ignores a relative CLAUDE_CONFIG_DIR and takes HOME from the login shell', async () => {
    const reading = await readClaude({}, { env: { HOME: '/Users/shell', CLAUDE_CONFIG_DIR: 'cfg' } });
    expect(reading).toMatchObject({ settingsFile: '/Users/shell/.claude/settings.json', configDirFromEnv: false });
  });
});

describe('the Codex reading', () => {
  const codexReading = (fields: object) => ({
    harness: 'codex_tab', approvalPolicy: null, sandboxMode: null, defaultPermissions: null, profile: null, unknown: false,
    configFile: CODEX_CONFIG, rulesFile: `${HOME}/.codex/rules/default.rules`, codexHomeFromEnv: false, ...fields,
  });

  it.each([
    ['untrusted', 'approval_policy = "untrusted"\n', { approvalPolicy: 'untrusted' }, 'setting', true],
    ['untrusted with danger-full-access', 'approval_policy = "untrusted"\nsandbox_mode = "danger-full-access"\n',
      { approvalPolicy: 'untrusted', sandboxMode: 'danger-full-access' }, 'skips_asks', true],
    ['danger-full-access', 'sandbox_mode = "danger-full-access"\n', { sandboxMode: 'danger-full-access' }, 'skips_asks', false],
    ['never', 'approval_policy = "never"\n', { approvalPolicy: 'never' }, 'skips_asks_refuses', false],
    ['never with danger-full-access', 'approval_policy = "never"\nsandbox_mode = "danger-full-access"\n',
      { approvalPolicy: 'never', sandboxMode: 'danger-full-access' }, 'skips_asks_full_access', false],
    ['default_permissions = ":workspace"', 'approval_policy = "on-request"\ndefault_permissions = ":workspace"\n',
      { approvalPolicy: 'on-request', defaultPermissions: ':workspace' }, 'setting', false],
    ['a custom default_permissions profile', 'default_permissions = "wide"\n', { defaultPermissions: 'wide' }, 'unclear', false],
    ['a granular approval table', '[approval_policy.granular]\nsandbox_approval = true\n', { approvalPolicy: 'granular' }, 'unclear', false],
  ])('reads %s', async (_case, text, fields, kind, retiredPolicy) => {
    const reading = await readCodex({ [CODEX_CONFIG]: text });
    expect(reading).toEqual(codexReading(fields));
    expect(classifyPermission(reading)).toEqual({ harness: 'codex_tab', setting: { kind }, retiredPolicy });
  });

  it('reads a missing config.toml as no keys set', async () => {
    expect(await readCodex({})).toEqual(codexReading({}));
  });

  it('reads config.toml in $CODEX_HOME from the login shell, and names its files', async () => {
    const reading = await readCodex({
      '/codex-home/config.toml': 'approval_policy = "on-request"\n',
      [CODEX_CONFIG]: 'approval_policy = "never"\n',
    }, { env: { HOME, CODEX_HOME: '/codex-home' } });
    expect(reading).toEqual(codexReading({
      approvalPolicy: 'on-request', configFile: '/codex-home/config.toml', rulesFile: '/codex-home/rules/default.rules', codexHomeFromEnv: true,
    }));
  });

  it('lets the active profile’s keys override the top-level ones', async () => {
    const text = [
      'profile = "fast"',
      'approval_policy = "on-request"',
      'sandbox_mode = "read-only"',
      '[profiles.fast]',
      'approval_policy = "never"',
      '[profiles.other]',
      'sandbox_mode = "danger-full-access"',
    ].join('\n');
    const reading = await readCodex({ [CODEX_CONFIG]: text });
    expect(reading).toEqual(codexReading({ approvalPolicy: 'never', sandboxMode: 'read-only', profile: 'fast' }));
  });

  it.each([
    ['an unparseable file', 'approval_policy = '],
    ['a profile the file does not define', 'profile = "missing"\napproval_policy = "on-request"\n'],
    ['a profile name that is not text', 'profile = 7\n'],
    ['a sandbox_mode that is not text', 'sandbox_mode = ["read-only"]\n'],
    ['a default_permissions that is not text', 'default_permissions = true\n'],
    ['an approval_policy that is a number', 'approval_policy = 1\n'],
  ])('reads %s as unknown', async (_case, text) => {
    const reading = await readCodex({ [CODEX_CONFIG]: text });
    expect(reading).toEqual(codexReading({ unknown: true }));
    expect(classifyPermission(reading)).toEqual({ harness: 'codex_tab', setting: { kind: 'unknown' }, retiredPolicy: false });
  });

  it.each(['EACCES', 'EFBIG', 'EIO', 'ENOTDIR', 'EILSEQ'])('reads a config.toml whose read fails with %s as unknown, never as empty', async (code) => {
    expect(await readCodex({ [CODEX_CONFIG]: { code } })).toEqual(codexReading({ unknown: true }));
  });

  it('opens only config.toml, never auth.json or anything else in the Codex folder', async () => {
    const files = fakeFiles({
      [CODEX_CONFIG]: 'approval_policy = "on-request"\n',
      [`${HOME}/.codex/auth.json`]: json({ OPENAI_API_KEY: 'sk-planted' }),
    });
    await readPermissionReading({ harness: 'codex_tab', workingFolder: WORKTREE }, sources(files));
    expect(files.opened).toEqual([CODEX_CONFIG]);
  });

  describe('on disk', () => {
    let dir: string;

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'permission-reading-'));
    });

    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it('reads a real Codex folder that holds auth.json, and opens only config.toml', async () => {
      const codexHome = join(dir, 'codex');
      await mkdir(join(codexHome, 'rules'), { recursive: true });
      await writeFile(join(codexHome, 'config.toml'), 'approval_policy = "on-request"\nsandbox_mode = "workspace-write"\n');
      await writeFile(join(codexHome, 'auth.json'), json({ OPENAI_API_KEY: 'sk-planted' }));
      await writeFile(join(codexHome, 'rules', 'default.rules'), 'prefix_rule(pattern = ["git", "add"], decision = "allow")\n');
      const opened: string[] = [];
      const counting: ConfigFiles = {
        readText: (path, maxBytes) => { opened.push(path); return diskConfigFiles.readText(path, maxBytes); },
        listDirectory: async (path) => { opened.push(path); return []; },
      };
      const reading = await readPermissionReading(
        { harness: 'codex_tab', workingFolder: WORKTREE },
        sources(counting, { env: { HOME, CODEX_HOME: codexHome } }),
      );
      expect(reading).toMatchObject({ approvalPolicy: 'on-request', sandboxMode: 'workspace-write', unknown: false });
      expect(opened).toEqual([join(codexHome, 'config.toml')]);
      expect(JSON.stringify(reading)).not.toContain('sk-planted');
    });

    it('reads a config.toml that dotfiles link into place', async () => {
      await mkdir(join(dir, 'dotfiles'));
      await writeFile(join(dir, 'dotfiles', 'config.toml'), 'approval_policy = "never"\n');
      await mkdir(join(dir, 'codex'));
      await symlink(join(dir, 'dotfiles', 'config.toml'), join(dir, 'codex', 'config.toml'));
      const reading = await readPermissionReading({ harness: 'codex_tab', workingFolder: null },
        sources(diskConfigFiles, { env: { HOME, CODEX_HOME: join(dir, 'codex') } }));
      expect(reading).toMatchObject({ approvalPolicy: 'never', unknown: false });
      expect(classifyPermission(reading).setting).toEqual({ kind: 'skips_asks_refuses' });
    });

    it('reads a config.toml that isn’t UTF-8 as unknown, as Codex won’t load it', async () => {
      await writeFile(join(dir, 'config.toml'), Buffer.concat([Buffer.from('# caf'), Buffer.from([0xe9]), Buffer.from('\napproval_policy = "on-request"\n')]));
      const reading = await readPermissionReading({ harness: 'codex_tab', workingFolder: null },
        sources(diskConfigFiles, { env: { HOME, CODEX_HOME: dir } }));
      expect(reading).toMatchObject({ approvalPolicy: null, unknown: true });
    });
  });
});

describe('what the reading leaves out', () => {
  it('returns and logs nothing of the user’s allow, ask and deny rules, MCP servers or file text', async () => {
    const console = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) => vi.spyOn(globalThis.console, method));
    try {
      const rules = { allow: [SENTINEL], ask: [SENTINEL], deny: [SENTINEL] };
      const reading = await readClaude({
        [USER_SETTINGS]: json({ permissions: { defaultMode: 'acceptEdits', ...rules }, env: { TOKEN: SENTINEL } }),
        [PROJECT_SETTINGS]: json({ permissions: rules }),
        [LOCAL_SETTINGS]: json({ permissions: { ...rules, defaultMode: 'auto' } }),
        [`${HOME}/.claude.json`]: json({ mcpServers: { linear: { command: 'linear-mcp', env: { KEY: SENTINEL } } } }),
        [`${WORKTREE}/.mcp.json`]: json({ mcpServers: { github: { url: 'https://api.githubcopilot.com/mcp/', headers: { X: SENTINEL } } } }),
      });
      expect(reading).toMatchObject({ defaultMode: 'acceptEdits', notApplied: { mode: 'auto', scope: 'local' } });
      expect(JSON.stringify(reading)).not.toContain('cowork-sentinel-4417');
      expect(Object.keys(reading).sort()).toEqual([
        'claudeVersion', 'configDirFromEnv', 'defaultMode', 'harness', 'notApplied', 'refusedBypassFallback', 'settingsFile', 'sharedSettingsUnread',
        'source', 'unreadable', 'userAllowRules',
      ]);
      expect(diagnosticMock).not.toHaveBeenCalled();
      for (const spy of console) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of console) spy.mockRestore();
    }
  });

  it('logs nothing over a file it could not parse', async () => {
    const console = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) => vi.spyOn(globalThis.console, method));
    try {
      await readCodex({ [CODEX_CONFIG]: `approval_policy = "${SENTINEL}` });
      await readClaude({ [USER_SETTINGS]: `{"permissions": {"allow": ["${SENTINEL}"]` });
      expect(diagnosticMock).not.toHaveBeenCalled();
      for (const spy of console) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of console) spy.mockRestore();
    }
  });
});

describe('codexPermissionKeys', () => {
  it('keeps only the three keys', () => {
    expect(codexPermissionKeys('model = "o5"\napproval_policy = "on-request"\n[mcp_servers.linear]\ncommand = "linear"\n'))
      .toEqual({ approvalPolicy: 'on-request', sandboxMode: null, defaultPermissions: null, profile: null });
  });
});

describe('codexLocations', () => {
  it('uses $CODEX_HOME when it is absolute, else ~/.codex under the shell’s HOME, else the home folder', () => {
    expect(codexLocations({ CODEX_HOME: '/c' }, '/h')).toEqual({ configFile: '/c/config.toml', rulesFile: '/c/rules/default.rules', fromEnv: true });
    expect(codexLocations({ CODEX_HOME: 'c', HOME: '/shell' }, '/h')).toEqual({
      configFile: '/shell/.codex/config.toml', rulesFile: '/shell/.codex/rules/default.rules', fromEnv: false,
    });
    expect(codexLocations({ CODEX_HOME: '' }, '/h').configFile).toBe('/h/.codex/config.toml');
  });
});

describe('parsePermissionReadRequest', () => {
  it('takes either harness with an absolute folder, or with none', () => {
    expect(parsePermissionReadRequest({ harness: 'claude_code', workingFolder: WORKTREE }))
      .toEqual({ harness: 'claude_code', workingFolder: WORKTREE, baseRef: null });
    expect(parsePermissionReadRequest({ harness: 'codex_tab', workingFolder: '/a/b c', extra: 1 }))
      .toEqual({ harness: 'codex_tab', workingFolder: '/a/b c', baseRef: null });
    expect(parsePermissionReadRequest({ harness: 'claude_code', workingFolder: null })).toEqual({ harness: 'claude_code', workingFolder: null, baseRef: null });
  });

  it.each(['main', 'feat+x', '-main', 'main..evil', `refs/heads/${'x'.repeat(300)}`, ''])(
    'takes the text base ref %j with a folder, leaving its check to the read', (baseRef) => {
      expect(parsePermissionReadRequest({ harness: 'claude_code', workingFolder: WORKTREE, baseRef }))
        .toEqual({ harness: 'claude_code', workingFolder: WORKTREE, baseRef });
    },
  );

  it('refuses a base ref that is not text', () => {
    for (const baseRef of [7, ['main'], { ref: 'main' }]) {
      expect(parsePermissionReadRequest({ harness: 'claude_code', workingFolder: WORKTREE, baseRef })).toBeNull();
    }
  });

  it('refuses a base ref with no folder to read it in', () => {
    expect(parsePermissionReadRequest({ harness: 'claude_code', workingFolder: null, baseRef: 'main' })).toBeNull();
  });

  it.each([
    ['null', null],
    ['a list', ['claude_code', WORKTREE]],
    ['another harness', { harness: 'codex_engine', workingFolder: WORKTREE }],
    ['no harness', { workingFolder: WORKTREE }],
    ['no folder key', { harness: 'claude_code' }],
    ['a relative folder', { harness: 'claude_code', workingFolder: 'w/repo' }],
    ['a .. segment', { harness: 'claude_code', workingFolder: '/w/../etc' }],
    ['a trailing .. segment', { harness: 'claude_code', workingFolder: '/w/repo/..' }],
    ['a NUL byte', { harness: 'claude_code', workingFolder: '/w/re\0po' }],
    ['a folder that is not text', { harness: 'claude_code', workingFolder: 7 }],
    ['a folder past the limit', { harness: 'claude_code', workingFolder: `/${'a'.repeat(4096)}` }],
  ])('refuses %s', (_case, value) => {
    expect(parsePermissionReadRequest(value)).toBeNull();
  });
});

describe('hostedAgentsRun', () => {
  it('is true on Apple silicon Macs only', () => {
    expect(hostedAgentsRun('darwin', 'arm64')).toBe(true);
    expect(hostedAgentsRun('darwin', 'x64')).toBe(false);
    expect(hostedAgentsRun('linux', 'arm64')).toBe(false);
    expect(hostedAgentsRun('win32', 'arm64')).toBe(false);
  });
});

/* The both-ways table. Each cell's files sit on disk
   (tests/helpers/permissionBothWays.ts). At the head the line reads them as
   the window asks for them, and the real launcher starts the agent on them,
   with no pick and with Ask in the Inbox. The base column is the same
   module's run at b01853b9, the commit before the card kept Start off on a
   reading: its warnings, its Start before the go and its launches, in the
   fixture below. A cell's warning is checked against what the harness
   itself does with its files, never against the reader, and the head's
   Start before the go against whether the launch refuses a file the reading
   names. No launch changes from the base. The engine cells live in
   cowork-server's tests/factory/test_permission_setting.py.
   BOTH_WAYS_TABLE=<file> writes the rows for the report. */
describe('the permission line, both ways', () => {
  /* Captured by captureBase() in an export of that commit (git archive),
     with the helper copied in. */
  const base: LaunchCapture = JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'permission-both-ways-b01853b9.json'), 'utf8'));
  const rows: Record<string, unknown>[] = [];
  let parent: string;

  beforeAll(async () => {
    parent = await mkdtemp(join(tmpdir(), 'permission-both-ways-'));
  });

  afterAll(async () => {
    await rm(parent, { recursive: true, force: true });
    if (process.env.BOTH_WAYS_TABLE) writeFileSync(process.env.BOTH_WAYS_TABLE, JSON.stringify(rows, null, 2));
  });

  it('reads the setting at the base and the head, and launches a "Codex · your sign-in" go at the head only', () => {
    expect([base.readsPermission, bridgeReadsPermission()]).toEqual([true, true]);
    expect([base.codexTabLaunches, codexTabLaunches()]).toEqual([false, true]);
  });

  for (const agent of CLAUDE_AGENTS) {
    it.each(CLAUDE_CELLS.map((cell) => [cell.name, cell] as const))(`Claude Code, ${agent}: %s`, async (_name, cell) => {
      const version = cell.version ?? CLAUDE_CODE_VERSION;
      const layout = await layOut(cell, parent);
      const reading = await claudeCellReading(cell, layout);
      const warns = readingSkipsAsks(reading);
      expect(warns).toBe(claudeSkipsAsks(cell));
      expect(reading).toMatchObject({ sharedSettingsUnread: cell.sharedSettingsUnread ?? false });
      const startOff = settingsStopStart(reading);
      expect(startOff).toBe(cell.stopsStart ?? false);
      const refuses = Boolean(cell.rejectsFile || cell.launcherRefuses);
      const refused: Launched = { kind: 'refused', reason: 'config_unreadable' };
      const launched = await launchCell(layout, agent, null, version);
      expect(launched).toEqual(refuses ? refused : { kind: 'launched', flag: null, shown: cell.claudeCode });
      const asked = warns ? await launchCell(layout, agent, 'default', version) : null;
      if (asked) expect(asked).toEqual(refuses ? refused : { kind: 'launched', flag: '--permission-mode default', shown: 'default' });
      const atBase = base.claude.find((row) => row.cell === cell.name && row.agent === agent);
      if (!atBase) throw new Error(`The base fixture has no ${agent} row for "${cell.name}"`);
      expect(launched).toEqual(atBase.launched);
      rows.push({
        harness: 'Claude · your sign-in', agent, setting: cell.name, skips_asks: claudeSkipsAsks(cell),
        base_warns: atBase.warns, head_warns: warns, base_start_off: atBase.startOff, head_start_off: startOff,
        base_launch: launchText(atBase.launched), head_launch: launchText(launched),
        base_shown: atBase.launched.kind === 'launched' ? atBase.launched.shown : null,
        head_shown: launched.kind === 'launched' ? launched.shown : null, ask_in_inbox_launch: asked && launchText(asked),
      });
    });
  }

  for (const agent of CODEX_AGENTS) {
    it.each(CODEX_CELLS.map((cell) => [cell.name, cell] as const))(`Codex, ${agent}: %s`, async (_name, cell) => {
      const layout = await layOut(cell, parent);
      const warns = readingSkipsAsks(await codexCellReading(layout));
      if (cell.codex !== 'unverified') expect(warns).toBe(cell.codex === 'skips_asks');
      const atBase = base.codex.find((row) => row.cell === cell.name);
      if (!atBase) throw new Error(`The base fixture has no reading for "${cell.name}"`);
      rows.push({
        harness: 'Codex · your sign-in', agent, setting: cell.name, skips_asks: cell.codex === 'unverified' ? null : cell.codex === 'skips_asks',
        base_warns: atBase.warns, head_warns: warns, base_launch: base.codexTabLaunches ? 'launches' : 'no launch',
        head_launch: codexTabLaunches() ? 'launches' : 'no launch', ask_in_inbox_launch: null,
      });
    });
  }
});
