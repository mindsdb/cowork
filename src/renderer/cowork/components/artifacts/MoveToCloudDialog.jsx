// The dialog before a local artifact moves to the person's MindsHub cloud
// (ENG-4938): what moving means, and what the cloud won't have (files on this
// computer it reads, connections only this computer holds), from the
// desktop server's preview of the move. "Don't ask again" is per viewer.
import { useEffect, useState } from 'react';
import { ConfirmModal } from '../ConfirmModal';
import { Checkbox } from '../ui/Checkbox';
import { previewMoveArtifactToCloud } from '../../api';
import { artifactIdentity } from '../../lib/artifactIdentity';
import { moveErrorKey } from '../../lib/moveToCloud';
import { useTranslation } from '../../../lib/i18n';

export function moveErrorText(t, err) {
  if (!err) return '';
  const { key, message } = moveErrorKey(err);
  return t(`moveToCloud.errors.${key}`, { message });
}

// Each opening starts fresh: the inner dialog is keyed on what it moves.
export default function MoveToCloudDialog(props) {
  const id = artifactIdentity(props.artifact);
  return <MoveToCloudDialogBody key={props.open ? `open:${id}` : 'closed'} {...props} />;
}

function MoveToCloudDialogBody({
  open,
  artifact,
  busy = false,
  error = null,
  // Offer "Don't ask again" (the publish flow); the banner's moves always ask.
  offerSkip = true,
  onConfirm,
  onClose,
}) {
  const { t } = useTranslation('artifacts');
  const [preview, setPreview] = useState(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [dontAsk, setDontAsk] = useState(false);
  const projectId = artifact?.projectId || '';
  const artifactId = artifactIdentity(artifact);

  useEffect(() => {
    if (!open || !projectId || !artifactId) return undefined;
    let live = true;
    previewMoveArtifactToCloud({ projectId, artifactId })
      .then((p) => { if (live) setPreview(p || null); })
      .catch(() => { if (live) setPreviewFailed(true); });
    return () => { live = false; };
  }, [open, projectId, artifactId]);

  const leftBehind = Array.isArray(preview?.leftBehind) ? preview.leftBehind : [];
  const localConnectors = Array.isArray(preview?.localConnectors) ? preview.localConnectors : [];

  const message = (
    <div className="grid gap-3">
      <p className="m-0">{t('moveToCloud.body')}</p>
      {!preview && !previewFailed && <p className="m-0 text-ink-3">{t('moveToCloud.checking')}</p>}
      {previewFailed && <p className="m-0 text-ink-3">{t('moveToCloud.previewFailed')}</p>}
      {leftBehind.length > 0 && (
        <div>
          <p className="m-0 font-medium text-ink">{t('moveToCloud.leftBehind', { count: leftBehind.length })}</p>
          <ul className="m-0 mt-1 pl-5 text-[13px] text-ink-2" data-testid="move-left-behind">
            {leftBehind.map((path) => <li key={path} className="break-all">{path}</li>)}
          </ul>
        </div>
      )}
      {localConnectors.length > 0 && (
        <div>
          <p className="m-0 font-medium text-ink">{t('moveToCloud.localConnectors', { count: localConnectors.length })}</p>
          <ul className="m-0 mt-1 pl-5 text-[13px] text-ink-2" data-testid="move-local-connectors">
            {localConnectors.map((name) => <li key={name}>{name}</li>)}
          </ul>
        </div>
      )}
      {offerSkip && (
        <label className="flex cursor-pointer items-center gap-2 text-[13px] text-ink-2">
          <Checkbox size="sm" checked={dontAsk} onCheckedChange={(on) => setDontAsk(!!on)} />
          {t('moveToCloud.dontAskAgain')}
        </label>
      )}
    </div>
  );

  return (
    <ConfirmModal
      open={open}
      title={t('moveToCloud.title')}
      message={message}
      confirmLabel={t('moveToCloud.confirm')}
      busyLabel={t('moveToCloud.moving')}
      busy={busy}
      error={moveErrorText(t, error) || undefined}
      onConfirm={() => onConfirm?.({ dontAskAgain: offerSkip && dontAsk })}
      onClose={onClose}
    />
  );
}
