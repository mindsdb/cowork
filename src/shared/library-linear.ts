/** The Library window and desktop main share this path and the six signed-in methods. */
export const LIBRARY_LINEAR_PATH = '/api/v1/factory/library/pages/{page_id}/linear-sync';
export const LIBRARY_LINEAR_ROUTES = [
  { method: 'GET', path: LIBRARY_LINEAR_PATH },
  { method: 'POST', path: LIBRARY_LINEAR_PATH + '/confirm' },
  { method: 'POST', path: LIBRARY_LINEAR_PATH + '/preview' },
  { method: 'POST', path: LIBRARY_LINEAR_PATH + '/resolve' },
  { method: 'POST', path: LIBRARY_LINEAR_PATH + '/retry' },
  { method: 'GET', path: LIBRARY_LINEAR_PATH + '/targets' },
] as const;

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
  destination: PageDestination;
}

export interface PageSyncState {
  page_id: string;
  state: 'local' | 'needs_consent' | 'stopped' | 'pending' | 'synced' | 'conflict' | 'unavailable';
  destination: PageDestination | null;
  document_url: string | null;
  last_synced_at: string | null;
  error: string | null;
  common_version: number | null;
  conflict_version: number | null;
}
