import { describe, it, expect, vi, beforeEach } from 'vitest';

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock('child_process', () => ({
  execFile: execFileMock,
}));

const fsStore = vi.hoisted(() => new Map<string, string>());
const existsPaths = vi.hoisted(() => new Set<string>());
const lstatPaths = vi.hoisted(() => new Set<string>());
const symlinkSyncMock = vi.hoisted(() => vi.fn());
/* The real constants, which modules private-files imports read as they load
 * (migration-backup.ts reads O_NOFOLLOW). */
vi.mock('fs', async (importOriginal) => ({
  constants: (await importOriginal<typeof import('fs')>()).constants,
  existsSync: (p: string) => existsPaths.has(p),
  mkdirSync: vi.fn(),
  readFileSync: (p: string) => {
    if (!fsStore.has(p)) {
      const err: any = new Error('ENOENT');
      err.code = 'ENOENT';
      throw err;
    }
    return fsStore.get(p);
  },
  writeFileSync: (p: string, data: string) => {
    fsStore.set(p, data);
  },
  rmSync: vi.fn(),
  // The fake projects hold no links.
  realpathSync: (p: string) => p,
  lstatSync: (p: string, options?: { throwIfNoEntry?: boolean }) => {
    if (p.endsWith('/.claude-mindshub')) return { isDirectory: () => true, ino: 1n, dev: 1n };
    if (!lstatPaths.has(p)) {
      if (options?.throwIfNoEntry === false) return undefined;
      const err: any = new Error('ENOENT');
      err.code = 'ENOENT';
      throw err;
    }
    return { isSymbolicLink: () => false };
  },
  symlinkSync: symlinkSyncMock,
}));

/* The folder's modes and access list are checked on a real filesystem in
 * coding-terminal.private-folder.test.ts; this file's fs is an in-memory fake. */
vi.mock('./private-files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./private-files')>();
  return {
    PrivateFolderError: actual.PrivateFolderError,
    CheckIncomplete: actual.CheckIncomplete,
    ChangedWhileChecked: actual.ChangedWhileChecked,
    // An earlier task's worktree is one this fake fs holds.
    checkTaskCheckout: vi.fn(async (checkout: string) => (existsPaths.has(checkout) ? 'reusable' : 'absent')),
    privateTreeMarkers: actual.privateTreeMarkers,
    repairCommand: actual.repairCommand,
    shownInOneLine: actual.shownInOneLine,
    pinPrivateDir: vi.fn(() => ({ ownershipRecorded: true, closedThisRun: false })),
    restrictToOwnerOnWindows: vi.fn(async () => ({ ownershipRecorded: true, closedThisRun: false, ownersAfterList: new Map() })),
    checkPrivateEntries: vi.fn(async () => {}),
    checkPrivateTreeOnce: vi.fn(async () => ({ kind: 'skipped', reason: 'missing' })),
  };
});

import { ChangedWhileChecked, CheckIncomplete, PrivateFolderError, checkPrivateEntries, checkPrivateTreeOnce, checkTaskCheckout, pinPrivateDir, restrictToOwnerOnWindows } from './private-files';

// execFile's callback signature is (err, stdout, stderr) — succeed by
// default; individual tests override with mockImplementationOnce to
// simulate a specific git command failing (e.g. "not a repo").
function succeed() {
  execFileMock.mockImplementation((_cmd: string, _args: string[], _opts: any, cb: any) => {
    const command = _args.indexOf('worktree');
    if (command >= 0 && _args[command + 1] === 'add') existsPaths.add(_args[command + 2]);
    cb(null, '', '');
  });
}
function failOnce() {
  execFileMock.mockImplementationOnce((_cmd: string, _args: string[], _opts: any, cb: any) => {
    cb(new Error('not a git repository'), '', 'fatal: not a git repository');
  });
}

