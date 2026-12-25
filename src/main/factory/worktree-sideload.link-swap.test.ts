import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { rename, symlink } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginSkill } from '../../shared/factory-contract';

/* A skill's later file must not follow a link that took the place of a
   folder an earlier file made, or a link planted where the later file goes.
   fs exports are non-configurable ESM bindings, so planting a link between
   two of the copy's calls needs a module mock and its own file. The mock
   runs `plant` once, right after the copy opens the file whose path ends in
   `trigger`. */
const control = vi.hoisted(() => ({ trigger: null as string | null, plant: null as ((opened: string) => Promise<void>) | null }));
vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  return {
    ...actual,
    default: actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const [path] = args;
      if (control.trigger !== null && control.plant && typeof path === 'string' && path.endsWith(control.trigger)) {
        const plant = control.plant;
        control.trigger = null;
        control.plant = null;
        await plant(path);
      }
      return handle;
    },
  };
});

import { createSideloadDelivery, skillFolderPrefix, type SideloadDelivery } from './worktree-sideload';

const SESSION_ID = 'a1b2c3d4-0000-4000-8000-000000000001';
const SKILL: PluginSkill = {
  name: 'kickoff-ticket',
  markdown: 'Follow `replaced/built-in.md`.\n',
  files: [{ path: 'references/lint.md', text: '# Lint\n' }, { path: 'references/style.md', text: '# Style\n' }],
};

let root: string;
/* A private folder, as an agent with no repository gets: no git to ask. */
let folder: string;
const runClaude = vi.fn(async () => true);

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'sideload-link-swap-')));
  folder = join(root, 'private');
  mkdirSync(folder);
  control.trigger = null;
  control.plant = null;
  runClaude.mockClear();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const COWORK_MCP = '/Users/me/.cowork-factory/bin/cowork-mcp';

function sideload(): SideloadDelivery {
  return createSideloadDelivery({
    coworkMcp: () => COWORK_MCP,
    runClaude,
    trackedSkillFolders: async () => new Set(),
    mainCheckoutRoot: async () => null,
    configFile: () => join(root, '.claude.json'),
  });
}

function deliver(delivery: SideloadDelivery = sideload()): Promise<string> {
  return delivery.deliver({
    sessionId: SESSION_ID, worktree: folder, skills: [SKILL], claudePath: '/usr/local/bin/claude', env: { PATH: '/usr/bin:/bin' },
  });
}

/* The user's config already holds this home's entry for the folder, so a
   delivery whose copy goes through answers local_entry and keeps the agent. */
function entryInConfig(): void {
  const entry = { type: 'stdio', command: COWORK_MCP, args: [] };
  writeFileSync(join(root, '.claude.json'), JSON.stringify({ projects: { [folder]: { mcpServers: { cowork: entry } } } }));
}

function skillFolder(): string {
  return join(folder, '.claude', 'skills', `${skillFolderPrefix(SESSION_ID)}kickoff-ticket`);
}

/* Once references/lint.md is open, moves its folder out and puts a link to
   `outside` in its place, so the next file's copy stops. */
function swapFolderForLink(outside: string): void {
  control.trigger = '/references/lint.md';
  control.plant = async (opened) => {
    await rename(dirname(opened), join(root, 'moved'));
    await symlink(outside, dirname(opened));
  };
}

describe('a locked delivery', () => {
  it('refuses to copy through a link that took the place of a folder an earlier file made, and takes the copy back out', async () => {
    const outside = join(root, 'outside');
    mkdirSync(outside);
    swapFolderForLink(outside);
    expect(await deliver()).toBe('none');
    expect(control.plant).toBeNull();
    expect(readdirSync(outside)).toEqual([]);
    expect(existsSync(skillFolder())).toBe(false);
    expect(runClaude).not.toHaveBeenCalled();
  });

  it('refuses a link planted where a file goes, and writes nothing where it points', async () => {
    const outside = join(root, 'outside.md');
    writeFileSync(outside, 'untouched');
    control.trigger = '/references/lint.md';
    control.plant = async (opened) => {
      await symlink(outside, join(dirname(opened), 'style.md'));
    };
    expect(await deliver()).toBe('none');
    expect(control.plant).toBeNull();
    expect(readFileSync(outside, 'utf8')).toBe('untouched');
    expect(existsSync(skillFolder())).toBe(false);
    expect(runClaude).not.toHaveBeenCalled();
  });

  it("writes a skill's SKILL.md after its files, so a copy that stops partway leaves no skill without them", async () => {
    let held: { top: string[]; references: string[] } | null = null;
    control.trigger = '/SKILL.md';
    control.plant = async (opened) => {
      held = { top: readdirSync(dirname(opened)).sort(), references: readdirSync(join(dirname(opened), 'references')).sort() };
    };
    entryInConfig();
    expect(await deliver()).toBe('local_entry');
    expect(held).toEqual({ top: ['.gitignore', 'SKILL.md', 'references'], references: ['lint.md', 'style.md'] });
  });
});

describe('a reclaim', () => {
  it('takes a copy that stopped partway back out, so the agent finds no skill without its files', async () => {
    const delivery = sideload();
    entryInConfig();
    expect(await deliver(delivery)).toBe('local_entry');
    expect(readdirSync(skillFolder()).sort()).toEqual(['.gitignore', 'SKILL.md', 'references']);
    const outside = join(root, 'outside');
    mkdirSync(outside);
    swapFolderForLink(outside);
    await delivery.reclaim(SESSION_ID);
    expect(control.plant).toBeNull();
    expect(readdirSync(outside)).toEqual([]);
    expect(existsSync(skillFolder())).toBe(false);
  });
});
