import { mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginSkill } from '../../shared/factory-contract';

/* A skill's later file must not follow a link that took the place of a
   folder an earlier file made, or a link planted where the later file goes.
   fs exports are non-configurable ESM bindings, so planting a link between
   two of the writer's calls needs a module mock and its own file. The mock
   runs `plant` once, right after the writer opens the file whose path ends
   in `trigger`. */
const control = vi.hoisted(() => ({ trigger: null as string | null, plant: null as ((opened: string) => Promise<void>) | null }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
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

import {
  buildMcpConfig, buildPluginManifest, buildTokensFile, mintCapabilityTokens, rewriteSessionFolder, sessionFilePaths, sessionFolderPath,
  writeSessionFolder, type SessionFolderContents,
} from './session-files';

const SESSION_ID = '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23';
const SKILL: PluginSkill = {
  name: 'kickoff-ticket',
  markdown: 'Follow `replaced/built-in.md`.\n',
  files: [{ path: 'references/lint.md', text: '# Lint\n' }, { path: 'references/style.md', text: '# Style\n' }],
};

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'session-link-swap-'));
  control.trigger = null;
  control.plant = null;
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function contents(pluginSkills: readonly PluginSkill[]): SessionFolderContents {
  const folder = sessionFolderPath(home, SESSION_ID);
  return {
    settings: {},
    mcpConfig: buildMcpConfig(home, folder),
    pluginManifest: buildPluginManifest(),
    memoryMd: '',
    tokens: buildTokensFile(mintCapabilityTokens()),
    pluginSkills,
  };
}

/* Once references/lint.md is open, moves its folder out and puts a link to
   `outside` in its place. */
function swapFolderForLink(outside: string): void {
  control.trigger = '/references/lint.md';
  control.plant = async (opened) => {
    const folder = dirname(opened);
    await rename(folder, join(home, 'moved'));
    await symlink(outside, folder);
  };
}

/* Once references/lint.md is open, plants a link to `outside` where
   references/style.md goes. */
function plantLinkAtNextFile(outside: string): void {
  control.trigger = '/references/lint.md';
  control.plant = async (opened) => {
    await symlink(outside, join(dirname(opened), 'style.md'));
  };
}

describe('a first write', () => {
  it('refuses to write through a link that took the place of a folder an earlier file made', async () => {
    const outside = join(home, 'outside');
    await mkdir(outside, { mode: 0o700 });
    swapFolderForLink(outside);
    const paths = sessionFilePaths(sessionFolderPath(home, SESSION_ID));
    expect(await writeSessionFolder(paths, contents([SKILL]))).toMatchObject({ ok: false, reason: 'write_failed' });
    expect(control.plant).toBeNull();
    expect(await readdir(outside)).toEqual([]);
    expect(await readdir(join(paths.folder, '..'))).toEqual([]);
  });

  it('refuses a link planted where a file goes, and writes nothing where it points', async () => {
    const outside = join(home, 'outside.md');
    await writeFile(outside, 'untouched');
    plantLinkAtNextFile(outside);
    const paths = sessionFilePaths(sessionFolderPath(home, SESSION_ID));
    expect(await writeSessionFolder(paths, contents([SKILL]))).toMatchObject({ ok: false, reason: 'write_failed' });
    expect(control.plant).toBeNull();
    expect(await readFile(outside, 'utf8')).toBe('untouched');
    expect(await readdir(join(paths.folder, '..'))).toEqual([]);
  });

  it("writes a skill's SKILL.md after its files, so its folder holds a skill only once they are in", async () => {
    let held: { top: string[]; references: string[] } | null = null;
    control.trigger = '/kickoff-ticket/SKILL.md';
    control.plant = async (opened) => {
      held = { top: (await readdir(dirname(opened))).sort(), references: (await readdir(join(dirname(opened), 'references'))).sort() };
    };
    const paths = sessionFilePaths(sessionFolderPath(home, SESSION_ID));
    expect(await writeSessionFolder(paths, contents([SKILL]))).toEqual({ ok: true });
    expect(held).toEqual({ top: ['SKILL.md', 'references'], references: ['lint.md', 'style.md'] });
  });
});

describe('a relaunch', () => {
  it('refuses to write through a link that took the place of a folder an earlier file made, and keeps the skills it had', async () => {
    const paths = sessionFilePaths(sessionFolderPath(home, SESSION_ID));
    expect(await writeSessionFolder(paths, contents([{ name: 'findings-format', markdown: '# Save\n', files: [] }]))).toEqual({ ok: true });
    const outside = join(home, 'outside');
    await mkdir(outside, { mode: 0o700 });
    swapFolderForLink(outside);
    expect(await rewriteSessionFolder(paths, contents([SKILL]))).toMatchObject({ ok: false, reason: 'unsafe_folder' });
    expect(control.plant).toBeNull();
    expect(await readdir(outside)).toEqual([]);
    expect(await readdir(paths.pluginSkillsDir)).toEqual(['findings-format']);
    expect((await readdir(paths.pluginDir)).sort()).toEqual(['.claude-plugin', 'skills']);
  });
});
