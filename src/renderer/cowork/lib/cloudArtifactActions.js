// What a cloud artifact's own actions do on the desktop (ENG-4938). Each one
// is a cloud call through the pass-through; a cloud card never reaches the
// local server.
import { cloudApi } from '../api';
import { setArtifactAccess } from './artifactWorkspaceApi';
import { orgRestrictedAccessRequest } from './sharingContract';
import { isCloudItem } from './cloudItems';

// What a cloud card's menus offer: opening it and its link, Share (the
// viewer, pointed at the cloud), Stop sharing and Delete.
const CLOUD_ARTIFACT_ACTIONS = new Set(['open', 'preview', 'copy-url', 'publish', 'unpublish', 'delete']);

/**
 * Whether a menu item belongs on this card. Local cards keep every item; a
 * cloud card keeps the cloud's own actions (open needs a link to open).
 */
export function cloudMenuAllows(artifact, item) {
  if (!item || item.divider || item.separator || !isCloudItem(artifact)) return true;
  if (!CLOUD_ARTIFACT_ACTIONS.has(item.id)) return false;
  return item.id !== 'open' || !!artifact.publishedUrl;
}

/** Deletes the artifact in the cloud, which also takes its page down. */
export function deleteCloudArtifact(artifact) {
  return cloudApi.deleteArtifact(artifact);
}

/**
 * Stops sharing a cloud artifact. The cloud has no route that takes a page
 * down without deleting the artifact, so this narrows who it reaches to its
 * owner alone, through the cloud's own access route. Everyone else's link
 * stops opening it.
 */
export function stopSharingCloudArtifact(artifact) {
  return setArtifactAccess(artifact, orgRestrictedAccessRequest({
    orgAllowed: false, teamIds: [], userIds: [], emails: [], ownerOnly: true,
  }));
}
