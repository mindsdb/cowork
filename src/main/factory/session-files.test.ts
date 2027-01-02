import { execFile } from 'node:child_process';
import { chmod, lstat, mkdir, mkdtemp, open, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LAYERED_SKILL, SKILL_SCRIPT, refusedFiles, unsafeSkillMessage } from '../../../tests/helpers/pluginSkillWriters';
import { buildAskRules } from './ask-rules';
import { buildClaudeArgs } from './launch-args';
import { buildRelaunchArgs } from './resume-args';
import { buildSessionSettings, NO_EDIT_RULES } from './session-settings';
import { COWORK_MCP_SERVER, NO_CLAUDE_TRUST, type PluginSkill } from '../../shared/factory-contract';
import {
  COWORK_PLUGIN_NAME,
  buildMcpConfig,
  buildPluginManifest,
  buildTokensFile,
  capabilityTokenHashes,
  mintCapabilityTokens,
  replaceFileBeside,
  rewriteSessionFolder,
  sessionFilePaths,
  sessionFolderPath,
  settingsPredateStart,
  writeSessionFolder,
  type CapabilityTokens,
  type SessionFolderContents,
} from './session-files';

const SESSION_ID = '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23';

/* Each file list a writer must refuse whole. The `..` path climbs from the
   skill's folder to `<home>/factory/escape.md`. */
const REFUSED_FILES = refusedFiles('../../../../../escape.md');

/* A random source whose every call gives the next fill byte, so the minted
   tokens are known and different. */
function countingRandom(): (size: number) => Buffer {
  let fill = 0;
  return (size) => Buffer.alloc(size, ++fill);
}

/* A settings value JSON can't write (a BigInt), planted past the settings type
   to check that a write that fails changes nothing. */
const PLANTED_UNWRITABLE = { size: 1n } as unknown as SessionFolderContents['settings'];

describe('session paths', () => {
  it('puts the session folder under factory/sessions and each file in it', () => {
    const folder = sessionFolderPath('/acct', SESSION_ID);
    expect(folder).toBe(`/acct/factory/sessions/${SESSION_ID}`);
    expect(sessionFilePaths(folder)).toEqual({
      folder,
      settings: `${folder}/settings.json`,
      mcpConfig: `${folder}/mcp.json`,
      pluginDir: `${folder}/plugin`,
      pluginManifestDir: `${folder}/plugin/.claude-plugin`,
      pluginManifest: `${folder}/plugin/.claude-plugin/plugin.json`,
      pluginSkillsDir: `${folder}/plugin/skills`,
      memory: `${folder}/memory.md`,
      tokens: `${folder}/tokens.json`,
    });
  });

  it('throws on a relative home, an id that is not a session id, or a folder that is not absolute and normalized', () => {
    expect(() => sessionFolderPath('acct', SESSION_ID)).toThrow();
    for (const id of ['../../etc', SESSION_ID.toUpperCase(), '9e4a6b1c-2d3e-1f50-8a61-7b8c9d0e1f23', `${SESSION_ID}/x`]) {
      expect(() => sessionFolderPath('/acct', id)).toThrow();
    }
    for (const folder of ['acct/factory', '/acct/../etc', '/acct/./x', '/acct//x']) expect(() => sessionFilePaths(folder)).toThrow();
  });
});

describe('capability tokens', () => {
  it('mints three different tokens of 32 random bytes as base64url', () => {
    const tokens = mintCapabilityTokens(countingRandom());
    expect(tokens).toEqual({
      hooks: Buffer.alloc(32, 1).toString('base64url'),
      mcp: Buffer.alloc(32, 2).toString('base64url'),
      telemetry: Buffer.alloc(32, 3).toString('base64url'),
    });
    const real = mintCapabilityTokens();
    for (const token of Object.values(real)) expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(new Set(Object.values(real)).size).toBe(3);
  });

  it('hashes each token as the SHA-256 hex of its UTF-8 bytes', () => {
    expect(capabilityTokenHashes({ hooks: 'abc', mcp: '', telemetry: 'abc' })).toEqual({
      hooks: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      mcp: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      telemetry: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    });
  });

  it('keeps the hooks and MCP tokens in tokens.json and the telemetry token out', () => {
    expect(buildTokensFile({ hooks: 'h', mcp: 'm', telemetry: 't' })).toEqual({ hooks: 'h', mcp: 'm' });
  });
});

