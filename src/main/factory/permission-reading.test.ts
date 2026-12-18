import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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
  classifyPermission, codexConfigCopy, readingSkipsAsks, settingsStopStart, type CodexPermissionReading, type PermissionReading, type PermissionReadRequest,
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
/* Codex's system and managed files for these tests, which never read the machine's own. */
const CODEX_SYSTEM = '/nonexistent-etc/codex/config.toml';
const CODEX_MANAGED = '/nonexistent-etc/codex/managed_config.toml';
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
    codexAdminFiles: { system: CODEX_SYSTEM, managed: CODEX_MANAGED },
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
    sharedSettingsUnread: false, userAllowRules: false, claudeVersion: '2.1.337', settingsFile: USER_SETTINGS, autoModeDisabled: false, configDirFromEnv: false,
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

  /* The reading says so too, since the go's --permission-mode auto then
     starts the agent in default, which the card's line names. */
  it('reads the built-in mode as default where any settings file, managed included, turns auto mode off, and says auto mode is off', async () => {
    expect(await readClaude({ [`${MANAGED}/managed-settings.json`]: json({ disableAutoMode: 'disable' }) }))
      .toEqual(claudeReading({ defaultMode: 'default', autoModeDisabled: true }));
    expect(await readClaude({ [USER_SETTINGS]: json({ permissions: { defaultMode: 'auto', disableAutoMode: 'disable' } }) }))
      .toEqual(claudeReading({ defaultMode: 'default', source: 'user', autoModeDisabled: true }));
    expect(await readClaude({ [USER_SETTINGS]: json({ permissions: { defaultMode: 'auto' } }) }))
      .toEqual(claudeReading({ defaultMode: 'auto', source: 'user', autoModeDisabled: false }));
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
      `refs/remotes/${'u'.repeat(255)}/${'r'.repeat(255)}`,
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
      ['a tracking ref past the limit', `refs/remotes/${'u'.repeat(255)}/${'r'.repeat(256)}`],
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
    harness: 'codex_tab', approvalPolicy: null, sandboxMode: null, defaultPermissions: null, fileKeys: [], unknown: null, adminFile: null,
    managed: null, configFile: CODEX_CONFIG, rulesFile: `${HOME}/.codex/rules/default.rules`, codexHomeFromEnv: false, ...fields,
  });

  it.each([
    ['untrusted', 'approval_policy = "untrusted"\n', { approvalPolicy: 'untrusted', fileKeys: ['approval_policy'] }, 'setting', true],
    ['untrusted with danger-full-access', 'approval_policy = "untrusted"\nsandbox_mode = "danger-full-access"\n',
      { approvalPolicy: 'untrusted', sandboxMode: 'danger-full-access', fileKeys: ['approval_policy', 'sandbox_mode'] }, 'skips_asks', true],
    ['danger-full-access', 'sandbox_mode = "danger-full-access"\n', { sandboxMode: 'danger-full-access', fileKeys: ['sandbox_mode'] }, 'skips_asks', false],
    ['never', 'approval_policy = "never"\n', { approvalPolicy: 'never', fileKeys: ['approval_policy'] }, 'skips_asks_refuses', false],
    ['never with danger-full-access', 'approval_policy = "never"\nsandbox_mode = "danger-full-access"\n',
      { approvalPolicy: 'never', sandboxMode: 'danger-full-access', fileKeys: ['approval_policy', 'sandbox_mode'] }, 'skips_asks_full_access', false],
    ['default_permissions = ":workspace"', 'approval_policy = "on-request"\ndefault_permissions = ":workspace"\n',
      { approvalPolicy: 'on-request', defaultPermissions: ':workspace', fileKeys: ['approval_policy', 'default_permissions'] }, 'setting', false],
    ['a custom default_permissions profile', 'default_permissions = "wide"\n', { defaultPermissions: 'wide', fileKeys: ['default_permissions'] },
      'unclear', false],
    ['a granular approval table', '[approval_policy.granular]\nsandbox_approval = true\nrules = true\nmcp_elicitations = true\n',
      { approvalPolicy: 'granular', fileKeys: ['approval_policy'] }, 'unclear', false],
    ['never as a table', 'approval_policy = { never = {} }\n', { approvalPolicy: 'never', fileKeys: ['approval_policy'] }, 'skips_asks_refuses', false],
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
      approvalPolicy: 'on-request', fileKeys: ['approval_policy'], configFile: '/codex-home/config.toml', rulesFile: '/codex-home/rules/default.rules',
      codexHomeFromEnv: true,
    }));
  });

  it.each([
    ['a top-level profile', 'profile = "fast"\napproval_policy = "on-request"\n[profiles.fast]\napproval_policy = "never"\n'],
    ['a profile the file does not define', 'profile = "missing"\napproval_policy = "on-request"\n'],
    ['a profile name that is not text', 'profile = 7\n'],
  ])('reads %s, which Codex 0.175.0 no longer supports and won’t start on, as unknown', async (_case, text) => {
    const reading = await readCodex({ [CODEX_CONFIG]: text });
    expect(reading).toEqual(codexReading({ unknown: 'legacy_profile' }));
    expect(classifyPermission(reading)).toEqual({ harness: 'codex_tab', setting: { kind: 'unknown' }, retiredPolicy: false });
  });

  it('reads a [profiles] table that no profile key picks as no keys set, as Codex does', async () => {
    expect(await readCodex({ [CODEX_CONFIG]: '[profiles.fast]\napproval_policy = "never"\n' })).toEqual(codexReading({}));
  });

  it.each([
    ['an unparseable file', 'approval_policy = '],
    ['a sandbox_mode that is not text', 'sandbox_mode = ["read-only"]\n'],
    ['a default_permissions that is not text', 'default_permissions = true\n'],
    ['an approval_policy that is a number', 'approval_policy = 1\n'],
  ])('reads %s as unknown', async (_case, text) => {
    const reading = await readCodex({ [CODEX_CONFIG]: text });
    expect(reading).toEqual(codexReading({ unknown: 'unreadable' }));
    expect(classifyPermission(reading)).toEqual({ harness: 'codex_tab', setting: { kind: 'unknown' }, retiredPolicy: false });
  });

  it.each(['EACCES', 'EFBIG', 'EIO', 'ENOTDIR', 'EILSEQ'])('reads a config.toml whose read fails with %s as unknown, never as empty', async (code) => {
    expect(await readCodex({ [CODEX_CONFIG]: { code } })).toEqual(codexReading({ unknown: 'unreadable' }));
  });

  it('opens only the system file, config.toml and the managed file, never auth.json or anything else in the Codex folder', async () => {
    const files = fakeFiles({
      [CODEX_CONFIG]: 'approval_policy = "on-request"\n',
      [`${HOME}/.codex/auth.json`]: json({ OPENAI_API_KEY: 'sk-planted' }),
    });
    await readPermissionReading({ harness: 'codex_tab', workingFolder: WORKTREE }, sources(files));
    expect(files.opened).toEqual([CODEX_SYSTEM, CODEX_CONFIG, CODEX_MANAGED]);
  });

  it('reads /etc/codex/config.toml and /etc/codex/managed_config.toml when no test names other files', async () => {
    const files = fakeFiles({ '/etc/codex/config.toml': 'sandbox_mode = "danger-full-access"\n' });
    const reading = await readPermissionReading({ harness: 'codex_tab', workingFolder: WORKTREE }, sources(files, { codexAdminFiles: undefined }));
    expect(reading).toEqual(codexReading({ sandboxMode: 'danger-full-access' }));
    expect(files.opened).toEqual(['/etc/codex/config.toml', CODEX_CONFIG, '/etc/codex/managed_config.toml']);
  });

  describe('with the system file beneath config.toml', () => {
    it('takes a key only the system file sets, which config.toml’s copy then sets at its top', async () => {
      const reading = await readCodex({ [CODEX_SYSTEM]: 'approval_policy = "never"\nsandbox_mode = "danger-full-access"\n' });
      expect(reading).toEqual(codexReading({
        approvalPolicy: 'never', sandboxMode: 'danger-full-access', adminFile: { layer: 'system', path: CODEX_SYSTEM },
      }));
      expect(classifyPermission(reading)).toEqual({ harness: 'codex_tab', setting: { kind: 'skips_asks_full_access' }, retiredPolicy: false });
      expect(codexConfigCopy('answer', reading as CodexPermissionReading)).toMatchObject({ kind: 'codex_top', file: CODEX_CONFIG });
    });

    it('lets config.toml’s approval_policy outrank the system file’s, and keeps the sandbox config.toml leaves alone', async () => {
      const reading = await readCodex({
        [CODEX_SYSTEM]: 'approval_policy = "never"\nsandbox_mode = "danger-full-access"\n',
        [CODEX_CONFIG]: 'approval_policy = "on-request"\n',
      });
      expect(reading).toEqual(codexReading({ approvalPolicy: 'on-request', sandboxMode: 'danger-full-access', fileKeys: ['approval_policy'] }));
      expect(classifyPermission(reading).setting).toEqual({ kind: 'skips_asks' });
      expect(codexConfigCopy('answer', reading as CodexPermissionReading)).toMatchObject({ kind: 'codex_replace', keys: ['approval_policy'] });
    });

    it('lets a good config.toml value replace a system value of a type Codex refuses, as Codex checks the merge', async () => {
      const reading = await readCodex({ [CODEX_SYSTEM]: 'sandbox_mode = 7\n', [CODEX_CONFIG]: 'sandbox_mode = "read-only"\n' });
      expect(reading).toEqual(codexReading({ sandboxMode: 'read-only', fileKeys: ['sandbox_mode'] }));
    });

    it('reads a system file that sets a top-level profile, which Codex 0.175.0 won’t start on, as unknown, and names it', async () => {
      const reading = await readCodex({
        [CODEX_SYSTEM]: 'profile = "team"\n[profiles.team]\napproval_policy = "never"\nsandbox_mode = "workspace-write"\n',
        [CODEX_CONFIG]: '[profiles.team]\nsandbox_mode = "read-only"\n',
      });
      expect(reading).toEqual(codexReading({ unknown: 'legacy_profile', adminFile: { layer: 'system', path: CODEX_SYSTEM } }));
    });

    it.each([
      ['the system file’s sandbox_mode', 'sandbox_mode = "danger-full-access"\n', 'default_permissions = ":read-only"\n',
        { defaultPermissions: ':read-only', fileKeys: ['default_permissions'] }],
      ['the system file’s default_permissions', 'default_permissions = ":danger-full-access"\n', 'sandbox_mode = "read-only"\n',
        { sandboxMode: 'read-only', fileKeys: ['sandbox_mode'] }],
    ])('takes the sandbox from config.toml’s one key over %s, as Codex takes it from the highest file that sets either', async (_case, system, user, fields) => {
      expect(await readCodex({ [CODEX_SYSTEM]: system, [CODEX_CONFIG]: user })).toEqual(codexReading(fields));
    });

    it('takes default_permissions over sandbox_mode where one file sets both', async () => {
      expect(await readCodex({ [CODEX_CONFIG]: 'sandbox_mode = "danger-full-access"\ndefault_permissions = ":read-only"\n' }))
        .toEqual(codexReading({ defaultPermissions: ':read-only', fileKeys: ['sandbox_mode', 'default_permissions'] }));
    });

    it('names the system file when the retired approval policy comes from it, and config.toml when that outranks it', async () => {
      expect(await readCodex({ [CODEX_SYSTEM]: 'approval_policy = "untrusted"\n' }))
        .toEqual(codexReading({ approvalPolicy: 'untrusted', adminFile: { layer: 'system', path: CODEX_SYSTEM } }));
      expect(await readCodex({ [CODEX_SYSTEM]: 'approval_policy = "never"\n', [CODEX_CONFIG]: 'approval_policy = "untrusted"\n' }))
        .toEqual(codexReading({ approvalPolicy: 'untrusted', fileKeys: ['approval_policy'] }));
    });

    it.each([
      ['doesn’t parse', 'approval_policy = ', 'unreadable'],
      ['sets a key of a type Codex refuses', 'default_permissions = true\n', 'unreadable'],
      ['names a profile nothing defines', 'profile = "missing"\n', 'legacy_profile'],
    ])('reads a system file that %s as unknown, and names it', async (_case, text, unknown) => {
      expect(await readCodex({ [CODEX_SYSTEM]: text, [CODEX_CONFIG]: 'approval_policy = "on-request"\n' }))
        .toEqual(codexReading({ unknown, adminFile: { layer: 'system', path: CODEX_SYSTEM } }));
    });

    it.each(['EACCES', 'EIO', 'ENOTDIR', 'EILSEQ'])('reads a system file whose read fails with %s as unknown, and names it', async (code) => {
      expect(await readCodex({ [CODEX_SYSTEM]: { code }, [CODEX_CONFIG]: 'approval_policy = "on-request"\n' }))
        .toEqual(codexReading({ unknown: 'unreadable', adminFile: { layer: 'system', path: CODEX_SYSTEM } }));
    });

    it('names config.toml, not the system file, when config.toml is the file Codex won’t start on', async () => {
      expect(await readCodex({ [CODEX_SYSTEM]: 'approval_policy = "never"\n', [CODEX_CONFIG]: 'sandbox_mode = 7\n' }))
        .toEqual(codexReading({ unknown: 'unreadable' }));
    });
  });

  describe('with the managed file over config.toml', () => {
    const MANAGED_FILE = { layer: 'managed', path: CODEX_MANAGED };

    it('takes the managed file’s keys over config.toml’s, names the keys it sets, and names it for its approval_policy', async () => {
      const reading = await readCodex({
        [CODEX_CONFIG]: 'approval_policy = "on-request"\nsandbox_mode = "read-only"\n',
        [CODEX_MANAGED]: 'approval_policy = "never"\nsandbox_mode = "danger-full-access"\n',
      });
      expect(reading).toEqual(codexReading({
        approvalPolicy: 'never', sandboxMode: 'danger-full-access', fileKeys: ['approval_policy', 'sandbox_mode'], adminFile: MANAGED_FILE,
        managed: { path: CODEX_MANAGED, keys: ['approval_policy', 'sandbox_mode'] },
      }));
      expect(classifyPermission(reading).setting).toEqual({ kind: 'skips_asks_full_access' });
    });

    it('takes the sandbox from a managed default_permissions over config.toml’s sandbox_mode, and names no file for an approval_policy it leaves alone', async () => {
      expect(await readCodex({
        [CODEX_CONFIG]: 'approval_policy = "on-request"\nsandbox_mode = "read-only"\n',
        [CODEX_MANAGED]: 'default_permissions = ":workspace"\n',
      })).toEqual(codexReading({
        approvalPolicy: 'on-request', defaultPermissions: ':workspace', fileKeys: ['approval_policy', 'sandbox_mode'],
        managed: { path: CODEX_MANAGED, keys: ['default_permissions'] },
      }));
    });

    it('reads the retired approval policy from the managed file over config.toml’s, and names the managed file', async () => {
      expect(await readCodex({ [CODEX_CONFIG]: 'approval_policy = "on-request"\n', [CODEX_MANAGED]: 'approval_policy = "untrusted"\n' }))
        .toEqual(codexReading({
          approvalPolicy: 'untrusted', fileKeys: ['approval_policy'], adminFile: MANAGED_FILE, managed: { path: CODEX_MANAGED, keys: ['approval_policy'] },
        }));
    });

    it.each([
      ['sets a top-level profile', 'profile = "team"\n', 'legacy_profile'],
      ['doesn’t parse', 'approval_policy = ', 'unreadable'],
    ])('reads a managed file that %s as unknown, and names it', async (_case, text, unknown) => {
      expect(await readCodex({ [CODEX_CONFIG]: 'approval_policy = "on-request"\n', [CODEX_MANAGED]: text }))
        .toEqual(codexReading({ unknown, adminFile: MANAGED_FILE }));
    });

    it('reads a managed file whose read fails as unknown, and names it', async () => {
      expect(await readCodex({ [CODEX_MANAGED]: { code: 'EACCES' } })).toEqual(codexReading({ unknown: 'unreadable', adminFile: MANAGED_FILE }));
    });
  });

  describe('on disk', () => {
    let dir: string;

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'permission-reading-'));
    });

    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it('reads a real Codex folder that holds auth.json, and opens only the system file, config.toml and the managed file', async () => {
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
      const systemFile = join(dir, 'etc', 'codex', 'config.toml');
      const managedFile = join(dir, 'etc', 'codex', 'managed_config.toml');
      await mkdir(dirname(systemFile), { recursive: true });
      await writeFile(systemFile, 'approval_policy = "never"\ndefault_permissions = ":workspace"\n');
      const reading = await readPermissionReading(
        { harness: 'codex_tab', workingFolder: WORKTREE },
        sources(counting, { env: { HOME, CODEX_HOME: codexHome }, codexAdminFiles: { system: systemFile, managed: managedFile } }),
      );
      expect(reading).toMatchObject({
        approvalPolicy: 'on-request', sandboxMode: 'workspace-write', defaultPermissions: null, adminFile: null, unknown: null,
      });
      expect(opened).toEqual([systemFile, join(codexHome, 'config.toml'), managedFile]);
      expect(JSON.stringify(reading)).not.toContain('sk-planted');
    });

    it('reads a config.toml that dotfiles link into place', async () => {
      await mkdir(join(dir, 'dotfiles'));
      await writeFile(join(dir, 'dotfiles', 'config.toml'), 'approval_policy = "never"\n');
      await mkdir(join(dir, 'codex'));
      await symlink(join(dir, 'dotfiles', 'config.toml'), join(dir, 'codex', 'config.toml'));
      const reading = await readPermissionReading({ harness: 'codex_tab', workingFolder: null },
        sources(diskConfigFiles, { env: { HOME, CODEX_HOME: join(dir, 'codex') } }));
      expect(reading).toMatchObject({ approvalPolicy: 'never', unknown: null });
      expect(classifyPermission(reading).setting).toEqual({ kind: 'skips_asks_refuses' });
    });

    it('reads a config.toml that isn’t UTF-8 as unknown, as Codex won’t load it', async () => {
      await writeFile(join(dir, 'config.toml'), Buffer.concat([Buffer.from('# caf'), Buffer.from([0xe9]), Buffer.from('\napproval_policy = "on-request"\n')]));
      const reading = await readPermissionReading({ harness: 'codex_tab', workingFolder: null },
        sources(diskConfigFiles, { env: { HOME, CODEX_HOME: dir } }));
      expect(reading).toMatchObject({ approvalPolicy: null, unknown: 'unreadable' });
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
        'autoModeDisabled', 'claudeVersion', 'configDirFromEnv', 'defaultMode', 'harness', 'notApplied', 'refusedBypassFallback', 'settingsFile', 'sharedSettingsUnread',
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
  const read = (keys: object) => ({
    kind: 'read', keys: {
      approvalPolicy: null, sandboxMode: null, defaultPermissions: null, approvalLayer: null, userKeys: [], managedKeys: [], invalid: null, ...keys,
    },
  });
  const invalidOf = (layers: Parameters<typeof codexPermissionKeys>[0]) => {
    const keys = codexPermissionKeys(layers);
    return keys.kind === 'read' ? keys.keys.invalid : keys;
  };

  it('keeps only the three keys', () => {
    expect(codexPermissionKeys([{ kind: 'user', text: 'model = "o5"\napproval_policy = "on-request"\n[mcp_servers.linear]\ncommand = "linear"\n' }]))
      .toEqual(read({ approvalPolicy: 'on-request', approvalLayer: 'user', userKeys: ['approval_policy'] }));
  });

  it('reads no file as no keys', () => {
    expect(codexPermissionKeys([{ kind: 'system', text: null }, { kind: 'user', text: null }])).toEqual(read({}));
  });

  it('lets a trusted project file’s approval_policy outrank the user’s and the system file’s, and takes the sandbox from the highest file that sets one', () => {
    expect(codexPermissionKeys([
      { kind: 'system', text: 'approval_policy = "never"\nsandbox_mode = "danger-full-access"\ndefault_permissions = ":workspace"\n' },
      { kind: 'user', text: 'sandbox_mode = "workspace-write"\n' },
      { kind: 'project', text: 'approval_policy = "on-request"\n' },
    ])).toEqual(read({ approvalPolicy: 'on-request', sandboxMode: 'workspace-write', approvalLayer: 'project', userKeys: ['sandbox_mode'] }));
  });

  it('takes the sandbox from the managed file over a project file, and names the keys the managed file sets', () => {
    expect(codexPermissionKeys([
      { kind: 'user', text: 'approval_policy = "on-request"\n' },
      { kind: 'project', text: 'default_permissions = ":workspace"\n' },
      { kind: 'managed', text: 'sandbox_mode = "read-only"\n' },
    ])).toEqual(read({ approvalPolicy: 'on-request', sandboxMode: 'read-only', approvalLayer: 'user', userKeys: ['approval_policy'], managedKeys: ['sandbox_mode'] }));
  });

  it('leaves a project file’s profile out, as Codex ignores it', () => {
    expect(codexPermissionKeys([
      { kind: 'user', text: 'approval_policy = "on-request"\n' },
      { kind: 'project', text: 'profile = "wide"\n[profiles.wide]\napproval_policy = "never"\n' },
    ])).toEqual(read({ approvalPolicy: 'on-request', approvalLayer: 'user', userKeys: ['approval_policy'] }));
    expect(codexPermissionKeys([{ kind: 'project', text: 'profile = "missing"\n' }])).toEqual(read({}));
  });

  it('names the layer Codex won’t start on, and why', () => {
    expect(codexPermissionKeys([{ kind: 'user', text: 'approval_policy = "never"\n' }, { kind: 'project', text: 'sandbox_mode = 1\n' }]))
      .toEqual({ kind: 'unknown', layer: 'project', cause: 'unreadable' });
    expect(codexPermissionKeys([{ kind: 'system', text: '[profiles\n' }, { kind: 'user', text: 'approval_policy = "never"\n' }]))
      .toEqual({ kind: 'unknown', layer: 'system', cause: 'unreadable' });
    expect(codexPermissionKeys([{ kind: 'system', text: 'profile = "a"\n[profiles.a]\nsandbox_mode = 1\n' }, { kind: 'user', text: '[profiles.a]\nmodel = "o5"\n' }]))
      .toEqual({ kind: 'unknown', layer: 'system', cause: 'legacy_profile' });
    expect(codexPermissionKeys([{ kind: 'user', text: 'approval_policy = "never"\n' }, { kind: 'managed', text: 'profile = "a"\n' }]))
      .toEqual({ kind: 'unknown', layer: 'managed', cause: 'legacy_profile' });
  });

  /* Each value Codex 0.175.0 exited on as it loaded the merge ("unknown
     variant", "missing field", "expected empty table", "default_permissions
     requires a `[permissions]` table", "refers to undefined profile",
     "refers to unknown built-in profile"), from the layer the merge takes it
     from. */
  it.each([
    ['an approval_policy it doesn’t know', 'user', 'approval_policy = "bogus"\n', 'approval_policy', 'approval_policy = "bogus"'],
    ['"granular" as a word', 'user', 'approval_policy = "granular"\n', 'approval_policy', 'approval_policy = "granular"'],
    ['a policy’s name in another case', 'project', 'approval_policy = "On-Request"\n', 'approval_policy', 'approval_policy = "On-Request"'],
    ['a granular table without its required fields', 'user', '[approval_policy.granular]\nsandbox_approval = true\n', 'approval_policy',
      '[approval_policy.granular]'],
    ['a granular table with a field that isn’t a boolean', 'user',
      '[approval_policy.granular]\nsandbox_approval = true\nrules = true\nmcp_elicitations = true\nskill_approval = 3\n', 'approval_policy',
      '[approval_policy.granular]'],
    ['a table that names an old policy', 'system', '[approval_policy.reject]\nsandbox_approval = true\n', 'approval_policy', '[approval_policy.reject]'],
    ['a policy’s table with something under it', 'user', 'approval_policy = { never = { x = 1 } }\n', 'approval_policy', '[approval_policy.never]'],
    ['an empty approval table', 'managed', 'approval_policy = {}\n', 'approval_policy', '[approval_policy]'],
    ['a sandbox_mode it doesn’t know', 'user', 'sandbox_mode = "bogus"\n', 'sandbox_mode', 'sandbox_mode = "bogus"'],
    ['a sandbox_mode it doesn’t know, beside a default_permissions that applies', 'user',
      'sandbox_mode = "external-sandbox"\ndefault_permissions = ":workspace"\n', 'sandbox_mode', 'sandbox_mode = "external-sandbox"'],
    ['a built-in profile it doesn’t know', 'system', 'default_permissions = ":bogus"\n', 'default_permissions', 'default_permissions = ":bogus"'],
    ['a built-in profile’s name in another case', 'managed', 'default_permissions = ":Workspace"\n', 'default_permissions',
      'default_permissions = ":Workspace"'],
    ['a profile with no [permissions] table', 'user', 'default_permissions = "workspace"\n', 'default_permissions', 'default_permissions = "workspace"'],
    ['a profile the [permissions] table doesn’t define', 'project', 'default_permissions = "mine"\n[permissions.other.filesystem]\n":root" = "read"\n',
      'default_permissions', 'default_permissions = "mine"'],
  ] as const)('names %s, by its layer', (_case, layer, text, key, setting) => {
    expect(invalidOf([{ kind: layer, text }])).toEqual({ layer, key, setting });
  });

  /* Each of these started Codex 0.175.0: it checks the merged value, and it
     looks up the profile of a default_permissions only where that key
     applies the sandbox. */
  it.each([
    ['each policy as a word', [{ kind: 'user', text: 'approval_policy = "on-failure"\n' }], { approvalPolicy: 'on-failure' }],
    ['a policy’s table over an empty table', [{ kind: 'user', text: 'approval_policy = { never = {} }\n' }], { approvalPolicy: 'never' }],
    ['a policy’s table over an empty list', [{ kind: 'user', text: 'approval_policy = { on-request = [] }\n' }], { approvalPolicy: 'on-request' }],
    ['a whole granular table, with a key Codex ignores',
      [{ kind: 'user', text: '[approval_policy.granular]\nsandbox_approval = true\nrules = false\nmcp_elicitations = true\nrequest_permissions = true\nnotes = 1\n' }],
      { approvalPolicy: 'granular' }],
    ['a granular table two files complete',
      [{ kind: 'system', text: '[approval_policy.granular]\nsandbox_approval = true\n' }, { kind: 'user', text: '[approval_policy.granular]\nrules = true\nmcp_elicitations = false\n' }],
      { approvalPolicy: 'granular' }],
    ['a project file’s sandbox_mode over the user’s unknown one',
      [{ kind: 'user', text: 'sandbox_mode = "bogus"\n' }, { kind: 'project', text: 'sandbox_mode = "read-only"\n' }], { sandboxMode: 'read-only' }],
    ['the user’s approval_policy over the system file’s unknown one',
      [{ kind: 'system', text: 'approval_policy = "bogus"\n' }, { kind: 'user', text: 'approval_policy = "on-request"\n' }], { approvalPolicy: 'on-request' }],
    ['a managed sandbox_mode over the user’s unknown one',
      [{ kind: 'user', text: 'sandbox_mode = "bogus"\n' }, { kind: 'managed', text: 'sandbox_mode = "read-only"\n' }], { sandboxMode: 'read-only' }],
    ['each built-in profile', [{ kind: 'user', text: 'default_permissions = ":danger-full-access"\n' }], { defaultPermissions: ':danger-full-access' }],
    ['a profile its own file defines',
      [{ kind: 'user', text: 'default_permissions = "mine"\n[permissions.mine.filesystem]\n":root" = "read"\n' }], { defaultPermissions: 'mine' }],
    ['a profile only the project file defines',
      [{ kind: 'user', text: 'default_permissions = "mine"\n' }, { kind: 'project', text: '[permissions.mine.filesystem]\n":root" = "read"\n' }],
      { defaultPermissions: 'mine' }],
    ['a managed profile the user’s file defines',
      [{ kind: 'user', text: '[permissions.corp.filesystem]\n":root" = "read"\n' }, { kind: 'managed', text: 'default_permissions = "corp"\n' }],
      { defaultPermissions: 'corp' }],
    ['an undefined profile a higher file’s sandbox_mode outranks',
      [{ kind: 'system', text: 'default_permissions = "typo"\n' }, { kind: 'user', text: 'sandbox_mode = "read-only"\n' }], { sandboxMode: 'read-only' }],
    ['an undefined profile a higher file’s built-in replaces',
      [{ kind: 'user', text: 'default_permissions = "typo"\n' }, { kind: 'project', text: 'default_permissions = ":workspace"\n' }],
      { defaultPermissions: ':workspace' }],
  ] as const)('names nothing for %s', (_case, layers, keys) => {
    const read = codexPermissionKeys(layers);
    expect(read).toMatchObject({ kind: 'read', keys: { ...keys, invalid: null } });
  });

  it('gives a file’s keys no prototype to reach', () => {
    expect(codexPermissionKeys([
      { kind: 'system', text: '[__proto__]\napproval_policy = "never"\n' },
      { kind: 'user', text: '[__proto__]\nsandbox_mode = "read-only"\n' },
    ])).toEqual(read({}));
    expect(({} as Record<string, unknown>).approval_policy).toBeUndefined();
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
  it('accepts a hosted Claude project only as a bounded project id paired with its mode', () => {
    const hosted = { harness: 'claude_code', workingFolder: WORKTREE, launchMode: 'mindshub', projectId: 'project-1' };
    expect(parsePermissionReadRequest(hosted)).toEqual({ ...hosted, baseRef: null });
    for (const changes of [{ harness: 'codex_tab' }, { projectId: '../other' }, { projectId: undefined }, { launchMode: undefined }]) {
      expect(parsePermissionReadRequest({ ...hosted, ...changes })).toBeNull();
    }
  });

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
