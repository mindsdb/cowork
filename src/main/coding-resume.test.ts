import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  forgetSessionId,
  mindshubConfigDir,
  ownClaudeConfig,
  planRelaunch,
  readSessionIds,
  recordSessionId,
  transcriptFolderName,
  type ConfigFolders,
} from './coding-resume';
import { TaskFolderRefused } from './coding-workspace';

const SESSION_A = '11111111-1111-4111-8111-111111111111';
const SESSION_B = '22222222-2222-4222-8222-222222222222';
const SESSION_NEW = '99999999-9999-4999-8999-999999999999';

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

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coding-resume-')));
  folders = {
    legacy: path.join(root, 'project', '.claude-mindshub', 'config'),
    mindshub: path.join(root, 'cowork-home', 'claude-mindshub', 'project-1'),
    own: path.join(root, 'own-claude'),
  };
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("Claude Code's transcript folder name", () => {
  it('replaces every character outside A-Z, a-z and 0-9 with "-", as Claude Code 2.1.322 does', () => {
    // Observed: a session run in this folder landed in this folder name.
    expect(transcriptFolderName('/private/tmp/claude-503/scratchpad/livecheck/proj'))
      .toBe('-private-tmp-claude-503-scratchpad-livecheck-proj');
    expect(transcriptFolderName('/Users/a.b/My Repo/.claude-mindshub/tasks/t_1'))
      .toBe('-Users-a-b-My-Repo--claude-mindshub-tasks-t-1');
  });
});

describe("the relaunch's first resume", () => {
  const worktree = '/repo/.claude-mindshub/tasks/task-1';
  const folder = transcriptFolderName(worktree);

  it("takes the newest transcript in the task's own folder of the legacy config", () => {
    transcript(folders.legacy!, folder, SESSION_A, 300);
    const newest = transcript(folders.legacy!, folder, SESSION_B, 10);

    expect(planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionId: null }))
      .toEqual({ kind: 'resume', sessionId: SESSION_B, transcript: newest, savedIn: 'legacy' });
  });

  it("never takes another task's transcript, however new", () => {
    const own = transcript(folders.legacy!, folder, SESSION_A, 300);
    transcript(folders.legacy!, transcriptFolderName('/repo/.claude-mindshub/tasks/task-2'), SESSION_B, 1);
    transcript(folders.legacy!, transcriptFolderName('/repo'), SESSION_NEW, 1);

    expect(planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionId: null }))
      .toMatchObject({ kind: 'resume', transcript: own });
  });

  it('starts a new session when the legacy folder has no transcript for the task', () => {
    expect(planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionId: null }, () => SESSION_NEW))
      .toEqual({ kind: 'new', sessionId: SESSION_NEW, reason: 'no-transcript' });
  });

  it('starts a new session in the project folder for a task with no worktree, whose transcripts any task could have written', () => {
    transcript(folders.legacy!, transcriptFolderName('/repo'), SESSION_A, 10);

    expect(planRelaunch({ cwd: '/repo', inWorktree: false, folders, recordedSessionId: null }, () => SESSION_NEW))
      .toEqual({ kind: 'new', sessionId: SESSION_NEW, reason: 'project-folder' });
  });

  it('matches a folder name over 200 characters by its first 200, as Claude Code cuts it and appends a hash', () => {
    const longWorktree = `/repo/${'a'.repeat(240)}/.claude-mindshub/tasks/task-1`;
    const name = transcriptFolderName(longWorktree);
    expect(name.length).toBeGreaterThan(200);
    // Observed on 2.1.322: the first 200 characters, "-", then six characters of hash.
    const file = transcript(folders.legacy!, `${name.slice(0, 200)}-76od8g`, SESSION_A, 10);

    expect(planRelaunch({ cwd: longWorktree, inWorktree: true, folders, recordedSessionId: null }))
      .toMatchObject({ kind: 'resume', sessionId: SESSION_A, transcript: file });
  });

  it('takes no transcript when two long folders share the first 200 characters, since either could be another task', () => {
    const longWorktree = `/repo/${'a'.repeat(240)}/.claude-mindshub/tasks/task-1`;
    const prefix = transcriptFolderName(longWorktree).slice(0, 200);
    transcript(folders.legacy!, `${prefix}-aaaaaa`, SESSION_A, 10);
    transcript(folders.legacy!, `${prefix}-bbbbbb`, SESSION_B, 20);

    expect(planRelaunch({ cwd: longWorktree, inWorktree: true, folders, recordedSessionId: null }, () => SESSION_NEW))
      .toEqual({ kind: 'new', sessionId: SESSION_NEW, reason: 'no-transcript' });
  });

  it('refuses a legacy transcript folder that is a link', () => {
    const elsewhere = path.join(root, 'elsewhere');
    transcript(elsewhere, folder, SESSION_A, 10);
    fs.mkdirSync(path.join(folders.legacy!, 'projects'), { recursive: true });
    fs.symlinkSync(path.join(elsewhere, 'projects', folder), path.join(folders.legacy!, 'projects', folder), 'dir');

    expect(() => planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionId: null })).toThrow(TaskFolderRefused);
  });

  it('refuses a legacy transcript that is a link', () => {
    const elsewhere = transcript(path.join(root, 'elsewhere'), folder, SESSION_A, 10);
    fs.mkdirSync(path.join(folders.legacy!, 'projects', folder), { recursive: true });
    fs.symlinkSync(elsewhere, path.join(folders.legacy!, 'projects', folder, `${SESSION_A}.jsonl`));

    expect(() => planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionId: null })).toThrow(TaskFolderRefused);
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

    expect(planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionId: SESSION_A }))
      .toEqual({ kind: 'resume', sessionId: SESSION_A, transcript: newest, savedIn: newestIn });
  });

  it('resumes the recorded session in the project folder, for a task with no worktree', () => {
    const file = transcript(folders.own, transcriptFolderName('/repo'), SESSION_A, 10);

    expect(planRelaunch({ cwd: '/repo', inWorktree: false, folders, recordedSessionId: SESSION_A }))
      .toMatchObject({ kind: 'resume', transcript: file, savedIn: 'own' });
  });

  it('resumes the recorded session through a long folder name', () => {
    const longWorktree = `/repo/${'b'.repeat(240)}/.claude-mindshub/tasks/task-1`;
    const file = transcript(folders.own, `${transcriptFolderName(longWorktree).slice(0, 200)}-x1y2z3`, SESSION_A, 10);

    expect(planRelaunch({ cwd: longWorktree, inWorktree: true, folders, recordedSessionId: SESSION_A }))
      .toMatchObject({ kind: 'resume', transcript: file });
  });

  it('starts a new session when the recorded one has no transcript left anywhere', () => {
    transcript(folders.own, folder, SESSION_B, 10);

    expect(planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionId: SESSION_A }, () => SESSION_NEW))
      .toEqual({ kind: 'new', sessionId: SESSION_NEW, reason: 'no-transcript' });
  });

  it('accepts a link in the user\'s own config folder, which dotfiles often make', () => {
    const real = path.join(root, 'dotfiles-claude');
    const file = transcript(real, folder, SESSION_A, 10);
    fs.symlinkSync(real, folders.own, 'dir');

    expect(planRelaunch({ cwd: worktree, inWorktree: true, folders, recordedSessionId: SESSION_A }))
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
});

