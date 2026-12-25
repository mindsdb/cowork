import { execFileSync } from 'child_process';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LAYERED_SKILL, SKILL_SCRIPT, refusedFiles, unsafeSkillMessage } from '../../../tests/helpers/pluginSkillWriters';
import type { PluginSkill } from '../../shared/factory-contract';

const diagnostic = vi.hoisted(() => vi.fn());
vi.mock('../../shared/diagnostics', () => ({ diagnostic }));
vi.mock('./login-shell-env', () => ({ factoryAgentEnv: async () => ({ env }) }));

import {
  coworkToolsFor, createSideloadDelivery, readLocalEntry, runClaude as runClaudeCommand, skillFolderPrefix, trackedSkillFolders, type SideloadDeps,
} from './worktree-sideload';

const SESSION_A = 'a1b2c3d4-0000-4000-8000-000000000001';
const SESSION_B = 'b5e6f7a8-0000-4000-8000-000000000002';
const SKILLS: readonly PluginSkill[] = [
  { name: 'findings-format', markdown: '# Save your findings\n', files: [] },
  { name: 'start-work', markdown: '# Start work\n', files: [] },
];

/* Each file list the copy must refuse whole. The `..` path climbs from the
   skill's folder to the worktree's own top level. */
const REFUSED_FILES = refusedFiles('../../../escape.md');

/* The error the copy logged with factory_sideload_copy_failed, for the
   delivery that failed. */
function copyFailure(): unknown {
  const logged = diagnostic.mock.calls.filter(([, , event]) => event === 'factory_sideload_copy_failed');
  expect(logged).toHaveLength(1);
  return logged[0][4];
}

let root: string;
let repo: string;
let configFile: string;
let env: Record<string, string>;
const COWORK_MCP = '/Users/me/.cowork-factory/bin/cowork-mcp';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { env, encoding: 'utf8' });
}

function mainCheckout(folder: string): string | null {
  const common = execFileSync('git', ['-C', folder, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { env, encoding: 'utf8' }).trim();
  const main = dirname(common);
  return realpathSync(main) === realpathSync(folder) ? null : main;
}

/* The folder Claude Code files a local-scope entry under for `cwd`: the
   main checkout of the repository that holds it, or the folder itself. */
function claudeKey(cwd: string): string {
  try {
    const common = execFileSync('git', ['-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
      env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return realpathSync(dirname(common));
  } catch {
    return realpathSync(cwd);
  }
}

function readConfig(): { projects?: Record<string, { mcpServers?: Record<string, unknown> }> } {
  return existsSync(configFile) ? JSON.parse(readFileSync(configFile, 'utf8')) : {};
}

/* The shared entry as the add writes it: a tab that loads it waits 24 hours on a call, and its bridge knows. */
const ENTRY = JSON.stringify({
  type: 'stdio', command: COWORK_MCP, args: [], timeout: 86_400_000, env: { COWORK_MCP_TOOL_TIMEOUT: '86400' },
});

/* `claude mcp add-json|remove --scope local cowork` as Claude Code 2.1.337 runs
   them: the entry goes under the main checkout's real path, or the folder's
   own outside a repository. */
const runClaude = vi.fn<SideloadDeps['runClaude']>(async (_claude, args, cwd) => {
  const project = claudeKey(cwd);
  const config = readConfig();
  const projects = config.projects ?? {};
  const servers = projects[project]?.mcpServers ?? {};
  if (args[1] === 'add-json') {
    if (servers.cowork) return false;
    servers.cowork = JSON.parse(args.at(-1)!);
  } else {
    if (!servers.cowork) return false;
    delete servers.cowork;
  }
  projects[project] = { ...projects[project], mcpServers: servers };
  writeFileSync(configFile, JSON.stringify({ ...config, projects }));
  return true;
});

function delivery(overrides: Partial<SideloadDeps> = {}) {
  return createSideloadDelivery({
    coworkMcp: () => COWORK_MCP,
    runClaude,
    trackedSkillFolders,
    mainCheckoutRoot: async (folder) => mainCheckout(folder),
    configFile: () => configFile,
    ...overrides,
  });
}

function request(sessionId: string, worktree: string) {
  return { sessionId, worktree, skills: SKILLS, claudePath: '/usr/local/bin/claude', env };
}

function skillFolders(worktree: string): string[] {
  const skills = join(worktree, '.claude', 'skills');
  return existsSync(skills) ? execFileSync('ls', [skills], { encoding: 'utf8' }).split('\n').filter(Boolean) : [];
}

function project(): string {
  return realpathSync(repo);
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'sideload-')));
  env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: join(root, 'home'), GIT_CONFIG_NOSYSTEM: '1' };
  mkdirSync(env.HOME);
  configFile = join(env.HOME, '.claude.json');
  repo = join(root, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), 'hi\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'worktree', 'add', '-q', join(root, 'wt1'), '-b', 'one');
  git(repo, 'worktree', 'add', '-q', join(root, 'wt2'), '-b', 'two');
  runClaude.mockClear();
  diagnostic.mockClear();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('coworkToolsFor', () => {
  it('passes the flags without the lock, and under it uses the worktree or goes without', () => {
    expect(coworkToolsFor(false, null)).toBe('flags');
    expect(coworkToolsFor(false, 'wt_1')).toBe('flags');
    expect(coworkToolsFor(true, 'wt_1')).toBe('local_entry');
    expect(coworkToolsFor(true, null)).toBe('none');
  });
});

