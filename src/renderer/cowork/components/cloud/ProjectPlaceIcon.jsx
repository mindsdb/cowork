// The icon before a project's name: a folder for a project on this computer,
// a cloud for one in the person's Cowork Cloud (ENG-4938). Local and cloud
// projects can share a name (each side has its own General), so every place
// that names a cloud project on the desktop marks it with this, and says so to
// screen readers.
import Ico from '../Icons';
import { useTranslation } from '../../../lib/i18n';

export default function ProjectPlaceIcon({ cloud = false, size = 14, className = 'inline-flex shrink-0 text-ink-4' }) {
  const { t } = useTranslation('app');
  if (!cloud) return <span className={className}>{Ico.folder(size)}</span>;
  return (
    <span
      className={className}
      role="img"
      aria-label={t('cloud.projectInCloud')}
      title={t('cloud.projectInCloud')}
      data-cloud-project=""
    >
      {Ico.cloud(size)}
    </span>
  );
}
