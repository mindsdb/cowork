import { describe, expect, it } from 'vitest';

import { readClaudeEditorMode, type EditorModeSources } from './editor-mode';
import { claudeConfigLocations, MAX_CONFIG_FILE_BYTES, type ConfigFiles } from './permission-keys';
import type { EditorMode } from './redirects';

const MANAGED = '/Library/Application Support/ClaudeCode';
const DROP_INS = `${MANAGED}/managed-settings.d`;
const WORKTREE = '/Users/me/.cowork/worktrees/wt_1';
const MAIN = '/Users/me/src/repo';
const FLAG = '/Users/me/accounts/a1/factory/sessions/s1/settings.json';

/* A file's text, or the errno code its read throws. */
type FakeFile = string | { readonly error: string };

function errno(code: string): Error {
  return Object.assign(new Error(code), { code });
}

/* Files by path; every other path is missing. `listing` is the drop-in
   folder's names, or the errno its listing throws. */
function fakeFiles(
  files: Readonly<Record<string, FakeFile>>,
  listing: readonly string[] | { readonly error: string } = [],
): ConfigFiles & { readonly asked: Array<[string, number]>; readonly throughLinks: string[] } {
  const asked: Array<[string, number]> = [];
  const throughLinks: string[] = [];
  return {
    asked,
    throughLinks,
    async readText(path, maxBytes, options) {
      asked.push([path, maxBytes]);
      if (options?.followLinks) throughLinks.push(path);
      const file = files[path];
      if (file === undefined) throw errno('ENOENT');
      if (typeof file !== 'string') throw errno(file.error);
      return file;
    },
    async listDirectory(path) {
      if (path !== DROP_INS) throw errno('ENOENT');
      if ('error' in listing) throw errno(listing.error);
      return [...listing];
    },
  };
}

function sources(files: ConfigFiles, env: Readonly<Record<string, string>> = {}): EditorModeSources {
  return {
    ...claudeConfigLocations(env, '/Users/me'),
    workingFolder: WORKTREE,
    mainCheckoutRoot: MAIN,
    managedDir: MANAGED,
    flagSettingsFile: FLAG,
    files,
  };
}

const mode = (value: unknown) => JSON.stringify({ editorMode: value });
const USER = '/Users/me/.claude/settings.json';
const GLOBAL = '/Users/me/.claude.json';
const PROJECT = `${WORKTREE}/.claude/settings.json`;
const LOCAL = `${MAIN}/.claude/settings.local.json`;
const WORKTREE_LOCAL = `${WORKTREE}/.claude/settings.local.json`;
const POLICY = `${MANAGED}/managed-settings.json`;