describe('readLocalEntry', () => {
  it('counts only this home’s cowork-mcp with no argument over stdio as ours', async () => {
    const read = (cowork: unknown) => {
      writeFileSync(configFile, JSON.stringify({ projects: { [project()]: { mcpServers: { cowork } } } }));
      return readLocalEntry(configFile, project(), COWORK_MCP);
    };
    expect(await readLocalEntry(configFile, project(), COWORK_MCP)).toBe('absent');
    expect(await read({ type: 'stdio', command: COWORK_MCP, args: [] })).toBe('ours');
    expect(await read({ command: COWORK_MCP })).toBe('ours');
    expect(await read({ type: 'stdio', command: COWORK_MCP, args: ['/a/session/folder'] })).toBe('foreign');
    expect(await read({ type: 'http', command: COWORK_MCP })).toBe('foreign');
    expect(await read({ type: 'stdio', command: '/opt/their/cowork-mcp', args: [] })).toBe('foreign');
    writeFileSync(configFile, '{not json');
    expect(await readLocalEntry(configFile, project(), COWORK_MCP)).toBeNull();
  });
});

describe('Codex worktree skills', () => {
  it('restores the launched copy, keeps git clean, and drops only owned folders on End', async () => {
    const source = delivery();
    const worktree = join(root, 'wt1');
    const skill = { ...LAYERED_SKILL, files: [...LAYERED_SKILL.files, SKILL_SCRIPT] };
    const input = { ...request(SESSION_A, worktree), skills: [skill] };
    const exclude = join(repo, '.git', 'info', 'exclude');
    const excludeBefore = existsSync(exclude) ? readFileSync(exclude, 'utf8') : null;
    const name = `cowork-${SESSION_A}-${skill.name}`;
    const own = join(worktree, '.agents', 'skills', name);
    const local = join(worktree, '.agents', 'skills', 'local');
    mkdirSync(local, { recursive: true });
    writeFileSync(join(local, 'SKILL.md'), '# Local');
    git(worktree, 'add', '.agents/skills/local/SKILL.md');
    git(worktree, 'commit', '-qm', 'user skill');
    const operator = join(env.HOME, '.agents', 'skills', 'operator');
    mkdirSync(operator, { recursive: true });
    writeFileSync(join(operator, 'SKILL.md'), '# Operator');
    expect(await source.codexSkills(input)).toBe(true);
    expect(readFileSync(join(own, '.gitignore'), 'utf8')).toBe('*\n');
    for (const file of skill.files) expect(readFileSync(join(own, file.path), 'utf8')).toBe(file.text);
    expect(lstatSync(join(own, SKILL_SCRIPT.path)).mode & 0o100).toBe(0o100);
    expect(readFileSync(join(own, 'SKILL.md'), 'utf8')).toBe(skill.markdown);
    expect(git(worktree, 'status', '--porcelain')).toBe('');
    writeFileSync(join(own, 'SKILL.md'), 'agent edit');
    await source.codexSkills(input);
    expect(readFileSync(join(own, 'SKILL.md'), 'utf8')).toBe(skill.markdown);
    await source.end(SESSION_A);
    expect(existsSync(own)).toBe(false);
    expect(readFileSync(join(local, 'SKILL.md'), 'utf8')).toBe('# Local');
    expect(readdirSync(join(env.HOME, '.agents', 'skills'))).toEqual(['operator']);
    expect(readFileSync(join(operator, 'SKILL.md'), 'utf8')).toBe('# Operator');
    expect(existsSync(join(env.HOME, '.codex', 'skills'))).toBe(false);
    expect(existsSync(exclude) ? readFileSync(exclude, 'utf8') : null).toBe(excludeBefore);
    expect(git(worktree, 'status', '--porcelain')).toBe('');
    expect(runClaude).not.toHaveBeenCalled();
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('preserves uncommitted edits to a marked skill tracked under mixed-case parents on Start and End', async () => {
    const worktree = join(root, 'wt1');
    const prefix = `cowork-${SESSION_A}-`;
    const indexed = join('.Agents', 'Skills', prefix + 'FINDINGS-FORMAT');
    const folder = join(worktree, indexed);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, '.gitignore'), '*\n');
    writeFileSync(join(folder, 'SKILL.md'), 'committed');
    git(worktree, 'add', '-f', indexed);
    git(worktree, 'commit', '-qm', 'track mixed-case helper');
    writeFileSync(join(folder, 'SKILL.md'), 'unsaved edits');
    const tabEnv = { ...env, GIT_INDEX_FILE: join(root, 'alternate-index'), GIT_LITERAL_PATHSPECS: '1' };
    const input = { ...request(SESSION_A, worktree), env: tabEnv, skills: [SKILLS[0]] };
    expect(await trackedSkillFolders(worktree, tabEnv, '.agents/skills')).toContain(prefix + 'findings-format');
    const source = delivery();
    expect(await source.codexSkills(input)).toBe(true);
    const copy = join(worktree, '.agents/skills', prefix + 'findings-format-2');
    expect(readFileSync(join(copy, 'SKILL.md'), 'utf8')).toBe(SKILLS[0].markdown);
    expect(readFileSync(join(folder, 'SKILL.md'), 'utf8')).toBe('unsaved edits');
    await source.end(SESSION_A);
    expect(readFileSync(join(folder, 'SKILL.md'), 'utf8')).toBe('unsaved edits');
    expect(existsSync(copy)).toBe(false);
  });

  it('removes only the stopped tab’s folders with just the recorded worktree after restart', async () => {
    const worktree = join(root, 'wt1');
    await delivery().codexSkills(request(SESSION_A, worktree));
    const restored = delivery();
    await restored.end(SESSION_B, worktree);
    const rootSkills = join(worktree, '.agents', 'skills');
    expect(readdirSync(rootSkills)).toEqual(SKILLS.map(skill => `cowork-${SESSION_A}-${skill.name}`));
    await restored.end(SESSION_A, worktree);
    expect(existsSync(rootSkills)).toBe(false);
    expect(git(worktree, 'status', '--porcelain')).toBe('');
  });

  it('leaves a main checkout and a plain folder untouched', async () => {
    const source = delivery();
    for (const path of [repo, root]) {
      expect(await source.codexSkills(request(SESSION_A, path))).toBe(false);
      expect(existsSync(join(path, '.agents'))).toBe(false);
    }
  });

  it('puts a previously held branch’s original skills back on reclaim', async () => {
    const source = delivery();
    const worktree = join(root, 'wt1');
    await source.codexSkills(request(SESSION_A, worktree));
    await source.codexSkills(request(SESSION_B, worktree));
    const listing = () => readdirSync(join(worktree, '.agents/skills'));
    expect(listing().every(name => name.startsWith(`cowork-${SESSION_B}-`))).toBe(true);
    await source.reclaim(SESSION_A);
    await source.end(SESSION_B);
    expect(listing()).toEqual(SKILLS.map(skill => `cowork-${SESSION_A}-${skill.name}`));
  });
});

