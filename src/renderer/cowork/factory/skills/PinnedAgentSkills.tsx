import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { usePinnedSkills } from './skillDependencies';

export function PinnedAgentSkills({ sessionId, ended, launchSeq }: { sessionId: string; ended: boolean; launchSeq?: number }) {
  const { t } = useTranslation('factorySkills');
  const { read, reload } = usePinnedSkills(sessionId, ended, launchSeq);
  if (read.status === 'failed') return <p role="status">{t('dependencies.pinnedFailed')} <Button variant="link" onClick={reload}>{t('view.retry')}</Button></p>;
  if (read.status !== 'ready' || read.value.skills.length === 0) return null;
  return <section aria-label={t('dependencies.pinned')} className="mx-4 flex flex-wrap items-baseline gap-x-2 text-xs text-ink-3">
    <span>{t('dependencies.pinned')}</span>
    <ul className="m-0 flex list-none flex-wrap gap-x-2 p-0">{read.value.skills.map(skill =>
      <li key={skill.name}><code>{skill.name}</code></li>)}</ul>
  </section>;
}
