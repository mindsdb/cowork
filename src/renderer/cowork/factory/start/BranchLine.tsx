import { useTranslation } from '../../../lib/i18n';
import { Field } from '../../components/ui/Field';
import { Input } from '../../components/ui/Input';
import { isNoRepositoryReason, type BranchRepository } from '../../../../shared/factory-branch';
import { NoRepositoryNotice } from './NoRepositoryNotice';
import '../launch/launch-checks.css';
import type { BranchLine as BranchLineState } from './useBranchLine';

/* Git's own words, as the launch checks show a setup's output. */
function GitWords({ git }: { git: string | null }) {
  return git ? <pre className="factory-launch-checks__error">{git}</pre> : null;
}

/* A repository the name can't go in yet. A taken one's sentence is the name
   field's error, so here it shows only Git's words. */
function RepositoryNote({ repository }: { repository: BranchRepository }) {
  const { t } = useTranslation('factory');
  if (repository.state === 'taken') return repository.git ? <div className="factory-launch-checks__check" data-level="refusal"><GitWords git={repository.git} /></div> : null;
  const missing = repository.state === 'missing';
  return <div className="factory-launch-checks__check" data-level={missing ? 'refusal' : 'warning'} role={missing ? 'alert' : 'status'}>
    <p className="m-0">{missing ? t('branch.missing', { repo: repository.repo }) : t('branch.unreachable', { repo: repository.repo })}</p>
    <GitWords git={repository.git} />
  </div>;
}

/*
 * The "Before Build starts" branch line on a next-agent ask for an agent
 * whose first start makes the work item's branch: the name the branch gets,
 * which the user can edit until Start and not while it runs, and what the
 * last check or Start found. A Project with no repository shows its own notice instead.
 */
export function BranchLine({ line, agent, projectId, launching }: { line: BranchLineState; agent: string; projectId: string; launching: boolean }) {
  const { t } = useTranslation('factory');
  const { check, refusal } = line;
  const missing = check?.ok && check.check.refusal ? check.check.refusal : refusal && isNoRepositoryReason(refusal.error) ? refusal.error : null;
  if (missing) return <NoRepositoryNotice agent={agent} projectId={projectId} reason={missing} />;
  const repositories = refusal?.error === 'branch_taken' || refusal?.error === 'repository_missing'
    ? refusal.repositories : check?.ok ? check.check.repositories : [];
  const notes = repositories.filter(repository => repository.state === 'taken' || repository.state === 'unreachable' || repository.state === 'missing');
  const invalid = line.empty || refusal?.error === 'invalid_branch_name' || (check?.ok === false && check.error === 'invalid_branch_name');
  const name = line.name.trim();
  const taken = notes.filter(repository => repository.state === 'taken').map(repository => t('branch.taken', { repo: repository.repo, name }));
  const error = invalid ? t('branch.invalid') : taken.length ? taken.join(' ') : undefined;
  return <div className="factory-launch-checks" data-factory-branch="">
    {name && !(check?.ok && check.check.own) && <p className="factory-launch-checks__check">{t('branch.line', { agent, name })}</p>}
    <Field label={t('branch.nameLabel')} error={error} className="my-0.5">
      <Input variant="mono" size="sm" className="min-w-0" spellCheck={false} autoCapitalize="off" autoCorrect="off"
        value={line.name} readOnly={!line.editable || launching} onChange={next => line.edit(next)} />
    </Field>
    {check?.ok && check.check.own && <p className="factory-launch-checks__check" role="status">{t('branch.own', { agent })}</p>}
    {check?.ok === false && check.error === 'unavailable' && <p className="factory-launch-checks__check" role="status">{t('branch.uncheckable')}</p>}
    {notes.map(repository => <RepositoryNote key={repository.resource_id} repository={repository} />)}
    {refusal?.error === 'git_failed' && <div className="factory-launch-checks__check" data-level="refusal" role="alert">
      <p className="m-0">{refusal.repo ? t('branch.gitFailed', { repo: refusal.repo }) : t('branch.gitFailedAnywhere')}</p>
      <GitWords git={refusal.git} />
    </div>}
    {refusal?.error === 'unavailable' && <p className="factory-launch-checks__check" data-level="refusal" role="alert">{t('branch.unanswered')}</p>}
  </div>;
}
