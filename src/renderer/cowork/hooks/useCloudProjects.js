import { useEffect, useState } from 'react';
import { cloudApi } from '../api';
import { CLOUD_STATE } from '../lib/cloudErrors';
import { refreshCloud } from '../lib/cloudAvailability';
import { markCloud } from '../lib/cloudItems';

const NONE = Object.freeze([]);

// Sent after the desktop creates a project in the cloud, so the list shows it.
export const CLOUD_PROJECTS_CHANGED = 'anton:cloud-projects-changed';

// Never throws: a refusal is an empty list, and the shared cloud state looks again.
async function loadCloudProjects() {
  try {
    const [projects, origin] = await Promise.all([
      cloudApi.fetchProjects(),
      cloudApi.fetchWebOrigin().catch(() => null),
    ]);
    return { projects: projects.map(markCloud), webOrigin: origin?.webOrigin || null };
  } catch (err) {
    if (err?.cloudKind) void refreshCloud();
    return { projects: NONE, webOrigin: null };
  }
}

/**
 * The person's cloud projects (ENG-4938), for the desktop's Projects page,
 * marked as the cloud's, and the web address a cloud project opens at. Read
 * through the pass-through while the cloud is ready, held in memory only.
 */
export function useCloudProjects(cloudState, { enabled = true } = {}) {
  const ready = enabled && cloudState === CLOUD_STATE.READY;
  const [data, setData] = useState({ projects: NONE, webOrigin: null });
  useEffect(() => {
    if (!ready) return undefined;
    let live = true;
    const load = () => loadCloudProjects().then((next) => { if (live) setData(next); });
    void load();
    window.addEventListener(CLOUD_PROJECTS_CHANGED, load);
    return () => {
      live = false;
      window.removeEventListener(CLOUD_PROJECTS_CHANGED, load);
    };
  }, [ready]);
  return ready ? data : { projects: NONE, webOrigin: null };
}

/** Where a cloud project opens in the browser, or null without a web address. */
export function cloudProjectUrl(webOrigin, project) {
  if (!webOrigin || !project?.id) return null;
  return `${webOrigin}/projects/${encodeURIComponent(project.id)}`;
}
