import * as path from 'path';

/** The nearest folder at or above `from` that holds a package.json, or `from`.
    A run from the repository passes app.getAppPath(), which
    `electron dist/main/main/index.js` makes that script's folder. */
export function repositoryRoot(from: string, exists: (file: string) => boolean): string {
  let dir = path.resolve(from);
  for (;;) {
    if (exists(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(from);
    dir = parent;
  }
}
