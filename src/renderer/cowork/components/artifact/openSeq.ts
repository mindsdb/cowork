// The key a viewer pane mounts under. It moves on when the viewer opens again
// or shows another artifact, never reusing a value, and is derived during
// render: an effect would render the next artifact for one commit inside the
// previous artifact's mount.
import { useState } from 'react';
import { isSameArtifact, type ViewerArtifact } from './artifactSameness';

let counter = 0;

export function nextOpenSeq() {
  counter += 1;
  return counter;
}

export function useOpenSeq(open: boolean, artifact?: ViewerArtifact | null) {
  const [seen, setSeen] = useState(() => ({ open, artifact, seq: open && artifact ? nextOpenSeq() : 0 }));
  if (seen.open === open && seen.artifact === artifact) return seen.seq;
  const reopened = !!(open && artifact) && (!seen.open || !isSameArtifact(seen.artifact, artifact));
  const next = { open, artifact, seq: reopened ? nextOpenSeq() : seen.seq };
  setSeen(next);
  return next.seq;
}
