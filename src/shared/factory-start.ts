/*
 * What desktop main tells the window about the last sidecar start that failed
 * over factory data, and the preload bridge the window reads it through. The
 * guard that decides it is src/main/factory/restore-guard.ts; the screens that
 * show it are in src/renderer/cowork/factory/.
 */

/* `restored`: the start failed, and desktop main wrote the sidecar's backup back
   over the database. `exitMessage` is the start's failure text
   (startFailureMessage in src/main/update-logic.ts).
   `newer-commit`: the sidecar refused data a newer factory build migrated, and
   desktop main restored nothing. */
export type FactoryStartFailure =
  | { readonly kind: 'restored'; readonly exitMessage: string }
  | { readonly kind: 'newer-commit' };

/* The preload's `factoryStart` member. Try again goes through the existing
   restartServer bridge. */
export interface FactoryStartBridge {
  /* The failure desktop main holds now, or null. Read on mount, since the
     failure can come before the window subscribes. */
  getState(): Promise<FactoryStartFailure | null>;
  /* Called on every change of that failure; returns the unsubscribe. */
  onStateChange(callback: (state: FactoryStartFailure | null) => void): () => void;
  /* Shows the sidecar's log in the file manager, as Help > Reveal Logs does. */
  showServerLog(): Promise<void>;
  /* Quits the app through its normal quit, which stops the sidecar first. */
  quit(): Promise<void>;
}
