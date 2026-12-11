// Publishing from the desktop moves the artifact to the person's MindsHub
// cloud (ENG-4938, Part 3): one copy, in the cloud, so it can be opened and
// changed from anywhere, and its link stays the same.
//
// `publishMovesToCloud` is the ONE place that decides whether a publish goes
// through the move or stays today's direct desktop publish: only on the
// desktop, signed in to a reachable cloud, for a local artifact the server can
// address by id. With no cloud (self-hosted, private build) or signed out,
// publishing is unchanged.
import { host } from '../../platform/host';
import { moveArtifactToCloud } from '../api';
import { artifactIdentity } from './artifactIdentity';
import { CLOUD_STATE } from './cloudErrors';
import { isCloudItem, toCloudArtifact } from './cloudItems';
import { noteArtifactGone } from './artifactsStore';

// Per viewer, in this browser only: "Don't ask again" on the move dialog.
export const MOVE_DIALOG_SKIP_KEY = 'anton:move-to-cloud-dont-ask';
// The one-time banner offering to move artifacts already published from here.
export const MOVE_BANNER_DISMISSED_KEY = 'anton:move-to-cloud-banner-dismissed';
// Lists showing the cloud's artifacts read them again on this event.
export const CLOUD_ARTIFACTS_CHANGED = 'anton:cloud-artifacts-changed';

export function canMoveToCloud(artifact) {
  return !!artifact && !isCloudItem(artifact) && !!artifactIdentity(artifact) && !!artifact.projectId;
}

/**
 * Whether publishing `artifact` moves it to the cloud first.
 * @param {{cloudState: string, orgMode: boolean, artifact: object, isElectron?: boolean}} args
 */
export function publishMovesToCloud({ cloudState, orgMode, artifact, isElectron = host.isElectron }) {
  return isElectron && !orgMode && cloudState === CLOUD_STATE.READY && canMoveToCloud(artifact);
}

function readFlag(key) {
  try { return globalThis.localStorage?.getItem(key) === '1'; } catch { return false; }
}

function writeFlag(key, on) {
  try {
    if (on) globalThis.localStorage?.setItem(key, '1');
    else globalThis.localStorage?.removeItem(key);
  } catch { /* storage blocked: ask again next time */ }
}

export const moveDialogSkipped = () => readFlag(MOVE_DIALOG_SKIP_KEY);
export const setMoveDialogSkipped = (on) => writeFlag(MOVE_DIALOG_SKIP_KEY, on);
export const moveBannerDismissed = () => readFlag(MOVE_BANNER_DISMISSED_KEY);
export const dismissMoveBanner = () => writeFlag(MOVE_BANNER_DISMISSED_KEY, true);

/**
 * Moves a local artifact to the cloud, then drops the local card everywhere
 * and has the cloud lists read again. Resolves with the artifact as a cloud
 * card. The local folder is gone once this resolves; the link is unchanged.
 * @param {object} artifact
 * @param {{cloudProjectId?: string|null}} [options]
 */
export async function moveToCloud(artifact, { cloudProjectId = null } = {}) {
  const moved = await moveArtifactToCloud({
    projectId: artifact.projectId,
    artifactId: artifactIdentity(artifact),
    cloudProjectId,
  });
  noteArtifactGone(artifact);
  try { window.dispatchEvent(new CustomEvent(CLOUD_ARTIFACTS_CHANGED)); } catch { /* no window in tests */ }
  return toCloudArtifact({
    ...artifact,
    id: moved.artifactId,
    projectId: moved.cloudProjectId,
    slug: moved.slug,
    publishedUrl: moved.link || artifact.publishedUrl || '',
  });
}

/**
 * What to tell the person when a move fails: a key under
 * artifacts:moveToCloud.errors, and the server's own sentence where it gives
 * the reason (a refused bundle says why).
 * @param {any} err
 * @returns {{key: string, message: string}}
 */
export function moveErrorKey(err) {
  const code = err?.code || null;
  if (code === 'artifact_already_in_cloud') return { key: 'alreadyInCloud', message: '' };
  if (code === 'bundle_refused') return { key: 'bundleRefused', message: err?.message || '' };
  if (err?.cloudKind === 'signedOut') return { key: 'signIn', message: '' };
  if (err?.cloudKind === 'unreachable') return { key: 'unreachable', message: '' };
  if (err?.cloudKind === 'unavailable') return { key: 'unavailable', message: '' };
  return { key: 'failed', message: err?.message || '' };
}
