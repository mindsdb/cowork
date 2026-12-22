// The one way every surface deletes an artifact: the viewer, the doc pane,
// the Live Artifacts list and the library.
import { unpublishArtifact } from '../api';
import { needsClientUnpublishBeforeDelete } from './artifactActions';
import { deleteArtifactAndSync } from './artifactsStore';
import { UNKNOWN_SHARE_SNAPSHOT, reportWithdrawal, shareSnapshot } from './artifactShareAnalytics';
import { stopSharingNotice } from '../components/artifact/publish/linkLeftLive';

/**
 * Deletes `artifact` without leaving an orphaned public copy, and reports the
 * withdrawal of its shared page. Desktop unpublishes `unpublishPath` first
 * (see needsClientUnpublishBeforeDelete); on Web the server's delete takes the
 * page down or fails. Whether it is shared, and how, comes from `publish`
 * (a preview's usePublish controller) or else from the card. Resolves to
 * `{ leftLive }`: the notice naming a shared link the unpublish left live, or
 * ''. Throws when nothing was deleted.
 */
export async function deleteArtifactWithPage(artifact, {
  orgMode, entry, unpublishPath = artifact?.path, publish = null,
}) {
  const published = !!(publish || artifact)?.publishedUrl;
  const before = !publish ? shareSnapshot(artifact)
    : publish.accessLoaded ? shareSnapshot(publish) : UNKNOWN_SHARE_SNAPSHOT;
  let leftLive = '';
  const clientUnpublishes = needsClientUnpublishBeforeDelete({ orgMode, published });
  if (clientUnpublishes) {
    leftLive = stopSharingNotice(await unpublishArtifact(unpublishPath));
    reportWithdrawal(artifact, { entry, before, leftLive: !!leftLive });
  }
  // Deletion goes through cowork-server (not shell.trashItem), so it works in
  // every shell and the server's unpublish-before-delete guard always runs.
  await deleteArtifactAndSync(artifact);
  if (!clientUnpublishes && published) reportWithdrawal(artifact, { entry, before });
  return { leftLive };
}
