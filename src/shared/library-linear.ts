export interface LinearTarget {
  kind: 'issue' | 'project';
  ref: string;
  id: string;
  label: string;
  url: string;
  /** Display-only workflow state from a ticket search. */
  status?: string | null;
}

export interface PageDestination extends Omit<LinearTarget, 'status'> {
  owner_user_id: string;
  page_id: string;
  project_id: string;
  connection: string;
  team: string;
  workspace_id: string;
  viewer_id: string;
}

export interface UploadPreview {
  page_id: string;
  title: string;
  version: number;
  image_count: number;
  image_names: string[];
  image_digest: string;
  /** The page's comments, which the reader hides and the upload sends. */
  hidden_comments: number;
  destination: PageDestination;
}

/** A linked page's sync as the Library list answers it, from what the sidecar stored at its last pass. */
export interface PageSyncSummary {
  state: 'needs_consent' | 'stopped' | 'pending' | 'synced' | 'conflict' | 'unavailable';
  last_synced_at: string | null;
  error: string | null;
  /** The Library path of the image that `error` names. */
  error_image: string | null;
}

export interface PageSyncState extends Omit<PageSyncSummary, 'state'> {
  page_id: string;
  state: PageSyncSummary['state'] | 'local';
  destination: PageDestination | null;
  document_url: string | null;
  common_version: number | null;
  conflict_version: number | null;
  /** Whether the conflict only asks which of Linear's links are the page's images. Nobody edited the page here. */
  conflict_images: boolean;
}
