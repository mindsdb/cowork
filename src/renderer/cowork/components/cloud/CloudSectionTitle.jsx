// A cloud group's heading: "In the cloud", plus the organization the cloud
// answers for (the session's active org) when it is known.
import { useOrgBrandingName } from '../../hooks/useOrgBrandingName';
import { useTranslation } from '../../../lib/i18n';

export default function CloudSectionTitle({ title }) {
  const { t } = useTranslation('app');
  const orgName = useOrgBrandingName();
  return (
    <h2>
      {title || t('cloud.inTheCloud')}
      {orgName ? <span className="ml-1.5 font-normal text-ink-3">{t('cloud.orgSuffix', { org: orgName })}</span> : null}
    </h2>
  );
}