describe('session file shapes', () => {
  it('names one stdio server that runs cowork-mcp with the session folder, and tells it the 24 hours Claude Code waits on a call', () => {
    expect(buildMcpConfig('/acct', `/acct/factory/sessions/${SESSION_ID}`)).toEqual({
      mcpServers: { cowork: {
        type: 'stdio', command: '/acct/bin/cowork-mcp', args: [`/acct/factory/sessions/${SESSION_ID}`],
        timeout: 86_400_000, env: { COWORK_MCP_TOOL_TIMEOUT: '86400' },
      } },
    });
    expect(COWORK_MCP_SERVER).toBe('cowork');
  });

  it('names the plugin cowork-factory', () => {
    expect(buildPluginManifest()).toEqual({ name: 'cowork-factory' });
    expect(COWORK_PLUGIN_NAME).toBe('cowork-factory');
  });
});

describe('writeSessionFolder', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'session-files-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  function contents(tokens: CapabilityTokens, overrides: Partial<SessionFolderContents> = {}): SessionFolderContents {
    const folder = sessionFolderPath(home, SESSION_ID);
    return {
      settings: buildSessionSettings({
        accountHome: home,
        sessionFolder: folder,
        claudeVersion: '2.1.335', sendGateHolds: true, configFolders: { tab: '/Users/tester/.claude', personal: '/Users/tester/.claude' },
        asks: { rules: buildAskRules([]), readGate: null },
        telemetry: { choice: 'cowork', sidecarPort: 47_831, token: tokens.telemetry },
        ultracodeInSettings: false,
        autoMemoryDirectory: null, askFirst: false, editRules: NO_EDIT_RULES,
        readFolders: [], refusedEdits: [],
      }),
      mcpConfig: buildMcpConfig(home, folder),
      pluginManifest: buildPluginManifest(),
      memoryMd: '',
      tokens: buildTokensFile(tokens),
      pluginSkills: [],
      ...overrides,
    };
  }

  const mode = async (path: string): Promise<number> => (await lstat(path)).mode & 0o777;

  it.each(['claude_code', 'codex_tab'])('checks the private %s settings against the process start', async (harness) => {
    const paths = sessionFilePaths(sessionFolderPath(home, SESSION_ID));
    expect(await settingsPredateStart(home, SESSION_ID)).toBe(false);
    const files = contents(mintCapabilityTokens(), harness === 'codex_tab' ? { settings: {} } : {});
    expect(await writeSessionFolder(paths, files)).toEqual({ ok: true });
    const changed = (await lstat(paths.settings)).ctimeMs;
    expect(await settingsPredateStart(home, SESSION_ID, changed)).toBe(false);
    expect(await settingsPredateStart(home, SESSION_ID, changed + 1)).toBe(true);
    for (const dir of [paths.folder, join(paths.folder, '..')]) {
      const original = await mode(dir);
      await chmod(dir, 0o770);
      expect(await settingsPredateStart(home, SESSION_ID, changed + 1)).toBe(false);
      await chmod(dir, original);
    }
    await chmod(paths.settings, 0o644);
    expect(await settingsPredateStart(home, SESSION_ID, Number.MAX_SAFE_INTEGER)).toBe(false);
    await rm(paths.settings);
    await mkdir(paths.settings, { mode: 0o600 });
    expect(await settingsPredateStart(home, SESSION_ID, Number.MAX_SAFE_INTEGER)).toBe(false);
    await chmod(paths.settings, 0o700);
    await rm(paths.settings, { recursive: true });
    await symlink(paths.memory, paths.settings);
    expect(await settingsPredateStart(home, SESSION_ID, Number.MAX_SAFE_INTEGER)).toBe(false);
  });

  it('writes every file with mode 0600 in folders with mode 0700', async () => {
    const paths = sessionFilePaths(sessionFolderPath(home, SESSION_ID));
    const tokens = mintCapabilityTokens();
    const written = contents(tokens, { memoryMd: '' });
    expect(await writeSessionFolder(paths, written)).toEqual({ ok: true });

    for (const dir of [paths.folder, paths.pluginDir, paths.pluginManifestDir]) expect(await mode(dir)).toBe(0o700);
    for (const file of [paths.settings, paths.mcpConfig, paths.pluginManifest, paths.memory, paths.tokens]) {
      expect((await lstat(file)).isFile()).toBe(true);
      expect(await mode(file)).toBe(0o600);
    }
    expect((await stat(join(paths.folder, '..'))).mode & 0o022).toBe(0);
    expect((await readdir(paths.folder)).sort()).toEqual(['mcp.json', 'memory.md', 'plugin', 'settings.json', 'tokens.json']);

    expect(JSON.parse(await readFile(paths.settings, 'utf8'))).toEqual(written.settings);
    expect(JSON.parse(await readFile(paths.mcpConfig, 'utf8'))).toEqual(written.mcpConfig);
    expect(JSON.parse(await readFile(paths.pluginManifest, 'utf8'))).toEqual({ name: 'cowork-factory' });
    expect(JSON.parse(await readFile(paths.tokens, 'utf8'))).toEqual({ hooks: tokens.hooks, mcp: tokens.mcp });
    expect(await readFile(paths.memory, 'utf8')).toBe('');
  });

  it("writes the Review bundle to private plugin/skills/<name>/SKILL.md files", async () => {
    const paths = sessionFilePaths(sessionFolderPath(home, SESSION_ID));
    const names = ['cowork-review', 'findings-format', 'review-own-pr', 'small-fix'];
    const pluginSkills = names.map(name => ({ name, markdown: `---\nname: ${name}\n---\n# ${name}\n`, files: [] }));
    expect(await writeSessionFolder(paths, contents(mintCapabilityTokens(), { pluginSkills }))).toEqual({ ok: true });

    expect((await readdir(paths.pluginDir)).sort()).toEqual(['.claude-plugin', 'skills']);
    expect((await readdir(paths.pluginSkillsDir)).sort()).toEqual(names);
    expect(await mode(paths.pluginSkillsDir)).toBe(0o700);
    for (const skill of pluginSkills) {
      const skillDir = join(paths.pluginSkillsDir, skill.name);
      const file = join(skillDir, 'SKILL.md');
      expect(await mode(skillDir)).toBe(0o700);
      expect(await mode(file)).toBe(0o600);
      expect(await readFile(file, 'utf8')).toBe(skill.markdown);
      /* A skill with no files gets its SKILL.md alone. */
      expect(await readdir(skillDir)).toEqual(['SKILL.md']);
    }
  });

  it("writes a skill's files at their paths beside its SKILL.md, in private folders", async () => {
    const paths = sessionFilePaths(sessionFolderPath(home, SESSION_ID));
    expect(await writeSessionFolder(paths, contents(mintCapabilityTokens(), { pluginSkills: [LAYERED_SKILL] }))).toEqual({ ok: true });

    const skillDir = join(paths.pluginSkillsDir, LAYERED_SKILL.name);
    expect((await readdir(skillDir)).sort()).toEqual(['SKILL.md', 'references', 'replaced']);
    expect((await readdir(join(skillDir, 'references'))).sort()).toEqual(['checks', 'lint.md']);
    expect(await readFile(join(skillDir, 'SKILL.md'), 'utf8')).toBe(LAYERED_SKILL.markdown);
    for (const file of LAYERED_SKILL.files) {
      expect(await readFile(join(skillDir, file.path), 'utf8')).toBe(file.text);
      expect(await mode(join(skillDir, file.path))).toBe(0o600);
    }
    for (const dir of ['references', 'references/checks', 'replaced']) expect(await mode(join(skillDir, dir))).toBe(0o700);
  });

  it('writes a file the sidecar marks executable with mode 0700, so the skill runs it by its path, and no other', async () => {
    const paths = sessionFilePaths(sessionFolderPath(home, SESSION_ID));
    const skill = { ...LAYERED_SKILL, files: [...LAYERED_SKILL.files, SKILL_SCRIPT] };
    expect(await writeSessionFolder(paths, contents(mintCapabilityTokens(), { pluginSkills: [skill] }))).toEqual({ ok: true });
    const skillDir = join(paths.pluginSkillsDir, skill.name);
    expect(await mode(join(skillDir, SKILL_SCRIPT.path))).toBe(0o700);
    expect((await promisify(execFile)(join(skillDir, SKILL_SCRIPT.path), [], { encoding: 'utf8' })).stdout).toBe('checked\n');
    for (const path of ['SKILL.md', ...LAYERED_SKILL.files.map((file) => file.path)]) expect(await mode(join(skillDir, path))).toBe(0o600);
  });

  it.each(REFUSED_FILES)('refuses a skill whose files hold $label, and leaves no folder and nothing outside it', async ({ refusal, files }) => {
    const paths = sessionFilePaths(sessionFolderPath(home, SESSION_ID));
    const written = contents(mintCapabilityTokens(), { pluginSkills: [{ ...LAYERED_SKILL, files }] });
    /* The writer's own check refused, before any write could fail on its own. */
    expect(await writeSessionFolder(paths, written)).toEqual({ ok: false, reason: 'write_failed', detail: unsafeSkillMessage(refusal) });
    expect(await readdir(join(paths.folder, '..'))).toEqual([]);
    expect(await readdir(join(home, 'factory'))).toEqual(['sessions']);
  });

  it('writes no skills folder without a skill', async () => {
    const paths = sessionFilePaths(sessionFolderPath(home, SESSION_ID));
    expect(await writeSessionFolder(paths, contents(mintCapabilityTokens()))).toEqual({ ok: true });
    expect(await readdir(paths.pluginDir)).toEqual(['.claude-plugin']);
  });

  it.each(['../escape', 'Findings', 'a/b', ''])('refuses a skill named %j and leaves no folder', async (name) => {
    const paths = sessionFilePaths(sessionFolderPath(home, SESSION_ID));
    const written = contents(mintCapabilityTokens(), { pluginSkills: [{ name, markdown: 'x', files: [] }] });
    expect(await writeSessionFolder(paths, written)).toEqual({ ok: false, reason: 'write_failed', detail: unsafeSkillMessage('name_pattern') });
    expect(await readdir(join(paths.folder, '..'))).toEqual([]);
  });

  it('refuses a folder that is already there and writes nothing into it', async () => {
    const paths = sessionFilePaths(sessionFolderPath(home, SESSION_ID));
    expect(await writeSessionFolder(paths, contents(mintCapabilityTokens()))).toEqual({ ok: true });
    expect(await writeSessionFolder(paths, contents(mintCapabilityTokens()))).toMatchObject({ ok: false, reason: 'folder_exists' });
  });

  it('refuses a link in place of the folder and writes nothing where it points', async () => {
    const paths = sessionFilePaths(sessionFolderPath(home, SESSION_ID));
    const target = join(home, 'elsewhere');
    await mkdir(target);
    await mkdir(join(paths.folder, '..'), { recursive: true, mode: 0o700 });
    await symlink(target, paths.folder);
    expect(await writeSessionFolder(paths, contents(mintCapabilityTokens()))).toMatchObject({ ok: false, reason: 'folder_exists' });
    expect(await readdir(target)).toEqual([]);
  });

  it('refuses a sessions folder another user could write', async () => {
    const paths = sessionFilePaths(sessionFolderPath(home, SESSION_ID));
    await mkdir(join(paths.folder, '..'), { recursive: true });
    await chmod(join(paths.folder, '..'), 0o777);
    expect(await writeSessionFolder(paths, contents(mintCapabilityTokens()))).toMatchObject({ ok: false, reason: 'unsafe_parent' });
    expect(await readdir(join(paths.folder, '..'))).toEqual([]);
  });

  it('removes the folder again when a write fails', async () => {
    const paths = sessionFilePaths(sessionFolderPath(home, SESSION_ID));
    const broken = contents(mintCapabilityTokens(), { settings: PLANTED_UNWRITABLE });
    expect(await writeSessionFolder(paths, broken)).toMatchObject({ ok: false, reason: 'write_failed' });
    expect(await readdir(join(paths.folder, '..'))).toEqual([]);
  });

  it('never puts a token in claude arguments, while the files hold them', async () => {
    const folder = sessionFolderPath(home, SESSION_ID);
    const paths = sessionFilePaths(folder);
    const tokens = mintCapabilityTokens(countingRandom());
    expect(await writeSessionFolder(paths, contents(tokens))).toEqual({ ok: true });
    const result = buildClaudeArgs({
      name: 'build-12b',
      harnessSessionId: '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55',
      sessionFolder: folder,
      model: 'opus',
      effort: 'xhigh',
      ultracode: true,
      permissionMode: 'default',
      extraDirs: [join(home, 'other-repo')],
      startLine: 'Start work',
      coworkTools: 'flags',
      sendGateHolds: true,
      refusedEdits: [],
    });
    if (!result.ok) throw new Error(result.refused);

    const settingsText = await readFile(paths.settings, 'utf8');
    const tokensText = await readFile(paths.tokens, 'utf8');
    expect(settingsText).toContain(tokens.telemetry);
    expect(tokensText).toContain(tokens.hooks);
    expect(tokensText).toContain(tokens.mcp);
    for (const token of Object.values(tokens)) {
      for (const arg of result.args) expect(arg).not.toContain(token);
    }
    for (const hash of Object.values(capabilityTokenHashes(tokens))) {
      for (const arg of result.args) expect(arg).not.toContain(hash);
    }
    expect(settingsText).not.toContain(tokens.hooks);
    expect(settingsText).not.toContain(tokens.mcp);
    expect(tokensText).not.toContain(tokens.telemetry);
  });
});

