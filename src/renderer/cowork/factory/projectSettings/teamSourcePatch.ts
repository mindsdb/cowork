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

/* The bytes of git's C escapes other than `\ooo`. */
const C_ESCAPES: Readonly<Record<string, number>> = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, '\\': 92, '"': 34 };

/* A side as git writes it: bare, or, for a name with a byte git won't print as
   is (a non-ASCII letter, a quote, a control character), in double quotes with
   C escapes, where each `\ooo` is one byte of the UTF-8 name. */
function unquoted(side: string): string {
  if (side.length < 2 || !side.startsWith('"') || !side.endsWith('"')) return side;
  const encoder = new TextEncoder();
  const chars = Array.from(side.slice(1, -1));
  const bytes: number[] = [];
  for (let index = 0; index < chars.length; index += 1) {
    if (chars[index] !== '\\') {
      bytes.push(...encoder.encode(chars[index]));
    } else if (/^[0-7]{3}$/.test(chars.slice(index + 1, index + 4).join(''))) {
      bytes.push(parseInt(chars.slice(index + 1, index + 4).join(''), 8));
      index += 3;
    } else {
      index += 1;
      bytes.push(C_ESCAPES[chars[index]] ?? chars[index]?.charCodeAt(0) ?? 92);
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/* The path a `---` or `+++` line names, or null for /dev/null. Git ends the
   line with a tab when the name holds a space. */
function filePath(line: string | undefined): string | null {
  const side = line?.slice(4).replace(/\t$/, '');
  return side && side !== '/dev/null' ? withoutSide(unquoted(side)) : null;
}

/* The path a file's header lines name: the new side of `+++`, the old side of
   `---` for a deleted file, or else the new side of the `diff --git` line,
   which is all a binary file or a mode change carries. */
function headerPath(header: readonly string[]): string {
  const named = filePath(header.find((line) => line.startsWith('+++ ')))
    ?? filePath(header.find((line) => line.startsWith('--- ')));
  if (named !== null) return named;
  const diffLine = header.find((line) => line.startsWith('diff --git '));
  if (!diffLine) return '';
  const quotedNewSide = diffLine.lastIndexOf(' "b/');
  if (diffLine.endsWith('"') && quotedNewSide !== -1) return withoutSide(unquoted(diffLine.slice(quotedNewSide + 1)));
  const newSide = diffLine.lastIndexOf(' b/');
  return newSide !== -1 ? diffLine.slice(newSide + 3) : diffLine;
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
