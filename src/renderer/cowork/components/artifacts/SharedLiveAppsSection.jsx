/*
 * "Apps you can duplicate" on the Live Artifacts page: the same list as the chat
 * rail's card (rail/SharedLiveApps.jsx), so a person whom someone shared an
 * app with finds it where they look for artifacts, also before they have any
 * of their own. ArtifactsView renders it only on a deployment that runs live
 * apps, with the built-in project to put the copy in: the page spans every
 * project, and cowork-server's `POST /artifacts/live-app-duplicate` needs one.
 * Draws nothing while nobody has shared anything.
 */

import Ico from '../Icons';
import { ListGroup, ListItem, ListNotice } from '../collection';
import { SharedAppAction, useSharedLiveApps } from '../rail/SharedLiveApps';
import { copyGoesToBuiltin, sharedWithYouLabel, sharedByLine } from '../../lib/liveAppSharing';

export function SharedLiveAppsSection({ projectId, projectName, onDuplicated, className }) {
  const { apps, loadError, choose, disclaimer } = useSharedLiveApps({
    projectId,
    onDuplicated,
    destination: copyGoesToBuiltin(projectName),
  });

  const showList = apps.length > 0 || Boolean(loadError);
  return (
    <>
      {showList && (
        <ListGroup className={className} aria-label={sharedWithYouLabel()} title={<h2>{sharedWithYouLabel()}</h2>}>
          {loadError && <ListNotice className="text-sm text-danger">{loadError}</ListNotice>}
          {apps.map((app) => (
            <ListItem
              key={app.shareId}
              leading={Ico.globe(16)}
              title={app.name}
              description={sharedByLine(app)}
              actions={<SharedAppAction app={app} onChoose={choose} size="sm" />}
            />
          ))}
        </ListGroup>
      )}
      {disclaimer}
    </>
  );
}
