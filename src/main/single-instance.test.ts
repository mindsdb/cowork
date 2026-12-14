/* What a refused single-instance lock means, and how the first Cowork answers
   a second launch, on a real filesystem and with the app's parts faked; and
   that app.ts takes the lock where these rules apply. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { secondLaunchHandler, whyLockRefused, type FirstWindow, type SecondLaunchDeps } from './single-instance';

const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-single-instance-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.chmodSync(dir, 0o700);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('whyLockRefused', () => {
  it('reads a refused lock on a writable folder as another Cowork holding it, and leaves nothing there', () => {
    const userData = tempDir();

    expect(whyLockRefused(userData)).toBe('held');
    expect(fs.readdirSync(userData)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reads a refused lock on a folder this user cannot write as unwritable',
    () => {
      const userData = tempDir();
      fs.chmodSync(userData, 0o555);

      expect(whyLockRefused(userData)).toBe('unwritable');
    },
  );

  it('reads a folder that does not exist as unwritable', () => {
    expect(whyLockRefused(path.join(tempDir(), 'missing', 'deeper'))).toBe('unwritable');
  });
});

describe('secondLaunchHandler', () => {
  function windowLike(state: Partial<{ destroyed: boolean; visible: boolean; minimized: boolean }>): FirstWindow {
    return {
      isDestroyed: () => state.destroyed ?? false,
      isVisible: () => state.visible ?? false,
      isMinimized: () => state.minimized ?? false,
    };
  }

  function deps(overrides: Partial<SecondLaunchDeps> = {}): SecondLaunchDeps & { [K in 'relaunch' | 'focus' | 'reopenHidden']: ReturnType<typeof vi.fn> } {
    return {
      quitting: () => false,
      shellUpdateStaged: () => false,
      window: () => windowLike({ visible: true }),
      ...overrides,
      relaunch: vi.fn(overrides.relaunch ?? (() => {})),
      focus: vi.fn(overrides.focus ?? (() => {})),
      reopenHidden: vi.fn(overrides.reopenHidden ?? (() => false)),
    } as never;
  }

  it('brings a shown window to the front', () => {
    const d = deps();

    secondLaunchHandler(d)();

    expect(d.focus).toHaveBeenCalledTimes(1);
    expect(d.relaunch).not.toHaveBeenCalled();
  });

  it('brings back a window that closing hid, and focuses it', () => {
    const d = deps({ window: () => windowLike({ visible: false }), reopenHidden: () => true });

    secondLaunchHandler(d)();

    expect(d.reopenHidden).toHaveBeenCalledTimes(1);
    expect(d.focus).toHaveBeenCalledTimes(1);
  });

  it('restores a minimized window', () => {
    const d = deps({ window: () => windowLike({ visible: false, minimized: true }) });

    secondLaunchHandler(d)();

    expect(d.focus).toHaveBeenCalledTimes(1);
  });

  it('leaves a window that has not shown yet to show itself once it has painted', () => {
    const d = deps({ window: () => windowLike({ visible: false }) });

    secondLaunchHandler(d)();

    expect(d.focus).not.toHaveBeenCalled();
  });

  it('does nothing without a window, or with a destroyed one, while the app runs', () => {
    for (const window of [() => null, () => windowLike({ destroyed: true })]) {
      const d = deps({ window });

      secondLaunchHandler(d)();

      expect(d.focus).not.toHaveBeenCalled();
      expect(d.relaunch).not.toHaveBeenCalled();
    }
  });

  it('relaunches once the quit ends when a launch arrives during the quit, however many arrive', () => {
    const d = deps({ quitting: () => true, window: () => null });
    const handle = secondLaunchHandler(d);

    handle();
    handle();

    expect(d.relaunch).toHaveBeenCalledTimes(1);
    expect(d.focus).not.toHaveBeenCalled();
  });

  it('does not relaunch during a quit that installs a staged shell update', () => {
    const d = deps({ quitting: () => true, shellUpdateStaged: () => true });

    secondLaunchHandler(d)();

    expect(d.relaunch).not.toHaveBeenCalled();
    expect(d.focus).not.toHaveBeenCalled();
  });
});

describe('the lock in app.ts', () => {
  const source = fs.readFileSync(path.resolve(__dirname, 'app.ts'), 'utf-8');

  it('takes the lock after ./app-identity names the userData folder, and explains an unwritable one', () => {
    const identity = source.indexOf("import './app-identity'");
    const lock = source.indexOf('app.requestSingleInstanceLock()');

    expect(identity).toBeGreaterThanOrEqual(0);
    expect(lock).toBeGreaterThan(identity);
    expect(source.slice(lock, lock + 600)).toContain("whyLockRefused(userData) === 'unwritable'");
  });

  it('answers a second launch with the tested handler', () => {
    expect(source).toMatch(/app\.on\('second-instance', secondLaunchHandler\(\{/);
  });
});
