import { useCallback, useEffect, useState } from 'react';
import { cloudApi } from '../api';
import { CLOUD_STATE } from '../lib/cloudErrors';
import { refreshCloud } from '../lib/cloudAvailability';
import { toCloudArtifact } from '../lib/cloudItems';
import { CLOUD_ARTIFACTS_CHANGED } from '../lib/moveToCloud';

const NONE = Object.freeze([]);

// Never throws: a refusal is an empty list, and the shared cloud state looks again.
async function loadCloudArtifacts() {
  try {
    return (await cloudApi.fetchArtifactsStrict()).map(toCloudArtifact);
  } catch (err) {
    if (err?.cloudKind) void refreshCloud();
    return NONE;
  }
}

// The person's cloud artifacts (ENG-4938), for the desktop's Artifacts page:
// the cloud's own list, read through the pass-through while the cloud is
// ready, held in memory only. Never in org mode, where the page already
// lists the cloud.
export function useCloudArtifacts(cloudState, { enabled = true } = {}) {
  const ready = enabled && cloudState === CLOUD_STATE.READY;
  const [cards, setCards] = useState(NONE);
  const refresh = useCallback(async () => {
    if (!ready) return NONE;
    const list = await loadCloudArtifacts();
    setCards(list);
    return list;
  }, [ready]);
  useEffect(() => {
    if (!ready) return undefined;
    let live = true;
    const load = () => loadCloudArtifacts().then((list) => { if (live) setCards(list); });
    void load();
    // An artifact just moved here from this computer.
    window.addEventListener(CLOUD_ARTIFACTS_CHANGED, load);
    return () => {
      live = false;
      window.removeEventListener(CLOUD_ARTIFACTS_CHANGED, load);
    };
  }, [ready]);
  // Nothing from the cloud shows while it isn't ready (signed out, gone).
  return { cards: ready ? cards : NONE, refresh };
}