describe("the MindsHub-backed mode's folder", () => {
  it("sits in Cowork's home under the project id", () => {
    expect(mindshubConfigDir('/Users/someone/.cowork', 'project-1')).toBe('/Users/someone/.cowork/claude-mindshub/project-1');
  });

  it.each([null, undefined, '', '../escape', 'a/b'])('is unknown for the project id %s', (projectId) => {
    expect(mindshubConfigDir('/Users/someone/.cowork', projectId)).toBeNull();
  });
});

describe("Cowork's record of each task's session", () => {
  let file: string;
  beforeEach(() => {
    file = path.join(root, 'claude-code-sessions.json');
  });

  it('is empty before the first relaunch', () => {
    expect(readSessionIds(file)).toEqual({});
  });

  it('records, updates and forgets a task, keeping the others, in an owner-only file', () => {
    recordSessionId(file, 'task-1', SESSION_A);
    recordSessionId(file, 'task-2', SESSION_B);
    recordSessionId(file, 'task-1', SESSION_NEW);
    forgetSessionId(file, 'task-2');

    expect(readSessionIds(file)).toEqual({ 'task-1': SESSION_NEW });
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(root).filter((entry) => entry.endsWith('.tmp'))).toEqual([]);
  });

  it("raises on a record it can't read, and leaves the file as it was", () => {
    fs.writeFileSync(file, '{"task-1": "11111111-1111-4111-8111-1111');

    expect(() => recordSessionId(file, 'task-2', SESSION_B)).toThrow();
    expect(fs.readFileSync(file, 'utf8')).toBe('{"task-1": "11111111-1111-4111-8111-1111');
  });

  it('raises on a record that holds something other than session ids', () => {
    fs.writeFileSync(file, JSON.stringify({ 'task-1': '../../etc/passwd' }));

    expect(() => readSessionIds(file)).toThrow(/isn't a session id/);
  });

  it('raises when the record is a folder, instead of reading it as empty', () => {
    fs.mkdirSync(file);

    expect(() => readSessionIds(file)).toThrow();
  });
});
