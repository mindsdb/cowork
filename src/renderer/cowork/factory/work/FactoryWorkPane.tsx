import { useId } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { BranchesAndAgentsGroup, BranchPrefixReadFailed } from './BranchesAndAgentsGroup';
import { WorktreesFolderSetting } from './WorktreesFolderSetting';
import { NewWorkCoordinatorGroup } from './NewWorkCoordinatorGroup';
import { WorkSettingsGroup } from './WorkSettingsGroup';
import { useBranchPrefix } from './useBranchPrefix';
import { FactoryDefaultsPane } from '../workPicks/FactoryDefaultsPane';
import type { StartCatalog } from '../start/StartPicks';

/* Settings › Factory › Work, in R12-Work's order: Branches and
   agents, Worktrees, How work runs and Your default picks, then New work,
   which the board doesn't draw. Each card keeps 14px under it, as the page's
   title does. */
export function FactoryWorkPane(catalog: StartCatalog) {
  const { t } = useTranslation('settings');
  const titleId = useId();
  const { state, retry } = useBranchPrefix();
  return <section className="flex flex-col" aria-labelledby={titleId}>
    <h2 id={titleId} className="font-body text-[22px] leading-[1.5] font-semibold text-ink m-0 mb-3.5">{t('factoryWork.title')}</h2>
    {state.status === 'absent' && <p role="note" className="font-body text-sm text-ink-3 m-0 mb-3.5">{t('factoryWork.unavailable')}</p>}
    {state.status === 'failed' && <BranchPrefixReadFailed onRetry={retry} />}
    {state.status === 'ready' && <BranchesAndAgentsGroup prefix={state.prefix} />}
    <WorktreesFolderSetting />
    <WorkSettingsGroup />
    <FactoryDefaultsPane {...catalog} />
    <NewWorkCoordinatorGroup />
  </section>;
}