describe('a locked delivery', () => {
  it('copies each skill beside a .gitignore that keeps git status clean, and adds one entry under the main checkout', async () => {
    const wt1 = join(root, 'wt1');
    expect(await delivery().deliver(request(SESSION_A, wt1))).toBe('local_entry');
    const prefix = skillFolderPrefix(SESSION_A);
    expect(prefix).toBe('cowork-a1b2-');
    expect(skillFolders(wt1)).toEqual([`${prefix}findings-format`, `${prefix}start-work`]);
    expect(readFileSync(join(wt1, '.claude/skills', `${prefix}findings-format`, 'SKILL.md'), 'utf8')).toBe('# Save your findings\n');
    expect(readFileSync(join(wt1, '.claude/skills', `${prefix}findings-format`, '.gitignore'), 'utf8')).toBe('*\n');
    expect(git(wt1, 'status', '--porcelain')).toBe('');
    expect(runClaude).toHaveBeenCalledTimes(1);
    expect(runClaude.mock.calls[0].slice(1, 3)).toEqual([['mcp', 'add-json', '--scope', 'local', 'cowork', ENTRY], wt1]);
    expect(readConfig().projects?.[project()]?.mcpServers?.cowork).toEqual(JSON.parse(ENTRY));
    expect(await readLocalEntry(configFile, project(), COWORK_MCP)).toBe('ours');
  });

  it('shares one entry between two agents on one repository and removes it after the last one ends', async () => {
    const sideload = delivery();
    expect(await sideload.deliver(request(SESSION_A, join(root, 'wt1')))).toBe('local_entry');
    expect(await sideload.deliver(request(SESSION_B, join(root, 'wt2')))).toBe('local_entry');
    expect(runClaude).toHaveBeenCalledTimes(1);
    await sideload.end(SESSION_A);
    expect(skillFolders(join(root, 'wt1'))).toEqual([]);
    expect(existsSync(join(root, 'wt1', '.claude'))).toBe(false);
    expect(await readLocalEntry(configFile, project(), COWORK_MCP)).toBe('ours');
    await sideload.end(SESSION_B);
    expect(await readLocalEntry(configFile, project(), COWORK_MCP)).toBe('absent');
    expect(runClaude.mock.calls[1].slice(1, 3)).toEqual([['mcp', 'remove', '--scope', 'local', 'cowork'], project()]);
  });

  it("copies each skill's files at their paths beside its SKILL.md and the marker, and git status stays clean", async () => {
    const wt1 = join(root, 'wt1');
    expect(await delivery().deliver({ ...request(SESSION_A, wt1), skills: [LAYERED_SKILL] })).toBe('local_entry');
    const folder = join(wt1, '.claude/skills', `${skillFolderPrefix(SESSION_A)}kickoff-ticket`);
    expect(readdirSync(folder).sort()).toEqual(['.gitignore', 'SKILL.md', 'references', 'replaced']);
    expect(readdirSync(join(folder, 'references')).sort()).toEqual(['checks', 'lint.md']);
    expect(readFileSync(join(folder, 'SKILL.md'), 'utf8')).toBe(LAYERED_SKILL.markdown);
    for (const file of LAYERED_SKILL.files) expect(readFileSync(join(folder, file.path), 'utf8')).toBe(file.text);
    expect(readFileSync(join(folder, '.gitignore'), 'utf8')).toBe('*\n');
    expect(git(wt1, 'status', '--porcelain')).toBe('');
  });

  it('copies a skill with no files as its SKILL.md beside the marker alone', async () => {
    const wt1 = join(root, 'wt1');
    expect(await delivery().deliver(request(SESSION_A, wt1))).toBe('local_entry');
    for (const name of skillFolders(wt1)) expect(readdirSync(join(wt1, '.claude/skills', name)).sort()).toEqual(['.gitignore', 'SKILL.md']);
  });

  it.each(['.gitignore', '.GitIgnore'])("leaves out a skill's own top-level %s, which the marker stands in for", async (path) => {
    const wt1 = join(root, 'wt1');
    const skill = { ...LAYERED_SKILL, files: [{ path, text: 'node_modules/\n' }, { path: 'references/.gitignore', text: 'drafts/\n' }] };
    expect(await delivery().deliver({ ...request(SESSION_A, wt1), skills: [skill] })).toBe('local_entry');
    const folder = join(wt1, '.claude/skills', `${skillFolderPrefix(SESSION_A)}kickoff-ticket`);
    expect(readdirSync(folder).sort()).toEqual(['.gitignore', 'SKILL.md', 'references']);
    expect(readFileSync(join(folder, '.gitignore'), 'utf8')).toBe('*\n');
    expect(readFileSync(join(folder, 'references', '.gitignore'), 'utf8')).toBe('drafts/\n');
    expect(git(wt1, 'status', '--porcelain')).toBe('');
  });

  it.each(REFUSED_FILES)('refuses a skill whose files hold $label, and copies nothing and adds no entry', async ({ refusal, files }) => {
    const wt1 = join(root, 'wt1');
    expect(await delivery().deliver({ ...request(SESSION_A, wt1), skills: [SKILLS[0], { ...LAYERED_SKILL, files }] })).toBe('none');
    /* The copy's own check refused, before any write could fail on its own. */
    expect(copyFailure()).toMatchObject({ message: unsafeSkillMessage(refusal) });
    expect(existsSync(join(wt1, '.claude'))).toBe(false);
    expect(git(wt1, 'status', '--porcelain')).toBe('');
    expect(runClaude).not.toHaveBeenCalled();
  });

  it.each(['../escape', 'Findings', 'a/b', ''])('refuses a skill named %j, and copies nothing and adds no entry', async (name) => {
    const wt1 = join(root, 'wt1');
    expect(await delivery().deliver({ ...request(SESSION_A, wt1), skills: [SKILLS[0], { name, markdown: 'x', files: [] }] })).toBe('none');
    expect(copyFailure()).toMatchObject({ message: unsafeSkillMessage('name_pattern') });
    expect(existsSync(join(wt1, '.claude'))).toBe(false);
    expect(runClaude).not.toHaveBeenCalled();
  });

  /* A skill folder that is a git clone, as a Skills library import of one
     keeps it. The sidecar leaves hidden files out of the bundle, and the
     copy also leaves out a top-level .git, a folder or a linked worktree's
     gitfile, in any letter case, so git never takes the copy for a nested
     repository and the worktree's status stays clean. */
  it.each([
    ['a .git folder', [
      { path: '.git/HEAD', text: 'ref: refs/heads/main\n' },
      { path: '.git/objects/info/packs', text: 'P pack-0123456789abcdef0123456789abcdef01234567.pack\n\n' },
      { path: '.git/refs/remotes/origin/HEAD', text: 'ref: refs/remotes/origin/main\n' },
      { path: '.git/config', text: '[remote "origin"]\n\turl = https://x-access-token:secret@github.com/acme/skills.git\n' },
    ]],
    ['a .GIT folder', [
      { path: '.GIT/HEAD', text: 'ref: refs/heads/main\n' },
      { path: '.GIT/objects/info/packs', text: 'P pack-0123456789abcdef0123456789abcdef01234567.pack\n\n' },
      { path: '.GIT/refs/remotes/origin/HEAD', text: 'ref: refs/remotes/origin/main\n' },
    ]],
    /* From the copy's folder in wt1, the repository's own git folder. */
    ['a gitfile', [{ path: '.git', text: 'gitdir: ../../../../repo/.git\n' }]],
  ] as const)("leaves out a skill's own top-level %s, and git status stays clean", async (_label, gitFiles) => {
    const wt1 = join(root, 'wt1');
    const skill = { ...LAYERED_SKILL, files: [...gitFiles, ...LAYERED_SKILL.files] };
    expect(await delivery().deliver({ ...request(SESSION_A, wt1), skills: [skill] })).toBe('local_entry');
    const folder = join(wt1, '.claude/skills', `${skillFolderPrefix(SESSION_A)}kickoff-ticket`);
    expect(readdirSync(folder).sort()).toEqual(['.gitignore', 'SKILL.md', 'references', 'replaced']);
    expect(git(wt1, 'status', '--porcelain', '--untracked-files=all')).toBe('');
    expect(git(wt1, 'add', '-A', '--dry-run')).toBe('');
  });

  it("leaves out everything under a skill's own top-level folder named .gitignore, where the marker goes", async () => {
    const wt1 = join(root, 'wt1');
    const skill = { ...LAYERED_SKILL, files: [{ path: '.gitignore/x.md', text: '# x\n' }, { path: '.GitIgnore/y/z.md', text: '# z\n' }] };
    expect(await delivery().deliver({ ...request(SESSION_A, wt1), skills: [skill] })).toBe('local_entry');
    const folder = join(wt1, '.claude/skills', `${skillFolderPrefix(SESSION_A)}kickoff-ticket`);
    expect(readdirSync(folder).sort()).toEqual(['.gitignore', 'SKILL.md']);
    expect(readFileSync(join(folder, '.gitignore'), 'utf8')).toBe('*\n');
    expect(git(wt1, 'status', '--porcelain')).toBe('');
  });

  it('copies a file the sidecar marks executable with its executable bits, so the skill runs it by its path, and no other', async () => {
    const wt1 = join(root, 'wt1');
    const skill = { ...LAYERED_SKILL, files: [...LAYERED_SKILL.files, SKILL_SCRIPT] };
    expect(await delivery().deliver({ ...request(SESSION_A, wt1), skills: [skill] })).toBe('local_entry');
    const folder = join(wt1, '.claude/skills', `${skillFolderPrefix(SESSION_A)}kickoff-ticket`);
    const script = join(folder, SKILL_SCRIPT.path);
    expect(lstatSync(script).mode & 0o100).toBe(0o100);
    expect(execFileSync(script, { encoding: 'utf8' })).toBe('checked\n');
    for (const path of ['SKILL.md', '.gitignore', ...LAYERED_SKILL.files.map((file) => file.path)]) {
      expect(lstatSync(join(folder, path)).mode & 0o111).toBe(0);
    }
    expect(git(wt1, 'status', '--porcelain')).toBe('');
  });

  it("copies nothing through a link planted in place of the session's skill folder", async () => {
    const wt1 = join(root, 'wt1');
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere);
    mkdirSync(join(wt1, '.claude/skills'), { recursive: true });
    symlinkSync(elsewhere, join(wt1, '.claude/skills', `${skillFolderPrefix(SESSION_A)}kickoff-ticket`));
    expect(await delivery().deliver({ ...request(SESSION_A, wt1), skills: [LAYERED_SKILL] })).toBe('none');
    expect(readdirSync(elsewhere)).toEqual([]);
    expect(runClaude).not.toHaveBeenCalled();
  });

  it('numbers a skill folder whose name the repository tracks', async () => {
    const wt1 = join(root, 'wt1');
    const tracked = join(wt1, '.claude/skills', `${skillFolderPrefix(SESSION_A)}findings-format`);
    mkdirSync(tracked, { recursive: true });
    writeFileSync(join(tracked, 'SKILL.md'), '# Theirs\n');
    git(wt1, 'add', '.');
    git(wt1, 'commit', '-q', '-m', 'their skill');
    expect(await delivery().deliver(request(SESSION_A, wt1))).toBe('local_entry');
    expect(readFileSync(join(tracked, 'SKILL.md'), 'utf8')).toBe('# Theirs\n');
    expect(readFileSync(join(`${tracked}-2`, 'SKILL.md'), 'utf8')).toBe('# Save your findings\n');
    expect(git(wt1, 'status', '--porcelain')).toBe('');
  });

  it('never changes an entry named cowork that someone else wrote, and starts the agent without the skills', async () => {
    const theirs = { type: 'stdio', command: '/opt/their/cowork', args: ['--x'] };
    writeFileSync(configFile, JSON.stringify({ projects: { [project()]: { mcpServers: { cowork: theirs } } } }));
    const wt1 = join(root, 'wt1');
    expect(await delivery().deliver(request(SESSION_A, wt1))).toBe('none');
    expect(runClaude).not.toHaveBeenCalled();
    expect(readConfig().projects?.[project()]?.mcpServers?.cowork).toEqual(theirs);
    expect(skillFolders(wt1)).toEqual([]);
  });

  it('copies nothing through a .claude folder that is a link', async () => {
    const wt1 = join(root, 'wt1');
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(wt1, '.claude'));
    expect(await delivery().deliver(request(SESSION_A, wt1))).toBe('none');
    expect(existsSync(join(elsewhere, 'skills'))).toBe(false);
    expect(runClaude).not.toHaveBeenCalled();
  });

  it("removes this home's entries no agent uses before its first delivery, and leaves another home's", async () => {
    const other = join(root, 'other');
    mkdirSync(other);
    git(other, 'init', '-q');
    const otherReal = realpathSync(other);
    writeFileSync(configFile, JSON.stringify({ projects: {
      [otherReal]: { mcpServers: { cowork: { type: 'stdio', command: COWORK_MCP, args: [] } } },
      '/somewhere/else': { mcpServers: { cowork: { type: 'stdio', command: '/Users/me/.cowork/bin/cowork-mcp', args: [] } } },
    } }));
    expect(await delivery().deliver(request(SESSION_A, join(root, 'wt1')))).toBe('local_entry');
    const projects = readConfig().projects ?? {};
    expect(projects[otherReal]?.mcpServers?.cowork).toBeUndefined();
    expect(projects['/somewhere/else']?.mcpServers?.cowork).toBeDefined();
  });
});

