// The person's saved doc themes, read once per app session and shared by every
// open doc pane; Save and Delete read the list again. A list that failed to
// load is empty (the appearance bar then offers the built-in themes alone) and
// is read again the next time a bar opens. Sign-out and organization switches
// drop it (lib/docThemesCache.js).
import { useEffect, useSyncExternalStore } from 'react';
import { createDocTheme, deleteDocTheme, fetchDocThemes } from './docApi';
import { savedTheme } from './docTheme';
import {
  docThemesGeneration, getDocThemes, publishDocThemes, resetDocThemes, subscribeDocThemes,
} from '../../lib/docThemesCache';

export { getDocThemes, resetDocThemes, subscribeDocThemes };

let inflight = null;
// Only the newest read lands: a reread after a write may overtake an older one.
let seq = 0;

/** Read the list, unless it is read or being read; `force` reads it again. */
export function loadDocThemes({ force = false } = {}) {
  const gen = docThemesGeneration();
  const pending = inflight?.generation === gen ? inflight.run : null;
  if (!force && pending) return pending;
  if (!force && getDocThemes().status === 'ready') return Promise.resolve();
  const mine = ++seq;
  if (getDocThemes().status !== 'ready') publishDocThemes({ ...getDocThemes(), status: 'loading' }, gen);
  const run = fetchDocThemes().then(
    (rows) => {
      if (mine === seq) publishDocThemes({ status: 'ready', themes: (Array.isArray(rows) ? rows : []).flatMap(savedTheme) }, gen);
    },
    () => {
      const now = getDocThemes();
      if (mine === seq && now.status !== 'ready') publishDocThemes({ status: 'error', themes: [] }, gen);
    },
  ).finally(() => {
    if (inflight?.run === run) inflight = null;
  });
  inflight = { run, generation: gen };
  return run;
}

/** Save `theme` under its name, then reread the list; resolves the saved theme with its id. */
export async function saveDocTheme(theme) {
  const row = await createDocTheme(theme);
  await loadDocThemes({ force: true });
  const [made] = savedTheme(row);
  return made || { ...theme, id: String(row?.id ?? '') };
}

/** Delete saved theme `id`, then reread the list. */
export async function removeDocTheme(id) {
  await deleteDocTheme(id);
  await loadDocThemes({ force: true });
}

/** The saved themes as they stand; `enabled` reads them on first use. */
export function useDocThemes(enabled) {
  const snapshot = useSyncExternalStore(subscribeDocThemes, getDocThemes, getDocThemes);
  useEffect(() => {
    if (enabled) loadDocThemes();
  }, [enabled]);
  return snapshot;
}

export function resetDocThemesForTests() {
  resetDocThemes();
  inflight = null;
  seq = 0;
}
