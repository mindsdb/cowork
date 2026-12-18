/* Git's short form of a revision, as `git log --oneline` shows it. */
export function shortRevision(revision: string): string {
  return revision.slice(0, 7);
}