describe('an unlocked launch', () => {
  it("removes an ended session's skill folders and the entry no agent uses, and keeps a folder without Cowork's marker", async () => {
    const wt1 = join(root, 'wt1');
    expect(await delivery().deliver(request(SESSION_A, wt1))).toBe('local_entry');
    const unmarked = join(wt1, '.claude/skills', 'cowork-ffff-mine');
    mkdirSync(unmarked);
    writeFileSync(join(unmarked, 'SKILL.md'), '# Mine\n');
    /* A new run, as after a quit whose agent never came back. */
    await delivery().clear({ sessionId: SESSION_B, worktree: wt1, claudePath: '/usr/local/bin/claude', env });
    expect(skillFolders(wt1)).toEqual(['cowork-ffff-mine']);
    expect(await readLocalEntry(configFile, project(), COWORK_MCP)).toBe('absent');
  });
});

describe('a private folder', () => {
  let folder: string;

  beforeEach(() => {
    folder = join(root, 'account', 'factory', 'worktrees', 'workspaces', SESSION_A, 'private');
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  });

  it('gets the skills, and an entry filed under the folder itself, without asking git', async () => {
    const tracked = vi.fn(trackedSkillFolders);
    const mainCheckoutRoot = vi.fn(async (path: string) => mainCheckout(path));
    expect(await delivery({ trackedSkillFolders: tracked, mainCheckoutRoot }).deliver(request(SESSION_A, folder))).toBe('local_entry');
    const prefix = skillFolderPrefix(SESSION_A);
    expect(skillFolders(folder)).toEqual([`${prefix}findings-format`, `${prefix}start-work`]);
    expect(tracked).not.toHaveBeenCalled();
    expect(mainCheckoutRoot).not.toHaveBeenCalled();
    expect(runClaude.mock.calls.map(([, args, cwd]) => [args, cwd])).toEqual([[['mcp', 'add-json', '--scope', 'local', 'cowork', ENTRY], folder]]);
    expect(await readLocalEntry(configFile, realpathSync(folder), COWORK_MCP)).toBe('ours');
  });

  it('removes its skills and its entry at the end, while the folder is still there', async () => {
    const sideload = delivery();
    expect(await sideload.deliver(request(SESSION_A, folder))).toBe('local_entry');
    await sideload.end(SESSION_A);
    expect(existsSync(join(folder, '.claude'))).toBe(false);
    expect(await readLocalEntry(configFile, realpathSync(folder), COWORK_MCP)).toBe('absent');
    expect(runClaude.mock.calls[1].slice(1, 3)).toEqual([['mcp', 'remove', '--scope', 'local', 'cowork'], realpathSync(folder)]);
  });

  it("leaves an entry whose folder is gone, since claude can't run there", async () => {
    const gone = join(root, 'gone');
    writeFileSync(configFile, JSON.stringify({ projects: { [gone]: { mcpServers: { cowork: { type: 'stdio', command: COWORK_MCP, args: [] } } } } }));
    expect(await delivery().deliver(request(SESSION_A, folder))).toBe('local_entry');
    expect(runClaude.mock.calls.map(([, args, cwd]) => [args[1], cwd])).toEqual([['add-json', folder]]);
    expect(readConfig().projects?.[gone]?.mcpServers?.cowork).toBeDefined();
  });

  it('removes, from the folder it ran in, an entry Claude Code filed under another folder, and starts without the tools', async () => {
    /* A folder with no .git inside a repository: Claude Code files its
       entry under the repository's checkout. */
    const inside = join(repo, 'nested', 'private');
    mkdirSync(inside, { recursive: true });
    expect(await delivery().deliver(request(SESSION_A, inside))).toBe('none');
    expect(runClaude.mock.calls.map(([, args, cwd]) => [args[1], cwd])).toEqual([['add-json', inside], ['remove', inside]]);
    expect(await readLocalEntry(configFile, project(), COWORK_MCP)).toBe('absent');
    expect(skillFolders(inside)).toEqual([]);
  });
});

