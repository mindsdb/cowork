// The one-time notice on a project an update made org-wide (ENG-4943). A
// project other people had worked in became shared with everyone at the org
// so nothing disappeared; its owner is told once, with Change (opens Share)
// and Keep (`POST /projects/{id}/sharing/notice/dismiss`, which keeps it).

import { useState } from 'react';
import { Alert, Button } from '../ui';
import { dismissProjectSharingNotice } from '../../api';
import { orgNameOrGeneric, readProjectAccess } from '../../lib/orgSharing';
import { useTranslation } from '../../../lib/i18n';

/** Whether the owner still has the notice to read. */
export function showsSharedNotice(project) {
  const access = readProjectAccess(project);
  return !!access && access.isOwner && access.sharedNotice;
}

export function ProjectSharedNotice({ project, orgName = null, onChange, onKept }) {
  const { t } = useTranslation('projects');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Kept: `onKept` clears `shared_notice` on the project, which hides this.
  if (!showsSharedNotice(project)) return null;
  const keep = async () => {
    setBusy(true);
    setError('');
    try {
      await dismissProjectSharingNotice(project.id);
      onKept?.();
    } catch (err) {
      setError(err?.message || t('projectSharing.notice.keepFailed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Alert
      variant="info"
      data-testid="project-shared-notice"
      actions={(
        <div className="flex gap-2">
          <Button size="sm" onClick={onChange} disabled={busy}>{t('projectSharing.notice.change')}</Button>
          <Button size="sm" variant="subtle" onClick={keep} disabled={busy}>{t('projectSharing.notice.keep')}</Button>
        </div>
      )}
    >
      {t('projectSharing.notice.message', { org: orgNameOrGeneric(orgName) })}
      {error && <div className="mt-1 text-danger">{error}</div>}
    </Alert>
  );
}

export default ProjectSharedNotice;
