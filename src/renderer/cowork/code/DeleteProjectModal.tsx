import { useState } from 'react';

import { ConfirmModal } from '../components/ConfirmModal';
import { useTranslation } from '../../lib/i18n';

// A failed delete (the project still has tasks) keeps the dialog open with
// the reason, so the person can act on it without starting over.
export function DeleteProjectModal({ open, unified = false, onClose, onDelete }: { open: boolean; unified?: boolean; onClose: () => void; onDelete: () => Promise<void> }) {
  const { t } = useTranslation('code');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) setError('');
  }

  return (
    <ConfirmModal
      open={open}
      title={t(unified ? 'projectMerge.remove' : 'deleteProject.title')}
      message={t(unified ? 'projectMerge.removeDescription' : 'deleteProject.message')}
      confirmLabel={t(unified ? 'projectMerge.remove' : 'deleteProject.confirm')}
      destructive
      busy={busy}
      busyLabel={t(unified ? 'skills.removeConfirm.busy' : 'deleteProject.deleting')}
      error={error}
      onClose={onClose}
      onConfirm={async () => {
        setBusy(true);
        setError('');
        try {
          await onDelete();
          onClose();
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : t(unified ? 'projectMerge.removeFailed' : 'deleteProject.failed'));
        } finally {
          setBusy(false);
        }
      }}
    />
  );
}