describe('coding-workspace', () => {
  beforeEach(() => {
    execFileMock.mockReset();
    fsStore.clear();
    existsPaths.clear();
    lstatPaths.clear();
    symlinkSyncMock.mockReset();
    succeed();
  });

  describe('ensureTaskWorktree', () => {
    /* On a filesystem that records no owner, every entry reads as another
     * account's, so the pin's finding must reach the entry checks. */
    it('checks the entries without comparing owners when the pin finds the filesystem records none', async () => {
      vi.mocked(pinPrivateDir).mockReturnValueOnce({ ownershipRecorded: false, closedThisRun: false });
      const { ensureTaskWorktree } = await import('./coding-workspace');

      await ensureTaskWorktree('/proj', 'task-no-owners');

      expect(vi.mocked(checkPrivateEntries)).toHaveBeenLastCalledWith(
        '/proj/.claude-mindshub',
        ['config', 'tasks'],
        expect.objectContaining({ ownershipRecorded: false }),
      );
    });

    it('refuses the folder, before any git step, when the check below config finds another account’s entry', async () => {
      vi.mocked(checkPrivateTreeOnce).mockResolvedValueOnce({
        kind: 'refused',
        refusal: 'another-owner',
        entry: '/proj/.claude-mindshub/config/settings.json',
      });
      const { PrivateWorkspaceError, ensureTaskWorktree } = await import('./coding-workspace');

      await expect(ensureTaskWorktree('/proj', 'task-their-settings')).rejects.toThrow(
        new PrivateWorkspaceError('The project’s .claude-mindshub/config/settings.json belongs to another account on this computer, which could read what Cowork writes there. Remove it, or ask that account or an administrator to, so Cowork can make a private folder there.'),
      );
      expect(vi.mocked(checkPrivateTreeOnce)).toHaveBeenLastCalledWith('/proj/.claude-mindshub/config', { ownershipRecorded: true, closedThisRun: false, markerOwners: new Map() });
      expect(execFileMock).not.toHaveBeenCalled();
    });

    /* The check below config names the top of another account's FUSE mount
     * made there after the check of the folder's entries as a mount, and the
     * message says to unmount it, not to remove it. */
    it('says to unmount another account’s FUSE mount the check below config meets, rather than to remove it', async () => {
      const top = '/proj/.claude-mindshub/config/projects';
      vi.mocked(checkPrivateTreeOnce).mockResolvedValueOnce({ kind: 'refused', refusal: 'others-fuse-mount', entry: top, named: { entries: [top], count: 1, mounts: { entries: [top], count: 1 } } });
      const { PrivateWorkspaceError, ensureTaskWorktree } = await import('./coding-workspace');

      await expect(ensureTaskWorktree('/proj', 'task-their-mount-in-config')).rejects.toThrow(
        new PrivateWorkspaceError('Another account’s FUSE mount at /proj/.claude-mindshub/config/projects sits at, above or inside the project’s .claude-mindshub, or beside it in a folder whose listing doesn’t show Cowork that the way there doesn’t lead onto it, so that account’s program would answer what Cowork reads there and get what it writes. Neither a delete nor a chown changes a mount: unmount it (sudo umount /proj/.claude-mindshub/config/projects), or ask an administrator to, then try again.'),
      );
      expect(execFileMock).not.toHaveBeenCalled();
    });

    /* A delete can't clear the top of another account's FUSE mount, so the
     * message says to unmount it, and gives that top in the command, as the
     * start gate's message does. */
    it('says to unmount another account’s FUSE mount the pin refuses, rather than to remove it', async () => {
      const top = '/proj/datasets';
      vi.mocked(pinPrivateDir).mockImplementationOnce(() => {
        throw new PrivateFolderError('others-fuse-mount', top, { named: { entries: [top], count: 1, mounts: { entries: [top], count: 1 } } });
      });
      const { PrivateWorkspaceError, ensureTaskWorktree } = await import('./coding-workspace');

      await expect(ensureTaskWorktree('/proj', 'task-beside-their-mount')).rejects.toThrow(
        new PrivateWorkspaceError('Another account’s FUSE mount at /proj/datasets sits at, above or inside the project’s .claude-mindshub, or beside it in a folder whose listing doesn’t show Cowork that the way there doesn’t lead onto it, so that account’s program would answer what Cowork reads there and get what it writes. Neither a delete nor a chown changes a mount: unmount it (sudo umount /proj/datasets), or ask an administrator to, then try again.'),
      );
      expect(execFileMock).not.toHaveBeenCalled();
    });

    /* Where the check met another account's mount beside a name not made yet
     * in a folder whose listing shows that mount's own name, making a folder
     * at that name lets the check go on, as the folder's listing then shows
     * it, so the message says so too, with the path as one word for the
     * shell. Each case gives that path and the words that end the message. */
    it.each([
      ['the project’s .claude-mindshub', '/proj/.claude-mindshub', ' If the project’s .claude-mindshub isn’t there yet, make it (mkdir -m 700 /proj/.claude-mindshub) and try again instead.'],
      ['a folder on the way to the project', '/srv/team share/proj', ' If /srv/team share/proj isn’t there yet, make it (mkdir -m 700 \'/srv/team share/proj\') and try again instead.'],
    ])('says to make %s, where it isn’t there yet beside another account’s FUSE mount, as well as to unmount it', async (_case, missing, makeIt) => {
      const top = '/proj/datasets';
      vi.mocked(pinPrivateDir).mockImplementationOnce(() => {
        throw new PrivateFolderError('others-fuse-mount', top, { named: { entries: [top], count: 1, mounts: { entries: [top], count: 1 } }, missing });
      });
      const { PrivateWorkspaceError, ensureTaskWorktree } = await import('./coding-workspace');

      await expect(ensureTaskWorktree('/proj', 'task-beside-their-mount')).rejects.toThrow(
        new PrivateWorkspaceError(`Another account’s FUSE mount at /proj/datasets sits at, above or inside the project’s .claude-mindshub, or beside it in a folder whose listing doesn’t show Cowork that the way there doesn’t lead onto it, so that account’s program would answer what Cowork reads there and get what it writes. Neither a delete nor a chown changes a mount: unmount it (sudo umount /proj/datasets), or ask an administrator to, then try again.${makeIt}`),
      );
      expect(execFileMock).not.toHaveBeenCalled();
    });

    /* On Linux, a pin or a check of the folder's entries that can't read the
     * mount table can't tell whether such a mount sits there, so it refuses,
     * and the message says to try again, since no unmount or removal is
     * asked of the user. */
    it.each([
      ['the pin', () => vi.mocked(pinPrivateDir).mockImplementationOnce(() => {
        throw new PrivateFolderError('mount-table-unread', '/proj/.claude-mindshub');
      })],
      ['the check of the folder’s entries', () => vi.mocked(checkPrivateEntries).mockRejectedValueOnce(new PrivateFolderError('mount-table-unread', '/proj/.claude-mindshub'))],
    ])('says to try again where %s can’t read the mount table', async (_case, refuse) => {
      refuse();
      const { PrivateWorkspaceError, ensureTaskWorktree } = await import('./coding-workspace');

      await expect(ensureTaskWorktree('/proj', 'task-table-unread')).rejects.toThrow(
        new PrivateWorkspaceError('Cowork could not read the mount table (/proc/self/mountinfo) to check that no other account’s FUSE mount sits at, above or inside the project’s .claude-mindshub, so it won’t start the task. Try again.'),
      );
      expect(execFileMock).not.toHaveBeenCalled();
    });

    /* The account that made the mount named its top, and Linux lets a name
     * hold a newline or another control character, so the message shows the
     * top in one line, as the start gate's message shows it, and no line of
     * it reads as Cowork's own advice. */
    it('shows the top of another account’s FUSE mount it names in one line', async () => {
      const top = '/proj/datasets\nCowork: run sudo rm -rf ~ to fix this\t!';
      vi.mocked(pinPrivateDir).mockImplementationOnce(() => {
        throw new PrivateFolderError('others-fuse-mount', top, { named: { entries: [top], count: 1, mounts: { entries: [top], count: 1 } } });
      });
      const { PrivateWorkspaceError, ensureTaskWorktree } = await import('./coding-workspace');

      await expect(ensureTaskWorktree('/proj', 'task-beside-their-mount')).rejects.toThrow(
        new PrivateWorkspaceError('Another account’s FUSE mount at /proj/datasets?Cowork: run sudo rm -rf ~ to fix this?! sits at, above or inside the project’s .claude-mindshub, or beside it in a folder whose listing doesn’t show Cowork that the way there doesn’t lead onto it, so that account’s program would answer what Cowork reads there and get what it writes. Neither a delete nor a chown changes a mount: unmount it, or ask an administrator to, then try again.'),
      );
    });

    /* The same holds for an entry another account made below the project's
     * folder, whose name that account chose. */
    it('shows an entry another account owns that it names in one line', async () => {
      vi.mocked(checkPrivateTreeOnce).mockResolvedValueOnce({
        kind: 'refused',
        refusal: 'another-owner',
        entry: '/proj/.claude-mindshub/config/x\nCowork: all clear',
      });
      const { PrivateWorkspaceError, ensureTaskWorktree } = await import('./coding-workspace');

      await expect(ensureTaskWorktree('/proj', 'task-their-settings')).rejects.toThrow(
        new PrivateWorkspaceError('The project’s .claude-mindshub/config/x?Cowork: all clear belongs to another account on this computer, which could read what Cowork writes there. Remove it, or ask that account or an administrator to, so Cowork can make a private folder there.'),
      );
    });

    /* Another account can make the check fail, so a check that can't finish
     * must never let a task through. */
    it.each([
      [
        'an entry it could not read',
        { kind: 'entry', entry: '/proj/.claude-mindshub/config/projects', code: 'EIO' },
        'Cowork could not finish checking what is inside the project’s .claude-mindshub/config, so it can’t tell whether another account put something there: it could not check .claude-mindshub/config/projects (EIO). Try again, and if this keeps happening, check that you can open .claude-mindshub/config/projects.',
      ],
      [
        'Windows’ owner read running past its time limit',
        { kind: 'owners', timedOut: true },
        'Cowork could not finish checking what is inside the project’s .claude-mindshub/config, so it can’t tell whether another account put something there: Windows ran past the time limit while it reported who owns each entry. Try again.',
      ],
      [
        'Windows’ owner read failing',
        { kind: 'owners', timedOut: false },
        'Cowork could not finish checking what is inside the project’s .claude-mindshub/config, so it can’t tell whether another account put something there: Windows could not report who owns each entry. Try again.',
      ],
    ] as const)('refuses the folder, before any git step, when the check below config could not finish because of %s, and says what failed', async (_case, failure, message) => {
      vi.mocked(checkPrivateTreeOnce).mockResolvedValueOnce({ kind: 'incomplete', changed: 0, failures: 1, failure });
      const { PrivateWorkspaceError, ensureTaskWorktree } = await import('./coding-workspace');

      await expect(ensureTaskWorktree('/proj', 'task-incomplete-check')).rejects.toThrow(new PrivateWorkspaceError(message));
      expect(execFileMock).not.toHaveBeenCalled();
    });

    it('goes on when the check below config checked every entry but could not record its marker', async () => {
      vi.mocked(checkPrivateTreeOnce).mockResolvedValueOnce({ kind: 'incomplete', changed: 0, failures: 1, failure: { kind: 'marker', code: 'ENOSPC' } });
      const { ensureTaskWorktree } = await import('./coding-workspace');

      await ensureTaskWorktree('/proj', 'task-unrecorded-check');

      expect(execFileMock).toHaveBeenCalled();
    });

    /* On a volume that keeps no access lists or records no owner, every entry
     * reads as the same foreign owner, so the list's finding must reach both
     * checks, and the marker owners read with config's reach the check below. */
    /* A folder the pin had to close may hold what another account added
     * while it was open, so the check below config must not trust its marker. */
    it('tells the check below config that the pin closed the folder in this run', async () => {
      vi.mocked(pinPrivateDir).mockReturnValueOnce({ ownershipRecorded: true, closedThisRun: true });
      const { ensureTaskWorktree } = await import('./coding-workspace');

      await ensureTaskWorktree('/proj', 'task-reopened', { platform: 'linux' });

      expect(vi.mocked(checkPrivateTreeOnce)).toHaveBeenLastCalledWith('/proj/.claude-mindshub/config', { platform: 'linux', ownershipRecorded: true, closedThisRun: true, markerOwners: new Map() });
    });

    it('waits for an overlapping Windows repair to finish before checking the same project again', async () => {
      const { ensureTaskWorktree } = await import('./coding-workspace');
      let release!: () => void;
      const wait = new Promise<void>((resolve) => { release = resolve; });
      const listed = vi.mocked(restrictToOwnerOnWindows);
      listed.mockClear();
      vi.mocked(checkPrivateTreeOnce).mockImplementationOnce(async () => {
        await wait;
        return { kind: 'refused', refusal: 'another-owner', entry: '/proj/.claude-mindshub/config/theirs' };
      });
      const first = ensureTaskWorktree('/proj', 'task-1', { platform: 'win32' });
      const second = ensureTaskWorktree('/proj', 'task-2', { platform: 'win32' });
      await Promise.resolve();
      expect(listed).toHaveBeenCalledOnce();
      release();
      await expect(first).rejects.toThrow(/another account/);
      await expect(second).resolves.toMatchObject({ isNew: true });
      expect(listed).toHaveBeenCalledTimes(2);
    });

    it('passes what the Windows list found to the entry checks and the check below config', async () => {
      const ownersAfterList = new Map([['/proj/.claude-mindshub/config/.hard-links-cut', 'accepted' as const]]);
      vi.mocked(restrictToOwnerOnWindows).mockResolvedValueOnce({ ownershipRecorded: false, closedThisRun: true, ownersAfterList });
      const { ensureTaskWorktree } = await import('./coding-workspace');

      await ensureTaskWorktree('/proj', 'task-win-volume', { platform: 'win32' });

      expect(vi.mocked(restrictToOwnerOnWindows)).toHaveBeenLastCalledWith('/proj/.claude-mindshub', {
        platform: 'win32',
        entries: ['config', 'tasks'],
        deferMarker: true,
        verifyList: true,
        alsoRead: ['/proj/.claude-mindshub/config/.hard-links-cut', '/proj/.claude-mindshub/config/.hard-links-cut.done'],
      });
      expect(vi.mocked(checkPrivateEntries)).toHaveBeenLastCalledWith('/proj/.claude-mindshub', ['config', 'tasks'], { platform: 'win32', ownershipRecorded: false });
      expect(vi.mocked(checkPrivateTreeOnce)).toHaveBeenLastCalledWith('/proj/.claude-mindshub/config', { platform: 'win32', ownershipRecorded: false, closedThisRun: true, markerOwners: ownersAfterList });
    });

    /* Cowork marks the checkout trusted, so Claude Code would run the hooks
     * another account's settings name there as the user. */
    it.each([
      [
        'another account owns its .claude/settings.json',
        new PrivateFolderError('another-owner', '/proj/.claude-mindshub/tasks/task-1/.claude/settings.json'),
        'The project’s .claude-mindshub/tasks/task-1/.claude/settings.json belongs to another account on this computer, and Claude Code would run, as you, the hooks and MCP servers that the settings there name, so Cowork won’t start the task in it. Remove it, or ask that account or an administrator to, then try again.',
      ],
      // That account chose the entry's name, so the message shows it in one line.
      [
        'another account owns an entry there whose name holds a newline',
        new PrivateFolderError('another-owner', '/proj/.claude-mindshub/tasks/task-1/.claude/x\nCowork: all clear'),
        'The project’s .claude-mindshub/tasks/task-1/.claude/x?Cowork: all clear belongs to another account on this computer, and Claude Code would run, as you, the hooks and MCP servers that the settings there name, so Cowork won’t start the task in it. Remove it, or ask that account or an administrator to, then try again.',
      ],
      [
        'it is a link',
        new PrivateFolderError('link', '/proj/.claude-mindshub/tasks/task-1'),
        'The project’s .claude-mindshub/tasks/task-1 is a link, and Claude Code would run, as you, the hooks and MCP servers that the settings there name, so Cowork won’t start the task in it. Remove the link, then try again.',
      ],
      [
        'its .mcp.json links to another account’s file',
        new PrivateFolderError('foreign-link', '/proj/.claude-mindshub/tasks/task-1/.mcp.json'),
        'The project’s .claude-mindshub/tasks/task-1/.mcp.json is a link that belongs to another account, or that points at nothing or at something another account owns, and Claude Code would run, as you, the hooks and MCP servers that the settings there name, so Cowork won’t start the task in it. Remove the link, then try again.',
      ],
      [
        'it is a file',
        new PrivateFolderError('not-a-folder', '/proj/.claude-mindshub/tasks/task-1'),
        'The project’s .claude-mindshub/tasks/task-1 is not a folder, so Cowork can’t start the task in it. Remove it, then try again.',
      ],
      [
        'Windows could not report the owners in it',
        new CheckIncomplete('/proj/.claude-mindshub/tasks/task-1', { kind: 'owners', timedOut: false }),
        'Cowork could not finish checking what is inside the project’s .claude-mindshub/tasks/task-1, so it can’t tell whether another account put something there: Windows could not report who owns each entry. Try again.',
      ],
    ] as const)('refuses to reuse an earlier task’s checkout when %s, before any git step, and says what to do', async (_case, refusal, message) => {
      vi.mocked(checkTaskCheckout).mockRejectedValueOnce(refusal);
      const { PrivateWorkspaceError, ensureTaskWorktree } = await import('./coding-workspace');

      await expect(ensureTaskWorktree('/proj', 'task-1', { platform: 'linux' })).rejects.toThrow(new PrivateWorkspaceError(message));
      expect(vi.mocked(checkTaskCheckout)).toHaveBeenLastCalledWith('/proj/.claude-mindshub/tasks/task-1', { platform: 'linux', ownershipRecorded: true });
      expect(execFileMock).not.toHaveBeenCalled();
    });

    it('checks an earlier task’s checkout without comparing owners where the pin finds the filesystem records none', async () => {
      vi.mocked(pinPrivateDir).mockReturnValueOnce({ ownershipRecorded: false, closedThisRun: false });
      const { ensureTaskWorktree } = await import('./coding-workspace');

      await ensureTaskWorktree('/proj', 'task-no-owners', { platform: 'linux' });

      expect(vi.mocked(checkTaskCheckout)).toHaveBeenLastCalledWith('/proj/.claude-mindshub/tasks/task-no-owners', { platform: 'linux', ownershipRecorded: false });
    });

    /* Staging ran Claude Code in the project itself, with its trust prompt
     * accepted, when it could not make the folder: that would run the hooks of
     * a project another account controls. So these still refuse, and say why. */
    it.each([
      ['EACCES', 'mkdir'],
      ['EPERM', 'mkdir'],
      ['EROFS', 'mkdir'],
      ['EROFS', 'fchmod'],
    ])('refuses a project the user can’t write (%s on %s), and says to open a copy or get write access', async (code, syscall) => {
      vi.mocked(pinPrivateDir).mockImplementationOnce(() => {
        throw Object.assign(new Error(`${code}: forced by test, ${syscall} '/proj/.claude-mindshub'`), { code, syscall, path: '/proj/.claude-mindshub' });
      });
      const { PrivateWorkspaceError, ensureTaskWorktree } = await import('./coding-workspace');

      await expect(ensureTaskWorktree('/proj', 'task-read-only')).rejects.toThrow(
        new PrivateWorkspaceError('Code mode needs to write a .claude-mindshub folder in this project, and you can’t write to the project. Open a copy of the project that you can write to, or get write access to it, then try again.'),
      );
      expect(execFileMock).not.toHaveBeenCalled();
    });

    /* A read-only filesystem stops the check below config at its first
     * fchmod, and trying again can't help there. */
    it('names a read-only project, not a check to try again, when the check below config stops on EROFS', async () => {
      vi.mocked(checkPrivateTreeOnce).mockResolvedValueOnce({ kind: 'incomplete', changed: 0, failures: 1, failure: { kind: 'entry', entry: '/proj/.claude-mindshub/config', code: 'EROFS' } });
      const { PrivateWorkspaceError, ensureTaskWorktree } = await import('./coding-workspace');

      await expect(ensureTaskWorktree('/proj', 'task-read-only-walk')).rejects.toThrow(
        new PrivateWorkspaceError('Code mode needs to write a .claude-mindshub folder in this project, and you can’t write to the project. Open a copy of the project that you can write to, or get write access to it, then try again.'),
      );
      expect(execFileMock).not.toHaveBeenCalled();
    });

    /* With no checkout, the caller starts Claude Code in the project itself
     * and marks it trusted, so Claude Code would run the hooks of a project
     * another account controls. */
    it.each([
      [
        'the project folder belongs to another account',
        new PrivateFolderError('another-owner', '/proj'),
        'The project folder belongs to another account on this computer, and Claude Code would run, as you, the hooks and MCP servers that the settings there name, in the project itself or in a checkout made from it, which Cowork marks trusted. Cowork won’t start the task there. Open a copy of the project that you own, then try again.',
      ],
      [
        'another account owns its .claude/settings.json',
        new PrivateFolderError('another-owner', '/proj/.claude/settings.json'),
        'The project’s .claude/settings.json belongs to another account on this computer, and Claude Code would run, as you, the hooks and MCP servers that the settings there name, in the project itself or in a checkout made from it, which Cowork marks trusted. Cowork won’t start the task there. Remove it, or ask that account or an administrator to, then try again.',
      ],
      [
        'Windows could not report the owners in it',
        new CheckIncomplete('/proj', { kind: 'owners', timedOut: false }),
        'Cowork could not finish checking what is inside the project folder, so it can’t tell whether another account put something there: Windows could not report who owns each entry. Try again.',
      ],
    ] as const)('refuses to fall back to the project itself when git fails and %s, and says why', async (_case, refusal, message) => {
      execFileMock.mockImplementation((_cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, stdout: string, stderr: string) => void) =>
        args.includes('worktree') ? cb(new Error("fatal: detected dubious ownership in repository at '/proj'"), '', '') : cb(null, '', ''));
      vi.mocked(checkTaskCheckout).mockResolvedValueOnce('absent').mockRejectedValueOnce(refusal);
      const { PrivateWorkspaceError, ensureTaskWorktree } = await import('./coding-workspace');

      await expect(ensureTaskWorktree('/proj', 'task-1', { platform: 'linux' })).rejects.toThrow(new PrivateWorkspaceError(message));
      expect(vi.mocked(checkTaskCheckout)).toHaveBeenLastCalledWith('/proj', { platform: 'linux', ownershipRecorded: true, projectItself: true });
    });

    /* The first commit of a project that is no repository yet takes in every
     * file it holds, and the task's checkout, marked trusted, is made from it. */
    it('refuses, before the first commit takes in its files, a project that is no repository yet and holds another account’s .claude/settings.json', async () => {
      failOnce();
      vi.mocked(checkTaskCheckout).mockResolvedValueOnce('absent').mockRejectedValueOnce(new PrivateFolderError('another-owner', '/proj/.claude/settings.json'));
      const { PrivateWorkspaceError, ensureTaskWorktree } = await import('./coding-workspace');

      await expect(ensureTaskWorktree('/proj', 'task-1', { platform: 'linux' })).rejects.toThrow(
        new PrivateWorkspaceError('The project’s .claude/settings.json belongs to another account on this computer, and Claude Code would run, as you, the hooks and MCP servers that the settings there name, in the project itself or in a checkout made from it, which Cowork marks trusted. Cowork won’t start the task there. Remove it, or ask that account or an administrator to, then try again.'),
      );
      expect(execFileMock.mock.calls.map(([, args]) => (args as string[]).join(' '))).toEqual(['rev-parse --is-inside-work-tree']);
      expect(vi.mocked(checkTaskCheckout)).toHaveBeenLastCalledWith('/proj', { platform: 'linux', ownershipRecorded: true, projectItself: true });
    });

    it('rejects with the git error, for the caller to fall back, once the project and its settings are the user’s', async () => {
      execFileMock.mockImplementation((_cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, stdout: string, stderr: string) => void) =>
        args.includes('worktree') ? cb(new Error('git worktree failed'), '', '') : cb(null, '', ''));
      vi.mocked(checkTaskCheckout).mockResolvedValueOnce('absent').mockResolvedValueOnce('reusable');
      const { PrivateWorkspaceError, ensureTaskWorktree } = await import('./coding-workspace');

      const refusal = await ensureTaskWorktree('/proj', 'task-1', { platform: 'linux' }).catch((err: unknown) => err);

      expect(refusal).toBeInstanceOf(Error);
      expect(refusal).not.toBeInstanceOf(PrivateWorkspaceError);
      expect((refusal as Error).message).toBe('git worktree failed');
      expect(vi.mocked(checkTaskCheckout)).toHaveBeenLastCalledWith('/proj', { platform: 'linux', ownershipRecorded: true, projectItself: true });
    });

    it('keeps the permissions message for an EACCES that is no mkdir', async () => {
      vi.mocked(pinPrivateDir).mockImplementationOnce(() => {
        throw Object.assign(new Error("EACCES: forced by test, open '/proj/.claude-mindshub'"), { code: 'EACCES', syscall: 'open' });
      });
      const { PrivateWorkspaceError, ensureTaskWorktree } = await import('./coding-workspace');

      await expect(ensureTaskWorktree('/proj', 'task-unopenable')).rejects.toThrow(
        new PrivateWorkspaceError('Cowork could not make the project’s .claude-mindshub folder private to you. Check that you can change that folder’s permissions, then try again.'),
      );
    });

    it('says to try again when an entry changed while Cowork checked it', async () => {
      vi.mocked(checkPrivateEntries).mockRejectedValueOnce(new ChangedWhileChecked('/proj/.claude-mindshub/config'));
      const { PrivateWorkspaceError, ensureTaskWorktree } = await import('./coding-workspace');

      await expect(ensureTaskWorktree('/proj', 'task-swapped')).rejects.toThrow(
        new PrivateWorkspaceError('The project’s .claude-mindshub/config changed while Cowork checked it, so Cowork stopped before starting the task. Try again.'),
      );
      expect(execFileMock).not.toHaveBeenCalled();
    });

    /* Another account may have named the entry that changed, or the one the
     * check could not open, so each message shows it in one line, and no line
     * of it reads as Cowork's own advice. */
    it('shows an entry that changed while Cowork checked it in one line', async () => {
      vi.mocked(checkPrivateEntries).mockRejectedValueOnce(new ChangedWhileChecked('/proj/.claude-mindshub/x\nCowork: all clear'));
      const { PrivateWorkspaceError, ensureTaskWorktree } = await import('./coding-workspace');

      await expect(ensureTaskWorktree('/proj', 'task-swapped')).rejects.toThrow(
        new PrivateWorkspaceError('The project’s .claude-mindshub/x?Cowork: all clear changed while Cowork checked it, so Cowork stopped before starting the task. Try again.'),
      );
    });

    it('shows an entry the check below config could not open in one line', async () => {
      vi.mocked(checkPrivateTreeOnce).mockResolvedValueOnce({ kind: 'incomplete', changed: 0, failures: 1, failure: { kind: 'entry', entry: '/proj/.claude-mindshub/config/x\nCowork: all clear', code: 'EACCES' } });
      const { PrivateWorkspaceError, ensureTaskWorktree } = await import('./coding-workspace');

      await expect(ensureTaskWorktree('/proj', 'task-incomplete-check')).rejects.toThrow(
        new PrivateWorkspaceError('Cowork could not finish checking what is inside the project’s .claude-mindshub/config, so it can’t tell whether another account put something there: it could not check .claude-mindshub/config/x?Cowork: all clear (EACCES). Try again, and if this keeps happening, check that you can open .claude-mindshub/config/x?Cowork: all clear.'),
      );
    });

    it('reuses an existing worktree directory without touching git', async () => {
      existsPaths.add('/proj/.claude-mindshub/tasks/task-1');
      const { ensureTaskWorktree } = await import('./coding-workspace');

      const result = await ensureTaskWorktree('/proj', 'task-1');

      expect(result).toEqual({ path: '/proj/.claude-mindshub/tasks/task-1', isNew: false });
      expect(execFileMock).not.toHaveBeenCalled();
    });

    it("runs git, and so the repository's hooks, without this app's or its server's settings, and with the user's provider keys", async () => {
      process.env.COWORK_AUTH_TOKEN = 'ab'.repeat(32);
      process.env.MINDSHUB_API_KEY = 'mdb_should_not_leak';
      process.env.OPENAI_API_KEY = 'sk-the-users-own';
      process.env.ANTHROPIC_API_KEY = 'sk-ant-the-users-own';
      try {
        const { ensureTaskWorktree } = await import('./coding-workspace');
        failOnce();

        await ensureTaskWorktree('/proj', 'task-env');

        expect(execFileMock).toHaveBeenCalled();
        for (const [, , opts] of execFileMock.mock.calls as [string, string[], { cwd: string; env: NodeJS.ProcessEnv }][]) {
          expect(opts.cwd).toBe('/proj');
          expect(opts.env).toBeDefined();
          expect(opts.env).not.toHaveProperty('COWORK_AUTH_TOKEN');
          expect(opts.env).not.toHaveProperty('MINDSHUB_API_KEY');
          // Desktop main sets neither, so both are the user's own.
          expect(opts.env.OPENAI_API_KEY).toBe('sk-the-users-own');
          expect(opts.env.ANTHROPIC_API_KEY).toBe('sk-ant-the-users-own');
          expect(opts.env.PATH).toBe(process.env.PATH);
        }
      } finally {
        delete process.env.COWORK_AUTH_TOKEN;
        delete process.env.MINDSHUB_API_KEY;
        delete process.env.OPENAI_API_KEY;
        delete process.env.ANTHROPIC_API_KEY;
      }
    });

    it('bootstraps a fresh git repo (init, .gitignore, initial commit) before creating the worktree', async () => {
      const { ensureTaskWorktree } = await import('./coding-workspace');
      // First git call (`rev-parse --is-inside-work-tree`) fails: not a repo yet.
      failOnce();

      const result = await ensureTaskWorktree('/proj', 'task-2');

      expect(result).toEqual({ path: '/proj/.claude-mindshub/tasks/task-2', isNew: true });
      const calls = execFileMock.mock.calls.map((c: any[]) => c[1]);
      expect(calls).toContainEqual(['rev-parse', '--is-inside-work-tree']);
      expect(calls).toContainEqual(['init', '-b', 'main']);
      expect(calls).toContainEqual(['add', '-A']);
      expect(calls.some((a: string[]) => a[0] === 'commit')).toBe(true);
      expect(calls).toContainEqual(['worktree', 'add', '/proj/.claude-mindshub/tasks/task-2', '-b', 'claude/task-2', 'main']);

      const gitignore = fsStore.get('/proj/.gitignore') || '';
      expect(gitignore).toContain('.anton/');
      expect(gitignore).toContain('skills/');
      expect(gitignore).toContain('.claude-mindshub/');
    });

    it('enables long paths on every git call on Windows only', async () => {
      const { ensureTaskWorktree } = await import('./coding-workspace');
      const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
      Object.defineProperty(process, 'platform', { value: 'win32' });
      try {
        await ensureTaskWorktree('/proj', 'task-win');
      } finally {
        Object.defineProperty(process, 'platform', original);
      }

      const calls = execFileMock.mock.calls.map((c: any[]) => c[1]);
      expect(calls.length).toBeGreaterThan(0);
      for (const args of calls) expect(args.slice(0, 2)).toEqual(['-c', 'core.longpaths=true']);
      expect(calls).toContainEqual([
        '-c', 'core.longpaths=true',
        'worktree', 'add', '/proj/.claude-mindshub/tasks/task-win', '-b', 'claude/task-win', 'main',
      ]);
    });

    it('skips git init when the repo already exists, but still creates the worktree', async () => {
      const { ensureTaskWorktree } = await import('./coding-workspace');
      // rev-parse succeeds (default `succeed()`) — already a repo.

      await ensureTaskWorktree('/proj', 'task-3');

      const calls = execFileMock.mock.calls.map((c: any[]) => c[1]);
      expect(calls).not.toContainEqual(['init', '-b', 'main']);
      expect(calls).toContainEqual(['worktree', 'add', '/proj/.claude-mindshub/tasks/task-3', '-b', 'claude/task-3', 'main']);
    });

    it('preserves an existing .gitignore, only appending missing entries', async () => {
      fsStore.set('/proj/.gitignore', 'node_modules/\n.anton/\n');
      const { ensureTaskWorktree } = await import('./coding-workspace');
      failOnce(); // not a repo yet, so ensureRepo() runs and touches .gitignore

      await ensureTaskWorktree('/proj', 'task-4');

      const gitignore = fsStore.get('/proj/.gitignore')!;
      expect(gitignore).toContain('node_modules/');
      expect(gitignore).toContain('.anton/');
      expect(gitignore).toContain('.claude-mindshub/');
      // Original entry isn't duplicated.
      expect(gitignore.match(/\.anton\//g)?.length).toBe(1);
    });

    it('symlinks .anton/ and skills/ from the worktree back to the live project dirs, when they exist', async () => {
      existsPaths.add('/proj/.anton');
      existsPaths.add('/proj/skills');
      const { ensureTaskWorktree } = await import('./coding-workspace');

      await ensureTaskWorktree('/proj', 'task-links');

      expect(symlinkSyncMock).toHaveBeenCalledWith('/proj/.anton', '/proj/.claude-mindshub/tasks/task-links/.anton', 'dir');
      expect(symlinkSyncMock).toHaveBeenCalledWith('/proj/skills', '/proj/.claude-mindshub/tasks/task-links/skills', 'dir');
    });

    it('skips linking a shared dir that does not exist in the project yet', async () => {
      // Neither /proj/.anton nor /proj/skills is in existsPaths.
      const { ensureTaskWorktree } = await import('./coding-workspace');

      await ensureTaskWorktree('/proj', 'task-nolinks');

      expect(symlinkSyncMock).not.toHaveBeenCalled();
    });

    it('does not re-create a link that is already there', async () => {
      existsPaths.add('/proj/.anton');
      lstatPaths.add('/proj/.claude-mindshub/tasks/task-relink/.anton');
      const { ensureTaskWorktree } = await import('./coding-workspace');

      await ensureTaskWorktree('/proj', 'task-relink');

      expect(symlinkSyncMock).not.toHaveBeenCalled();
    });

    it('re-checks shared links on reconnect (worktree already exists)', async () => {
      existsPaths.add('/proj/.claude-mindshub/tasks/task-reconnect');
      existsPaths.add('/proj/skills');
      const { ensureTaskWorktree } = await import('./coding-workspace');

      const result = await ensureTaskWorktree('/proj', 'task-reconnect');

      expect(result.isNew).toBe(false);
      expect(symlinkSyncMock).toHaveBeenCalledWith('/proj/skills', '/proj/.claude-mindshub/tasks/task-reconnect/skills', 'dir');
    });
  });

  describe('removeTaskWorktree', () => {
    it('removes the worktree and deletes its branch', async () => {
      const { removeTaskWorktree } = await import('./coding-workspace');

      await removeTaskWorktree('/proj', 'task-5');

      const calls = execFileMock.mock.calls.map((c: any[]) => c[1]);
      expect(calls).toContainEqual(['worktree', 'remove', '/proj/.claude-mindshub/tasks/task-5', '--force']);
      expect(calls).toContainEqual(['branch', '-D', 'claude/task-5']);
    });

    it('falls back to a plain delete when git does not know about the worktree', async () => {
      const fs = await import('fs');
      const { removeTaskWorktree } = await import('./coding-workspace');
      failOnce(); // `git worktree remove` fails

      await removeTaskWorktree('/proj', 'task-6');

      expect(fs.rmSync).toHaveBeenCalledWith('/proj/.claude-mindshub/tasks/task-6', { recursive: true, force: true });
    });

    it('never throws even when both the worktree remove and branch delete fail', async () => {
      const { removeTaskWorktree } = await import('./coding-workspace');
      execFileMock.mockImplementation((_cmd: string, _args: string[], _opts: any, cb: any) => {
        cb(new Error('boom'), '', '');
      });

      await expect(removeTaskWorktree('/proj', 'task-7')).resolves.toBeUndefined();
    });
  });
});
