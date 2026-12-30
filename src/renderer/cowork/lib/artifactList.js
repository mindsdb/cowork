// App's system-wide artifact list: the pure updates applied to it and the
// loader that refreshes it from the server.

import { isSameArtifact } from '../components/artifact/artifactSameness';
import { belongsToProject } from './artifactProject';

// Returns the same list when nothing is dropped, so React can skip the update.
function withoutMatching(list, matches) {
  const next = list.filter((a) => !matches(a));
  return next.length === list.length ? list : next;
}

export function withoutArtifact(list, path) {
  return path ? withoutMatching(list, (a) => a.path === path) : list;
}

export function withoutProjectArtifacts(list, project) {
  return project ? withoutMatching(list, (a) => belongsToProject(a, project)) : list;
}

export function withArtifactChange(list, updated) {
  const i = updated?.path ? list.findIndex((a) => a.path === updated.path) : -1;
  if (i < 0) return list;
  const next = list.slice();
  next[i] = { ...next[i], ...updated };
  return next;
}

/** The fields a publish or access change writes onto a card. Lists that hold
 *  their own rows merge these only: a chat card can name another file than the
 *  listed card (a fullstack entry under static/) or carry a legacy short id. */
export const ARTIFACT_PUBLISH_FIELDS = [
  'publishedUrl', 'accessMode', 'accessProtected', 'accessEmails', 'orgAllowed', 'ownerOnly',
  'allowedTeamIds', 'allowedUserIds', 'roles', 'artifactKey', 'reportId', 'modified', 'mtime',
];

/** ``list`` with a noteArtifactChanged change's publish fields merged into its
 *  artifact's cards; the same list when it holds none. */
export function withArtifactPublishChange(list, change) {
  if (!list.some((a) => isSameArtifact(a, change))) return list;
  const fields = Object.fromEntries(
    ARTIFACT_PUBLISH_FIELDS.filter((key) => key in change).map((key) => [key, change[key]]),
  );
  return list.map((a) => (isSameArtifact(a, change) ? { ...a, ...fields } : a));
}

/** ``list`` with the artifact ``id`` titled ``title``; the same list when nothing changes. */
export function withArtifactTitle(list, id, title) {
  if (!id || !title || !list.some((a) => a.id === id && a.title !== title)) return list;
  return list.map((a) => (a.id === id ? { ...a, title } : a));
}

/**
 * Latest-wins reloads. A response is applied only if no reload started after
 * it, so an older listing cannot bring back an artifact a newer one dropped.
 * A failed load leaves the list alone: an error is not an empty list.
 *
 * `reload()` resolves to what became of it, and never rejects: 'applied',
 * 'failed', or 'superseded' when a newer reload took over (that one settles
 * the list). `onFailed` runs when the latest reload fails, whichever caller
 * started it, so a page waiting for its first list stops waiting even when a
 * newer reload replaced the first one and then failed (ENG-4585).
 */
export function createLatestLoader(load, apply, { onFailed } = {}) {
  let gen = 0;
  let pending = false;
  const reload = () => {
    const ticket = ++gen;
    pending = true;
    return Promise.resolve()
      .then(() => load())
      .then((data) => {
        if (ticket !== gen) return 'superseded';
        apply(data);
        return 'applied';
      })
      .catch(() => {
        if (ticket !== gen) return 'superseded';
        onFailed?.();
        return 'failed';
      })
      .finally(() => { if (ticket === gen) pending = false; });
  };
  return {
    reload,
    /** Run a local change. A reload in flight may have listed the server state
     *  from before it, so that reload is superseded by a fresh one. */
    change(fn) {
      fn();
      if (pending) reload();
    },
  };
}
