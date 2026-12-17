import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  forgetRepairedFolder,
  forgetRepairedTranscripts,
  forgetSessionId,
  importHostedClaudeTranscript,
  prepareMindsHubConfig,
  managedSettingsDir,
  mindshubConfigDir,
  hostedClaudeSetupUnfinished,
  ownClaudeConfig,
  planRelaunch,
  readSessionIds,
  recordSessionId,
  repairedTranscriptPath,
  SessionRecordUnreadable,
  transcriptFolderName,
  userModel,
  type ConfigFolders,
} from './coding-resume';
import { TaskFolderRefused } from './coding-workspace';

/* A test can make the next renames, or the next removals, fail with a given
   code, as a Windows file lock does. fs exports are non-configurable ESM
   bindings, so vi.spyOn can't wrap them; the mock delegates everything else
   to the real fs. */
const renameFailure = vi.hoisted(() => ({ code: '', times: 0 }));
const rmFailure = vi.hoisted(() => ({ code: '', times: 0 }));
/* Every readFileSync the code under test starts on a FIFO or a device. Such
   a read waits for a writer or never ends, which would hang the test run
   instead of failing it. The mock records the read and fails it, so a test
   can check that none happened. */
const endlessReads = vi.hoisted(() => [] as string[]);
vi.mock('fs', async (importActual) => {
  const actual = await importActual<typeof import('fs')>();
  /* Whether `target` is a FIFO or a device, following links. */
  const fifoOrDevice = (target: fs.PathOrFileDescriptor): boolean => {
    try {
      const stat = typeof target === 'number' ? actual.fstatSync(target) : actual.statSync(target);
      return stat.isFIFO() || stat.isCharacterDevice() || stat.isBlockDevice();
    } catch {
      return false;
    }
  };
  return {
    ...actual,
    default: actual,
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      const [target] = args;
      if (fifoOrDevice(target)) {
        endlessReads.push(String(target));
        throw Object.assign(new Error(`EAGAIN: refused by the test, a read of ${String(target)}`), { code: 'EAGAIN' });
      }
      return actual.readFileSync(...args);
    },
    renameSync: (from: fs.PathLike, to: fs.PathLike) => {
      if (renameFailure.times > 0) {
        renameFailure.times -= 1;
        throw Object.assign(new Error(`${renameFailure.code}: forced by the test, rename`), { code: renameFailure.code });
      }
      return actual.renameSync(from, to);
    },
    rmSync: (target: fs.PathLike, options?: fs.RmOptions) => {
      if (rmFailure.times > 0) {
        rmFailure.times -= 1;
        throw Object.assign(new Error(`${rmFailure.code}: forced by the test, rm`), { code: rmFailure.code });
      }
      return actual.rmSync(target, options);
    },
  };
});

const POSIX = process.platform !== 'win32';

const SESSION_A = '11111111-1111-4111-8111-111111111111';
const SESSION_B = '22222222-2222-4222-8222-222222222222';
const SESSION_NEW = '99999999-9999-4999-8999-999999999999';

/* Two tasks of a project whose path is long enough that their folder names
   share the first 200 characters. */
const LONG_TASK_1 = `/repo/${'a'.repeat(240)}/.claude-mindshub/tasks/task-1`;
const LONG_TASK_2 = `/repo/${'a'.repeat(240)}/.claude-mindshub/tasks/task-2`;
/* "Café" with the accent as its own code point (NFD), as macOS's folder picker
   hands it over, and the folder name Claude Code makes from its NFC form. */
const NFD_TASK = '/repo/Café/.claude-mindshub/tasks/task-1';
const NFD_TASK_FOLDER = '-repo-Caf---claude-mindshub-tasks-task-1';

let root: string;
let folders: ConfigFolders;

