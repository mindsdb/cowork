import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginSkill } from '../../shared/factory-contract';
import {
  coworkToolsFor, createSideloadDelivery, readLocalEntry, skillFolderPrefix, trackedSkillFolders, type SideloadDeps,
} from './worktree-sideload';

const SESSION_A = 'a1b2c3d4-0000-4000-8000-000000000001';
const SESSION_B = 'b5e6f7a8-0000-4000-8000-000000000002';
const SKILLS: readonly PluginSkill[] = [
  { name: 'findings-format', markdown: '# Save your findings\n' },
  { name: 'start-work', markdown: '# Start work\n' },
];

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

function readConfig(): { projects?: Record<string, { mcpServers?: Record<string, unknown> }> } {
  return existsSync(configFile) ? JSON.parse(readFileSync(configFile, 'utf8')) : {};
}

/* `claude mcp add|remove --scope local cowork` as Claude Code 2.1.337 runs
   them: the entry goes under the main checkout's real path. */
const runClaude = vi.fn<SideloadDeps['runClaude']>(async (_claude, args, cwd) => {
  const project = realpathSync(mainCheckout(cwd) ?? cwd);
  const config = readConfig();
  const projects = config.projects ?? {};
  const servers = projects[project]?.mcpServers ?? {};
  if (args[1] === 'add') {
    if (servers.cowork) return false;
    servers.cowork = { type: 'stdio', command: args.at(-1), args: [], env: {} };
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
    expect(runClaude.mock.calls[0].slice(1, 3)).toEqual([['mcp', 'add', '--scope', 'local', 'cowork', '--', COWORK_MCP], wt1]);
    expect(readConfig().projects?.[project()]?.mcpServers?.cowork).toEqual({ type: 'stdio', command: COWORK_MCP, args: [], env: {} });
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
