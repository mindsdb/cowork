// "Switching to {org}": the from → to marks, a status line that follows the
// switch, and an indeterminate bar. A cover over the app while the switch signs
// in and while the new organization's data loads, and the launch screen in
// between (WelcomeLoading). lib/orgSwitch.ts owns when it shows.

import { useEffect } from 'react';
import { ArrowRight } from 'lucide-react';
import Takeover from './cowork/components/ui/Takeover';
import { Icon } from './cowork/components/ui/Icon';
import { OrgIcon } from './cowork/components/OrgIcon';
import { useTranslation } from './lib/i18n';
import { MAX_AGE_MS, VEIL_ID, endOrgSwitch, orgSwitchCopy, useOrgSwitch } from './lib/orgSwitch';

export function OrgSwitchTakeover({ mode }: { mode: 'replace' | 'cover' }) {
  const { t } = useTranslation('app');
  const sw = useOrgSwitch();
  const startedAt = sw?.startedAt;
  useEffect(() => {
    if (startedAt === undefined) return undefined;
    // This screen now stands where the pre-React veil did.
    document.getElementById(VEIL_ID)?.remove();
    const timer = setTimeout(endOrgSwitch, Math.max(0, startedAt + MAX_AGE_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [startedAt]);
  if (!sw) return null;
  const { title, status } = orgSwitchCopy(sw, t);
  const mark = sw.to ? (
    <div className="flex items-center gap-3 text-ink-3" aria-hidden="true">
      {sw.from && <OrgIcon iconUrl={sw.from.iconUrl} label={sw.from.name} size={40} muted />}
      {sw.from && <Icon of={ArrowRight} size={16} />}
      <OrgIcon iconUrl={sw.to.iconUrl} label={sw.to.name} size={40} />
    </div>
  ) : undefined;
  return <Takeover mode={mode} titleSize="md" title={title} status={status} mark={mark} progress={{ kind: 'indeterminate' }} />;
}