describe('rewriteSessionFolder', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'session-rewrite-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  function contents(tokens: CapabilityTokens, port: number, overrides: Partial<SessionFolderContents> = {}): SessionFolderContents {
    const folder = sessionFolderPath(home, SESSION_ID);
    return {
      settings: buildSessionSettings({
        accountHome: home,
        sessionFolder: folder,
        claudeVersion: '2.1.335', sendGateHolds: true, configFolders: { tab: '/Users/tester/.claude', personal: '/Users/tester/.claude' },
        asks: { rules: buildAskRules([]), readGate: null },
        telemetry: { choice: 'cowork', sidecarPort: port, token: tokens.telemetry },
        ultracodeInSettings: false,
        autoMemoryDirectory: null, askFirst: false, editRules: NO_EDIT_RULES,
        readFolders: [], refusedEdits: [],
      }),
      mcpConfig: buildMcpConfig(home, folder),
      pluginManifest: buildPluginManifest(),
      memoryMd: '',
      tokens: buildTokensFile(tokens),
      pluginSkills: [],
      ...overrides,
    };
  }

  const mode = async (path: string): Promise<number> => (await lstat(path)).mode & 0o777;
  const skill = (name: string, text = name): PluginSkill => ({ name, markdown: `# ${text}\n`, files: [] });
  const paths = () => sessionFilePaths(sessionFolderPath(home, SESSION_ID));

  async function written(overrides: Partial<SessionFolderContents> = {}): Promise<CapabilityTokens> {
    const tokens = mintCapabilityTokens();
    expect(await writeSessionFolder(paths(), contents(tokens, 47_831, overrides))).toEqual({ ok: true });
    return tokens;
  }

  it('rewrites every file with the new tokens, port, memory and skills, keeping the modes and leaving nothing beside them', async () => {
    await written({ memoryMd: 'old memory', pluginSkills: [skill('a'), skill('b')] });
    const tokens = mintCapabilityTokens();
    const next = contents(tokens, 51_002, { memoryMd: 'new memory', pluginSkills: [skill('b', 'b again'), skill('c')] });
    expect(await rewriteSessionFolder(paths(), next)).toEqual({ ok: true });

    const p = paths();
    expect(JSON.parse(await readFile(p.settings, 'utf8'))).toEqual(next.settings);
    expect(await readFile(p.settings, 'utf8')).toContain(':51002/');
    expect(JSON.parse(await readFile(p.tokens, 'utf8'))).toEqual({ hooks: tokens.hooks, mcp: tokens.mcp });
    expect(JSON.parse(await readFile(p.mcpConfig, 'utf8'))).toEqual(next.mcpConfig);
    expect(JSON.parse(await readFile(p.pluginManifest, 'utf8'))).toEqual({ name: 'cowork-factory' });
    expect(await readFile(p.memory, 'utf8')).toBe('new memory');
    expect((await readdir(p.pluginSkillsDir)).sort()).toEqual(['b', 'c']);
    expect(await readFile(join(p.pluginSkillsDir, 'b', 'SKILL.md'), 'utf8')).toBe('# b again\n');

    expect((await readdir(p.folder)).sort()).toEqual(['mcp.json', 'memory.md', 'plugin', 'settings.json', 'tokens.json']);
    expect((await readdir(p.pluginDir)).sort()).toEqual(['.claude-plugin', 'skills']);
    expect(await readdir(p.pluginManifestDir)).toEqual(['plugin.json']);
    for (const dir of [p.folder, p.pluginDir, p.pluginManifestDir, p.pluginSkillsDir, join(p.pluginSkillsDir, 'c')]) expect(await mode(dir)).toBe(0o700);
    for (const file of [p.settings, p.mcpConfig, p.pluginManifest, p.memory, p.tokens, join(p.pluginSkillsDir, 'c', 'SKILL.md')]) {
      expect(await mode(file)).toBe(0o600);
    }
  });

  it('replaces each file whole, so a reader of the old file never sees half of the new one', async () => {
    const old = await written();
    const reader = await open(paths().tokens, 'r');
    try {
      const tokens = mintCapabilityTokens();
      expect(await rewriteSessionFolder(paths(), contents(tokens, 51_002))).toEqual({ ok: true });
      expect(JSON.parse(await reader.readFile('utf8'))).toEqual({ hooks: old.hooks, mcp: old.mcp });
      expect(JSON.parse(await readFile(paths().tokens, 'utf8'))).toEqual({ hooks: tokens.hooks, mcp: tokens.mcp });
    } finally {
      await reader.close();
    }
  });

  it('removes the skills folder when the relaunch carries no skill', async () => {
    await written({ pluginSkills: [skill('a')] });
    expect(await rewriteSessionFolder(paths(), contents(mintCapabilityTokens(), 51_002))).toEqual({ ok: true });
    expect(await readdir(paths().pluginDir)).toEqual(['.claude-plugin']);
  });

  it('makes a missing folder as a first write does', async () => {
    const tokens = mintCapabilityTokens();
    expect(await rewriteSessionFolder(paths(), contents(tokens, 51_002, { pluginSkills: [skill('a')] }))).toEqual({ ok: true });
    expect(await mode(paths().folder)).toBe(0o700);
    expect(JSON.parse(await readFile(paths().tokens, 'utf8'))).toEqual({ hooks: tokens.hooks, mcp: tokens.mcp });
    expect(await readdir(paths().pluginSkillsDir)).toEqual(['a']);
  });

  it('makes a plugin folder an older folder lacks', async () => {
    await written();
    await rm(paths().pluginDir, { recursive: true });
    expect(await rewriteSessionFolder(paths(), contents(mintCapabilityTokens(), 51_002))).toEqual({ ok: true });
    expect(await mode(paths().pluginManifestDir)).toBe(0o700);
  });

  it('refuses a link in place of the folder and writes nothing where it points', async () => {
    const target = join(home, 'elsewhere');
    await mkdir(target);
    await mkdir(join(paths().folder, '..'), { recursive: true, mode: 0o700 });
    await symlink(target, paths().folder);
    expect(await rewriteSessionFolder(paths(), contents(mintCapabilityTokens(), 51_002))).toMatchObject({ ok: false, reason: 'unsafe_folder' });
    expect(await readdir(target)).toEqual([]);
  });

  it('refuses a folder others can read and leaves its files as they were', async () => {
    const old = await written();
    await chmod(paths().folder, 0o755);
    expect(await rewriteSessionFolder(paths(), contents(mintCapabilityTokens(), 51_002))).toMatchObject({ ok: false, reason: 'unsafe_folder' });
    expect(JSON.parse(await readFile(paths().tokens, 'utf8'))).toEqual({ hooks: old.hooks, mcp: old.mcp });
  });

  it('refuses a link in place of the plugin folder and writes nothing where it points', async () => {
    await written();
    const target = join(home, 'elsewhere');
    await mkdir(target, { mode: 0o700 });
    await rm(paths().pluginDir, { recursive: true });
    await symlink(target, paths().pluginDir);
    expect(await rewriteSessionFolder(paths(), contents(mintCapabilityTokens(), 51_002))).toMatchObject({ ok: false, reason: 'unsafe_folder' });
    expect(await readdir(target)).toEqual([]);
  });

  it('refuses a sessions folder another user could write', async () => {
    await written();
    await chmod(join(paths().folder, '..'), 0o777);
    expect(await rewriteSessionFolder(paths(), contents(mintCapabilityTokens(), 51_002))).toMatchObject({ ok: false, reason: 'unsafe_parent' });
  });

  it('replaces a link planted in place of a file, and writes nothing where it pointed', async () => {
    await written();
    const outside = join(home, 'outside.json');
    await writeFile(outside, 'untouched');
    await rm(paths().tokens);
    await symlink(outside, paths().tokens);
    const tokens = mintCapabilityTokens();
    expect(await rewriteSessionFolder(paths(), contents(tokens, 51_002))).toEqual({ ok: true });
    expect(await readFile(outside, 'utf8')).toBe('untouched');
    expect((await lstat(paths().tokens)).isFile()).toBe(true);
    expect(JSON.parse(await readFile(paths().tokens, 'utf8'))).toEqual({ hooks: tokens.hooks, mcp: tokens.mcp });
  });

  it('keeps the folder and leaves no new file beside the old ones when a write fails', async () => {
    const old = await written({ pluginSkills: [skill('a')] });
    const broken = contents(mintCapabilityTokens(), 51_002, { settings: PLANTED_UNWRITABLE, pluginSkills: [skill('b')] });
    expect(await rewriteSessionFolder(paths(), broken)).toMatchObject({ ok: false, reason: 'write_failed' });
    const p = paths();
    expect((await readdir(p.folder)).sort()).toEqual(['mcp.json', 'memory.md', 'plugin', 'settings.json', 'tokens.json']);
    expect((await readdir(p.pluginDir)).sort()).toEqual(['.claude-plugin', 'skills']);
    expect(JSON.parse(await readFile(p.tokens, 'utf8'))).toEqual({ hooks: old.hooks, mcp: old.mcp });
  });

  it('refuses a skill with an unsafe name and keeps the skills it had', async () => {
    await written({ pluginSkills: [skill('a')] });
    const bad = contents(mintCapabilityTokens(), 51_002, { pluginSkills: [skill('b'), { name: '../escape', markdown: 'x', files: [] }] });
    expect(await rewriteSessionFolder(paths(), bad)).toEqual({ ok: false, reason: 'write_failed', detail: unsafeSkillMessage('name_pattern') });
    expect(await readdir(paths().pluginSkillsDir)).toEqual(['a']);
    expect((await readdir(paths().pluginDir)).sort()).toEqual(['.claude-plugin', 'skills']);
  });

  it("swaps in each skill's files with the skills, and drops the files a skill no longer carries", async () => {
    await written({ pluginSkills: [LAYERED_SKILL] });
    const thinner = { ...LAYERED_SKILL, files: [LAYERED_SKILL.files[2]] };
    expect(await rewriteSessionFolder(paths(), contents(mintCapabilityTokens(), 51_002, { pluginSkills: [thinner] }))).toEqual({ ok: true });
    const skillDir = join(paths().pluginSkillsDir, LAYERED_SKILL.name);
    expect((await readdir(skillDir)).sort()).toEqual(['SKILL.md', 'replaced']);
    expect(await readFile(join(skillDir, 'replaced', 'built-in.md'), 'utf8')).toBe(LAYERED_SKILL.files[2].text);
    expect((await readdir(paths().pluginDir)).sort()).toEqual(['.claude-plugin', 'skills']);
  });

  it('swaps in a file the sidecar marks executable with mode 0700, and every other file with mode 0600', async () => {
    await written({ pluginSkills: [LAYERED_SKILL] });
    const scripted = { ...LAYERED_SKILL, files: [...LAYERED_SKILL.files, SKILL_SCRIPT] };
    expect(await rewriteSessionFolder(paths(), contents(mintCapabilityTokens(), 51_002, { pluginSkills: [scripted] }))).toEqual({ ok: true });
    const skillDir = join(paths().pluginSkillsDir, scripted.name);
    expect(await mode(join(skillDir, SKILL_SCRIPT.path))).toBe(0o700);
    for (const path of ['SKILL.md', ...LAYERED_SKILL.files.map((file) => file.path)]) expect(await mode(join(skillDir, path))).toBe(0o600);
  });

  it.each(REFUSED_FILES)('refuses a skill whose files hold $label, keeps the skills it had, and leaves nothing beside them', async ({ refusal, files }) => {
    await written({ pluginSkills: [skill('a')] });
    const bad = contents(mintCapabilityTokens(), 51_002, { pluginSkills: [{ ...LAYERED_SKILL, files }] });
    expect(await rewriteSessionFolder(paths(), bad)).toEqual({ ok: false, reason: 'write_failed', detail: unsafeSkillMessage(refusal) });
    expect(await readdir(paths().pluginSkillsDir)).toEqual(['a']);
    expect(await readdir(join(paths().pluginSkillsDir, 'a'))).toEqual(['SKILL.md']);
    expect((await readdir(paths().pluginDir)).sort()).toEqual(['.claude-plugin', 'skills']);
    expect(await readdir(join(home, 'factory'))).toEqual(['sessions']);
  });

  it("carries Ultracode in settings.json only while the resume effort is set and the carrier says settings", async () => {
    await written();
    const answer = {
      session_id: SESSION_ID, launch_seq: 42, name: 'build-12b', flow_agent: 'build', work_item_id: '00000012-0000-4000-8000-000000000012',
      harness: 'claude_code', harness_session_id: '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55', cwd: '/w', worktree: null, extra_dirs: [], model: null,
      effort: 'high', ultracode: true, resume_effort: 'high', resume_model: null, permission_pick: null, permission_mode: null,
      conversation_empty: false, memory_md: '', auto_memory_directory: null, plugin_skills: [], sideload_locked: false, hooks_locked: false, tab_open: true, ports: {},
      start_line: null, trust_step: false, ask_first: false, plan_approved: false, pick_hint: null, extra_folders: [], library_folders: [], read_folders: [],
      claude_trust: NO_CLAUDE_TRUST,
    } as const;
    for (const [resumeEffort, carried] of [['high', true], [null, false]] as const) {
      const args = buildRelaunchArgs({
        answer: { ...answer, resume_effort: resumeEffort }, sessionFolder: paths().folder, transcriptMode: { kind: 'none' }, currentMode: null,
        newHarnessSessionId: '0b6c9d1e-2f3a-4b5c-8d6e-7f8091a2b3c4', coworkTools: 'flags', sendGateHolds: true, refusedEdits: [], extraFolders: [],
      });
      if (!args.ok) throw new Error(args.refused);
      const tokens = mintCapabilityTokens();
      const settings = buildSessionSettings({
        accountHome: home, sessionFolder: paths().folder, claudeVersion: '2.1.335', sendGateHolds: true, configFolders: { tab: '/Users/tester/.claude', personal: '/Users/tester/.claude' }, asks: { rules: buildAskRules([]), readGate: null },
        telemetry: { choice: 'cowork', sidecarPort: 51_002, token: tokens.telemetry }, ultracodeInSettings: args.ultracode === 'settings',
        autoMemoryDirectory: null, askFirst: false, editRules: NO_EDIT_RULES,
        readFolders: [], refusedEdits: [],
      });
      expect(await rewriteSessionFolder(paths(), contents(tokens, 51_002, { settings }))).toEqual({ ok: true });
      expect(JSON.parse(await readFile(paths().settings, 'utf8')).ultracode === true).toBe(carried);
    }
  });
});