describe('an entry Claude Code filed under another folder', () => {
  it("leaves it to an agent that took it up before the delivery's check missed", async () => {
    /* B's folder sits inside the repository, so Claude Code files B's entry
       under the repository's checkout, where A's goes. */
    const inside = join(repo, 'nested', 'private');
    mkdirSync(inside, { recursive: true });
    let finish!: () => void;
    const held = new Promise<void>((resolve) => { finish = resolve; });
    const sideload = delivery({
      runClaude: async (claude, args, cwd, tabEnv) => {
        const ran = await runClaude(claude, args, cwd, tabEnv);
        if (cwd === inside && args[1] === 'add-json') await held;
        return ran;
      },
    });
    const b = sideload.deliver(request(SESSION_B, inside));
    await vi.waitFor(() => expect(readConfig().projects?.[project()]?.mcpServers?.cowork).toBeDefined());
    /* A finds the entry B's add wrote and uses it. */
    expect(await sideload.deliver(request(SESSION_A, join(root, 'wt1')))).toBe('local_entry');
    finish();
    expect(await b).toBe('none');
    expect(runClaude.mock.calls.filter(([, args]) => args[1] === 'remove')).toEqual([]);
    expect(await readLocalEntry(configFile, project(), COWORK_MCP)).toBe('ours');
  });
});

