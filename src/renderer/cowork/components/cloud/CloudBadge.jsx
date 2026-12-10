// The **Cloud** label on anything Desktop shows from the person's Cowork Cloud
// (ENG-4938): a scheduled task, a database connection, an artifact. One
// component, so every list says it the same way.
import { Badge } from '../ui';
import { useTranslation } from '../../../lib/i18n';

export default function CloudBadge({ className }) {
  const { t } = useTranslation('app');
  return (
    <Badge variant="accent" size="sm" className={className} data-cloud-label="">
      {t('cloud.label')}
    </Badge>
  );
}