describe('replaceFileBeside', () => {
  let folder: string;

  beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), 'replace-beside-')); });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(folder, { recursive: true, force: true });
  });

  it('replaces the file whole with the mode it names, and leaves nothing beside it', async () => {
    const file = join(folder, 'cowork.rules');
    await writeFile(file, 'old', { mode: 0o600 });
    await replaceFileBeside(file, 'new', 0o644);
    expect(await readFile(file, 'utf8')).toBe('new');
    expect((await stat(file)).mode & 0o777).toBe(0o644);
    expect(await readdir(folder)).toEqual(['cowork.rules']);
  });

  it('keeps the old file and removes the new one when its write fails', async () => {
    const file = join(folder, 'cowork.rules');
    await writeFile(file, 'old');
    const probe = await open(join(folder, 'probe'), 'w');
    const prototype = Object.getPrototypeOf(probe) as { writeFile: () => Promise<void> };
    await probe.close();
    await rm(join(folder, 'probe'));
    vi.spyOn(prototype, 'writeFile').mockRejectedValue(Object.assign(new Error('no space'), { code: 'ENOSPC' }));
    await expect(replaceFileBeside(file, 'new', 0o644)).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(await readFile(file, 'utf8')).toBe('old');
    expect(await readdir(folder)).toEqual(['cowork.rules']);
  });
});