describe('two agents on one worktree', () => {
  it("holds only the skills of the agent that holds the folder, and gives the other's back with the folder", async () => {
    const wt1 = join(root, 'wt1');
    const [a, b] = [skillFolderPrefix(SESSION_A), skillFolderPrefix(SESSION_B)];
    const sideload = delivery();
    expect(await sideload.deliver(request(SESSION_A, wt1))).toBe('local_entry');
    /* A writer takes the folder from the agent that held it. */
    expect(await sideload.deliver({ ...request(SESSION_B, wt1), skills: [SKILLS[1]] })).toBe('local_entry');
    expect(skillFolders(wt1)).toEqual([`${b}start-work`]);
    expect(runClaude).toHaveBeenCalledTimes(1);
    /* The holder gets the folder back while the writer is frozen. */
    await sideload.reclaim(SESSION_A);
    expect(skillFolders(wt1)).toEqual([`${a}findings-format`, `${a}start-work`]);
    await sideload.end(SESSION_B);
    expect(skillFolders(wt1)).toEqual([`${a}findings-format`, `${a}start-work`]);
    expect(await readLocalEntry(configFile, project(), COWORK_MCP)).toBe('ours');
    await sideload.end(SESSION_A);
    expect(skillFolders(wt1)).toEqual([]);
    expect(await readLocalEntry(configFile, project(), COWORK_MCP)).toBe('absent');
  });

  it('keeps the entry for the agent a failed start took the folder from, and copies its skills back', async () => {
    const wt1 = join(root, 'wt1');
    const sideload = delivery();
    await sideload.deliver(request(SESSION_A, wt1));
    await sideload.deliver(request(SESSION_B, wt1));
    await sideload.end(SESSION_B);
    expect(skillFolders(wt1)).toEqual([]);
    expect(await readLocalEntry(configFile, project(), COWORK_MCP)).toBe('ours');
    await sideload.reclaim(SESSION_A);
    expect(skillFolders(wt1)).toHaveLength(2);
    expect(git(wt1, 'status', '--porcelain')).toBe('');
  });

  it('reclaims nothing for an agent it never delivered for', async () => {
    await delivery().reclaim(SESSION_A);
    expect(skillFolders(join(root, 'wt1'))).toEqual([]);
  });

  it('removes the Cowork skills a locked holder left for an agent that starts with the flags', async () => {
    const wt1 = join(root, 'wt1');
    const sideload = delivery();
    await sideload.deliver(request(SESSION_A, wt1));
    await sideload.clear({ sessionId: SESSION_B, worktree: wt1, claudePath: '/usr/local/bin/claude', env });
    expect(skillFolders(wt1)).toEqual([]);
    expect(await readLocalEntry(configFile, project(), COWORK_MCP)).toBe('ours');
  });
});

