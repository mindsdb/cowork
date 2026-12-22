import * as path from 'path';

/**
 * The cowork-server source an unpackaged run starts with `uv run`:
 * COWORK_SERVER_DIR when set; otherwise the sibling checkout
 * (../cowork-server), or, in the minds monorepo, ../backend/core_api: the
 * first that holds a pyproject.toml, else the sibling (whose absence the
 * installer then reports).
 */
export function devServerDir(
  repoParent: string,
  env: { COWORK_SERVER_DIR?: string },
  exists: (file: string) => boolean,
): string {
  if (env.COWORK_SERVER_DIR) return path.resolve(env.COWORK_SERVER_DIR);
  const candidates = [path.join(repoParent, 'cowork-server'), path.join(repoParent, 'backend', 'core_api')];
  return candidates.find((dir) => exists(path.join(dir, 'pyproject.toml'))) ?? candidates[0];
}
