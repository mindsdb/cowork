import * as path from 'path';
import type { WebPreferences } from 'electron';

/*
 * The main window's webPreferences. The desktop document preview spec builds
 * its window from this same function, so its isolation checks run under the
 * settings the app ships with.
 */
/** The "Talk to your Mac" / "Talk to your PC" widget's page, beside index.html in every renderer build. */
export const COMPUTER_WIDGET_PAGE = 'computer-widget.html';
/** A floating widget from the voice call (ENG-5836 Phase 7): artifact-widget.html, beside the app's page. */
export const ARTIFACT_WIDGET_PAGE = 'artifact-widget.html';

/** The arguments that tell the preload this shell can control the computer
    (computer-host.ts): an OS with a helper, and the helper binary. An
    unpackaged run without the binary (`devHelper`) says the helper isn't
    built, so Settings shows how to build it. `os`, when given, names the
    helper's OS (ENG-5822): the renderer's words and its capability checks
    read it, never the OS itself. */
export function computerControlArgument(supported: boolean, devHelper = false, os: 'darwin' | 'win32' | null = null): string[] {
  const named = os ? [`--cowork-computer-os=${os}`] : [];
  if (supported) return ['--cowork-computer-control=1', ...named];
  return devHelper ? ['--cowork-computer-helper-missing=1', ...named] : named;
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
    /* The shell's own requests don't depend on this: with the
       GrantFileProtocolExtraPrivileges fuse on, Electron sends a file://
       page's requests without an Origin and without CORS checks either way,
       and in dev the page reaches the API through Vite's own origin. With it
       off, frames that share a renderer process read each other's DOM, so
       two artifact previews could read each other. */
    webSecurity: true,
  };
}
