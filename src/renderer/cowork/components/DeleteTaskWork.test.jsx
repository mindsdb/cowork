import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';

import i18n from '../../lib/i18n';
import { DeleteTaskWork, checkFailureText, confirmedTaskWork, hasTaskWorkNote, removalWarning } from './DeleteTaskWork';

const NOTHING = {
  worktree: null, branch: null, uncommitted: [], ignored: [],
  unheldCommits: [], unheldCommitCount: 0, unheldShas: [], head: null, branchTip: null,
};
const work = (overrides) => ({ ok: true, work: { ...NOTHING, ...overrides } });
const WORKTREE = '/repo/.claude-mindshub/tasks/task-1';
const BRANCH = 'claude/task-1';
const tApp = (key, vars) => i18n.t(key, { ns: 'app', ...vars });

describe("the delete prompt's list of work a task would lose", () => {
  it('says it is checking while main inspects the worktree', () => {
    render(<DeleteTaskWork check={null} />);

    expect(screen.getByText(/Checking the task's worktree/)).toBeTruthy();
  });

  it('names nothing for a task with nothing to lose and no worktree or branch', () => {
    const { container } = render(<DeleteTaskWork check={work({})} />);

    expect(container.textContent).toBe('');
  });

  it('names each uncommitted change, up to ten, and counts the rest', () => {
    const files = Array.from({ length: 12 }, (_, i) => `src/file-${i + 1}.ts`);
    render(<DeleteTaskWork check={work({ uncommitted: files })} />);

    expect(screen.getByText("Deleting removes 12 uncommitted changes in the task's worktree:")).toBeTruthy();
    expect(screen.getByText('src/file-1.ts')).toBeTruthy();
    expect(screen.getByText('src/file-10.ts')).toBeTruthy();
    expect(screen.queryByText('src/file-11.ts')).toBeNull();
    expect(screen.getByText('and 2 more')).toBeTruthy();
  });

  it('names the commits no other branch holds', () => {
    render(<DeleteTaskWork check={work({ unheldCommits: [{ sha: 'abc1234', subject: 'Add the feature' }], unheldCommitCount: 1, unheldShas: ['abc1234'.padEnd(40, '0')] })} />);

    expect(screen.getByText('Deleting removes 1 commit that no other branch holds:')).toBeTruthy();
    expect(screen.getByText('abc1234 Add the feature')).toBeTruthy();
  });

  it('names the worktree folder and the branch a clean task\'s delete removes', () => {
    render(<DeleteTaskWork check={work({ worktree: WORKTREE, branch: BRANCH })} />);

    expect(screen.getByText(`Deleting also removes its worktree ${WORKTREE} and its branch claude/task-1.`)).toBeTruthy();
  });

  it('names only the worktree when the task has no branch, and only the branch when it has no worktree', () => {
    const { unmount } = render(<DeleteTaskWork check={work({ worktree: WORKTREE })} />);
    expect(screen.getByText(`Deleting also removes its worktree ${WORKTREE}.`)).toBeTruthy();
    unmount();

    render(<DeleteTaskWork check={work({ branch: BRANCH })} />);
    expect(screen.getByText('Deleting also removes its branch claude/task-1.')).toBeTruthy();
  });

  it('counts every file git ignores in the worktree, names the first ten, and counts the rest', () => {
    const ignored = ['.env', 'node_modules/', ...Array.from({ length: 12 }, (_, i) => `build-${i + 1}/`)];
    render(<DeleteTaskWork check={work({ worktree: WORKTREE, branch: BRANCH, ignored })} />);

    expect(screen.getByText('Its worktree also holds 14 files or folders that Git ignores:')).toBeTruthy();
    expect(screen.getByText('.env')).toBeTruthy();
    expect(screen.getByText('node_modules/')).toBeTruthy();
    expect(screen.getByText('build-8/')).toBeTruthy();
    expect(screen.queryByText('build-9/')).toBeNull();
    expect(screen.getByText('and 4 more')).toBeTruthy();
  });

  it("says the check failed instead of reading it as nothing to lose", () => {
    render(<DeleteTaskWork check={{ ok: false, reason: 'fatal: not a git repository' }} />);

    expect(screen.getByText("Cowork couldn't check the task's worktree for unsaved work: fatal: not a git repository")).toBeTruthy();
  });

  it("translates a refusal main names by code instead of showing main's English reason", () => {
    render(<DeleteTaskWork check={{ ok: false, reason: 'MAIN REASON', code: 'link', path: '/repo/.claude-mindshub' }} />);

    expect(screen.getByText("Cowork couldn't check the task's worktree for unsaved work: Cowork won't use /repo/.claude-mindshub, because it is a link.")).toBeTruthy();
    expect(screen.queryByText(/MAIN REASON/)).toBeNull();
  });

  it('says a folder git no longer treats as a worktree goes whole, in the app\'s own words', () => {
    render(<DeleteTaskWork check={{ ok: false, reason: 'MAIN REASON', code: 'notAWorktree', path: WORKTREE }} />);

    expect(screen.getByText(`Cowork couldn't check the task's worktree for unsaved work: Git doesn't treat ${WORKTREE} as a worktree, so deleting the task removes that folder and everything in it.`)).toBeTruthy();
    expect(screen.queryByText(/MAIN REASON/)).toBeNull();
  });

  it('asks for a desktop update on an older shell, and says the worktree stays until then', () => {
    render(<DeleteTaskWork check={{ ok: false, reason: 'updateDesktop', code: 'updateDesktop' }} />);

    expect(screen.getByText("Update the desktop app to check this task's worktree. Until then, deleting the task leaves its worktree and branch in your project.")).toBeTruthy();
  });
});

describe('whether a task gets a note in the delete prompt', () => {
  it('gives one to a pending check, a failed check, work to lose, and a worktree or branch to remove', () => {
    expect(hasTaskWorkNote(null)).toBe(true);
    expect(hasTaskWorkNote({ ok: false, reason: 'fatal' })).toBe(true);
    expect(hasTaskWorkNote(work({ uncommitted: ['a.md'] }))).toBe(true);
    expect(hasTaskWorkNote(work({ unheldCommits: [{ sha: 'abc1234', subject: 'x' }], unheldCommitCount: 1 }))).toBe(true);
    expect(hasTaskWorkNote(work({ ignored: ['.env'] }))).toBe(true);
    expect(hasTaskWorkNote(work({ worktree: WORKTREE }))).toBe(true);
    expect(hasTaskWorkNote(work({ branch: BRANCH }))).toBe(true);
  });

  it('gives none to a clean task with no worktree or branch', () => {
    expect(hasTaskWorkNote(work({}))).toBe(false);
  });
});

describe('the work a delete confirmed', () => {
  it('is the work the prompt named, null under a failed check, and nothing when the prompt showed no check', () => {
    const named = work({ worktree: WORKTREE, uncommitted: ['a.md'], head: 'a'.repeat(40) });

    expect(confirmedTaskWork(named)).toBe(named.work);
    expect(confirmedTaskWork({ ok: false, reason: 'fatal' })).toBeNull();
    expect(confirmedTaskWork(undefined)).toEqual(NOTHING);
    expect(confirmedTaskWork(null)).toEqual(NOTHING);
  });
});

describe('the warning after a removal that stopped partway', () => {
  const newWorkResult = (overrides) => ({ ok: false, step: 'newWork', newWork: { ...NOTHING, worktree: WORKTREE, branch: BRANCH, ...overrides } });

  it('names where the worktree and branch stay, and the new files, ignored entries and commits that kept them', () => {
    const result = newWorkResult({
      uncommitted: ['later.md'],
      ignored: ['.env.local'],
      unheldCommits: [{ sha: 'abc1234', subject: 'Add the feature' }],
      unheldCommitCount: 1,
      unheldShas: ['abc1234'.padEnd(40, '0')],
    });

    expect(removalWarning(tApp, result, undefined, BRANCH)).toEqual({
      title: `The task is deleted, but Cowork kept its worktree ${WORKTREE} and its branch claude/task-1, because new work appeared after you confirmed.`,
      description: '1 new or changed file: later.md. 1 new file or folder that Git ignores: .env.local. 1 commit that no other branch holds: abc1234 Add the feature.',
    });
  });

  it('names a new ignored entry when it is the only new work', () => {
    const result = newWorkResult({ ignored: ['src/zz/__pycache__/'] });

    expect(removalWarning(tApp, result, undefined, BRANCH).description).toBe('1 new file or folder that Git ignores: src/zz/__pycache__/.');
  });

  it('names five new files and counts the rest', () => {
    const result = newWorkResult({ uncommitted: Array.from({ length: 7 }, (_, i) => `f${i + 1}.md`) });

    expect(removalWarning(tApp, result, undefined, BRANCH).description)
      .toBe('7 new or changed files: f1.md, f2.md, f3.md, f4.md, f5.md, and 2 more.');
  });

  it('counts the new commits past the ones main listed', () => {
    const result = newWorkResult({
      unheldCommits: [{ sha: 'abc1234', subject: 'One' }],
      unheldCommitCount: 3,
      unheldShas: ['a', 'b', 'c'],
    });

    expect(removalWarning(tApp, result, undefined, BRANCH).description).toBe('3 commits that no other branch holds: abc1234 One; and 2 more.');
  });

  it('gives the count alone, with no empty list, when main described none of the new commits', () => {
    const result = newWorkResult({ unheldCommits: [], unheldCommitCount: 5, unheldShas: ['a', 'b', 'c', 'd', 'e'] });

    expect(removalWarning(tApp, result, undefined, BRANCH).description).toBe('5 commits that no other branch holds.');
    expect(removalWarning(tApp, newWorkResult({ unheldCommitCount: 1, unheldShas: ['a'] }), undefined, BRANCH).description)
      .toBe('1 commit that no other branch holds.');
  });

  it('names only the worktree, or only the branch, when the task has just one of them', () => {
    expect(removalWarning(tApp, newWorkResult({ branch: null, uncommitted: ['a.md'] }), undefined, BRANCH).title)
      .toBe(`The task is deleted, but Cowork kept its worktree ${WORKTREE}, because new work appeared after you confirmed.`);
    expect(removalWarning(tApp, newWorkResult({ worktree: null, unheldCommitCount: 1 }), undefined, BRANCH).title)
      .toBe('The task is deleted, but Cowork kept its branch claude/task-1, because new work appeared after you confirmed.');
  });

  it('says only the branch stayed when only the branch delete failed, naming the branch main gives', () => {
    expect(removalWarning(tApp, { ok: false, step: 'branch', reason: "error: branch 'claude/task-1' is checked out", branch: 'claude/other' }, undefined, BRANCH)).toEqual({
      title: "The task is deleted, but Cowork couldn't remove its branch claude/other.",
      description: "error: branch 'claude/task-1' is checked out",
    });
  });

  it('says Cowork kept the branch because it alone holds commits, with their count', () => {
    const result = { ok: false, step: 'branch', reason: 'MAIN REASON', code: 'branchHasUnheldCommits', branch: BRANCH, count: 3 };

    expect(removalWarning(tApp, result, undefined, BRANCH)).toEqual({
      title: 'The task is deleted, but Cowork kept its branch claude/task-1, because it holds 3 commits that no other branch has.',
    });
  });

  it("shows git's own words after the app's sentence when the branch delete failed in git", () => {
    const result = { ok: false, step: 'branch', reason: 'MAIN REASON', code: 'gitFailed', branch: BRANCH, detail: 'error: cannot lock ref' };

    expect(removalWarning(tApp, result, undefined, BRANCH).description).toBe('Git reported an error. error: cannot lock ref');
  });

  it("names the worktree and branch main kept, else the ones the prompt's check named", () => {
    const fromMain = { ok: false, step: 'worktree', reason: 'Permission denied', worktree: '/main/worktree', branch: 'claude/main' };
    const fromCheck = { ok: false, step: 'worktree', reason: 'Permission denied' };
    const check = work({ worktree: WORKTREE, branch: BRANCH });

    expect(removalWarning(tApp, fromMain, check, BRANCH)).toEqual({
      title: "The task is deleted, but Cowork couldn't remove its worktree /main/worktree. The worktree and its branch claude/main stay in your project.",
      description: 'Permission denied',
    });
    expect(removalWarning(tApp, fromCheck, check, BRANCH).title)
      .toBe(`The task is deleted, but Cowork couldn't remove its worktree ${WORKTREE}. The worktree and its branch claude/task-1 stay in your project.`);
  });

  it('names the worktree alone for a task with no branch, and the branch alone for a task with no worktree', () => {
    expect(removalWarning(tApp, { ok: false, step: 'worktree', reason: 'x' }, work({ worktree: WORKTREE }), BRANCH).title)
      .toBe(`The task is deleted, but Cowork couldn't remove its worktree ${WORKTREE}, which stays in your project.`);
    expect(removalWarning(tApp, { ok: false, step: 'worktree', reason: 'x', code: 'stillRunning', worktree: null, branch: BRANCH }, work({ branch: BRANCH }), BRANCH).title)
      .toBe("The task is deleted, but Cowork couldn't remove its branch claude/task-1.");
  });

  it('names the branch main gives when nothing knows the worktree', () => {
    expect(removalWarning(tApp, { ok: false, step: 'worktree', reason: 'x', branch: BRANCH }, { ok: false, reason: 'fatal' }, BRANCH).title)
      .toBe("The task is deleted, but Cowork couldn't remove its worktree or its branch claude/task-1.");
  });

  it.each([
    ['main answers both as none', { worktree: null, branch: null }, work({})],
    ["main's answer names neither, and the check found neither", {}, work({})],
  ])('says claude is still running without naming a worktree or a branch for a task that has neither (%s)', (_label, kept, check) => {
    const warning = removalWarning(tApp, { ok: false, step: 'worktree', reason: 'MAIN REASON', code: 'stillRunning', ...kept }, check, BRANCH);

    expect(warning).toEqual({
      title: "The task is deleted, but Cowork couldn't finish cleaning up after it.",
      description: "Claude Code didn't stop in time, so Cowork left everything in place.",
    });
  });

  it('never guesses the branch when neither main nor a check names one', () => {
    for (const check of [{ ok: false, reason: 'fatal' }, { ok: false, reason: 'MAIN REASON', code: 'gitFailed' }, undefined]) {
      const { title } = removalWarning(tApp, { ok: false, step: 'worktree', reason: 'x' }, check, BRANCH);

      expect(title).toBe("The task is deleted, but Cowork couldn't finish cleaning up after it.");
    }
  });

  it("names the folder a failed check found git doesn't treat as a worktree when main's answer names none", () => {
    const check = { ok: false, reason: 'MAIN REASON', code: 'notAWorktree', path: WORKTREE };

    expect(removalWarning(tApp, { ok: false, step: 'worktree', reason: 'x', code: 'stillRunning' }, check, BRANCH).title)
      .toBe(`The task is deleted, but Cowork couldn't remove its worktree ${WORKTREE}, which stays in your project.`);
    expect(removalWarning(tApp, { ok: false, step: 'worktree', reason: 'x', worktree: '/main/worktree' }, check, BRANCH).title)
      .toBe("The task is deleted, but Cowork couldn't remove its worktree /main/worktree, which stays in your project.");
  });

  it("takes main's answer that the task has no worktree or no branch over what an earlier check found", () => {
    const check = { ok: false, reason: 'MAIN REASON', code: 'notAWorktree', path: WORKTREE };

    expect(removalWarning(tApp, { ok: false, step: 'worktree', reason: 'x', code: 'stillRunning', worktree: null, branch: null }, check, BRANCH).title)
      .toBe("The task is deleted, but Cowork couldn't finish cleaning up after it.");
    expect(removalWarning(tApp, { ok: false, step: 'worktree', reason: 'x', worktree: WORKTREE, branch: null }, work({ worktree: WORKTREE, branch: BRANCH }), BRANCH).title)
      .toBe(`The task is deleted, but Cowork couldn't remove its worktree ${WORKTREE}, which stays in your project.`);
  });

  it("never names a failed check's path as the worktree when the check refused another folder", () => {
    const check = { ok: false, reason: 'MAIN REASON', code: 'link', path: '/repo/.claude-mindshub' };

    expect(removalWarning(tApp, { ok: false, step: 'worktree', reason: 'x', code: 'stillRunning' }, check, BRANCH).title)
      .toBe("The task is deleted, but Cowork couldn't finish cleaning up after it.");
  });

  it.each([
    ['link', { path: '/repo/.claude-mindshub' }, "Cowork won't use /repo/.claude-mindshub, because it is a link."],
    ['stillRunning', {}, "Claude Code didn't stop in time, so Cowork left everything in place."],
    ['notAWorktree', { path: WORKTREE }, `Git doesn't treat ${WORKTREE} as a worktree, so Cowork left that folder in place.`],
    ['gitFailed', { detail: 'fatal: bad object HEAD' }, 'Git reported an error. fatal: bad object HEAD'],
  ])("words the worktree step's %s code instead of main's English", (code, extra, text) => {
    const warning = removalWarning(tApp, { ok: false, step: 'worktree', reason: 'MAIN REASON', code, ...extra }, work({ worktree: WORKTREE, branch: BRANCH }), BRANCH);

    expect(warning.description).toBe(text);
    expect(warning.title).not.toMatch(/MAIN REASON/);
  });

  it("keeps main's reason for a worktree step with no known code", () => {
    expect(removalWarning(tApp, { ok: false, step: 'worktree', reason: 'Permission denied' }, undefined, BRANCH).description).toBe('Permission denied');
  });

  it('says the worktree and branch stay until a desktop update on an older shell', () => {
    expect(removalWarning(tApp, { ok: false, step: 'updateDesktop' }, undefined, BRANCH)).toEqual({
      title: 'The task is deleted. Its worktree and branch stay in your project until you update the desktop app.',
    });
  });
});

describe("main's reasons for a failed check in the user's language", () => {
  it.each([
    ['link', { path: '/repo/.claude-mindshub' }, "Cowork won't use /repo/.claude-mindshub, because it is a link."],
    ['missingProject', { path: '/gone' }, "The project folder /gone doesn't exist."],
    ['notAFolder', { path: '/repo/.claude-mindshub/tasks/task-1' }, "Cowork won't use /repo/.claude-mindshub/tasks/task-1, because it isn't a folder."],
    ['badTaskId', { path: '../x' }, 'Cowork can\'t use the task id "../x" as a folder name.'],
    ['notAWorktree', { path: WORKTREE }, `Git doesn't treat ${WORKTREE} as a worktree, so deleting the task removes that folder and everything in it.`],
    ['gitFailed', { detail: 'fatal: not a git repository' }, 'Git reported an error. fatal: not a git repository'],
    ['gitFailed', {}, 'Git reported an error.'],
  ])('words %s from its code, path and detail', (code, extra, text) => {
    expect(checkFailureText(tApp, { reason: 'MAIN REASON', code, ...extra })).toBe(text);
  });

  it("keeps main's reason when it names no known code", () => {
    expect(checkFailureText(tApp, { reason: 'fatal: not a git repository' })).toBe('fatal: not a git repository');
  });
});
