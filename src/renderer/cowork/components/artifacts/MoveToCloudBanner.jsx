// TEMPORARY (ENG-4938): remove once no local published artifacts remain, or
// two releases after ship. A one-time offer to move artifacts already
// published from this computer into the person's MindsHub cloud, one dialog
// each. Nothing moves without asking, and they keep working here until moved.
import { useState } from 'react';
import { Alert, Button } from '../ui';
import MoveToCloudDialog from './MoveToCloudDialog';
import { CLOUD_STATE } from '../../lib/cloudErrors';
import { canMoveToCloud, dismissMoveBanner, moveBannerDismissed, moveToCloud } from '../../lib/moveToCloud';
import { displayTitle } from './ArtifactIcon';
import { useTranslation } from '../../../lib/i18n';

// Local artifacts with a live link that the cloud could take over.
export function movablePublished(artifacts) {
  return (artifacts || []).filter((a) => a?.publishedUrl && canMoveToCloud(a));
}

export default function MoveToCloudBanner({ artifacts, cloudState, className, onMoved }) {
  const { t } = useTranslation('artifacts');
  const [dismissed, setDismissed] = useState(() => moveBannerDismissed());
  const [target, setTarget] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const movable = movablePublished(artifacts);
  if (dismissed || cloudState !== CLOUD_STATE.READY || movable.length === 0) return null;

  const confirm = async () => {
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      const moved = await moveToCloud(target);
      setTarget(null);
      onMoved?.(moved);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Alert
        variant="info"
        className={className}
        title={t('moveToCloud.bannerTitle', { count: movable.length })}
        actions={(
          <>
            {movable.slice(0, 3).map((a) => (
              <Button key={a.path} size="sm" onClick={() => { setError(null); setTarget(a); }}>
                {t('moveToCloud.bannerMoveOne', { title: displayTitle(a) })}
              </Button>
            ))}
            <Button size="sm" variant="subtle" onClick={() => { dismissMoveBanner(); setDismissed(true); }}>
              {t('moveToCloud.bannerDismiss')}
            </Button>
          </>
        )}
      >
        {t('moveToCloud.bannerBody')}
      </Alert>
      <MoveToCloudDialog
        open={!!target}
        artifact={target}
        busy={busy}
        error={error}
        offerSkip={false}
        onConfirm={confirm}
        onClose={() => { if (!busy) setTarget(null); }}
      />
    </>
  );
}
