import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  TaskFolderRefused,
  TaskRemovalFailed,
  type TaskRemovalOptions,
  type TaskWork,
  checkTaskWork,
  inspectTaskWork,
  newWorkSince,
  realProjectPath,
  removeTaskWorktree,
  repositoryKey,
  taskFolder,
} from './coding-workspace';

/* Real git in temporary folders: what a delete would lose is git's answer,
   and a mocked git can't tell a worktree from the repository around it. */
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.test',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.test',
};

const ORIGINAL_PATH = process.env.PATH;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' }).trim();
}

/* Whether the temporary folder's file system ignores letter case, as macOS's
   and Windows' do by default. */
function tempFolderIgnoresCase(): boolean {
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-workspace-case-'));
  try {
    return fs.existsSync(path.join(path.dirname(probe), path.basename(probe).toUpperCase()));
  } finally {
    fs.rmSync(probe, { recursive: true, force: true });
  }
}
const IGNORES_CASE = tempFolderIgnoresCase();

/* The fake git below is a POSIX shell script. */
const POSIX = process.platform !== 'win32';

const NO_WORK: TaskWork = {
  worktree: null,
  branch: null,
  uncommitted: [],
  ignored: [],
  unheldCommits: [],
  unheldCommitCount: 0,
  unheldShas: [],
  head: null,
  branchTip: null,
};

/* A delete the user confirmed after a check that listed the work. */
const CONFIRMED_REMOVAL: TaskRemovalOptions = { keepUnheldBranch: false };
/* A delete the user confirmed under a failed check, which named no commit. */
const UNCHECKED_REMOVAL: TaskRemovalOptions = { keepUnheldBranch: true };

let root: string;
let project: string;

function write(file: string, text = 'x\n'): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/* A project with one commit on main, as an earlier build left it: the
   `.gitignore` entries, and a task worktree on `claude/<taskId>` holding the
   links back to the project's `.anton` and `skills`. The `.gitignore` also
   ignores what a user's worktree often holds: a `.env`, `node_modules/` and
   logs. */
function projectWithTask(taskId: string): string {
  git(project, 'init', '-q', '-b', 'main');
  write(path.join(project, '.gitignore'), '.anton/\nskills/\n.claude-mindshub/\n.env\nnode_modules/\n*.log\n');
  write(path.join(project, 'README.md'));
  git(project, 'add', '-A');
  git(project, 'commit', '-q', '-m', 'initial');
  const worktree = path.join(project, '.claude-mindshub', 'tasks', taskId);
  git(project, 'worktree', 'add', '-q', worktree, '-b', `claude/${taskId}`, 'main');
  for (const shared of ['.anton', 'skills']) {
    fs.mkdirSync(path.join(project, shared), { recursive: true });
    fs.symlinkSync(path.join(project, shared), path.join(worktree, shared), 'dir');
  }
  return worktree;
}

/* A second task in the project projectWithTask made, whose worktree and
   branch `claude/<taskId>` start from `from`. */
function addTask(taskId: string, from: string): string {
  const worktree = path.join(project, '.claude-mindshub', 'tasks', taskId);
  git(project, 'worktree', 'add', '-q', worktree, '-b', `claude/${taskId}`, from);
  return worktree;
}

/* Puts a stand-in `git` first on PATH for the module's own calls. It runs
   `script` as a shell script. The test's own git() keeps GIT_ENV's PATH. */