describe("the editor mode in Claude Code's settings", () => {
  it.each<[string, Record<string, FakeFile>, EditorMode]>([
    ['nothing set anywhere', {}, 'normal'],
    ['vim set in the user settings only, as /config writes it', { [USER]: mode('vim') }, 'vim'],
    ['vim in the global config with no settings layer setting it', { [GLOBAL]: mode('vim') }, 'vim'],
    ['normal in the user settings over vim in the global config', { [USER]: mode('normal'), [GLOBAL]: mode('vim') }, 'normal'],
    ['the project settings over the user settings', { [PROJECT]: mode('normal'), [USER]: mode('vim') }, 'normal'],
    ["the main checkout's local settings over the project settings", { [LOCAL]: mode('vim'), [PROJECT]: mode('normal') }, 'vim'],
    ["the main checkout's local settings over the worktree's", { [LOCAL]: mode('normal'), [WORKTREE_LOCAL]: mode('vim') }, 'normal'],
    ["the worktree's local settings over the project settings", { [WORKTREE_LOCAL]: mode('vim'), [PROJECT]: mode('normal') }, 'vim'],
    ['the --settings file over the local settings', { [FLAG]: mode('normal'), [LOCAL]: mode('vim') }, 'normal'],
    ['managed settings over the --settings file', { [POLICY]: mode('vim'), [FLAG]: mode('normal') }, 'vim'],
    ['a value Claude Code does not know, which counts as unset', { [PROJECT]: mode('emacs'), [USER]: mode('vim') }, 'vim'],
    ['a global config value other than vim', { [GLOBAL]: mode('emacs') }, 'normal'],
    ['a settings file it may not read before the one that sets the key', { [PROJECT]: { error: 'EACCES' }, [USER]: mode('normal') }, 'unknown'],
    ['a settings file that is not JSON', { [USER]: '{"editorMode": "normal"' }, 'unknown'],
    ['a settings file that is not an object', { [USER]: '["vim"]' }, 'unknown'],
    ['a global config file too large to read', { [GLOBAL]: { error: 'EFBIG' } }, 'unknown'],
    ['an unreadable file after the layer that sets the key', { [PROJECT]: mode('normal'), [USER]: { error: 'EACCES' } }, 'normal'],
    ['an empty user settings file, which Claude Code reads as {}', { [USER]: '', [GLOBAL]: mode('vim') }, 'vim'],
    ['a whitespace-only project settings file, which Claude Code reads as {}', { [PROJECT]: ' \n\t', [USER]: mode('vim') }, 'vim'],
    ['an empty local settings file over the user settings', { [LOCAL]: '', [USER]: mode('normal') }, 'normal'],
  ])('reads %s', async (_name, files, expected) => {
    await expect(readClaudeEditorMode(sources(fakeFiles(files)))).resolves.toBe(expected);
  });

  it('reads the managed drop-ins over managed-settings.json, the last name first', async () => {
    const files = fakeFiles({
      [`${DROP_INS}/10-base.json`]: mode('normal'),
      [`${DROP_INS}/20-team.json`]: mode('vim'),
      [POLICY]: mode('normal'),
    }, ['10-base.json', '20-team.json']);
    await expect(readClaudeEditorMode(sources(files))).resolves.toBe('vim');
  });

  it("reads the user settings through their links, as Claude Code does, and the other layers where they sit", async () => {
    const files = fakeFiles({ [USER]: mode('vim') });
    await expect(readClaudeEditorMode(sources(files))).resolves.toBe('vim');
    expect(files.throughLinks).toEqual([USER]);
  });

  it('answers unknown when the managed drop-in folder cannot be listed', async () => {
    await expect(readClaudeEditorMode(sources(fakeFiles({ [USER]: mode('normal') }, { error: 'EACCES' })))).resolves.toBe('unknown');
  });

  it("reads the user settings and the global config in the tab env's config folder, capped at the config read limit", async () => {
    const files = fakeFiles({ '/Users/me/work-claude/settings.json': mode('vim'), [USER]: mode('normal') });
    await expect(readClaudeEditorMode(sources(files, { CLAUDE_CONFIG_DIR: '/Users/me/work-claude' }))).resolves.toBe('vim');
    expect(files.asked).toEqual([
      [POLICY, MAX_CONFIG_FILE_BYTES],
      [FLAG, MAX_CONFIG_FILE_BYTES],
      [LOCAL, MAX_CONFIG_FILE_BYTES],
      [WORKTREE_LOCAL, MAX_CONFIG_FILE_BYTES],
      [PROJECT, MAX_CONFIG_FILE_BYTES],
      ['/Users/me/work-claude/settings.json', MAX_CONFIG_FILE_BYTES],
    ]);
    const global = fakeFiles({ '/Users/me/work-claude/.claude.json': mode('vim'), [GLOBAL]: mode('normal') });
    await expect(readClaudeEditorMode(sources(global, { CLAUDE_CONFIG_DIR: '/Users/me/work-claude' }))).resolves.toBe('vim');
  });

  it('reads the local settings once when the working folder is the main checkout', async () => {
    const files = fakeFiles({ [`${MAIN}/.claude/settings.local.json`]: mode('vim') });
    await expect(readClaudeEditorMode({ ...sources(files), workingFolder: MAIN, mainCheckoutRoot: null })).resolves.toBe('vim');
    expect(files.asked.filter(([path]) => path.endsWith('settings.local.json'))).toEqual([[`${MAIN}/.claude/settings.local.json`, MAX_CONFIG_FILE_BYTES]]);
  });

  /* Claude Code 2.1.337 keeps the local file beside the working folder's
     project file when the repository root is the home folder, and reads no
     project or local file when the working folder's project file is the
     user's own. permission-keys.test.ts pins the same two cases. */
  it('reads the local settings beside the project file when the repository root is the home folder', async () => {
    const notes = '/Users/me/notes';
    const homeLocal = '/Users/me/.claude/settings.local.json';
    const atHome = fakeFiles({ [homeLocal]: mode('vim') });
    await expect(readClaudeEditorMode({ ...sources(atHome), workingFolder: notes, mainCheckoutRoot: '/Users/me' })).resolves.toBe('normal');
    expect(atHome.asked.map(([path]) => path)).not.toContain(homeLocal);
    const beside = fakeFiles({ [`${notes}/.claude/settings.local.json`]: mode('vim'), [homeLocal]: mode('normal') });
    await expect(readClaudeEditorMode({ ...sources(beside), workingFolder: notes, mainCheckoutRoot: '/Users/me' })).resolves.toBe('vim');
  });

  it("reads no project or local settings when the working folder's project file is the user's own", async () => {
    const files = fakeFiles({ '/Users/me/.claude/settings.local.json': mode('vim') });
    await expect(readClaudeEditorMode({ ...sources(files), workingFolder: '/Users/me', mainCheckoutRoot: null })).resolves.toBe('normal');
    expect(files.asked.map(([path]) => path)).toEqual([POLICY, FLAG, USER, GLOBAL]);
    const user = fakeFiles({ [USER]: mode('vim') });
    await expect(readClaudeEditorMode({ ...sources(user), workingFolder: '/Users/me', mainCheckoutRoot: null })).resolves.toBe('vim');
  });
});
