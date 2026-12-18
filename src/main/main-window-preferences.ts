import * as path from 'path';
import type { WebPreferences } from 'electron';

/*
 * The main window's webPreferences. The desktop document preview spec builds
 * its window from this same function, so its isolation checks run under the
 * settings the app ships with.
 */
/** The "Talk to your Mac" widget's page, beside index.html in every renderer build. */
export const COMPUTER_WIDGET_PAGE = 'computer-widget.html';

/** The argument that tells the preload this shell can control the Mac
    (computer-host.ts): macOS with the helper binary. An unpackaged run on
    macOS without the binary (`devMac`) says the helper isn't built, so
    Settings shows how to build it. None otherwise. */
export function computerControlArgument(supported: boolean, devMac = false): string[] {
  if (supported) return ['--cowork-computer-control=1'];
  return devMac ? ['--cowork-computer-helper-missing=1'] : [];
}

export function mainWindowWebPreferences(serverPort: number, extraArguments: string[] = []): WebPreferences {
  return {
    preload: path.join(__dirname, 'preload.js'),
    /* Hands the resolved (per-OS-user) server port to the renderer
       synchronously, so getApiOrigin() addresses our own sidecar instead of
       a hardcoded 26866 that could belong to another OS user. */
    additionalArguments: [`--cowork-server-port=${serverPort}`, ...extraArguments],
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: false,
    /* Disables Chromium's same-origin/mixed-content checks so the renderer
       (loaded from file://) can fetch http://127.0.0.1:<antonPort>/v1/*.
       Safe in this context: app is local, network calls only target the
       loopback python server we spawn ourselves. CSP in index.html still
       allowlists the exact origins for defense in depth. */
    // codeql[js/electron-disable-websecurity]
    webSecurity: false,
  };
}
