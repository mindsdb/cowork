// Hand-written types for railArtifacts.js, same pattern as scheduleWhen.d.ts.
// Only the members imported from TypeScript are declared.

import type { ArtifactViewerArtifact } from '../components/artifact';

/** Whether the conversation `conversationId` created the artifact, by its originConversationId. */
export function isFromConversation(artifact: ArtifactViewerArtifact, conversationId: string | null | undefined): boolean;
