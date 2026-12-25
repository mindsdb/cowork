/* What app.ts and every module it imports do as they load. That runs before
 * `whenReady`, and so before the start gate (`passStartGate`), which refuses
 * the start on Linux when another account's FUSE mount sits at, above or
 * inside a Cowork home or `~/.anton`. That account's daemon would answer any
 * lookup there, so nothing that runs as a module loads may read, write, pin,
 * walk or look up those folders. The boot-order case in
 * cowork-home.permissions.test.ts covers what runs in `whenReady`.
 *
 * Electron is a stub whose `whenReady` never settles, so only the module
 * loads run. The fs is the real one, imported as every module in src/main
 * imports it, and records each call that names a path at or below a folder
 * the gate guards. So does child_process, for each call with a string that
 * names one, as a command, an argument or the folder it runs in. A timer a
 * module starts as it loads may fire before Electron is ready, and so before
 * the gate, whatever its delay, so the timers are fake while the modules
 * load, and every timer they started, and every timer those started, runs
 * before the check. A repeating timer, such as app-health.ts's watch for a
 * stalled main thread, fires once: it has no last run to wait for. A call through fs or child_process loaded with
 * `require` would not be seen, and none runs as the modules load:
 * ui-updater.ts loads child_process that way only inside `extractTarGz`.
 * Nor would a child process that reaches a guarded folder through `~`,
 * `$HOME` or another variable rather than by its path. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as os from 'os';
import * as path from 'path';

const recorded = vi.hoisted(() => {
  const state = { guarded: [] as string[], calls: [] as string[] };
  const pathOf = (value: unknown): string | null => {
    if (typeof value === 'string') return value;
    if (value instanceof URL && value.protocol === 'file:') return decodeURIComponent(value.pathname);
    return null;
  };
  const isGuarded = (entry: string) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const nodePath = require('path') as typeof import('path');
    const resolved = nodePath.resolve(entry);
    return state.guarded.some((folder) => resolved === folder || resolved.startsWith(folder + nodePath.sep));
  };
  /* Each function of `module`, and of its `promises`, records the paths it is
   * given, its first two arguments, as rename and copy take two. */
  const recording = <T extends object>(module: T): T => {
    const wrap = (source: Record<string, unknown>, name: string) => {
      const out: Record<string, unknown> = { ...source };
      for (const [key, value] of Object.entries(source)) {
        if (typeof value !== 'function' || /^[A-Z]/.test(key)) continue;
        out[key] = (...args: unknown[]) => {
          for (const arg of args.slice(0, 2)) {
            const entry = pathOf(arg);
            if (entry !== null && isGuarded(entry)) state.calls.push(`${name}${key} ${entry}`);
          }
          return (value as (...a: unknown[]) => unknown)(...args);
        };
      }
      return out;
    };
    const wrapped = wrap(module as Record<string, unknown>, '');
    const promises = (module as { promises?: Record<string, unknown> }).promises;
    if (promises) wrapped.promises = wrap(promises, 'promises.');
    return { ...wrapped, default: wrapped } as T;
  };
  /* An Electron API that answers every property and call with another stub,
   * a string where one is printed, and a `whenReady` that never settles. */
  const electronStub = (name: string): unknown => new Proxy(function stub() {}, {
    get(_target, prop) {
      if (prop === 'then' || prop === Symbol.iterator) return undefined;
      if (prop === Symbol.toPrimitive) return () => name;
      if (prop === 'whenReady') return () => new Promise(() => {});
      if (prop === 'isPackaged') return false;
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      if (prop === 'getPath') return (which: string) => require('path').join(require('os').tmpdir(), 'electron-stub', which);
      if (prop === 'getVersion') return () => '0.0.0';
      if (prop === 'getName') return () => 'Cowork';
      if (prop === 'getAppPath') return () => process.cwd();
      if (prop === 'getLocale') return () => 'en-US';
      return electronStub(`${name}.${String(prop)}`);
    },
    apply: () => electronStub(`${name}()`),
    construct: () => electronStub(`new ${name}`) as object,
  });
  /* Each function of the child_process `module` records a call with a
   * string that names a folder the gate guards: the command, an argument,
   * or the folder it runs in (`cwd`). */
  const recordingChildProcess = <T extends object>(module: T): T => {
    const out: Record<string, unknown> = { ...(module as Record<string, unknown>) };
    const strings = (args: unknown[]) => args.flatMap((arg): string[] => {
      if (typeof arg === 'string') return [arg];
      if (Array.isArray(arg)) return arg.filter((item): item is string => typeof item === 'string');
      const cwd = (arg as { cwd?: unknown } | null)?.cwd;
      return typeof cwd === 'string' ? [cwd] : [];
    });
    for (const [key, value] of Object.entries(module)) {
      if (typeof value !== 'function' || /^[A-Z]/.test(key)) continue;
      out[key] = (...args: unknown[]) => {
        for (const text of strings(args)) {
          if (state.guarded.some((folder) => text.includes(folder))) state.calls.push(`child_process.${key} ${text}`);
        }
        return (value as (...a: unknown[]) => unknown)(...args);
      };
    }
    return { ...out, default: out } as T;
  };
  return { state, recording, recordingChildProcess, electronStub };
});

vi.mock('fs', async (importOriginal) => recorded.recording(await importOriginal<typeof import('fs')>()));
vi.mock('node:fs', async (importOriginal) => recorded.recording(await importOriginal<typeof import('fs')>()));
vi.mock('fs/promises', async (importOriginal) => recorded.recording(await importOriginal<typeof import('fs/promises')>()));
vi.mock('node:fs/promises', async (importOriginal) => recorded.recording(await importOriginal<typeof import('fs/promises')>()));
vi.mock('child_process', async (importOriginal) => recorded.recordingChildProcess(await importOriginal<typeof import('child_process')>()));
vi.mock('node:child_process', async (importOriginal) => recorded.recordingChildProcess(await importOriginal<typeof import('child_process')>()));
vi.mock('electron', () => {
  const electron = recorded.electronStub('electron') as Record<string, unknown>;
  return new Proxy({}, {
    get: (_target, prop) => (prop === 'then' ? undefined : prop === 'default' ? electron : electron[prop as string]),
    has: () => true,
  });
});

describe('app.ts as it loads, before the start gate', () => {
  const platform = process.platform;
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    Object.defineProperty(process, 'platform', { value: platform });
  });

  /* The gate runs on Linux, where a module's code for Linux runs as it loads.
   * The host's own platform runs too, unfaked. */
  it.each([...new Set<NodeJS.Platform>([platform, 'linux'])])('reads, writes and looks up nothing in a Cowork home or ~/.anton as app.ts and every module it imports load, on %s', async (loadedOn) => {
    Object.defineProperty(process, 'platform', { value: loadedOn });
    vi.resetModules();
    const { BUILD_KINDS, CHANNELS } = await import('./channels');
    recorded.state.guarded = [
      ...BUILD_KINDS.map((kind) => path.join(os.homedir(), CHANNELS[kind].homeDirName)),
      path.join(os.homedir(), '.anton'),
    ];
    recorded.state.calls = [];
    vi.useFakeTimers();
    vi.spyOn(globalThis, 'setInterval').mockImplementation(
      ((run: () => void, ms?: number) => setTimeout(run, ms)) as unknown as typeof setInterval,
    );

    await import('./app');
    await vi.runAllTimersAsync();

    expect(recorded.state.calls).toEqual([]);
  }, 120_000);
});
