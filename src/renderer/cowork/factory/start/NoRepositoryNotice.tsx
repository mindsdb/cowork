import type { NoRepositoryReason } from '../../../../shared/factory-branch';
import { useTranslation } from '../../../lib/i18n';
import { useOpenFactoryProjectSettings } from '../projectSettings/FactoryProjectSettings';
import { RefusalCard } from '../launch/LaunchChecks';

/*
 * A next-agent ask for an agent that writes code, in a Project with no
 * repository, or whose folders have no remote. Start stays off, and the button opens the Project's settings,
 * where the user adds one. It reads the Project settings opener, which
 * App's FactoryProjectSettingsProvider supplies.
 */
export function NoRepositoryNotice({ agent, projectId, reason }: {
  agent: string;
  projectId: string;
  /* A work item that names none of the Project's repositories needs no
     change in the Project. */
  reason: Exclude<NoRepositoryReason, 'no_repository_selected'>;
}) {
  const { t } = useTranslation('factory');
  const openProjectSettings = useOpenFactoryProjectSettings();
  return <RefusalCard title={t('branch.noRepository.title')}
    body={t(reason === 'no_remote_repository' ? 'branch.noRepository.noRemoteBody' : 'branch.noRepository.body', { agent })}
    action={{ label: t('branch.noRepository.settings'), onClick: () => openProjectSettings(projectId) }} />;
}
