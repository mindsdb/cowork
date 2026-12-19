/*
 * Desktop main's Library folder stop (agentConfigCheck in session-settings.ts)
 * compares a Library folder with a tab's config folder as the paired
 * sidecar's Library folder Save compares two folders
 * (library_folder.real_folders_overlap in cowork-server's
 * cowork/factory/library_folder.py, which walks the resolved path's folders
 * by identity through codex_config.within). Both run here over one table of
 * folders with links and, on macOS, Data-volume spellings, and must agree.
 * The table has no other platform's rows, since the paired job runs every
 * case it finds and fails on a skipped one.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentConfigCheck } from './session-settings';

const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;

/* A Library folder and the tab's Claude Code config folder, under `home`. */
interface FolderPair {
  readonly library: string;
  readonly config: string;
}

/* The folders the table names, made under `home`: a notes folder holding a
   config folder, a dotfiles folder beside it, and links into and out of
   each. */
function folders(home: string): readonly FolderPair[] {
  mkdirSync(join(home, 'notes', 'claude'), { recursive: true });
  mkdirSync(join(home, 'dotfiles', 'claude'), { recursive: true });
  mkdirSync(join(home, 'notes-2'));
  symlinkSync(join(home, 'dotfiles', 'claude'), join(home, 'notes', 'claude-link'));
  symlinkSync(join(home, 'dotfiles'), join(home, 'linked-dotfiles'));
  symlinkSync(join(home, 'notes', 'claude'), join(home, 'config-in-notes'));
  const at = (...parts: string[]) => join(home, ...parts);
  const pairs: FolderPair[] = [
    { library: at('notes'), config: at('notes', 'claude') },
    { library: at('notes', 'claude'), config: at('notes') },
    { library: at('notes'), config: at('notes') },
    { library: at('notes'), config: at('dotfiles', 'claude') },
    { library: at('dotfiles'), config: at('dotfiles', 'claude') },
    /* A Library folder that links to a folder holding the config folder. */
    { library: at('linked-dotfiles'), config: at('dotfiles', 'claude') },
    /* A config folder named through a link into the Library folder. */
    { library: at('notes'), config: at('config-in-notes') },
    /* A config folder named through a link inside the Library folder that
       points out of it. */
    { library: at('notes'), config: at('notes', 'claude-link') },
    { library: at('dotfiles'), config: at('notes', 'claude-link') },
    /* A name that only starts like the other folder's. */
    { library: at('notes-2'), config: at('notes') },
    /* Folders that don't exist yet. */
    { library: at('notes'), config: at('notes', 'missing', 'claude') },
    { library: at('missing-library'), config: at('notes', 'claude') },
  ];
  /* macOS reaches every folder of the Data volume at /System/Volumes/Data
     too, a spelling no link resolves. */
  if (process.platform === 'darwin' && existsSync('/System/Volumes/Data')) {
    const data = (...parts: string[]) => join('/System/Volumes/Data', home, ...parts);
    pairs.push(
      { library: data('notes'), config: at('notes', 'claude') },
      { library: at('notes'), config: data('notes', 'claude') },
      { library: data('dotfiles'), config: at('notes', 'claude') },
      { library: data('notes'), config: at('notes', 'claude-link') },
    );
  }
  return pairs;
}

describe('the Library folder stop beside the paired sidecar', () => {
  it.skipIf(!sidecar)('answers each pair as the sidecar’s real_folders_overlap does', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'library-config-contract-')));
    try {
      const pairs = folders(home);
      const lines = [
        'import json, sys',
        'from pathlib import Path',
        'from cowork.factory.library_folder import real_folders_overlap, real_folder',
        'pairs = json.loads(sys.argv[1])',
        'print(json.dumps([real_folders_overlap(left=real_folder(folder=Path(library)), right=real_folder(folder=Path(config)))'
          + ' for library, config in pairs]))',
      ];
      const output = execFileSync('uv', [
        'run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', lines.join('\n'),
        JSON.stringify(pairs.map(({ library, config }) => [library, config])),
      ], { encoding: 'utf8', timeout: 90_000 });
      const sidecarAnswers = JSON.parse(output) as boolean[];
      expect(sidecarAnswers).toContain(true);
      expect(sidecarAnswers).toContain(false);
      const desktopAnswers = await Promise.all(pairs.map(async ({ library, config }) => {
        const reached = await agentConfigCheck({ HOME: home, CLAUDE_CONFIG_DIR: config }, home, 'claude_code')(library);
        return reached?.reach === 'claude_config';
      }));
      expect(pairs.map((pair, index) => ({ ...pair, overlaps: desktopAnswers[index] })))
        .toEqual(pairs.map((pair, index) => ({ ...pair, overlaps: sidecarAnswers[index] })));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 90_000);
});
