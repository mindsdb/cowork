// Delete of one artifact: the confirmation, busy while the caller's delete
// runs, closed whichever way the delete went. What a delete does and says is
// the caller's.
import { useState } from 'react';
import { ConfirmModal } from '../ConfirmModal';
import { useTranslation } from '../../../lib/i18n';

export function useArtifactDeleteConfirm() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // Optional artifact passed to `request`, handed to `work` on confirm; null
  // when the caller deletes a fixed artifact.
  const [target, setTarget] = useState(null);
  return {
    busy,
    target,
    request: (artifact = null) => {
      setTarget(artifact);
      setOpen(true);
    },
    // The dialog's props, confirming with `work(target)`, which handles its own errors.
    dialog: (work) => ({
      open,
      busy,
      onConfirm: async () => {
        setBusy(true);
        try {
          await work(target);
        } finally {
          setOpen(false);
          setBusy(false);
        }
      },
      onClose: () => { if (!busy) setOpen(false); },
    }),
  };
}

export function ArtifactDeleteConfirm({ title, dialog }) {
  const { t } = useTranslation('artifacts');
  const { t: ts } = useTranslation('shell');
  return (
    <ConfirmModal
      {...dialog}
      title={ts('rail.artifacts.deleteTitle', { name: title || ts('rail.artifacts.deleteFallbackName') })}
      message={ts('rail.artifacts.deleteMessage')}
      confirmLabel={t('common.delete')}
      destructive
      busyLabel={t('status.deleting')}
    />
  );
}