describe('a folder the repository tracks', () => {
  it('is never removed, though it carries the marker', async () => {
    const wt1 = join(root, 'wt1');
    const committed = join(wt1, '.claude/skills', `${skillFolderPrefix(SESSION_A)}findings-format`);
    mkdirSync(committed, { recursive: true });
    writeFileSync(join(committed, '.gitignore'), '*\n');
    writeFileSync(join(committed, 'SKILL.md'), '# Theirs\n');
    git(wt1, 'add', '-f', '.claude');
    git(wt1, 'commit', '-q', '-m', 'their skill');
    const sideload = delivery();
    expect(await sideload.deliver(request(SESSION_A, wt1))).toBe('local_entry');
    expect(readFileSync(join(committed, 'SKILL.md'), 'utf8')).toBe('# Theirs\n');
    expect(existsSync(`${committed}-2`)).toBe(true);
    await sideload.end(SESSION_A);
    expect(readFileSync(join(committed, 'SKILL.md'), 'utf8')).toBe('# Theirs\n');
    expect(existsSync(`${committed}-2`)).toBe(false);
    expect(git(wt1, 'status', '--porcelain')).toBe('');
  });

  it("keeps the skills when git can't say what it tracks at the end, and still removes the entry", async () => {
    const wt1 = join(root, 'wt1');
    const tracked = vi.fn(trackedSkillFolders);
    const sideload = delivery({ trackedSkillFolders: tracked });
    await sideload.deliver(request(SESSION_A, wt1));
    tracked.mockResolvedValue(null);
    await sideload.end(SESSION_A);
    expect(skillFolders(wt1)).toHaveLength(2);
    expect(await readLocalEntry(configFile, project(), COWORK_MCP)).toBe('absent');
  });
});

