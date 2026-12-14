/*
 * A team skill source's update, as Show changes draws it: the unified diff
 * that the sidecar's update read answers (readSkillSourceUpdate), cut into
 * one part per file. Each part names its file, counts its added and removed
 * lines, and keeps its hunks without the file's own header lines, since the
 * file box's header names the file. The counts come from DiffPatchView's own
 * parse, so a count always agrees with the lines the box draws.
 */
import { parseDiffPatch } from '../../code/DiffPatchView';

export interface TeamSourceFileChange {
  /* The file's path inside the source, such as `kickoff-ticket/SKILL.md`. */
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
  /* The file's hunks from its first `@@` line; empty when it has none, as for
     a binary file or a file that only changed its mode. */
  readonly hunks: string;
}

/* The path after git's `a/` or `b/` side prefix. */
function withoutSide(path: string): string {
  return path.replace(/^[ab]\//, '');
}

/* The path a file's header lines name: the new side of `+++`, the old side of
   `---` for a deleted file, or else the new side of the `diff --git` line,
   which is all a binary file or a mode change carries. */
function headerPath(header: readonly string[]): string {
  const newSide = header.find((line) => line.startsWith('+++ '))?.slice(4);
  if (newSide && newSide !== '/dev/null') return withoutSide(newSide);
  const oldSide = header.find((line) => line.startsWith('--- '))?.slice(4);
  if (oldSide && oldSide !== '/dev/null') return withoutSide(oldSide);
  const diffLine = header.find((line) => line.startsWith('diff --git '));
  const newPath = diffLine?.lastIndexOf(' b/') ?? -1;
  return diffLine && newPath !== -1 ? diffLine.slice(newPath + 3) : diffLine ?? '';
}

/* Each file `patch` changes, in the patch's order. A line that starts with
   `diff ` is always a file's first header line, since a hunk's lines start
   with a space, `+`, `-` or `\`. An empty patch changes no file. */
export function filesOfPatch(patch: string): TeamSourceFileChange[] {
  if (!patch.trim()) return [];
  const files: string[][] = [];
  for (const line of patch.replace(/\n$/, '').split('\n')) {
    if (line.startsWith('diff ') || files.length === 0) files.push([]);
    files[files.length - 1].push(line);
  }
  return files.map((lines) => {
    const firstHunk = lines.findIndex((line) => line.startsWith('@@'));
    const header = firstHunk === -1 ? lines : lines.slice(0, firstHunk);
    const hunks = firstHunk === -1 ? '' : lines.slice(firstHunk).join('\n');
    const parsed = hunks ? parseDiffPatch(hunks) : [];
    return {
      path: headerPath(header),
      additions: parsed.filter((line) => line.kind === 'addition').length,
      deletions: parsed.filter((line) => line.kind === 'deletion').length,
      hunks,
    };
  });
}
