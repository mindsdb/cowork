// Hand-written types for ArtifactIcon.jsx, same pattern as OverflowMenu.d.ts.
// Only the members imported from TypeScript are declared.

import type { ArtifactViewerArtifact } from '../artifact';

/** The name a list shows for an artifact: its title, else its file's name. */
export function displayTitle(artifact: ArtifactViewerArtifact): string;
