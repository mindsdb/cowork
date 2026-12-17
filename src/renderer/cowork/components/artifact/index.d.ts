import type { ComponentType } from 'react';

export type ArtifactExportFormat = 'html' | 'docx' | 'pdf';

/** A slide deck's own exports: printed in the browser, or copied by the agent. */
export type DeckExportFormat = 'pdf' | 'pptx' | 'google-slides';

export interface ArtifactCapabilities {
  /** `commenter` and `viewer` are someone the owner shared it with (ENG-5283). */
  role?: 'owner' | 'commenter' | 'viewer';
  canPreview?: boolean;
  canComment?: boolean;
  canEdit?: boolean;
  canAddressWithAgent?: boolean;
  canResolveComments?: boolean;
  /**
   * The formats the export route accepts for this caller and this artifact,
   * each once, in the order html, docx, pdf. Missing or empty hides Export.
   */
  exportFormats?: ArtifactExportFormat[];
  /**
   * A slide deck's formats, in menu order: PDF for anyone who can preview it,
   * PowerPoint and Google Slides for who may run a turn in its chat. Present
   * and non-empty only for a deck; Export then lists these instead.
   */
  deckExports?: DeckExportFormat[];
}

/** The export route's 200 answer. `draftUrl` is the new file's download link. */
export interface ArtifactExportResult {
  filename: string; draftUrl: string; serveUrl: string; omittedCount: number; scriptsDropped: boolean;
}

export interface ArtifactViewerArtifact {
  /** The artifact's one identity: a UUID in bare hex. */
  id?: string;
  /**
   * Retired. Cards replayed from a conversation recorded before ids were
   * widened still carry it, and `artifactIdentity()` adopts it as the id the
   * way the server does. Nothing should read it directly.
   */
  stableId?: string;
  artifactKey?: string;
  slug?: string;
  /**
   * The conversation that created the artifact (server-derived from metadata
   * provenance). Empty for artifacts older than provenance. Addressing a
   * comment with the agent resumes this chat when it is still reachable.
   */
  originConversationId?: string;
  projectId?: string;
  projectName?: string;
  title?: string;
  name?: string;
  description?: string;
  type?: string;
  kind?: string;
  ext?: string;
  primary?: string;
  path?: string;
  file_path?: string;
  canonicalPath?: string;
  displayPath?: string;
  folder?: string;
  draftUrl?: string;
  serveUrl?: string;
  actionDisabledReason?: string;
  mtime?: number;
  modified?: boolean;
  publishedUrl?: string;
  accessMode?: string;
  /*
   * Who a restricted artifact reaches. Null in a field means the answer
   * doesn't know: cowork-server answers a MindsHub mode card of a restricted
   * artifact that way, and only `GET .../access` says who it reaches
   * (lib/sharingContract's readArtifactAudience reads it as unknown).
   */
  /** Restricted access: people outside the org by email in MindsHub mode
   *  (`allowed_emails`), everyone named on desktop. */
  accessEmails?: string[] | null;
  /** Everyone in the org. */
  orgAllowed?: boolean | null;
  /** Only the owner can open it. */
  ownerOnly?: boolean | null;
  /** MindsHub mode: teams and people in the org (MindsHub user ids). */
  allowedTeamIds?: string[] | null;
  allowedUserIds?: string[] | null;
  updated?: string;
  live?: boolean;
  fileCount?: number;
  capabilities?: ArtifactCapabilities;
}

export interface ArtifactRepairThreadEntry {
  author?: {
    user_id?: string | null;
    email?: string | null;
  } | null;
  text: string;
  createdAt?: string | null;
}

export interface ArtifactAgentRepair {
  id: string;
  artifactId: string;
  path: string;
  baseRevisionId: string;
  baseContentHash: string;
  commentThreadId: string;
  selector?: string | null;
  thread: ArtifactRepairThreadEntry[];
  conversationId: string;
  status:
    | 'queued'
    | 'ready'
    | 'accepted'
    | 'rejected'
    | 'cancelled'
    | 'discarded'
    | 'no_change'
    | 'conflict';
  revisionId?: string | null;
  /** Server-computed: the artifact has a newer revision on this repair's path. */
  superseded?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ArtifactAgentRepairRequest {
  artifact: ArtifactViewerArtifact;
  prompt: string;
  repair: ArtifactAgentRepair;
  conversationId: string;
}

export interface ArtifactViewerProps {
  open: boolean;
  artifact: ArtifactViewerArtifact | null;
  onClose: () => void;
  onChange?: (artifact: ArtifactViewerArtifact) => void;
  /** `notice` names a shared link the delete left live, or is ''. */
  onDelete?: (path: string, outcome?: { notice: string }) => void;
  onAddressWithAgent?: (request: ArtifactAgentRepairRequest) => Promise<boolean | void>;
  /** The chat hosting the viewer, when there is one. */
  conversationId?: string | null;
  /**
   * Asked which chat a repair should run in when there is no host chat, before
   * the repair record is minted. Returns an existing conversation id, or an
   * empty string to let the viewer mint a new one.
   */
  resolveRepairConversation?: ((artifact: ArtifactViewerArtifact) => Promise<string>) | null;
  /**
   * One Share clicked outside the viewer, a new object per click: the viewer
   * opens with its Share dialog showing, once.
   */
  shareRequest?: object | null;
  /** Where that panel was opened from, for its sharing events. Defaults to 'viewer'. */
  shareEntry?: string;
  /**
   * One open-comments counter clicked outside the viewer, a new object per
   * click: the viewer opens on its Comments panel, for that open only.
   */
  commentsRequest?: object | null;
  /**
   * Where a live inline copy of the artifact was when its Preview was
   * clicked, a new object per click: the preview opens on the same place.
   */
  viewRequest?: { view: object } | null;
  /** An inline artifact's Submit from the full view: the chat card's turn. */
  onInlineSubmit?: ((artifact: object, submission: { state: unknown; message: string }) => void) | null;
}

export const ArtifactViewer: ComponentType<ArtifactViewerProps>;
