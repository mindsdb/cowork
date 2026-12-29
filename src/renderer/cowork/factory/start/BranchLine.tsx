import { Check } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { Field } from '../../components/ui/Field';
import { Input } from '../../components/ui/Input';
import { isNoRepositoryReason, type BranchRepository } from '../../../../shared/factory-branch';
import { RefusalCard } from '../launch/LaunchChecks';
import { FailedRepositories } from './FailedRepositories';
import { NoRepositoryNotice } from './NoRepositoryNotice';
import { branchFailureTitle } from './startEndWords';
import '../launch/launch-checks.css';
import type { BranchLine as BranchLineState } from './useBranchLine';
import type { RepositoryRemoval } from './useRepositoryRemoval';

/* Git's own words, as the launch checks show a setup's output. */
function GitWords({ git }: { git: string | null }) {
  return git ? <pre className="factory-launch-checks__error">{git}</pre> : null;
}

/* The states a repository note shows. */
const NOTED_STATES: ReadonlySet<BranchRepository['state']> = new Set(['taken', 'unreachable', 'missing', 'checked_out', 'diverged']);

/* A repository the name can't go in yet. A taken one's sentence is the name
   field's error, so here it shows only Git's words. A Fix my PR branch that
   a folder has checked out, or that has commits the PR lacks, keeps Start
   off until the user changes the checkout: Cowork changes neither. */
function RepositoryNote({ repository, name }: { repository: BranchRepository; name: string }) {
  const { t } = useTranslation('factory');
  if (repository.state === 'taken') return repository.git ? <div className="factory-launch-checks__check" data-level="refusal"><GitWords git={repository.git} /></div> : null;
  const refused = repository.state !== 'unreachable';
  let words: string;
  if (repository.state === 'missing') words = t('branch.missing', { repo: repository.repo });
  else if (repository.state === 'checked_out') words = t('branch.checkedOut', { repo: repository.repo, branch: name });
  else if (repository.state === 'diverged') words = t('branch.diverged', { branch: name });
  else words = t('branch.unreachable', { repo: repository.repo });
  return <div className="factory-launch-checks__check" data-level={refused ? 'refusal' : 'warning'} role={refused ? 'alert' : 'status'}>
    <p className="m-0">{words}</p>
    <GitWords git={repository.git} />
  </div>;
}

/*
 * The "Before Build starts" branch line on a next-agent ask for an agent
 * whose first start makes the work item's branch: a checked line that says
 * the agent gets its own branch, the field with the name the branch gets,
 * which the user can edit until Start and not while it runs, and what the
 * last check or Start found. A Project with no repository, and a work item
 * that names none of its Project's, show their own notice instead.
 */
export function BranchLine({ line, agent, projectId, launching, readOnly = false, removal = null }: {
  line: BranchLineState;
  agent: string;
  projectId: string;
  launching: boolean;
  /* The name shows without an edit, as a sign-off's picks menu shows the
     name its next agent's start makes (SignOffBefore). */
  readOnly?: boolean;
  /* Takes a repository the last Start failed in off the work item, on a card
     that offers it. */
  removal?: RepositoryRemoval | null;
}) {
  const { t } = useTranslation('factory');
  const { check, refusal } = line;
  const missing = check?.ok && check.check.refusal ? check.check.refusal : refusal && isNoRepositoryReason(refusal.error) ? refusal.error : null;
  /* The Project has repositories, and the work item names none of them. */
  if (missing === 'no_repository_selected') return <p className="factory-launch-checks__check" data-level="refusal" role="alert">{t('worktree.refused.noRepository')}</p>;
  if (missing) return <NoRepositoryNotice agent={agent} projectId={projectId} reason={missing} />;
  /* Only a blocked refusal (BranchBlockedError) names its repositories. */
  const repositories = refusal && 'repositories' in refusal ? refusal.repositories : check?.ok ? check.check.repositories : [];
  const failures = refusal?.error === 'git_failed' ? refusal.failures : null;
  const removable = failures?.filter(failure => removal?.offers(failure.resource_id)).length ?? 0;
  /* A repository whose failure shows below needs no note that the check
     couldn't reach it too. */
  const notes = repositories.filter(repository => NOTED_STATES.has(repository.state)
    && !(repository.state === 'unreachable' && failures?.some(failure => failure.resource_id === repository.resource_id)));
  const invalid = line.empty || refusal?.error === 'invalid_branch_name' || (check?.ok === false && check.error === 'invalid_branch_name');
  const name = line.name.trim();
  const taken = notes.filter(repository => repository.state === 'taken').map(repository => t('branch.taken', { repo: repository.repo, name }));
  const error = invalid ? t('branch.invalid') : taken.length ? taken.join(' ') : undefined;
  return <div className="factory-launch-checks" data-factory-branch="">
    {refusal?.error === 'git_failed' && <RefusalCard title={branchFailureTitle(refusal.failures, t)}
      body={removable > 0 ? t('agentStart.failed.fixOrRemove', { agent, count: removable }) : t('agentStart.failed.fix', { agent })}>
      <FailedRepositories failures={refusal.failures} removal={removal} />
    </RefusalCard>}
    {name && !(check?.ok && check.check.own) && <p className="factory-launch-checks__check factory-launch-checks__passed">
      <Check className="factory-launch-checks__mark" aria-hidden="true" size={14} strokeWidth={2.2} />
      <span>{t('branch.line', { agent })}</span>
    </p>}
    <Field label={t('branch.nameLabel')} error={error} className="my-0.5">
      <Input variant="mono" size="sm" className="min-w-0" spellCheck={false} autoCapitalize="off" autoCorrect="off"
        value={line.name} readOnly={readOnly || !line.editable || launching} onChange={next => line.edit(next)} />
    </Field>
    {check?.ok && check.check.own && <p className="factory-launch-checks__check" role="status">{t('branch.own', { agent })}</p>}
    {check?.ok === false && check.error === 'unavailable' && <p className="factory-launch-checks__check" role="status">{t('branch.uncheckable')}</p>}
    {notes.map(repository => <RepositoryNote key={repository.resource_id} repository={repository} name={name} />)}
    {refusal?.error === 'unavailable' && <p className="factory-launch-checks__check" data-level="refusal" role="alert">{t('branch.unanswered')}</p>}
  </div>;
}
