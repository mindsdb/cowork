// Keep the screen on while something needs it (ENG-5274: a voice call). A
// phone that locks mid-sentence ends the call: the webview is suspended and
// the microphone stops.
//
// Two ways, the first that exists:
//   1. the mobile app's `MindsHubKeepAwake` plugin (iOS idle timer off, Android
//      FLAG_KEEP_SCREEN_ON), which every shell build since it was added has;
//   2. the browser's Screen Wake Lock (`navigator.wakeLock`), for browsers, the
//      desktop app, and older app builds whose webview supports it (iOS 18.4+).
// Neither: nothing happens, as before.
//
// The browser releases a wake lock whenever the page is hidden, so it is asked
// for again each time the page comes back while still wanted.

type CapacitorWindow = { Capacitor?: { Plugins?: Record<string, unknown> } };

export interface KeepAwakePlugin {
  keepAwake(): Promise<unknown>;
  allowSleep(): Promise<unknown>;
}

interface WakeLockSentinelLike {
  released?: boolean;
  release(): Promise<unknown>;
}

interface WakeLockLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

/** The app's keep-awake plugin, or null (a browser, or an app build without it). */
export function getKeepAwakePlugin(win: unknown = typeof window !== 'undefined' ? window : undefined): KeepAwakePlugin | null {
  const plugin = (win as CapacitorWindow)?.Capacitor?.Plugins?.MindsHubKeepAwake as Partial<KeepAwakePlugin> | undefined;
  return plugin && typeof plugin.keepAwake === 'function' && typeof plugin.allowSleep === 'function'
    ? plugin as KeepAwakePlugin
    : null;
}

function browserWakeLock(nav: unknown): WakeLockLike | null {
  const lock = (nav as { wakeLock?: Partial<WakeLockLike> } | undefined)?.wakeLock;
  return lock && typeof lock.request === 'function' ? lock as WakeLockLike : null;
}

/** What of `document` this needs: whether the page shows, and when that changes. */
export interface VisibilitySource {
  visibilityState: string;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

export interface WakeLockEnv {
  win?: unknown;
  nav?: unknown;
  doc?: VisibilitySource;
}

/**
 * Keeps the screen on until the returned function is called. Never throws: a
 * refusal (low battery, no permission) leaves the screen to lock as before.
 */
export function keepScreenAwake(env: WakeLockEnv = {}): () => void {
  const win = 'win' in env ? env.win : (typeof window !== 'undefined' ? window : undefined);
  const nav = 'nav' in env ? env.nav : (typeof navigator !== 'undefined' ? navigator : undefined);
  const doc: VisibilitySource | undefined = 'doc' in env ? env.doc : (typeof document !== 'undefined' ? document : undefined);

  const plugin = getKeepAwakePlugin(win);
  if (plugin) {
    plugin.keepAwake().catch(() => {});
    let released = false;
    return () => {
      if (released) return;
      released = true;
      plugin.allowSleep().catch(() => {});
    };
  }

  const lock = browserWakeLock(nav);
  if (!lock) return () => {};

  let wanted = true;
  let sentinel: WakeLockSentinelLike | null = null;
  const acquire = () => {
    if (!wanted || (sentinel && !sentinel.released)) return;
    if (doc && doc.visibilityState !== 'visible') return;
    lock.request('screen').then((next) => {
      if (wanted) sentinel = next;
      else next.release().catch(() => {});
    }).catch(() => {});
  };
  const onVisibility = () => { if (doc?.visibilityState === 'visible') acquire(); };
  doc?.addEventListener('visibilitychange', onVisibility);
  acquire();

  return () => {
    if (!wanted) return;
    wanted = false;
    doc?.removeEventListener('visibilitychange', onVisibility);
    sentinel?.release().catch(() => {});
    sentinel = null;
  };
}
