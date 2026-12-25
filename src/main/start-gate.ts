// The start gate, which boot passes before anything reads, writes, pins, walks
// or looks up a Cowork home, an account root or `~/.anton`. anton and
// cowork-server each have their own gate.

import { app, dialog } from 'electron';
import { diagnostic } from '../shared/diagnostics';
import { startGateRefusal } from './cowork-home';

/** How the gate tells the user and stops, so a test can watch it. */
export interface StartGateExit {
  showErrorBox: (title: string, content: string) => void;
  exit: (code: number) => void;
}

const QUIT_AT_ONCE: StartGateExit = {
  showErrorBox: (title, content) => dialog.showErrorBox(title, content),
  /* app.exit emits neither before-quit nor will-quit, so no quit handler
   * writes into a folder the gate refused. */
  exit: (code) => app.exit(code),
};

/**
 * Whether boot may go on. On Linux, when another account's FUSE mount sits at,
 * above or inside a Cowork home, one of its account roots or organization
 * roots, wherever a link puts that root, or `~/.anton`, or the mount table
 * can't be read (`startGateRefusal` in cowork-home.ts), it logs the refusal,
 * shows it, naming the mount's top and saying to unmount it, exits at once,
 * and returns false, so the caller returns before the token store, the legacy
 * migration, boot's pins, the home pass or the sidecar's start. Off Linux,
 * true.
 */
export function passStartGate({ showErrorBox, exit }: StartGateExit = QUIT_AT_ONCE): boolean {
  const refused = startGateRefusal();
  if (refused === null) return true;
  diagnostic('main.start-gate', 'WARNING', 'start_gate_refused_the_start', `[start-gate] refused the start (${refused.refusal.kind})`, refused);
  showErrorBox('Cowork can’t start', refused.message);
  exit(1);
  return false;
}
