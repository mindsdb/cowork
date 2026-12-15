import { useId } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { BranchesAndAgentsGroup, BranchPrefixReadFailed } from './BranchesAndAgentsGroup';
import { WorktreesFolderSetting } from './WorktreesFolderSetting';
import { NewWorkCoordinatorGroup } from './NewWorkCoordinatorGroup';
import { WorkSettingsGroup } from './WorkSettingsGroup';
import { useBranchPrefix } from './useBranchPrefix';
import { FactoryDefaultsPane } from '../workPicks/FactoryDefaultsPane';
import type { StartCatalog } from '../start/StartPicks';

export function FactoryWorkPane(catalog: StartCatalog) {
  const { t } = useTranslation('settings');
  const titleId = useId();
  const { state, retry } = useBranchPrefix();
  return <section className="flex flex-col gap-4" aria-labelledby={titleId}>
    <h2 id={titleId} className="font-body text-base font-semibold text-ink m-0">{t('factoryWork.title')}</h2>
    <FactoryDefaultsPane {...catalog} />
    <NewWorkCoordinatorGroup />
    {state.status === 'absent' && <p role="note" className="font-body text-sm text-ink-3 m-0">{t('factoryWork.unavailable')}</p>}
    {state.status === 'failed' && <BranchPrefixReadFailed onRetry={retry} />}
    {state.status === 'ready' && <BranchesAndAgentsGroup prefix={state.prefix} />}
    <WorkSettingsGroup />
    <WorktreesFolderSetting />
  </section>;
}
