// Delete of one artifact from the artifact viewer, the doc pane or a Live
// Artifacts card or row: the confirmation, busy while the caller's delete
// runs, closed whichever way the delete went. What a delete does and says is
// the caller's.
import { useState } from 'react';
import { ConfirmModal } from '../ConfirmModal';
import { useTranslation } from '../../../lib/i18n';

export function useArtifactDeleteConfirm() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return {
    busy,
    request: () => setOpen(true),
    // The dialog's props, confirming with `work`, which handles its own errors.
    dialog: (work) => ({
      open,
      busy,
      onConfirm: async () => {
        setBusy(true);
        try {
          await work();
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
  return (
    <ConfirmModal
      {...dialog}
      title={t('viewer.deleteTitle')}
      message={t('viewer.deleteMessage', { title })}
      confirmLabel={t('common.delete')}
      destructive
      busyLabel={t('status.deleting')}
    />
  );
}