describe('the shared entry under load and failure', () => {
  it('adds the entry once for two deliveries on one repository at the same time', async () => {
    const sideload = delivery();
    expect(await Promise.all([
      sideload.deliver(request(SESSION_A, join(root, 'wt1'))), sideload.deliver(request(SESSION_B, join(root, 'wt2'))),
    ])).toEqual(['local_entry', 'local_entry']);
    expect(runClaude.mock.calls.filter(([, args]) => args[1] === 'add-json')).toHaveLength(1);
  });

  it('starts the agent without the tools when the add fails, and takes its skills back out', async () => {
    const wt1 = join(root, 'wt1');
    runClaude.mockImplementationOnce(async () => false);
    expect(await delivery().deliver(request(SESSION_A, wt1))).toBe('none');
    expect(skillFolders(wt1)).toEqual([]);
    expect(await readLocalEntry(configFile, project(), COWORK_MCP)).toBe('absent');
  });

  it('ends the agent though the remove fails, and leaves the entry for the next sweep', async () => {
    const wt1 = join(root, 'wt1');
    const sideload = delivery();
    await sideload.deliver(request(SESSION_A, wt1));
    runClaude.mockImplementationOnce(async () => false);
    await sideload.end(SESSION_A);
    expect(skillFolders(wt1)).toEqual([]);
    expect(await readLocalEntry(configFile, project(), COWORK_MCP)).toBe('ours');
  });

  it("starts the agent without the tools when git can't list what the worktree tracks", async () => {
    const wt1 = join(root, 'wt1');
    expect(await delivery({ trackedSkillFolders: async () => null }).deliver(request(SESSION_A, wt1))).toBe('none');
    expect(skillFolders(wt1)).toEqual([]);
    expect(runClaude).not.toHaveBeenCalled();
  });

  it('runs claude no times for an unlocked launch with nothing left behind', async () => {
    await delivery().clear({ sessionId: SESSION_A, worktree: join(root, 'wt1'), claudePath: '/usr/local/bin/claude', env });
    expect(runClaude).not.toHaveBeenCalled();
  });

  it('reads a config that starts with a byte-order mark, as Claude Code does', async () => {
    writeFileSync(configFile, '﻿' + JSON.stringify({ projects: { [project()]: { mcpServers: { cowork: { command: COWORK_MCP } } } } }));
    expect(await readLocalEntry(configFile, project(), COWORK_MCP)).toBe('ours');
  });

  it('delivers nothing and sweeps nothing without an account', async () => {
    const sideload = delivery({ coworkMcp: () => null });
    expect(await sideload.deliver(request(SESSION_A, join(root, 'wt1')))).toBe('none');
    await sideload.clear({ sessionId: SESSION_A, worktree: join(root, 'wt1'), claudePath: '/usr/local/bin/claude', env });
    const launch = vi.fn(async () => ({ claudePath: '/usr/local/bin/claude', env }));
    await sideload.sweep(launch);
    expect(launch).not.toHaveBeenCalled();
    expect(runClaude).not.toHaveBeenCalled();
  });
});

describe('the sweep', () => {
  const ours = { type: 'stdio', command: COWORK_MCP, args: [] };
  const launched = { claudePath: '/usr/local/bin/claude', env };

  it("removes this home's entries no agent uses, once per run, and asks for the launch once", async () => {
    writeFileSync(configFile, JSON.stringify({ projects: { [project()]: { mcpServers: { cowork: ours } } } }));
    const sideload = delivery();
    const launch = vi.fn(async () => launched);
    await sideload.sweep(launch);
    expect(await readLocalEntry(configFile, project(), COWORK_MCP)).toBe('absent');
    expect(runClaude.mock.calls.map(([, args, cwd]) => [args[1], cwd])).toEqual([['remove', project()]]);
    writeFileSync(configFile, JSON.stringify({ projects: { [project()]: { mcpServers: { cowork: ours } } } }));
    await sideload.sweep(launch);
    expect(launch).toHaveBeenCalledOnce();
    expect(runClaude).toHaveBeenCalledTimes(1);
  });

  it("asks for no launch when the user's config holds no entry of this home's", async () => {
    writeFileSync(configFile, JSON.stringify({ projects: { [project()]: { mcpServers: { cowork: { command: '/opt/their/cowork' } } } } }));
    const launch = vi.fn(async () => launched);
    await delivery().sweep(launch);
    expect(launch).not.toHaveBeenCalled();
    expect(runClaude).not.toHaveBeenCalled();
  });

  it('sweeps on a later call when the first found no claude', async () => {
    writeFileSync(configFile, JSON.stringify({ projects: { [project()]: { mcpServers: { cowork: ours } } } }));
    const sideload = delivery();
    await sideload.sweep(async () => null);
    expect(await readLocalEntry(configFile, project(), COWORK_MCP)).toBe('ours');
    await sideload.sweep(async () => launched);
    expect(await readLocalEntry(configFile, project(), COWORK_MCP)).toBe('absent');
  });
});

describe('runClaude', () => {
  function script(name: string, body: string): string {
    const path = join(root, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return path;
  }

  it('answers whether claude exited 0, and gives up on one that runs past its timeout', async () => {
    expect(await runClaudeCommand(script('ok', 'exit 0'), ['mcp', 'list'], root, env)).toBe(true);
    expect(await runClaudeCommand(script('fails', 'exit 1'), ['mcp', 'list'], root, env)).toBe(false);
    const started = Date.now();
    expect(await runClaudeCommand(script('slow', 'sleep 5'), ['mcp', 'list'], root, env, 200)).toBe(false);
    expect(Date.now() - started).toBeLessThan(4_000);
  });
});
