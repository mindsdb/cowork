import type { PageVersion, PageVersionList, PageVersionRun } from './pages';

/* The sidecar's version list for `versions`, newest first, for a test or a
   browser fixture. Each save the user typed is a run of one, unless `runs`
   names the runs, as a test of a longer one does. */
export function versionListOf(versions: PageVersion[], runs?: PageVersionRun[]): PageVersionList {
  return {
    versions,
    runs: runs ?? versions.flatMap(({ version, base_version, actor, summary, restored_from }) => (
      actor.kind === 'user' && base_version !== null && summary === null && restored_from === null
        ? [{ first_version: version, last_version: version, base_version }] : [])),
  };
}
