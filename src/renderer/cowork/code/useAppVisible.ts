import { useSyncExternalStore } from 'react';

import { host } from '../../platform/host';


// Electron turns MacWebContentsOcclusion on (since 40.9, 41.2 and 42), so on
// macOS `document.visibilityState` reads "hidden" while the window is hidden,
// minimized or covered by other windows. The main process also forwards the
// window's hide, minimize, show, restore and focus events, and the app reads
// visible only while both signals say so.
let windowVisible = true;
let attached = false;
let lastVisible = true;
const listeners = new Set<() => void>();


// Both signals fire for one restore, and subscribers reopen streams and
// refetch on every notify, so only a change in the combined state goes out.
function notify(): void {
  const visible = isAppVisible();
  if (visible === lastVisible) return;
  lastVisible = visible;
  listeners.forEach((listener) => listener());
}


function attach(): void {
  if (attached) return;
  attached = true;
  lastVisible = isAppVisible();
  host.onWindowVisibility((visible) => {
    windowVisible = visible;
    notify();
  });
  document.addEventListener('visibilitychange', notify);
}


export function isAppVisible(): boolean {
  return document.visibilityState === 'visible' && windowVisible;
}


export function subscribeAppVisibility(listener: () => void): () => void {
  attach();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}


export function useAppVisible(): boolean {
  return useSyncExternalStore(subscribeAppVisibility, isAppVisible);
}
