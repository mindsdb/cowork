/*
 * How a run reads DEV_MODE from the account's .env. getDevMode in app.ts
 * reads the file, logs once, and passes the answer to the renderer source and
 * the updater skip.
 *
 * DEV_MODE=live loads the main window's page from the Vite dev server's port,
 * with the preload bridge, and any program running as the user can write the
 * .env. So two kinds of run read DEV_MODE=live as unset: a packaged build,
 * and any run with COWORK_DEV_HOME set. The factory dev run sets it and builds
 * its page into dist/. A second development checkout sets it too, and loads
 * its dev server through VITE_DEV=1, which `npm run dev` sets and
 * chooseMainRendererSource in app.ts reads apart from DEV_MODE.
 */

/* Why a run reads DEV_MODE=live as unset: it is a packaged build, or
   COWORK_DEV_HOME is set. */
export type DevModeLiveIgnored = 'packaged' | 'cowork-dev-home';

export interface DevModeRun {
  readonly packaged: boolean;
  /* COWORK_DEV_HOME, which scripts/factory-dev.sh and a second development
     checkout set. */
  readonly devHome: string | undefined;
}

export interface DevModeReading {
  /* 'live', 'full', another value it doesn't know, or null for the default. */
  readonly mode: string | null;
  /* Set when the .env says DEV_MODE=live and the run reads it as unset. */
  readonly liveIgnored: DevModeLiveIgnored | null;
}

export function readDevMode(value: string | undefined, run: DevModeRun): DevModeReading {
  const mode = (value || '').trim().toLowerCase();
  if (mode === 'ota' || mode === 'false' || mode === 'none' || !mode) return { mode: null, liveIgnored: null };
  if (mode === 'live' && run.packaged) return { mode: null, liveIgnored: 'packaged' };
  /* coworkHome() takes the same test for its override: set once trimmed. */
  if (mode === 'live' && run.devHome?.trim()) return { mode: null, liveIgnored: 'cowork-dev-home' };
  return { mode, liveIgnored: null };
}