function useFakeGit(script: string): void {
  const bin = path.join(root, 'fake-bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  process.env.PATH = `${bin}${path.delimiter}${ORIGINAL_PATH ?? ''}`;
}

/* A git that speaks German unless the C locale asks for English. */
const LOCALIZED_GIT = [
  'if [ "$LC_ALL" = C ]; then',
  "  echo 'fatal: not a git repository (or any of the parent directories): .git' >&2",
  'else',
  "  echo 'fatal: Kein Git-Repository (oder irgendeines der Elternverzeichnisse): .git' >&2",
  'fi',
  'exit 128',
].join('\n');

const FAILING_GIT = "echo 'fatal: unable to read the repository' >&2\nexit 128";

function refusalOf(run: () => unknown): Pick<TaskFolderRefused, 'code' | 'path'> {
  try {
    run();
  } catch (err) {
    if (err instanceof TaskFolderRefused) return { code: err.code, path: err.path };
    throw err;
  }
  throw new Error('Cowork used the folder.');
}

/* The step and details a removal stopped with. */
async function removalFailure(projectPath: string, taskId: string, options: TaskRemovalOptions): Promise<Pick<TaskRemovalFailed, 'step' | 'message' | 'extra'>> {
  const err = await removeTaskWorktree(projectPath, taskId, options).then(
    () => null,
    (failure: unknown) => failure,
  );
  if (err instanceof TaskRemovalFailed) return { step: err.step, message: err.message, extra: err.extra };
  throw new Error(`The removal answered ${String(err)}.`);
}

function branchExists(branch: string): boolean {
  return git(project, 'branch', '--list', branch) !== '';
}

beforeEach(() => {
  /* The native call, as the module uses, so a Windows short name such as
     RUNNER~1 in the temporary folder is spelled out on both sides. */
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coding-workspace-')));
  project = path.join(root, 'project');
  fs.mkdirSync(project);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (ORIGINAL_PATH === undefined) delete process.env.PATH;
  else process.env.PATH = ORIGINAL_PATH;
  fs.rmSync(root, { recursive: true, force: true });
});

describe("a task's folder", () => {
  it("is the task's worktree under the project's real path", () => {
    const worktree = projectWithTask('task-1');
    const viaLink = path.join(root, 'project-link');
    fs.symlinkSync(project, viaLink, 'dir');

    expect(taskFolder(viaLink, 'task-1')).toEqual({ kind: 'worktree', projectPath: project, path: worktree });
  });

  it.skipIf(!IGNORES_CASE)('is spelled as the disk spells it for a project opened in other letter case', async () => {
    const worktree = projectWithTask('task-1');
    const otherCase = path.join(root, 'PROJECT');

    expect(taskFolder(otherCase, 'task-1')).toEqual({ kind: 'worktree', projectPath: project, path: worktree });
    await expect(inspectTaskWork(otherCase, 'task-1')).resolves.toMatchObject({ worktree, uncommitted: [] });
  });

  /* The test above skips where the temporary folder keeps letter case, as on
     Linux CI. Here a stand-in for Node's native realpath spells the project
     by another name, a link to it, the way macOS or Windows spells a folder
     opened in other letter case. Git still reports the worktree by the
     folder's own name, so only the native call's answer matches the task
     folder. */
  it("takes the project's and the worktree's spelling from Node's native realpath", async () => {
    projectWithTask('task-1');
    const spelled = path.join(root, 'project-as-spelled');
    fs.symlinkSync(project, spelled, 'dir');
    const asSpelled = (target: string) => (target === project || target.startsWith(project + path.sep) ? spelled + target.slice(project.length) : target);
    const native = fs.realpathSync.native;
    const spy = vi
      .spyOn(fs.realpathSync, 'native')
      .mockImplementation(((target: fs.PathLike) => asSpelled(native(target))) as typeof fs.realpathSync.native);

    expect(realProjectPath(project)).toBe(spelled);
    expect(spy).toHaveBeenCalledWith(project);
    await expect(inspectTaskWork(project, 'task-1')).resolves.toMatchObject({
      worktree: path.join(spelled, '.claude-mindshub', 'tasks', 'task-1'),
      uncommitted: [],
    });
  });

  it('is the project folder itself when the task has no worktree', () => {
    expect(taskFolder(project, 'task-1')).toEqual({ kind: 'none', projectPath: project });
    expect(fs.readdirSync(project)).toEqual([]);
  });

  it.each([
    ['.claude-mindshub', ['.claude-mindshub']],
    ['tasks', ['.claude-mindshub', 'tasks']],
    ["the task's own folder", ['.claude-mindshub', 'tasks', 'task-1']],
  ])('is refused when %s is a link', (_name, names) => {
    const outside = path.join(root, 'outside');
    fs.mkdirSync(path.join(outside, 'tasks', 'task-1'), { recursive: true });
    const parent = path.join(project, ...names.slice(0, -1));
    fs.mkdirSync(parent, { recursive: true });
    fs.symlinkSync(outside, path.join(project, ...names), 'dir');

    expect(() => taskFolder(project, 'task-1')).toThrow(/is a link/);
    expect(refusalOf(() => taskFolder(project, 'task-1'))).toEqual({ code: 'link', path: path.join(project, ...names) });
  });

  it('refuses a task folder that is a file', () => {
    const file = path.join(project, '.claude-mindshub', 'tasks', 'task-1');
    write(file);

    expect(refusalOf(() => taskFolder(project, 'task-1'))).toEqual({ code: 'notAFolder', path: file });
  });

  it('refuses a task id that is not a plain folder name', () => {
    expect(refusalOf(() => taskFolder(project, '../task-1'))).toEqual({ code: 'badTaskId', path: '../task-1' });
    expect(refusalOf(() => taskFolder(project, ''))).toEqual({ code: 'badTaskId', path: '' });
  });

  it('refuses a project folder that is gone', () => {
    const missing = path.join(root, 'missing');

    expect(() => taskFolder(missing, 'task-1')).toThrow(/doesn't exist/);
    expect(refusalOf(() => taskFolder(missing, 'task-1'))).toEqual({ code: 'missingProject', path: missing });
  });

  it('refuses a project path that is a file', () => {
    const file = path.join(root, 'file.txt');
    write(file);

    expect(refusalOf(() => taskFolder(file, 'task-1'))).toEqual({ code: 'notAFolder', path: file });
  });

  it.each(['', '.', 'relative/project'])('refuses the project path %j, which is empty or relative', (projectPath) => {
    expect(refusalOf(() => taskFolder(projectPath, 'task-1'))).toEqual({ code: 'badProjectPath', path: projectPath });
  });
});

describe('what deleting a task would lose', () => {
  it("is the worktree and branch alone for a clean worktree, whose links back to the project are Cowork's own", async () => {
    const worktree = projectWithTask('task-1');
    const main = git(project, 'rev-parse', 'main');

    await expect(inspectTaskWork(project, 'task-1')).resolves.toEqual({
      ...NO_WORK,
      worktree,
      branch: 'claude/task-1',
      head: main,
      branchTip: main,
    });
  });

  it('is nothing for a repository where the task has no worktree and no branch', async () => {
    git(project, 'init', '-q', '-b', 'main');
    write(path.join(project, 'README.md'));
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'initial');

    await expect(inspectTaskWork(project, 'task-1')).resolves.toEqual(NO_WORK);
  });

  it('names uncommitted changes, a user file named like a shared link included', async () => {
    const worktree = projectWithTask('task-1');
    write(path.join(worktree, 'README.md'), 'changed\n');
    write(path.join(worktree, 'src', 'new.ts'));
    fs.unlinkSync(path.join(worktree, 'skills'));
    write(path.join(worktree, 'skills'), 'a file the agent wrote\n');

    const work = await inspectTaskWork(project, 'task-1');

    expect([...work.uncommitted].sort()).toEqual(['README.md', 'skills', 'src/new.ts']);
  });

  it('names a rename made in the worktree once, by its new path', async () => {
    const worktree = projectWithTask('task-1');
    fs.renameSync(path.join(worktree, 'README.md'), path.join(worktree, 'moved.md'));
    git(worktree, 'add', '-N', 'moved.md');

    const work = await inspectTaskWork(project, 'task-1');

    expect(work.uncommitted).toEqual(['moved.md']);
  });

  it('names ignored files, and a folder git ignores as a whole once', async () => {
    const worktree = projectWithTask('task-1');
    write(path.join(worktree, '.env'), 'SECRET=1\n');
    for (let i = 1; i <= 40; i += 1) write(path.join(worktree, 'node_modules', 'pkg', 'lib', `file${i}.js`));

    const work = await inspectTaskWork(project, 'task-1');

    expect([...work.ignored].sort()).toEqual(['.env', 'node_modules/']);
    expect(work.uncommitted).toEqual([]);
  });

  it('names every ignored entry, past the 10 the prompt shows', async () => {
    const worktree = projectWithTask('task-1');
    const logs = Array.from({ length: 12 }, (_, i) => `run-${String(i + 1).padStart(2, '0')}.log`);
    for (const log of logs) write(path.join(worktree, log));

    const work = await inspectTaskWork(project, 'task-1');

    expect([...work.ignored].sort()).toEqual(logs);
  });

  it("leaves out Cowork's own links when the project ignores them", async () => {
    projectWithTask('task-1');
    write(path.join(project, '.git', 'info', 'exclude'), '.anton\nskills\n');

    await expect(inspectTaskWork(project, 'task-1')).resolves.toMatchObject({ uncommitted: [], ignored: [] });
  });

  it("leaves out Cowork's own link when the project's own folder is itself a link", async () => {
    projectWithTask('task-1');
    const shared = path.join(root, 'shared-anton');
    fs.mkdirSync(shared);
    fs.rmSync(path.join(project, '.anton'), { recursive: true });
    fs.symlinkSync(shared, path.join(project, '.anton'), 'dir');

    await expect(inspectTaskWork(project, 'task-1')).resolves.toMatchObject({ uncommitted: [] });
  });

  it("leaves the worktree's index as it was", async () => {
    const worktree = projectWithTask('task-1');
    const index = path.resolve(worktree, git(worktree, 'rev-parse', '--git-path', 'index'));
    /* The same content at an older time: the index's cached file times go
       stale, which a plain `git status` refreshes and writes back. */
    const readme = path.join(worktree, 'README.md');
    write(readme);
    const past = new Date('2020-01-01T00:00:00Z');
    fs.utimesSync(readme, past, past);
    const before = fs.readFileSync(index);

    await expect(inspectTaskWork(project, 'task-1')).resolves.toMatchObject({ uncommitted: [] });

    expect(fs.readFileSync(index).equals(before)).toBe(true);
  });

  it('names commits that only the task holds, and stops naming them once another branch holds them', async () => {
    const worktree = projectWithTask('task-1');
    write(path.join(worktree, 'feature.ts'));
    git(worktree, 'add', 'feature.ts');
    git(worktree, 'commit', '-q', '-m', 'Add the feature');
    const tip = git(worktree, 'rev-parse', 'HEAD');

    const before = await inspectTaskWork(project, 'task-1');
    expect(before).toMatchObject({ unheldCommitCount: 1, unheldShas: [tip], head: tip, branchTip: tip });
    expect(before.unheldCommits).toEqual([{ sha: git(worktree, 'rev-parse', '--short', 'HEAD'), subject: 'Add the feature' }]);

    git(project, 'update-ref', 'refs/remotes/origin/feature', tip);
    await expect(inspectTaskWork(project, 'task-1')).resolves.toMatchObject({ unheldCommitCount: 0, unheldCommits: [], unheldShas: [] });
  });

  it('lists the work in a worktree holding files named like its revisions', async () => {
    const worktree = projectWithTask('task-1');
    git(worktree, 'commit', '-q', '--allow-empty', '-m', 'Only here');
    const tip = git(worktree, 'rev-parse', 'HEAD');
    write(path.join(worktree, 'HEAD'));
    write(path.join(worktree, tip));

    const work = await inspectTaskWork(project, 'task-1');

    expect([...work.uncommitted].sort()).toEqual(['HEAD', tip].sort());
    expect(work.unheldCommitCount).toBe(1);
  });

  it("counts every unheld commit, keeps every full sha, and shows the newest 20 by git's short sha", async () => {
    const worktree = projectWithTask('task-1');
    for (let i = 1; i <= 23; i += 1) git(worktree, 'commit', '-q', '--allow-empty', '-m', `Step ${i}`);
    const shas = git(worktree, 'rev-list', 'HEAD', '--not', 'main').split('\n');

    const work = await inspectTaskWork(project, 'task-1');

    expect(work.unheldCommitCount).toBe(23);
    expect(work.unheldShas).toEqual(shas);
    expect(work.unheldCommits).toHaveLength(20);
    expect(work.unheldCommits[0]).toEqual({ sha: git(worktree, 'rev-parse', '--short', 'HEAD'), subject: 'Step 23' });
    expect(work.unheldCommits.map((commit) => commit.subject)).toEqual(Array.from({ length: 20 }, (_, i) => `Step ${23 - i}`));
  });

  it("names a branch's commits when the worktree is already gone", async () => {
    const worktree = projectWithTask('task-1');
    git(worktree, 'commit', '-q', '--allow-empty', '-m', 'Only here');
    const tip = git(worktree, 'rev-parse', 'HEAD');
    git(project, 'worktree', 'remove', '--force', worktree);

    await expect(inspectTaskWork(project, 'task-1')).resolves.toMatchObject({
      worktree: null,
      branch: 'claude/task-1',
      uncommitted: [],
      head: null,
      branchTip: tip,
      unheldCommitCount: 1,
      unheldShas: [tip],
    });
  });

  /* Task 2 started from task 1's branch, so the commit "Shared" is on both
     branches and on no other. */
  it('names a commit that only the branches of the tasks deleted together hold', async () => {
    const first = projectWithTask('task-1');
    git(first, 'commit', '-q', '--allow-empty', '-m', 'Shared');
    const shared = git(first, 'rev-parse', 'HEAD');
    const second = addTask('task-2', 'claude/task-1');
    git(second, 'commit', '-q', '--allow-empty', '-m', 'Task 2 on top');
    const top = git(second, 'rev-parse', 'HEAD');

    /* Alone, each task's check counts the other's branch as holding it. */
    await expect(inspectTaskWork(project, 'task-1')).resolves.toMatchObject({ unheldShas: [], unheldCommitCount: 0 });
    await expect(inspectTaskWork(project, 'task-2')).resolves.toMatchObject({ unheldShas: [top], unheldCommitCount: 1 });

    await expect(inspectTaskWork(project, 'task-1', ['task-2'])).resolves.toMatchObject({
      unheldShas: [shared],
      unheldCommitCount: 1,
      unheldCommits: [{ subject: 'Shared' }],
    });
    await expect(inspectTaskWork(project, 'task-2', ['task-1'])).resolves.toMatchObject({
      unheldShas: [top, shared],
      unheldCommitCount: 2,
      unheldCommits: [{ subject: 'Task 2 on top' }, { subject: 'Shared' }],
    });
    await expect(checkTaskWork(project, 'task-1', ['task-2'])).resolves.toMatchObject({ ok: true, work: { unheldShas: [shared] } });
  });

  it("ignores a task id deleted together that isn't a plain task id, which would match other branches", async () => {
    const first = projectWithTask('task-1');
    git(first, 'commit', '-q', '--allow-empty', '-m', 'Shared');
    addTask('task-2', 'claude/task-1');

    await expect(inspectTaskWork(project, 'task-1', ['*', 'task-*'])).resolves.toMatchObject({ unheldShas: [], unheldCommitCount: 0 });
  });

  it('is nothing for a plain folder with no repository', async () => {
    await expect(inspectTaskWork(project, 'task-1')).resolves.toEqual(NO_WORK);
  });

  it.skipIf(!POSIX)("is nothing for a plain folder when git answers in the user's language", async () => {
    useFakeGit(LOCALIZED_GIT);

    await expect(inspectTaskWork(project, 'task-1')).resolves.toEqual(NO_WORK);
  });

  it('names a task folder git no longer treats as a worktree by its code and path, for the renderer to translate', async () => {
    const worktree = projectWithTask('task-1');
    write(path.join(worktree, 'notes.md'));
    fs.rmSync(path.join(worktree, '.git'));

    const check = await checkTaskWork(project, 'task-1');

    expect(check).toEqual({
      ok: false,
      reason: expect.stringMatching(/deleting the task removes that folder/),
      code: 'notAWorktree',
      path: worktree,
    });
  });

  it.skipIf(!POSIX)("names a git failure by its code, with git's own message as the detail", async () => {
    useFakeGit(FAILING_GIT);

    const check = await checkTaskWork(project, 'task-1');

    expect(check).toEqual({
      ok: false,
      reason: 'fatal: unable to read the repository',
      code: 'gitFailed',
      detail: 'fatal: unable to read the repository',
    });
  });

  it('names a refused folder by its code and path, for the renderer to translate', async () => {
    fs.symlinkSync('..', path.join(project, '.claude-mindshub'), 'dir');

    const check = await checkTaskWork(project, 'task-1');

    expect(check).toEqual({
      ok: false,
      reason: expect.stringMatching(/is a link/),
      code: 'link',
      path: path.join(project, '.claude-mindshub'),
    });
  });
});

describe('what appeared since the user confirmed', () => {
  const OLDER_SHA = 'b'.repeat(40);
  const NEWER_SHA = 'c'.repeat(40);
  const older = { sha: 'bbbbbbb', subject: 'Earlier' };
  const newer = { sha: 'ccccccc', subject: 'Later' };

  function taskWork(fields: Partial<TaskWork> = {}): TaskWork {
    return {
      worktree: '/project/.claude-mindshub/tasks/task-1',
      branch: 'claude/task-1',
      uncommitted: [],
      ignored: [],
      unheldCommits: [],
      unheldCommitCount: 0,
      unheldShas: [],
      head: 'aaaa',
      branchTip: 'aaaa',
      ...fields,
    };
  }

  it('is nothing when the work is what the user confirmed', () => {
    const work = taskWork({ uncommitted: ['a.ts'], ignored: ['.env'], unheldCommits: [older], unheldCommitCount: 1, unheldShas: [OLDER_SHA] });

    expect(newWorkSince(work, taskWork({ ...work }))).toBeNull();
  });

  it('is nothing when work only went away', () => {
    const confirmed = taskWork({ uncommitted: ['a.ts', 'b.ts'], ignored: ['.env'], unheldCommits: [older], unheldCommitCount: 1, unheldShas: [OLDER_SHA] });

    expect(newWorkSince(confirmed, taskWork({ uncommitted: ['a.ts'] }))).toBeNull();
  });

  it('names only the new paths when no commit is new', () => {
    const confirmed = taskWork({ uncommitted: ['a.ts'], unheldCommits: [older], unheldCommitCount: 1, unheldShas: [OLDER_SHA] });
    const now = taskWork({ uncommitted: ['a.ts', 'b.ts'], unheldCommits: [older], unheldCommitCount: 1, unheldShas: [OLDER_SHA] });

    expect(newWorkSince(confirmed, now)).toEqual(taskWork({ uncommitted: ['b.ts'] }));
  });

  it("is nothing when only the worktree's HEAD or the branch's tip moved", () => {
    expect(newWorkSince(taskWork(), taskWork({ head: 'dddd' }))).toBeNull();
    expect(newWorkSince(taskWork(), taskWork({ branchTip: 'dddd' }))).toBeNull();
  });

  it('names only the commits whose shas the user did not confirm', () => {
    const confirmed = taskWork({ unheldCommits: [older], unheldCommitCount: 1, unheldShas: [OLDER_SHA] });
    const now = taskWork({ head: 'dddd', unheldCommits: [newer, older], unheldCommitCount: 2, unheldShas: [NEWER_SHA, OLDER_SHA] });

    expect(newWorkSince(confirmed, now)).toEqual(taskWork({ head: 'dddd', unheldCommits: [newer], unheldCommitCount: 1, unheldShas: [NEWER_SHA] }));
  });

  it('names a commit that became unheld though neither HEAD nor the tip moved', () => {
    const now = taskWork({ unheldCommits: [older], unheldCommitCount: 1, unheldShas: [OLDER_SHA] });

    expect(newWorkSince(taskWork(), now)).toEqual(now);
  });

  it('counts every new commit, past the 20 the prompt shows', () => {
    const shas = Array.from({ length: 25 }, (_, i) => String(i).padStart(2, '0').padEnd(40, 'f'));
    const commits = shas.slice(0, 20).map((sha, i) => ({ sha: sha.slice(0, 7), subject: `Step ${25 - i}` }));
    const confirmed = taskWork({ unheldShas: shas.slice(23), unheldCommitCount: 2 });
    const now = taskWork({ unheldShas: shas, unheldCommits: commits, unheldCommitCount: 25 });

    expect(newWorkSince(confirmed, now)).toMatchObject({ unheldShas: shas.slice(0, 23), unheldCommitCount: 23, unheldCommits: commits });
  });

  it('names a new ignored entry', () => {
    const confirmed = taskWork({ ignored: ['.env'] });

    expect(newWorkSince(confirmed, taskWork({ ignored: ['.env', 'dist/'] }))).toEqual(taskWork({ ignored: ['dist/'] }));
  });

  it('names what a running task wrote after the check', async () => {
    const worktree = projectWithTask('task-1');
    write(path.join(worktree, 'draft.md'));
    const confirmed = await inspectTaskWork(project, 'task-1');
    write(path.join(worktree, 'later.md'));
    write(path.join(worktree, '.env'));
    git(worktree, 'add', 'draft.md');
    git(worktree, 'commit', '-q', '-m', 'Save the draft');
    const saved = git(worktree, 'rev-parse', 'HEAD');

    const now = await inspectTaskWork(project, 'task-1');

    expect(newWorkSince(confirmed, now)).toMatchObject({
      uncommitted: ['later.md'],
      ignored: ['.env'],
      unheldCommits: [{ subject: 'Save the draft' }],
      unheldCommitCount: 1,
      unheldShas: [saved],
    });
    expect(newWorkSince(now, await inspectTaskWork(project, 'task-1'))).toBeNull();
  });

  it('is nothing when the agent commits the confirmed work and a remote-tracking branch holds it', async () => {
    const worktree = projectWithTask('task-1');
    write(path.join(worktree, 'a.ts'));
    const confirmed = await inspectTaskWork(project, 'task-1');
    expect(confirmed.uncommitted).toEqual(['a.ts']);
    git(worktree, 'add', 'a.ts');
    git(worktree, 'commit', '-q', '-m', 'Add a');
    git(project, 'update-ref', 'refs/remotes/origin/claude/task-1', git(worktree, 'rev-parse', 'HEAD'));

    const now = await inspectTaskWork(project, 'task-1');

    expect(now.head).not.toBe(confirmed.head);
    expect(newWorkSince(confirmed, now)).toBeNull();
  });

  it('names a commit once the remote-tracking branch that held it goes away', async () => {
    const worktree = projectWithTask('task-1');
    git(worktree, 'commit', '-q', '--allow-empty', '-m', 'Pushed earlier');
    const pushed = git(worktree, 'rev-parse', 'HEAD');
    git(project, 'update-ref', 'refs/remotes/origin/claude/task-1', pushed);
    const confirmed = await inspectTaskWork(project, 'task-1');
    expect(confirmed.unheldShas).toEqual([]);
    git(project, 'update-ref', '-d', 'refs/remotes/origin/claude/task-1');

    expect(newWorkSince(confirmed, await inspectTaskWork(project, 'task-1'))).toMatchObject({
      unheldShas: [pushed],
      unheldCommitCount: 1,
      unheldCommits: [{ subject: 'Pushed earlier' }],
    });
  });

  it('names only the new ignored entry among more than 10, though one the prompt showed went away', async () => {
    const worktree = projectWithTask('task-1');
    const log = (n: number) => `run-${String(n).padStart(2, '0')}.log`;
    for (let i = 1; i <= 12; i += 1) write(path.join(worktree, log(i)));
    const confirmed = await inspectTaskWork(project, 'task-1');

    fs.rmSync(path.join(worktree, log(5)));
    expect(newWorkSince(confirmed, await inspectTaskWork(project, 'task-1'))).toBeNull();

    write(path.join(worktree, log(13)));
    expect(newWorkSince(confirmed, await inspectTaskWork(project, 'task-1'))).toMatchObject({ uncommitted: [], ignored: [log(13)], unheldShas: [] });
  });

  it('names an ignored entry past the 10 the prompt showed that took the place of another', async () => {
    const worktree = projectWithTask('task-1');
    for (const letter of 'abcdefghijk') write(path.join(worktree, `${letter}.log`));
    const confirmed = await inspectTaskWork(project, 'task-1');
    fs.rmSync(path.join(worktree, 'k.log'));
    write(path.join(worktree, 'z-notes.log'));

    expect(newWorkSince(confirmed, await inspectTaskWork(project, 'task-1'))).toMatchObject({ ignored: ['z-notes.log'] });
  });
});

describe('removing a deleted task', () => {
  it('removes its worktree and branch, the commits the user confirmed included, and leaves the project as it was', async () => {
    const worktree = projectWithTask('task-1');
    write(path.join(worktree, 'scratch.txt'));
    git(worktree, 'commit', '-q', '--allow-empty', '-m', 'Confirmed');
    const statusBefore = git(project, 'status', '--porcelain');

    await removeTaskWorktree(project, 'task-1', CONFIRMED_REMOVAL);

    expect(fs.existsSync(worktree)).toBe(false);
    expect(branchExists('claude/task-1')).toBe(false);
    expect(git(project, 'status', '--porcelain')).toBe(statusBefore);
    expect(fs.existsSync(path.join(project, '.anton'))).toBe(true);
  });

  it('removes a folder git no longer knows as a worktree, and only that folder', async () => {
    const worktree = projectWithTask('task-1');
    fs.rmSync(path.join(worktree, '.git'));
    write(path.join(project, '.claude-mindshub', 'tasks', 'task-2', 'keep.txt'));

    await removeTaskWorktree(project, 'task-1', CONFIRMED_REMOVAL);

    expect(fs.existsSync(worktree)).toBe(false);
    expect(fs.existsSync(path.join(project, '.claude-mindshub', 'tasks', 'task-2', 'keep.txt'))).toBe(true);
    expect(branchExists('claude/task-1')).toBe(false);
  });

  it('keeps a branch holding a commit no other branch holds, when asked, and says how many', async () => {
    const worktree = projectWithTask('task-1');
    git(worktree, 'commit', '-q', '--allow-empty', '-m', 'Only here');
    const tip = git(worktree, 'rev-parse', 'HEAD');

    const failure = await removalFailure(project, 'task-1', UNCHECKED_REMOVAL);

    expect(failure).toEqual({ step: 'branch', message: expect.stringMatching(/kept the branch claude\/task-1/), extra: { code: 'branchHasUnheldCommits', count: 1 } });
    expect(fs.existsSync(worktree)).toBe(false);
    expect(git(project, 'rev-parse', 'claude/task-1')).toBe(tip);
  });

  it('keeps the branch of a task whose folder git no longer treats as a worktree, when asked', async () => {
    const worktree = projectWithTask('task-1');
    git(worktree, 'commit', '-q', '--allow-empty', '-m', 'Only here');
    git(worktree, 'commit', '-q', '--allow-empty', '-m', 'And here');
    fs.rmSync(path.join(worktree, '.git'));

    const failure = await removalFailure(project, 'task-1', UNCHECKED_REMOVAL);

    expect(failure).toMatchObject({ step: 'branch', extra: { code: 'branchHasUnheldCommits', count: 2 } });
    expect(fs.existsSync(worktree)).toBe(false);
    expect(branchExists('claude/task-1')).toBe(true);
  });

  it('deletes the branch, when asked to keep it for its commits, once another branch holds every one', async () => {
    const worktree = projectWithTask('task-1');
    git(worktree, 'commit', '-q', '--allow-empty', '-m', 'Pushed');
    git(project, 'update-ref', 'refs/remotes/origin/claude/task-1', git(worktree, 'rev-parse', 'HEAD'));

    await removeTaskWorktree(project, 'task-1', UNCHECKED_REMOVAL);

    expect(fs.existsSync(worktree)).toBe(false);
    expect(branchExists('claude/task-1')).toBe(false);
  });

  it('keeps a branch whose commit only the branch of a task deleted with it holds, when asked', async () => {
    const worktree = projectWithTask('task-1');
    git(worktree, 'commit', '-q', '--allow-empty', '-m', 'Shared');
    git(project, 'branch', 'claude/task-2', 'claude/task-1');

    const failure = await removalFailure(project, 'task-1', { keepUnheldBranch: true, alsoDeleting: ['task-2'] });

    expect(failure).toMatchObject({ step: 'branch', extra: { code: 'branchHasUnheldCommits', count: 1 } });
    expect(branchExists('claude/task-1')).toBe(true);

    /* Deleted on its own, task 2's branch still holds the commit. */
    await removeTaskWorktree(project, 'task-1', UNCHECKED_REMOVAL);
    expect(branchExists('claude/task-1')).toBe(false);
  });

  it('removes nothing outside the project through a committed link', async () => {
    git(project, 'init', '-q', '-b', 'main');
    const keep = path.join(root, 'tasks', 'task-1', 'keep.txt');
    write(keep);
    fs.symlinkSync('..', path.join(project, '.claude-mindshub'), 'dir');

    await expect(removeTaskWorktree(project, 'task-1', CONFIRMED_REMOVAL)).rejects.toThrow(TaskFolderRefused);
    expect(fs.existsSync(keep)).toBe(true);
  });

  it('removes a worktree in a plain folder with no repository', async () => {
    const folder = path.join(project, '.claude-mindshub', 'tasks', 'task-1');
    write(path.join(folder, 'notes.md'));

    await removeTaskWorktree(project, 'task-1', UNCHECKED_REMOVAL);

    expect(fs.existsSync(folder)).toBe(false);
  });

  it("answers 'branch' with git's message when the worktree went and only the branch can't be deleted", async () => {
    const worktree = projectWithTask('task-1');
    git(worktree, 'checkout', '-q', '-b', 'side');
    git(project, 'checkout', '-q', 'claude/task-1');

    const failure = await removalFailure(project, 'task-1', CONFIRMED_REMOVAL);

    expect(failure).toEqual({
      step: 'branch',
      message: expect.stringContaining('claude/task-1'),
      extra: { code: 'gitFailed', detail: failure.message },
    });
    expect(fs.existsSync(worktree)).toBe(false);
    expect(branchExists('claude/task-1')).toBe(true);
  });

  it.skipIf(!POSIX)("answers 'worktree' with git's message and keeps the folder when git can't answer", async () => {
    const folder = path.join(project, '.claude-mindshub', 'tasks', 'task-1');
    write(path.join(folder, 'notes.md'));
    useFakeGit(FAILING_GIT);

    const failure = await removalFailure(project, 'task-1', CONFIRMED_REMOVAL);

    expect(failure).toEqual({
      step: 'worktree',
      message: 'fatal: unable to read the repository',
      extra: { code: 'gitFailed', detail: 'fatal: unable to read the repository' },
    });
    expect(fs.existsSync(path.join(folder, 'notes.md'))).toBe(true);
  });

  it.skipIf(!POSIX)("does nothing for a task with no worktree when git can't answer", async () => {
    write(path.join(project, 'notes.md'));
    useFakeGit(FAILING_GIT);

    await expect(removeTaskWorktree(project, 'task-1', UNCHECKED_REMOVAL)).resolves.toBeUndefined();
    expect(fs.readdirSync(project)).toEqual(['notes.md']);
  });
});

describe("a project's repository key", () => {
  /* A repository in the project folder with one commit on main. */
  function repositoryInProject(): void {
    git(project, 'init', '-q', '-b', 'main');
    git(project, 'commit', '-q', '--allow-empty', '-m', 'initial');
  }

  /* A git from before 2.31, which prints an option it doesn't know back on a
     line of its own, then answers the option it knows. */
  const GIT_WITHOUT_PATH_FORMAT = "echo '--path-format=absolute'\necho '.git'";

  it('is the same for a repository and its linked worktree: the real path of the git folder they share', async () => {
    repositoryInProject();
    const linked = path.join(root, 'linked');
    git(project, 'worktree', 'add', '-q', linked, '-b', 'other', 'main');

    await expect(repositoryKey(project)).resolves.toBe(path.join(project, '.git'));
    await expect(repositoryKey(linked)).resolves.toBe(path.join(project, '.git'));
  });

  it("is the repository's for a folder inside it, opened through a link", async () => {
    repositoryInProject();
    const app = path.join(project, 'packages', 'app');
    fs.mkdirSync(app, { recursive: true });
    const viaLink = path.join(root, 'app-link');
    fs.symlinkSync(app, viaLink, 'dir');

    await expect(repositoryKey(app)).resolves.toBe(path.join(project, '.git'));
    await expect(repositoryKey(viaLink)).resolves.toBe(path.join(project, '.git'));
  });

  it("is the folder's real path for a plain folder with no repository", async () => {
    const viaLink = path.join(root, 'project-link');
    fs.symlinkSync(project, viaLink, 'dir');

    await expect(repositoryKey(viaLink)).resolves.toBe(project);
  });

  /* As in the test of a task's folder above, a stand-in for Node's native
     realpath spells the project by another name, the way macOS or Windows
     spells a folder opened in other letter case. Git answers with the
     folder's own name, so only the native call's answer gives the key. */
  it("takes the key's spelling from Node's native realpath", async () => {
    repositoryInProject();
    const spelled = path.join(root, 'project-as-spelled');
    fs.symlinkSync(project, spelled, 'dir');
    const asSpelled = (target: string) => (target === project || target.startsWith(project + path.sep) ? spelled + target.slice(project.length) : target);
    const native = fs.realpathSync.native;
    vi.spyOn(fs.realpathSync, 'native').mockImplementation(((target: fs.PathLike) => asSpelled(native(target))) as typeof fs.realpathSync.native);

    await expect(repositoryKey(project)).resolves.toBe(path.join(spelled, '.git'));
  });

  it.skipIf(!POSIX)("asks git without optional locks, and without this app's own variables", async () => {
    const log = path.join(root, 'git-call');
    const shared = path.join(root, 'shared.git');
    fs.mkdirSync(shared);
    vi.stubEnv('COWORK_HOME', path.join(root, 'cowork-home'));
    useFakeGit(`printf '%s\\n' "$@" "COWORK_HOME=$COWORK_HOME" > '${log}'\necho '${shared}'`);

    await expect(repositoryKey(project)).resolves.toBe(shared);
    expect(fs.readFileSync(log, 'utf8').split('\n')).toEqual(['--no-optional-locks', 'rev-parse', '--path-format=absolute', '--git-common-dir', 'COWORK_HOME=', '']);
  });

  it.skipIf(!POSIX).each([
    ['fails', FAILING_GIT],
    ['is older than 2.31 and prints --path-format back', GIT_WITHOUT_PATH_FORMAT],
  ])("is the project's real path when git %s", async (_name, script) => {
    repositoryInProject();
    const viaLink = path.join(root, 'project-link');
    fs.symlinkSync(project, viaLink, 'dir');
    useFakeGit(script);

    await expect(repositoryKey(viaLink)).resolves.toBe(project);
  });

  it("is the path as given when it isn't a full path to a folder", async () => {
    const missing = path.join(root, 'missing');
    const file = path.join(root, 'file.txt');
    write(file);

    await expect(repositoryKey(missing)).resolves.toBe(missing);
    await expect(repositoryKey(file)).resolves.toBe(file);
    await expect(repositoryKey('relative/project')).resolves.toBe('relative/project');
  });
});
