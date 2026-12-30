// One rule for "the same artifact" across the viewer, the column and the chat
// cards. A chat card may carry a legacy 8-character id beside its full
// `stableId`, so raw ids are not compared.
import { artifactIdentity } from '../../lib/artifactIdentity';

export type ViewerArtifact = { id?: string | null; stableId?: string | null; path?: string | null };

export function isSameArtifact(a?: ViewerArtifact | null, b?: ViewerArtifact | null) {
  if (!a || !b) return false;
  const left = artifactIdentity(a);
  const right = artifactIdentity(b);
  if (left && right) return left === right;
  if (!a.path || !b.path) return false;
  return a.path === b.path;
}
