// Removing someone else's artifact from your project (ENG-4943). The project's
// owner chooses: delete it (it's gone, and its shared page comes down), or
// give it back, which moves it into its creator's own private project
// (`personal-<project>`), its sharing and its link unchanged. Either is
// `POST /projects/{id}/artifacts/{ref}/remove` with `action`.
//
//   <RemoveArtifactDialog artifact={a} project={p} onClose={close} onRemoved={(action) => …} />

import { useState } from 'react';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../ui/Modal';
import { Alert, Button, Spinner } from '../ui';
import { removeProjectArtifact } from '../../api';
import { artifactIdentity } from '../../lib/artifactIdentity';
import { useArtifactAuthorship } from '../../hooks/useArtifactAuthorship';
import { useTranslation } from '../../../lib/i18n';

/** The two choices the dialog sends as `action`. */
export const REMOVE_ACTION = Object.freeze({ DELETE: 'delete', RETURN: 'return' });

/** How the remove route addresses an artifact: its full id, else its slug. */
export function removeArtifactRef(artifact) {
  return artifactIdentity(artifact) || artifact?.slug || null;
}

function artifactName(artifact) {
  return artifact?.title || artifact?.name || (artifact?.path || '').split('/').pop() || '';
}

export function RemoveArtifactDialog({ artifact, project, onClose, onRemoved }) {
  const { t } = useTranslation('projects');
  const { t: tc } = useTranslation('shell');
  const authorship = useArtifactAuthorship(artifact?.capabilities || null);
  const owner = authorship?.label || '';
  const [busy, setBusy] = useState(null);
  // A failed remove's reason belongs to that artifact, not the next one.
  const [failure, setFailure] = useState(null);
  const error = failure && failure.artifact === artifact ? failure.message : '';
  const setError = (message) => setFailure(message ? { artifact, message } : null);
  const open = !!artifact;

  const remove = async (action) => {
    const ref = removeArtifactRef(artifact);
    if (busy || !ref || !project?.id) return;
    setBusy(action);
    setError('');
    try {
      const answer = await removeProjectArtifact(project.id, ref, action);
      onRemoved?.(action, answer);
      onClose?.();
    } catch (err) {
      setError(err?.message || t('projectSharing.remove.failed'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal open={open} onClose={busy ? undefined : onClose} dismissible={!busy} size="sm" ariaLabel={t('projectSharing.remove.title', { name: artifactName(artifact) })}>
      <ModalHeader title={t('projectSharing.remove.title', { name: artifactName(artifact) })} onClose={busy ? undefined : onClose} />
      <ModalBody>
        <div className="grid gap-3">
          <div className="s-body" data-testid="remove-artifact-message">{t('projectSharing.remove.message', { owner })}</div>
          {error && <Alert variant="danger">{error}</Alert>}
        </div>
      </ModalBody>
      <ModalFooter cancel={<Button variant="subtle" onClick={onClose} disabled={!!busy}>{tc('common.cancel')}</Button>}>
        <Button variant="danger" onClick={() => remove(REMOVE_ACTION.DELETE)} disabled={!!busy}>
          {busy === REMOVE_ACTION.DELETE && <Spinner style={{ color: 'currentColor' }} />}
          {t('projectSharing.remove.delete')}
        </Button>
        <Button variant="primary" onClick={() => remove(REMOVE_ACTION.RETURN)} disabled={!!busy} autoFocus>
          {busy === REMOVE_ACTION.RETURN && <Spinner style={{ color: 'currentColor' }} />}
          {t('projectSharing.remove.giveBack', { owner })}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

export default RemoveArtifactDialog;
