import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TaskFolderRefused, checkTaskWork, inspectTaskWork, removeTaskWorktree, taskFolder } from './coding-workspace';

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

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' }).trim();
}

let root: string;
let project: string;

function write(file: string, text = 'x\n'): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/* A project with one commit on main, as an earlier build left it: the
   `.gitignore` entries, and a task worktree on `claude/<taskId>` holding the
   links back to the project's `.anton` and `skills`. */
function projectWithTask(taskId: string): string {
  git(project, 'init', '-q', '-b', 'main');
  write(path.join(project, '.gitignore'), '.anton/\nskills/\n.claude-mindshub/\n');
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

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coding-workspace-')));
  project = path.join(root, 'project');
  fs.mkdirSync(project);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("a task's folder", () => {
  it("is the task's worktree under the project's real path", () => {
    const worktree = projectWithTask('task-1');
    const viaLink = path.join(root, 'project-link');
    fs.symlinkSync(project, viaLink, 'dir');

    expect(taskFolder(viaLink, 'task-1')).toEqual({ kind: 'worktree', projectPath: project, path: worktree });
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

    expect(() => taskFolder(project, 'task-1')).toThrow(TaskFolderRefused);
    expect(() => taskFolder(project, 'task-1')).toThrow(/is a link/);
  });

  it('refuses a task id that is not a plain folder name', () => {
    expect(() => taskFolder(project, '../task-1')).toThrow(TaskFolderRefused);
    expect(() => taskFolder(project, '')).toThrow(TaskFolderRefused);
  });

  it('refuses a project folder that is gone', () => {
    expect(() => taskFolder(path.join(root, 'missing'), 'task-1')).toThrow(/doesn't exist/);
  });
});

describe('what deleting a task would lose', () => {
  it("is nothing for a clean worktree, whose links back to the project are Cowork's own", async () => {
    projectWithTask('task-1');

    await expect(inspectTaskWork(project, 'task-1')).resolves.toEqual({ uncommitted: [], unheldCommits: [], unheldCommitCount: 0 });
  });

  it('names uncommitted changes, a user file named like a shared link included', async () => {
    const worktree = projectWithTask('task-1');
    write(path.join(worktree, 'README.md'), 'changed\n');
    write(path.join(worktree, 'src', 'new.ts'));
    fs.rmSync(path.join(worktree, 'skills'));
    write(path.join(worktree, 'skills'), 'a file the agent wrote\n');

    const work = await inspectTaskWork(project, 'task-1');

    expect([...work.uncommitted].sort()).toEqual(['README.md', 'skills', 'src/new.ts']);
  });

  it('names commits that only the task holds, and stops naming them once another branch holds them', async () => {
    const worktree = projectWithTask('task-1');
    write(path.join(worktree, 'feature.ts'));
    git(worktree, 'add', 'feature.ts');
    git(worktree, 'commit', '-q', '-m', 'Add the feature');

    const before = await inspectTaskWork(project, 'task-1');
    expect(before.unheldCommitCount).toBe(1);
    expect(before.unheldCommits).toEqual([{ sha: git(worktree, 'rev-parse', '--short', 'HEAD'), subject: 'Add the feature' }]);

    git(project, 'update-ref', 'refs/remotes/origin/feature', git(worktree, 'rev-parse', 'HEAD'));
    await expect(inspectTaskWork(project, 'task-1')).resolves.toMatchObject({ unheldCommitCount: 0, unheldCommits: [] });
  });

  it('counts every unheld commit and shows the newest 20', async () => {
    const worktree = projectWithTask('task-1');
    for (let i = 1; i <= 23; i += 1) git(worktree, 'commit', '-q', '--allow-empty', '-m', `Step ${i}`);

    const work = await inspectTaskWork(project, 'task-1');

    expect(work.unheldCommitCount).toBe(23);
    expect(work.unheldCommits).toHaveLength(20);
    expect(work.unheldCommits[0].subject).toBe('Step 23');
  });

  it("names a branch's commits when the worktree is already gone", async () => {
    const worktree = projectWithTask('task-1');
    git(worktree, 'commit', '-q', '--allow-empty', '-m', 'Only here');
    git(project, 'worktree', 'remove', '--force', worktree);

    await expect(inspectTaskWork(project, 'task-1')).resolves.toMatchObject({ uncommitted: [], unheldCommitCount: 1 });
  });

  it('is nothing for a plain folder with no repository', async () => {
    await expect(inspectTaskWork(project, 'task-1')).resolves.toEqual({ uncommitted: [], unheldCommits: [], unheldCommitCount: 0 });
  });

  it("says it couldn't check a task folder git no longer treats as a worktree", async () => {
    const worktree = projectWithTask('task-1');
    write(path.join(worktree, 'notes.md'));
    fs.rmSync(path.join(worktree, '.git'));

    const check = await checkTaskWork(project, 'task-1');

    expect(check.ok).toBe(false);
    expect(check.ok === false && check.reason).toMatch(/deleting the task removes that folder/);
  });
});

describe('removing a deleted task', () => {
  it('removes its worktree and branch, and leaves the project as it was', async () => {
    const worktree = projectWithTask('task-1');
    write(path.join(worktree, 'scratch.txt'));
    const statusBefore = git(project, 'status', '--porcelain');

    await removeTaskWorktree(project, 'task-1');

    expect(fs.existsSync(worktree)).toBe(false);
    expect(git(project, 'branch', '--list', 'claude/task-1')).toBe('');
    expect(git(project, 'status', '--porcelain')).toBe(statusBefore);
    expect(fs.existsSync(path.join(project, '.anton'))).toBe(true);
  });

  it('removes a folder git no longer knows as a worktree, and only that folder', async () => {
    const worktree = projectWithTask('task-1');
    fs.rmSync(path.join(worktree, '.git'));
    write(path.join(project, '.claude-mindshub', 'tasks', 'task-2', 'keep.txt'));

    await removeTaskWorktree(project, 'task-1');

    expect(fs.existsSync(worktree)).toBe(false);
    expect(fs.existsSync(path.join(project, '.claude-mindshub', 'tasks', 'task-2', 'keep.txt'))).toBe(true);
    expect(git(project, 'branch', '--list', 'claude/task-1')).toBe('');
  });

  it('removes nothing outside the project through a committed link', async () => {
    git(project, 'init', '-q', '-b', 'main');
    const keep = path.join(root, 'tasks', 'task-1', 'keep.txt');
    write(keep);
    fs.symlinkSync('..', path.join(project, '.claude-mindshub'), 'dir');

    await expect(removeTaskWorktree(project, 'task-1')).rejects.toThrow(TaskFolderRefused);
    expect(fs.existsSync(keep)).toBe(true);
  });

  it('removes a worktree in a plain folder with no repository', async () => {
    const folder = path.join(project, '.claude-mindshub', 'tasks', 'task-1');
    write(path.join(folder, 'notes.md'));

    await removeTaskWorktree(project, 'task-1');

    expect(fs.existsSync(folder)).toBe(false);
  });
});
