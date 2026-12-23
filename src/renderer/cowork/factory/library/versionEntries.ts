import type { PageVersion, PageVersionRun } from './pages';

/* One entry of the page's history: a run of the user's saves, or one version. */
export interface VersionEntry {
  /* The entry's key: its run's first version, which stays the same while the
     run grows, else the version itself. */
  first: number;
  /* The version the entry names, dates and restores: a run's latest. */
  version: PageVersion;
  /* The run the entry stands for, or null for a version of its own. */
  run: PageVersionRun | null;
}

/* The history's entries, newest first, from the version list's answer. The
   sidecar folds the runs, so this only drops the versions a run's latest
   version already stands for. */
export function versionEntries(versions: PageVersion[], runs: PageVersionRun[]): VersionEntry[] {
  const runEndingAt = new Map(runs.map(run => [run.last_version, run]));
  const entries: VersionEntry[] = [];
  let shownFrom = Infinity;
  for (const version of versions) {
    if (version.version >= shownFrom) continue;
    const run = runEndingAt.get(version.version) ?? null;
    shownFrom = run?.first_version ?? version.version;
    entries.push({ first: shownFrom, version, run });
  }
  return entries;
}