/* Writes `<configDir>/projects/<folder>/<sessionId>.jsonl` with a given age. */
function transcript(configDir: string, folder: string, sessionId: string, modifiedSecondsAgo: number): string {
  const file = path.join(configDir, 'projects', folder, `${sessionId}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{}\n');
  const when = Date.now() / 1000 - modifiedSecondsAgo;
  fs.utimesSync(file, when, when);
  return file;
}

/* The TaskFolderRefused that `run` throws. */
function refusal(run: () => unknown): TaskFolderRefused {
  try {
    run();
  } catch (err) {
    if (err instanceof TaskFolderRefused) return err;
    throw err;
  }
  throw new Error('Expected a TaskFolderRefused.');
}

/* Runs `run` with process.platform reading `platform`. */
function onPlatform<T>(platform: NodeJS.Platform, run: () => T): T {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  try {
    return run();
  } finally {
    Object.defineProperty(process, 'platform', original);
  }
}

beforeEach(() => {
  renameFailure.times = 0;
  rmFailure.times = 0;
  endlessReads.length = 0;
  root =fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coding-resume-')));
  folders = {
    legacy: path.join(root, 'project', '.claude-mindshub', 'config'),
    mindshub: path.join(root, 'cowork-home', 'claude-mindshub-config'),
    own: path.join(root, 'own-claude'),
    repaired: path.join(root, 'cowork-home', 'accounts', 'a', 'claude-code'),
  };
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('Factory Claude hosted settings and transcripts', () => {
  it('refreshes retention while preserving project permissions, plugins, and other preferences', async () => {
    const home = path.join(root, 'cowork-home');
    const cwd = path.join(root, 'repo');
    fs.mkdirSync(cwd);
    fs.mkdirSync(folders.own);
    fs.writeFileSync(path.join(folders.own, 'settings.json'), JSON.stringify({ cleanupPeriodDays: 45, permissions: { defaultMode: 'acceptEdits' } }));
    const dir = await prepareMindsHubConfig(home, cwd, folders.own);
    const settings = path.join(dir, 'settings.json');
    expect(JSON.parse(fs.readFileSync(settings, 'utf8'))).toEqual({ cleanupPeriodDays: 45 });
    const preferences = { permissions: { defaultMode: 'plan', disableAutoMode: 'disable' }, enabledPlugins: { example: true }, theme: 'dark' };
    fs.writeFileSync(settings, JSON.stringify(preferences));
    await prepareMindsHubConfig(home, cwd, folders.own);
    expect(JSON.parse(fs.readFileSync(settings, 'utf8'))).toEqual({ cleanupPeriodDays: 45, ...preferences });
    const conflicting = { ...preferences, env: { ANTHROPIC_BASE_URL: 'https://different.example.invalid' } };
    fs.writeFileSync(settings, JSON.stringify(conflicting));
    await expect(prepareMindsHubConfig(home, cwd, folders.own)).rejects.toThrow('specific sign-in or provider');
    expect(JSON.parse(fs.readFileSync(settings, 'utf8'))).toEqual(conflicting);
  });

  it.each([
    ['blank', '   \n', {}],
    ['with a UTF-8 BOM', '\uFEFF{"theme":"dark"}', { theme: 'dark' }],
    ['over 1 MiB', '{"theme":"dark"}' + ' '.repeat(1050000), { theme: 'dark' }],
  ] as const)('preserves settings %s through hosted preparation', async (_name, content, expected) => {
    const home = path.join(root, 'cowork-home');
    const file = path.join(folders.mindshub!, 'settings.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    await prepareMindsHubConfig(home, path.join(root, 'repo'), folders.own);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(expected);
  });

  it('imports only the selected folder’s conversation on personal resume and keeps any later personal turns', async () => {
    const cwd = path.join(root, 'repo');
    const other = path.join(root, 'other-repo');
    const file = transcript(folders.mindshub!, transcriptFolderName(cwd), SESSION_A, 0);
    const home = path.join(root, 'cowork-home');
    const ownFile = repairedTranscriptPath(folders.own, cwd, SESSION_A);
    fs.mkdirSync(other);
    await expect(importHostedClaudeTranscript(home, other, SESSION_A, folders.own, () => false)).rejects.toThrow();
    expect(fs.existsSync(repairedTranscriptPath(folders.own, other, SESSION_A))).toBe(false);
    await importHostedClaudeTranscript(home, cwd, SESSION_A, folders.own, () => false);
    expect(fs.readFileSync(ownFile, 'utf8')).toBe(fs.readFileSync(file, 'utf8'));
    fs.appendFileSync(ownFile, 'personal turn\n');
    await importHostedClaudeTranscript(home, cwd, SESSION_A, folders.own, () => false);
    expect(fs.readFileSync(ownFile, 'utf8')).toContain('personal turn');
  });
});

describe("Claude Code's transcript folder name", () => {
  it('replaces every character outside A-Z, a-z and 0-9 with "-", as Claude Code 2.1.322 does', () => {
    // Observed: a session run in this folder landed in this folder name.
    expect(transcriptFolderName('/private/tmp/livecheck/proj'))
      .toBe('-private-tmp-livecheck-proj');
    expect(transcriptFolderName('/Users/a.b/My Repo/.claude-mindshub/tasks/t_1'))
      .toBe('-Users-a-b-My-Repo--claude-mindshub-tasks-t-1');
  });

  it("cuts a name over 200 characters and appends Claude Code's hash of the path", () => {
    // Computed with the hash and naming functions copied from the 2.1.322 bundle.
    expect(transcriptFolderName(LONG_TASK_1)).toBe(`-repo-${'a'.repeat(194)}-mzroyl`);
    expect(transcriptFolderName(LONG_TASK_2)).toBe(`-repo-${'a'.repeat(194)}-mzroyk`);
  });

  it('names the folder from the NFC form of the path, and hashes that form too', () => {
    expect(transcriptFolderName(NFD_TASK)).toBe(NFD_TASK_FOLDER);
    expect(transcriptFolderName(`/repo/Café${'a'.repeat(240)}/.claude-mindshub/tasks/task-1`))
      .toBe(`-repo-Caf-${'a'.repeat(190)}-bucuqk`);
  });
});

describe("the relaunch's first resume", () => {
  const worktree = '/repo/.claude-mindshub/tasks/task-1';
  const folder = transcriptFolderName(worktree);

  it("takes the newest transcript in the task's own folder of the legacy config", () => {
    transcript(folders.legacy!, folder, SESSION_A, 300);
    const newest = transcript(folders.legacy!, folder, SESSION_B, 10);

    expect(planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionIds: [] }))
      .toEqual({ kind: 'resume', sessionId: SESSION_B, transcript: newest, savedIn: 'legacy' });
  });

  it("takes the repaired copy of that transcript's session when one exists, since a relaunch whose record was lost may have written it", () => {
    transcript(folders.legacy!, folder, SESSION_A, 10);
    const copy = transcript(folders.repaired, folder, SESSION_A, 300);

    expect(planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionIds: [] }))
      .toEqual({ kind: 'resume', sessionId: SESSION_A, transcript: copy, savedIn: 'repaired' });
  });

  it("never takes another task's transcript, however new", () => {
    const own = transcript(folders.legacy!, folder, SESSION_A, 300);
    transcript(folders.legacy!, transcriptFolderName('/repo/.claude-mindshub/tasks/task-2'), SESSION_B, 1);
    transcript(folders.legacy!, transcriptFolderName('/repo'), SESSION_NEW, 1);

    expect(planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionIds: [] }))
      .toMatchObject({ kind: 'resume', transcript: own });
  });

  it('starts a new session when the legacy folder has no transcript for the task', () => {
    expect(planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionIds: [] }, () => SESSION_NEW))
      .toEqual({ kind: 'new', sessionId: SESSION_NEW, reason: 'no-transcript' });
  });

  it('starts a new session in the project folder for a task with no worktree, whose transcripts any task could have written', () => {
    transcript(folders.legacy!, transcriptFolderName('/repo'), SESSION_A, 10);

    expect(planRelaunch({ cwd: '/repo', inWorktree: false, folders, recordedSessionIds: [] }, () => SESSION_NEW))
      .toEqual({ kind: 'new', sessionId: SESSION_NEW, reason: 'project-folder' });
  });

  it("starts a new session when only another task's long folder exists, though it shares the first 200 characters", () => {
    transcript(folders.legacy!, transcriptFolderName(LONG_TASK_2), SESSION_B, 1);

    expect(planRelaunch({ cwd: LONG_TASK_1, inWorktree: true, folders, recordedSessionIds: [] }, () => SESSION_NEW))
      .toEqual({ kind: 'new', sessionId: SESSION_NEW, reason: 'no-transcript' });
  });

  it("resumes each task's own long folder when two tasks' folders share the first 200 characters", () => {
    const first = transcript(folders.legacy!, transcriptFolderName(LONG_TASK_1), SESSION_A, 20);
    const second = transcript(folders.legacy!, transcriptFolderName(LONG_TASK_2), SESSION_B, 10);

    expect(planRelaunch({ cwd: LONG_TASK_1, inWorktree: true, folders, recordedSessionIds: [] }))
      .toEqual({ kind: 'resume', sessionId: SESSION_A, transcript: first, savedIn: 'legacy' });
    expect(planRelaunch({ cwd: LONG_TASK_2, inWorktree: true, folders, recordedSessionIds: [] }))
      .toEqual({ kind: 'resume', sessionId: SESSION_B, transcript: second, savedIn: 'legacy' });
  });

  it('resumes a project whose path is in NFD form from the folder Claude Code names from its NFC form', () => {
    const legacyFile = transcript(folders.legacy!, NFD_TASK_FOLDER, SESSION_A, 10);
    const ownFile = transcript(folders.own, NFD_TASK_FOLDER, SESSION_B, 10);

    expect(planRelaunch({ cwd: NFD_TASK, inWorktree: true, folders, recordedSessionIds: [] }))
      .toMatchObject({ kind: 'resume', sessionId: SESSION_A, transcript: legacyFile });
    expect(planRelaunch({ cwd: NFD_TASK, inWorktree: true, folders, recordedSessionIds: [SESSION_B] }))
      .toMatchObject({ kind: 'resume', sessionId: SESSION_B, transcript: ownFile });
  });

  it('refuses a legacy projects folder that is a link, on the first relaunch and on a later one', () => {
    const elsewhere = path.join(root, 'elsewhere');
    transcript(elsewhere, folder, SESSION_A, 10);
    fs.mkdirSync(folders.legacy!, { recursive: true });
    const projects = path.join(folders.legacy!, 'projects');
    fs.symlinkSync(path.join(elsewhere, 'projects'), projects, 'dir');

    expect(refusal(() => planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionIds: [] })))
      .toMatchObject({ code: 'link', path: projects });
    expect(refusal(() => planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionIds: [SESSION_A] })))
      .toMatchObject({ code: 'link', path: projects });
  });

  it('refuses a legacy transcript folder that is a link', () => {
    const elsewhere = path.join(root, 'elsewhere');
    transcript(elsewhere, folder, SESSION_A, 10);
    fs.mkdirSync(path.join(folders.legacy!, 'projects'), { recursive: true });
    const linked = path.join(folders.legacy!, 'projects', folder);
    fs.symlinkSync(path.join(elsewhere, 'projects', folder), linked, 'dir');

    expect(refusal(() => planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionIds: [] })))
      .toMatchObject({ code: 'link', path: linked });
  });

  it('refuses a legacy transcript that is a link', () => {
    const elsewhere = transcript(path.join(root, 'elsewhere'), folder, SESSION_A, 10);
    fs.mkdirSync(path.join(folders.legacy!, 'projects', folder), { recursive: true });
    const linked = path.join(folders.legacy!, 'projects', folder, `${SESSION_A}.jsonl`);
    fs.symlinkSync(elsewhere, linked);

    expect(refusal(() => planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionIds: [] })))
      .toMatchObject({ code: 'link', path: linked });
  });
});

describe('every later relaunch', () => {
  const worktree = '/repo/.claude-mindshub/tasks/task-1';
  const folder = transcriptFolderName(worktree);

  it.each([
    ['legacy', 'mindshub', 'own'],
    ['mindshub', 'legacy', 'own'],
    ['own', 'legacy', 'mindshub'],
  ] as const)("resumes the recorded session from the %s folder, where it changed last", (newestIn, olderIn, oldestIn) => {
    transcript(folders[oldestIn]!, folder, SESSION_A, 600);
    transcript(folders[olderIn]!, folder, SESSION_A, 300);
    const newest = transcript(folders[newestIn]!, folder, SESSION_A, 10);
    transcript(folders[newestIn]!, folder, SESSION_B, 1);

    expect(planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionIds: [SESSION_A] }))
      .toEqual({ kind: 'resume', sessionId: SESSION_A, transcript: newest, savedIn: newestIn });
  });

  it("resumes the session's repaired copy, though its transcript in another folder changed later", () => {
    const copy = transcript(folders.repaired, folder, SESSION_A, 300);
    transcript(folders.legacy!, folder, SESSION_A, 10);
    transcript(folders.own, folder, SESSION_A, 5);

    expect(copy).toBe(repairedTranscriptPath(folders.repaired, worktree, SESSION_A));
    expect(planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionIds: [SESSION_A] }))
      .toEqual({ kind: 'resume', sessionId: SESSION_A, transcript: copy, savedIn: 'repaired' });
  });

  it('resumes the recorded session in the project folder, for a task with no worktree', () => {
    const file = transcript(folders.own, transcriptFolderName('/repo'), SESSION_A, 10);

    expect(planRelaunch({ cwd: '/repo', inWorktree: false, folders, recordedSessionIds: [SESSION_A] }))
      .toMatchObject({ kind: 'resume', transcript: file, savedIn: 'own' });
  });

  it('resumes the recorded session from its long folder', () => {
    const file = transcript(folders.own, transcriptFolderName(LONG_TASK_1), SESSION_A, 10);

    expect(planRelaunch({ cwd: LONG_TASK_1, inWorktree: true, folders, recordedSessionIds: [SESSION_A] }))
      .toMatchObject({ kind: 'resume', transcript: file });
  });

  it("finds the recorded session in a long folder with another hash, since the session id names one file", () => {
    const file = transcript(folders.own, `${transcriptFolderName(LONG_TASK_1).slice(0, 200)}-x1y2z3`, SESSION_A, 10);

    expect(planRelaunch({ cwd: LONG_TASK_1, inWorktree: true, folders, recordedSessionIds: [SESSION_A] }))
      .toMatchObject({ kind: 'resume', transcript: file });
  });

  it("looks in the other long folders only when the task's own folder lacks the session", () => {
    const own = transcript(folders.own, transcriptFolderName(LONG_TASK_1), SESSION_A, 300);
    transcript(folders.own, `${transcriptFolderName(LONG_TASK_1).slice(0, 200)}-x1y2z3`, SESSION_A, 10);

    expect(planRelaunch({ cwd: LONG_TASK_1, inWorktree: true, folders, recordedSessionIds: [SESSION_A] }))
      .toMatchObject({ kind: 'resume', transcript: own });
  });

  it('starts a new session when the recorded one has no transcript left anywhere', () => {
    transcript(folders.own, folder, SESSION_B, 10);

    expect(planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionIds: [SESSION_A] }, () => SESSION_NEW))
      .toEqual({ kind: 'new', sessionId: SESSION_NEW, reason: 'no-transcript' });
  });

  it('resumes whichever recorded session changed last, not the one recorded last', () => {
    transcript(folders.own, folder, SESSION_B, 300);
    const newest = transcript(folders.own, folder, SESSION_A, 10);

    expect(planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionIds: [SESSION_B, SESSION_A] }))
      .toEqual({ kind: 'resume', sessionId: SESSION_A, transcript: newest, savedIn: 'own' });
  });

  it('resumes an earlier session again once CLAUDE_CONFIG_DIR changes back and shows its transcript', async () => {
    const file = path.join(root, 'claude-code-sessions.json');
    const underWork: ConfigFolders = { ...folders, own: path.join(root, 'work-claude') };
    const relaunch = (configFolders: ConfigFolders, newId: string) => planRelaunch(
      { cwd: worktree, inWorktree: true, folders: configFolders, recordedSessionIds: readSessionIds(file)['task-1'] ?? [] },
      () => newId,
    );

    // The first relaunch, under the user's own config, starts session A there.
    const first = relaunch(folders, SESSION_A);
    expect(first).toMatchObject({ kind: 'new', sessionId: SESSION_A });
    await recordSessionId(file, 'task-1', first.sessionId);
    const sessionA = transcript(folders.own, folder, SESSION_A, 300);

    // Under another config folder, A can't be seen, so the second starts B.
    const second = relaunch(underWork, SESSION_B);
    expect(second).toMatchObject({ kind: 'new', sessionId: SESSION_B });
    await recordSessionId(file, 'task-1', second.sessionId);
    transcript(underWork.own, folder, SESSION_B, 100);

    // Back under the first config, A is the newest transcript there is.
    expect(relaunch(folders, SESSION_NEW)).toEqual({ kind: 'resume', sessionId: SESSION_A, transcript: sessionA, savedIn: 'own' });
    expect(readSessionIds(file)['task-1']).toEqual([SESSION_B, SESSION_A]);
  });

  it('accepts a link in the user\'s own config folder, which dotfiles often make', () => {
    const real = path.join(root, 'dotfiles-claude');
    const file = transcript(real, folder, SESSION_A, 10);
    fs.symlinkSync(real, folders.own, 'dir');

    expect(planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionIds: [SESSION_A] }))
      .toMatchObject({ kind: 'resume', transcript: path.join(folders.own, 'projects', folder, `${SESSION_A}.jsonl`) });
    expect(fs.realpathSync(path.join(folders.own, 'projects', folder, `${SESSION_A}.jsonl`))).toBe(file);
  });
});

describe("the user's own config folder", () => {
  const project = '/Users/someone/repo';
  const home = path.join(os.homedir(), '.claude');

  it("is ~/.claude when the user's environment names none", () => {
    expect(ownClaudeConfig({}, project)).toEqual({ dir: home, dropEnv: false });
  });

  it("is the user's own CLAUDE_CONFIG_DIR outside the project", () => {
    expect(ownClaudeConfig({ CLAUDE_CONFIG_DIR: '/Users/someone/.claude-work' }, project))
      .toEqual({ dir: '/Users/someone/.claude-work', dropEnv: false });
  });

  it.each([
    ['the legacy folder', `${project}/.claude-mindshub/config`],
    ['the project itself', project],
    ['a relative path', '.claude-mindshub/config'],
  ])('leaves out a CLAUDE_CONFIG_DIR that points into %s', (_name, value) => {
    expect(ownClaudeConfig({ CLAUDE_CONFIG_DIR: value }, project)).toEqual({ dir: home, dropEnv: true });
  });

  it('tells a folder named "..claude" inside the project from one outside it', () => {
    expect(ownClaudeConfig({ CLAUDE_CONFIG_DIR: `${project}/..claude` }, project).dropEnv).toBe(true);
    expect(ownClaudeConfig({ CLAUDE_CONFIG_DIR: '/Users/someone/..claude' }, project).dropEnv).toBe(false);
  });

  it('leaves out a CLAUDE_CONFIG_DIR outside the project that is a link to the legacy config', () => {
    const realProject = path.join(root, 'project');
    const legacy = path.join(realProject, '.claude-mindshub', 'config');
    fs.mkdirSync(legacy, { recursive: true });
    const linked = path.join(root, 'my-claude-config');
    fs.symlinkSync(legacy, linked, 'dir');

    expect(ownClaudeConfig({ CLAUDE_CONFIG_DIR: linked }, realProject)).toEqual({ dir: home, dropEnv: true });
  });

  it("leaves out a CLAUDE_CONFIG_DIR that doesn't exist yet, under a link that leads into the project", () => {
    const realProject = path.join(root, 'project');
    fs.mkdirSync(realProject, { recursive: true });
    const alias = path.join(root, 'alias');
    fs.symlinkSync(realProject, alias, 'dir');

    expect(ownClaudeConfig({ CLAUDE_CONFIG_DIR: path.join(alias, '.claude-mindshub', 'new-config') }, realProject))
      .toEqual({ dir: home, dropEnv: true });
  });

  it("leaves out a CLAUDE_CONFIG_DIR that doesn't exist yet and differs from the project only in letter case, on a disk that ignores case", () => {
    const realProject = path.join(root, 'project');
    fs.mkdirSync(realProject, { recursive: true });
    const caseInsensitiveDisk = fs.existsSync(path.join(root, 'PROJECT'));

    expect(ownClaudeConfig({ CLAUDE_CONFIG_DIR: path.join(root, 'PROJECT', '.claude-mindshub', 'new-config') }, realProject).dropEnv)
      .toBe(caseInsensitiveDisk);
  });

  it('finds a CLAUDE_CONFIG_DIR stored in another letter case on Windows, and leaves it out when it points into the project', () => {
    const env = { Claude_Config_Dir: `${project}/.claude-mindshub/config` };

    expect(onPlatform('win32', () => ownClaudeConfig(env, project))).toEqual({ dir: home, dropEnv: true });
    expect(onPlatform('linux', () => ownClaudeConfig(env, project))).toEqual({ dir: home, dropEnv: false });
  });
});

describe("the user's own model", () => {
  let ownDir: string;
  let cwd: string;
  let managedDir: string;
  beforeEach(() => {
    ownDir = path.join(root, 'own-claude');
    cwd = path.join(root, 'worktree');
    managedDir = path.join(root, 'managed');
  });

  /* The settings scopes Claude Code merges, highest first. */
  type Scope = 'managedDropIn' | 'managed' | 'local' | 'project' | 'user';
  const SCOPES: readonly Scope[] = ['managedDropIn', 'managed', 'local', 'project', 'user'];

  function scopeFile(scope: Scope): string {
    switch (scope) {
      case 'managedDropIn': return path.join(managedDir, 'managed-settings.d', '50-team.json');
      case 'managed': return path.join(managedDir, 'managed-settings.json');
      case 'local': return path.join(cwd, '.claude', 'settings.local.json');
      case 'project': return path.join(cwd, '.claude', 'settings.json');
      case 'user': return path.join(ownDir, 'settings.json');
    }
  }

  /* Writes `content` to `file`, as JSON unless it is a string already. */
  function write(file: string, content: unknown): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  }

  function settings(content: unknown, scope: Scope = 'user'): void {
    write(scopeFile(scope), content);
  }

  /* The model in the test's worktree, with the test's managed folder. */
  const model = (env: NodeJS.ProcessEnv = {}) => userModel(env, ownDir, cwd, managedDir);

  it('is ANTHROPIC_MODEL in the launch environment', () => {
    expect(model({ ANTHROPIC_MODEL: 'gateway-model' })).toBe('gateway-model');
  });

  it('finds ANTHROPIC_MODEL stored in another letter case on Windows', () => {
    expect(onPlatform('win32', () => model({ Anthropic_Model: 'gateway-model' }))).toBe('gateway-model');
  });

  it('is "model" in the settings.json of the user\'s own config', () => {
    settings({ model: 'opus' });

    expect(model()).toBe('opus');
  });

  it('is ANTHROPIC_MODEL in the "env" block of that settings.json', () => {
    settings({ env: { ANTHROPIC_MODEL: 'settings-env-model' } });

    expect(model()).toBe('settings-env-model');
  });

  it.each(SCOPES)('is "model" in the %s settings', (scope) => {
    settings({ model: 'sonnet' }, scope);

    expect(model()).toBe('sonnet');
  });

  it.each(SCOPES)('is ANTHROPIC_MODEL in the "env" block of the %s settings', (scope) => {
    settings({ env: { ANTHROPIC_MODEL: 'settings-env-model' } }, scope);

    expect(model()).toBe('settings-env-model');
  });

  it.each(['model', 'env'] as const)(
    'takes the %s value from the highest scope that sets it: managed drop-ins, managed-settings.json, settings.local.json, the project\'s settings.json, then the user\'s',
    (kind) => {
      for (const scope of SCOPES) settings(kind === 'model' ? { model: `${scope}-model` } : { env: { ANTHROPIC_MODEL: `${scope}-model` } }, scope);

      for (const scope of SCOPES) {
        expect(model()).toBe(`${scope}-model`);
        fs.rmSync(scopeFile(scope));
      }
      expect(model()).toBeNull();
    },
  );

  it("ranks the places as Claude Code does: the settings' env block, then the launch environment, then the settings' model", () => {
    settings({ model: 'opus', env: { ANTHROPIC_MODEL: 'settings-env-model' } });
    expect(model({ ANTHROPIC_MODEL: 'gateway-model' })).toBe('settings-env-model');

    settings({ model: 'opus' });
    expect(model({ ANTHROPIC_MODEL: 'gateway-model' })).toBe('gateway-model');
  });

  it('ranks the env block of the lowest scope above the launch environment, and the launch environment above "model" in managed settings', () => {
    settings({ env: { ANTHROPIC_MODEL: 'user-env-model' } }, 'user');
    settings({ model: 'managed-model' }, 'managed');
    expect(model({ ANTHROPIC_MODEL: 'gateway-model' })).toBe('user-env-model');

    fs.rmSync(scopeFile('user'));
    expect(model({ ANTHROPIC_MODEL: 'gateway-model' })).toBe('gateway-model');
    expect(model()).toBe('managed-model');
  });

  it('reads the managed drop-ins in name order, the last one ranking highest, merges their env blocks key by key, and skips hidden names and names that are not .json', () => {
    const dropIns = path.join(managedDir, 'managed-settings.d');
    write(path.join(dropIns, '10-models.json'), { model: 'first-drop-in', env: { ANTHROPIC_MODEL: 'first-drop-in-env' } });
    write(path.join(dropIns, '20-team.json'), { model: 'second-drop-in', env: { OTHER: 'set' } });
    write(path.join(dropIns, '.30-hidden.json'), { model: 'hidden', env: { ANTHROPIC_MODEL: 'hidden' } });
    write(path.join(dropIns, '40-notes.txt'), { model: 'text', env: { ANTHROPIC_MODEL: 'text' } });
    settings({ model: 'managed-model', env: { ANTHROPIC_MODEL: 'managed-env' } }, 'managed');

    expect(model()).toBe('first-drop-in-env');

    write(path.join(dropIns, '10-models.json'), { model: 'first-drop-in' });
    expect(model()).toBe('managed-env');

    settings({ model: 'managed-model' }, 'managed');
    expect(model()).toBe('second-drop-in');
  });

  it("goes on to managed-settings.json when the drop-in folder can't be listed", () => {
    const dropIns = path.join(managedDir, 'managed-settings.d');
    fs.mkdirSync(dropIns, { recursive: true });
    settings({ model: 'managed-model' }, 'managed');
    fs.chmodSync(dropIns, 0o000);
    try {
      expect(model()).toBe('managed-model');
    } finally {
      fs.chmodSync(dropIns, 0o700);
    }
  });

  it.each(['managedDropIn', 'managed', 'local', 'project'] as const)('skips a malformed file in the %s settings and takes the next scope', (scope) => {
    settings('{"model": "opus", "env": {"ANTHROPIC_MODEL": "opus"', scope);
    settings({ model: 'sonnet' }, 'user');

    expect(model()).toBe('sonnet');
  });

  it('is none for a malformed settings.json, which still leaves the launch environment', () => {
    settings('{"model": "opus"');

    expect(model()).toBeNull();
    expect(model({ ANTHROPIC_MODEL: 'gateway-model' })).toBe('gateway-model');
  });

  /* The largest settings file Cowork reads. */
  const SETTINGS_FILE_LIMIT = 1024 * 1024;

  /* Settings JSON whose "env" block names `name` as ANTHROPIC_MODEL, padded
     with spaces to `bytes` bytes. Any scope's env block outranks the launch
     environment, so a file that is read wins over it. */
  const paddedSettings = (name: string, bytes: number): string => {
    const json = JSON.stringify({ env: { ANTHROPIC_MODEL: name } });
    return json + ' '.repeat(bytes - json.length);
  };

  /* What a test puts at a settings path that a read would wait on forever or
     never finish. Both exist only on POSIX. */
  const ENDLESS: readonly (readonly [string, (file: string) => void])[] = [
    ['a FIFO', (file) => execFileSync('mkfifo', [file])],
    ['a link to /dev/zero', (file) => fs.symlinkSync('/dev/zero', file)],
  ];

  it.skipIf(!POSIX).each(ENDLESS.flatMap(([name, make]) => SCOPES.map((scope) => [name, scope, make] as const)))(
    'skips %s in the %s settings without reading it, and goes on to the next scope',
    (_name, scope, make) => {
      fs.mkdirSync(path.dirname(scopeFile(scope)), { recursive: true });
      make(scopeFile(scope));
      if (scope !== 'user') settings({ model: 'sonnet' }, 'user');

      expect(model({ ANTHROPIC_MODEL: 'gateway-model' })).toBe('gateway-model');
      expect(model()).toBe(scope === 'user' ? null : 'sonnet');
      expect(endlessReads).toEqual([]);
    },
  );

  it.each(SCOPES)('skips a folder in the %s settings, and goes on to the next scope', (scope) => {
    fs.mkdirSync(scopeFile(scope), { recursive: true });
    if (scope !== 'user') settings({ model: 'sonnet' }, 'user');

    expect(model()).toBe(scope === 'user' ? null : 'sonnet');
  });

  it.each(SCOPES)('skips a file over 1 MiB in the %s settings, so its env block no longer outranks the launch environment', (scope) => {
    settings(paddedSettings('too-big-model', SETTINGS_FILE_LIMIT + 1), scope);

    expect(fs.statSync(scopeFile(scope)).size).toBe(SETTINGS_FILE_LIMIT + 1);
    expect(model({ ANTHROPIC_MODEL: 'gateway-model' })).toBe('gateway-model');
  });

  it.each(SCOPES)('reads a file of exactly 1 MiB in the %s settings', (scope) => {
    settings(paddedSettings('limit-model', SETTINGS_FILE_LIMIT), scope);

    expect(fs.statSync(scopeFile(scope)).size).toBe(SETTINGS_FILE_LIMIT);
    expect(model({ ANTHROPIC_MODEL: 'gateway-model' })).toBe('limit-model');
  });

  it("reads a link to a small settings file in the project's settings", () => {
    const real = path.join(root, 'shared-settings.json');
    write(real, { model: 'linked-model' });
    fs.mkdirSync(path.dirname(scopeFile('project')), { recursive: true });
    fs.symlinkSync(real, scopeFile('project'));
    settings({ model: 'sonnet' }, 'user');

    expect(model()).toBe('linked-model');
  });

  it('ignores CLAUDE_CODE_MANAGED_SETTINGS_PATH in the launch environment, as Claude Code 2.1.322 does, and reads the platform\'s managed folder', () => {
    const named = path.join(root, 'named-managed');
    write(path.join(named, 'managed-settings.json'), { model: 'named-folder-model' });
    write(path.join(named, 'managed-settings.d', '50-team.json'), { env: { ANTHROPIC_MODEL: 'named-drop-in-model' } });
    settings({ model: 'managed-model' }, 'managed');

    expect(model({ CLAUDE_CODE_MANAGED_SETTINGS_PATH: named })).toBe('managed-model');
    expect(model({ CLAUDE_CODE_MANAGED_SETTINGS_PATH: path.join(named, 'managed-settings.json') })).toBe('managed-model');
  });

  it.each([
    ['a flag', '--dangerously-skip-permissions'],
    ['a value that starts with a digit', '4-opus'],
    ['a value with a space', 'opus --permission-mode bypassPermissions'],
    ['a value with a quote', 'opus"'],
    ['a value with a line break', 'opus\n--verbose'],
    ['a value with a backslash', 'opus\\x'],
  ])("ignores %s in the project's settings, which come from the repository, and takes the next scope", (_name, value) => {
    for (const scope of ['local', 'project'] as const) settings({ model: value, env: { ANTHROPIC_MODEL: value } }, scope);
    settings({ model: 'sonnet' }, 'user');

    expect(model()).toBe('sonnet');
  });

  it.each([
    'opus[1m]',
    'claude-opus-4-5-20251101',
    'us.anthropic.claude-haiku-4-5-20251001-v1:0',
    'claude-haiku-4-5@20251001',
    'arn:aws:bedrock:us-east-2:123456789012:application-inference-profile/opus-prod',
  ])("takes the model id %s from the project's settings", (value) => {
    settings({ model: value }, 'project');
    settings({ model: 'sonnet' }, 'user');

    expect(model()).toBe(value);
  });

  it.each([
    ['a model that is not a string', { model: 4 }],
    ['an env block that is not an object', { env: 'ANTHROPIC_MODEL=opus' }],
    ['an env model that is not a string', { env: { ANTHROPIC_MODEL: ['opus'] } }],
    ['empty values', { model: '', env: { ANTHROPIC_MODEL: '' } }],
    ['a settings file that is not an object', ['opus']],
  ])('is none for %s', (_name, content) => {
    settings(content);

    expect(model({ ANTHROPIC_MODEL: '' })).toBeNull();
  });

  it('is none when no one named a model, and writes nothing', () => {
    expect(model()).toBeNull();
    expect(fs.existsSync(ownDir)).toBe(false);
    expect(fs.existsSync(cwd)).toBe(false);
    expect(fs.existsSync(managedDir)).toBe(false);
  });

  it.each([
    ['darwin', '/Library/Application Support/ClaudeCode'],
    ['win32', 'C:\\Program Files\\ClaudeCode'],
    ['linux', '/etc/claude-code'],
  ] as const)('reads managed settings on %s from %s, as Claude Code 2.1.322 does', (platform, dir) => {
    expect(managedSettingsDir(platform)).toBe(dir);
    expect(onPlatform(platform, () => managedSettingsDir())).toBe(dir);
  });
});

describe("the MindsHub-backed mode's folder", () => {
  it("is one folder in the account's Cowork home, whatever the project", () => {
    expect(mindshubConfigDir('/Users/someone/.cowork')).toBe('/Users/someone/.cowork/claude-mindshub-config');
  });
});

describe("whether Claude Code's first-run setup is still to come in the MindsHub-backed folder", () => {
  const configFile = () => path.join(folders.mindshub!, '.claude.json');
  const writeConfig = (content: string) => {
    fs.mkdirSync(folders.mindshub!, { recursive: true });
    fs.writeFileSync(configFile(), content);
  };
  const home = () => path.join(root, 'cowork-home');

  it("is still to come before the account's first MindsHub launch makes the folder", async () => {
    await expect(hostedClaudeSetupUnfinished(home())).resolves.toBe(true);
  });

  it('is still to come while the folder has no .claude.json', async () => {
    fs.mkdirSync(folders.mindshub!, { recursive: true });
    await expect(hostedClaudeSetupUnfinished(home())).resolves.toBe(true);
  });

  it.each([
    ['records no answer', '{"firstStartTime":"2026-12-16T19:42:00.000Z"}'],
    ['records it unfinished', '{"hasCompletedOnboarding":false}'],
    ['records something other than true', '{"hasCompletedOnboarding":"true"}'],
  ])('is still to come when .claude.json %s', async (_name, content) => {
    writeConfig(content);
    await expect(hostedClaudeSetupUnfinished(home())).resolves.toBe(true);
  });

  it('is done once Claude Code records hasCompletedOnboarding, as 2.1.349 writes it after its security notes', async () => {
    writeConfig('{"hasCompletedOnboarding":true,"lastOnboardingVersion":"2.1.349","projects":{}}');
    await expect(hostedClaudeSetupUnfinished(home())).resolves.toBe(false);
  });

  it('answers false, the trust wait, for a .claude.json it cannot parse', async () => {
    writeConfig('{ not json');
    await expect(hostedClaudeSetupUnfinished(home())).resolves.toBe(false);
  });

  it('answers false for a .claude.json that is a link, and reads nothing through it', async () => {
    const elsewhere = path.join(root, 'elsewhere.json');
    fs.writeFileSync(elsewhere, '{}');
    fs.mkdirSync(folders.mindshub!, { recursive: true });
    fs.symlinkSync(elsewhere, configFile());
    await expect(hostedClaudeSetupUnfinished(home())).resolves.toBe(false);
  });
});

describe("removing a deleted task's repaired copies", () => {
  it("removes the copies of the task's sessions in every folder and each folder left empty, and keeps the other sessions' copies", () => {
    const task1 = transcriptFolderName('/repo/.claude-mindshub/tasks/task-1');
    const task2 = transcriptFolderName('/repo/.claude-mindshub/tasks/task-2');
    const removed = transcript(folders.repaired, task1, SESSION_A, 10);
    const alsoRemoved = transcript(folders.repaired, task2, SESSION_A, 10);
    const kept = transcript(folders.repaired, task2, SESSION_B, 10);
    const notACopy = path.join(folders.repaired, 'projects', 'stray-file');
    fs.writeFileSync(notACopy, 'x');

    forgetRepairedTranscripts(folders.repaired, [SESSION_A, '../../escape']);

    expect(fs.existsSync(removed)).toBe(false);
    expect(fs.existsSync(path.dirname(removed))).toBe(false);
    expect(fs.existsSync(alsoRemoved)).toBe(false);
    expect(fs.existsSync(kept)).toBe(true);
    expect(fs.existsSync(notACopy)).toBe(true);
  });

  it("removes the temporary file of a copy whose write never finished, and keeps another session's", () => {
    const folder = path.join(folders.repaired, 'projects', transcriptFolderName('/repo/.claude-mindshub/tasks/task-1'));
    fs.mkdirSync(folder, { recursive: true });
    const unfinished = path.join(folder, `${SESSION_A}.jsonl.4242.tmp`);
    const otherUnfinished = path.join(folder, `${SESSION_B}.jsonl.4242.tmp`);
    fs.writeFileSync(unfinished, '{}\n');
    fs.writeFileSync(otherUnfinished, '{}\n');

    forgetRepairedTranscripts(folders.repaired, [SESSION_A]);

    expect(fs.existsSync(unfinished)).toBe(false);
    expect(fs.existsSync(otherUnfinished)).toBe(true);
  });

  it('keeps an empty folder it took nothing from, such as one a relaunch just made for its copy', () => {
    transcript(folders.repaired, transcriptFolderName('/repo/.claude-mindshub/tasks/task-1'), SESSION_A, 10);
    const fresh = path.join(folders.repaired, 'projects', transcriptFolderName('/repo/.claude-mindshub/tasks/task-2'));
    fs.mkdirSync(fresh, { recursive: true });

    forgetRepairedTranscripts(folders.repaired, [SESSION_A]);

    expect(fs.existsSync(fresh)).toBe(true);
  });

  it("removes the folder named for a task's worktree with every copy in it, and keeps another task's folder", () => {
    const worktree = '/repo/.claude-mindshub/tasks/task-1';
    const removed = transcript(folders.repaired, transcriptFolderName(worktree), SESSION_A, 10);
    const alsoRemoved = transcript(folders.repaired, transcriptFolderName(worktree), SESSION_B, 10);
    const kept = transcript(folders.repaired, transcriptFolderName('/repo/.claude-mindshub/tasks/task-2'), SESSION_A, 10);

    forgetRepairedFolder(folders.repaired, worktree);

    expect(fs.existsSync(path.dirname(removed))).toBe(false);
    expect(fs.existsSync(alsoRemoved)).toBe(false);
    expect(fs.existsSync(kept)).toBe(true);
  });

  it('does nothing when Cowork never wrote a copy', () => {
    expect(() => forgetRepairedTranscripts(folders.repaired, [SESSION_A])).not.toThrow();
    expect(fs.existsSync(folders.repaired)).toBe(false);
  });
});

describe("Cowork's record of each task's sessions", () => {
  let file: string;
  beforeEach(() => {
    file = path.join(root, 'claude-code-sessions.json');
  });

  /* A session id made from one digit. */
  const sessionId = (digit: number) => `0000000${digit}-0000-4000-8000-00000000000${digit}`;
  const tmpFiles = () => fs.readdirSync(root).filter((entry) => entry.endsWith('.tmp'));

  it('is empty before the first relaunch', () => {
    expect(readSessionIds(file)).toEqual({});
  });

  it('reads a task it never recorded as unrecorded, whatever its id', () => {
    expect(readSessionIds(file).constructor).toBeUndefined();
  });

  it('records, updates and forgets a task, keeping the others, in an owner-only file', async () => {
    await recordSessionId(file, 'task-1', SESSION_A);
    await recordSessionId(file, 'task-2', SESSION_B);
    await recordSessionId(file, 'task-1', SESSION_NEW);
    await forgetSessionId(file, 'task-2');

    expect(readSessionIds(file)).toEqual({ 'task-1': [SESSION_NEW, SESSION_A] });
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(tmpFiles()).toEqual([]);
  });

  it('keeps at most five session ids per task, newest first, with none twice, and returns the ids it drops', async () => {
    const dropped: string[][] = [];
    for (const digit of [1, 2, 3, 4, 5, 6]) dropped.push(await recordSessionId(file, 'task-1', sessionId(digit)));
    dropped.push(await recordSessionId(file, 'task-1', sessionId(3)));

    expect(readSessionIds(file)['task-1']).toEqual([3, 6, 5, 4, 2].map(sessionId));
    expect(dropped).toEqual([[], [], [], [], [], [sessionId(1)], []]);
  });

  it("raises on a record it can't read, naming the file and saying to move it aside, and leaves the file as it was", async () => {
    fs.writeFileSync(file, '{"task-1": ["11111111-1111-4111-8111-1111');

    await expect(recordSessionId(file, 'task-2', SESSION_B)).rejects.toThrow(file);
    await expect(recordSessionId(file, 'task-2', SESSION_B)).rejects.toThrow(/Move the file aside/);
    await expect(recordSessionId(file, 'task-2', SESSION_B)).rejects.toBeInstanceOf(SessionRecordUnreadable);
    expect(fs.readFileSync(file, 'utf8')).toBe('{"task-1": ["11111111-1111-4111-8111-1111');
  });

  it.each([
    ['JSON cut short', () => fs.writeFileSync(file, '{"task-1": ["1111')],
    ['a list instead of a record', () => fs.writeFileSync(file, '[]')],
    ['a path instead of a session id', () => fs.writeFileSync(file, JSON.stringify({ 'task-1': ['../../etc/passwd'] }))],
    ['a folder', () => fs.mkdirSync(file)],
  ])("raises a SessionRecordUnreadable that carries the record's path for %s", (_name, make) => {
    make();
    let caught: unknown;
    try {
      readSessionIds(file);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(SessionRecordUnreadable);
    expect(caught).toMatchObject({ name: 'SessionRecordUnreadable', path: file });
    expect((caught as Error).message).toContain(file);
    expect((caught as Error).message).toMatch(/Move the file aside/);
  });

  it.each([
    ['a path', { 'task-1': ['../../etc/passwd'] }],
    ['a single session id', { 'task-1': SESSION_A }],
  ])('raises on a record that holds %s instead of a list of session ids', (_name, content) => {
    fs.writeFileSync(file, JSON.stringify(content));

    expect(() => readSessionIds(file)).toThrow(/isn't a list of session ids/);
    expect(() => readSessionIds(file)).toThrow(file);
  });

  it('raises when the record is a folder, instead of reading it as empty', () => {
    fs.mkdirSync(file);

    expect(() => readSessionIds(file)).toThrow(file);
  });

  it.each(['EBUSY', 'EPERM'])('retries a rename that a Windows file lock fails with %s', async (code) => {
    await recordSessionId(file, 'task-1', SESSION_A);
    renameFailure.code = code;
    renameFailure.times = 2;

    await recordSessionId(file, 'task-1', SESSION_B);

    expect(renameFailure.times).toBe(0);
    expect(readSessionIds(file)).toEqual({ 'task-1': [SESSION_B, SESSION_A] });
    expect(tmpFiles()).toEqual([]);
  });

  it('removes its temporary file when the rename fails, and leaves the record as it was', async () => {
    await recordSessionId(file, 'task-1', SESSION_A);
    renameFailure.code = 'EXDEV';
    renameFailure.times = 1;

    await expect(forgetSessionId(file, 'task-1')).rejects.toThrow(/EXDEV/);

    expect(tmpFiles()).toEqual([]);
    expect(readSessionIds(file)).toEqual({ 'task-1': [SESSION_A] });
  });

  it("passes the rename's error on when removing the temporary file fails too, as another process's hold on it makes it", async () => {
    await recordSessionId(file, 'task-1', SESSION_A);
    renameFailure.code = 'EXDEV';
    renameFailure.times = 1;
    rmFailure.code = 'EPERM';
    rmFailure.times = 1;

    await expect(forgetSessionId(file, 'task-1')).rejects.toThrow(/EXDEV: forced by the test, rename/);

    expect(rmFailure.times).toBe(0);
    expect(readSessionIds(file)).toEqual({ 'task-1': [SESSION_A] });
  });
});
