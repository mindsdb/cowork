// The person's saved doc themes, shared by every open doc pane and read again
// each time the appearance panel opens (another window or device may have changed
// them); Save and Delete change the list from their own answer, without
// reading it again. A list that failed to load is empty (the appearance panel
// then offers the built-in themes alone) and is read again the next time a panel
// opens. Sign-out and organization switches drop it (lib/docThemesCache.ts).
import { useEffect, useSyncExternalStore } from 'react';
import { createDocTheme, deleteDocTheme, fetchDocThemes, updateDocTheme } from './docApi';
import { savedTheme } from './docTheme';
import {
  docThemesGeneration, getDocThemes, publishDocThemes, resetDocThemes, subscribeDocThemes,
} from '../../lib/docThemesCache';

export { getDocThemes, resetDocThemes };

let inflight = null;
// Only the newest read lands, and none started before a save or delete updated the list.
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

// Put `edit(list)` in place of the loaded list; a read started earlier no longer lands.
function updateLoaded(gen, edit) {
  const now = getDocThemes();
  if (now.status !== 'ready') return;
  seq += 1;
  publishDocThemes({ status: 'ready', themes: edit(now.themes) }, gen);
}

/** Save `theme` under its name and add it to the list; resolves the saved theme with its id. */
export async function saveDocTheme(theme) {
  const gen = docThemesGeneration();
  const row = await createDocTheme(theme);
  const [made] = savedTheme(row);
  if (made) updateLoaded(gen, (list) => [...list.filter((s) => s.id !== made.id), made]);
  return made || { ...theme, id: String(row?.id ?? '') };
}

/** Overwrite saved theme `id` with `theme`, in its place in the list; resolves the saved theme. */
export async function overwriteDocTheme(id, theme) {
  const gen = docThemesGeneration();
  const [made] = savedTheme(await updateDocTheme(id, theme));
  if (made) updateLoaded(gen, (list) => list.map((s) => (s.id === id ? made : s)));
  return made || { ...theme, id };
}

/** Delete saved theme `id` and drop it from the list. */
export async function removeDocTheme(id) {
  const gen = docThemesGeneration();
  await deleteDocTheme(id);
  updateLoaded(gen, (list) => list.filter((s) => s.id !== id));
}

/** The saved themes as they stand; `enabled` reads them, again if they were read before. */
export function useDocThemes(enabled) {
  const snapshot = useSyncExternalStore(subscribeDocThemes, getDocThemes, getDocThemes);
  useEffect(() => {
    if (enabled) loadDocThemes({ force: getDocThemes().status === 'ready' });
  }, [enabled]);
  return snapshot;
}

export function resetDocThemesForTests() {
  resetDocThemes();
  inflight = null;
  seq = 0;
}
