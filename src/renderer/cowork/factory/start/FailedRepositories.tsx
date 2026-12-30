import { useEffectEvent, useLayoutEffect, useRef } from 'react';
import type { BranchFailures } from '../../../../shared/factory-branch';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { repositoryName } from '../asks/repositoryName';
import type { RepositoryRemoval } from './useRepositoryRemoval';
import './failed-repositories.css';

/**
 * Each repository Git failed in as the work item's branch was made: its name,
 * Git's own words, and Remove from this work item where the work item can go
 * on without it. The ask's row and its Start card both draw it.
 */
export function FailedRepositories({ failures, removal }: { failures: BranchFailures; removal: RepositoryRemoval | null }) {
  const { t } = useTranslation('factory');
  const names = failures.map(failure => failure.repo);
  return <div className="factory-failed-repositories">
    {failures.map(({ resource_id: id, repo, git }) => {
      const name = repositoryName(repo, names);
      return <div key={id} role="group" aria-label={t('agentStart.failed.group', { repo: name })} className="factory-failed-repositories__item">
        <div className="factory-failed-repositories__head">
          <b title={repo}>{name}</b>
          <span>{t('agentStart.phase.failed')}</span>
          {removal?.offers(id) && <RemoveButton removal={removal} id={id} name={name} />}
        </div>
        <pre>{git}</pre>
      </div>;
    })}
    {removal?.error && <p role={removal.saysError ? 'alert' : undefined}>{removal.error}</p>}
  </div>;
}

function RemoveButton({ removal, id, name }: { removal: RepositoryRemoval; id: string; name: string }) {
  const { t } = useTranslation('factory');
  const button = useRef<HTMLButtonElement>(null);
  /* The button leaves with its repository, and the focus it had would fall to
     the page. The clean-up runs while the button is still there. */
  const keepFocus = useEffectEvent((left: HTMLButtonElement | null) => {
    if (left !== null && document.activeElement === left) removal.focusCard();
  });
  useLayoutEffect(() => {
    const shown = button.current;
    return () => keepFocus(shown);
  }, []);
  return <Button ref={button} type="button" size="sm" disabled={removal.offReason !== undefined} title={removal.offReason}
    aria-busy={removal.leaving.includes(id) || undefined} aria-label={t('agentStart.failed.removeNamed', { repo: name })} onClick={() => removal.remove(id)}>
    {t('agentStart.failed.remove')}
  </Button>;
}
