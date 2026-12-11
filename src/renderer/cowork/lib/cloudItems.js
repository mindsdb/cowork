// Marks what Desktop lists from the person's Cowork Cloud (ENG-4938): a
// scheduled task or an artifact read through the cloud pass-through. Lists
// join local and cloud items only for display; the mark is how a row knows
// to show the Cloud label and to send its actions to the cloud.

const CLOUD_MARK = '__cloud__';

export function markCloud(item) {
  return item && typeof item === 'object' ? { ...item, [CLOUD_MARK]: true } : item;
}

export function isCloudItem(item) {
  return Boolean(item && item[CLOUD_MARK]);
}

// A cloud artifact as the artifact screens read it. Its id-addressed routes
// (artifacts/workspace/<project>/<artifact>/…) go to the cloud, and its key
// can't collide with a local artifact's path.
export function toCloudArtifact(card) {
  if (!card || typeof card !== 'object') return card;
  const id = card.id || card.artifactId || '';
  const projectId = card.projectId || card.project_id || '';
  return {
    ...markCloud(card),
    id,
    projectId,
    path: `cloud:${projectId}/${id}`,
    // The cloud's own draft address, reached through the pass-through.
    ...(typeof card.draftUrl === 'string' ? { draftUrl: throughCloud(card.draftUrl) } : {}),
  };
}

// `/api/v1/<path>` on the cloud is `/api/v1/cloud/<path>` on the desktop.
export function throughCloud(url) {
  return url.startsWith('/api/v1/') && !url.startsWith('/api/v1/cloud/')
    ? `/api/v1/cloud/${url.slice('/api/v1/'.length)}`
    : url;
}
