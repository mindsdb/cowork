import { useRef, useState } from 'react';

import Combobox, { type ComboboxItem } from '../components/ui/Combobox';
import { useTranslation } from '../../lib/i18n';
import { codingApi } from './api';
import { branchItem } from './RepositoryBranchSelect';
import { branchNameIssue } from './repositorySetupModels';
import type { ProjectBranch, RepositoryResource } from './resourceModels';

/* A saved base branch is a bare name, so `origin/staging` means `staging`. */
function bareName(typed: string): string {
  return typed.trim().replace(/^origin\//, '');
}

/* A repository's base branch in project settings: its branches, listed when
   the picker opens and searched as you type, or any name you type. The row
   need not be saved in a project. */
export function BaseBranchSelect({ resource, required, placeholder, disabled, onChange }: {
  resource: RepositoryResource;
  /** Whether the project needs a branch here. Without it, a first row goes back to the repository's own default. */
  required: boolean;
  placeholder: string;
  disabled: boolean;
  /** The bare name, or null for the repository's default, and the remote that has the branch, when the list says so. */
  onChange: (branch: string | null, remote: string | null) => void;
}) {
  const { t } = useTranslation('code');
  const [branches, setBranches] = useState<ProjectBranch[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  // The newest load. An older one that answers late changes nothing.
  const newestLoad = useRef(0);
  const value = resource.default_branch || '';

  const load = async () => {
    newestLoad.current += 1;
    const current = newestLoad.current;
    setLoading(true);
    setError('');
    try {
      const { items } = await codingApi.resourceBranches(resource);
      if (current === newestLoad.current) setBranches(items);
    } catch (reason) {
      if (current !== newestLoad.current) return;
      setError(reason instanceof Error && reason.message
        ? t('branchSelect.loadFailedReason', { reason: reason.message })
        : t('branchSelect.loadFailed'));
    } finally {
      if (current === newestLoad.current) setLoading(false);
    }
  };

  const listed = branches.map((branch): ComboboxItem => ({
    ...branchItem(branch.name),
    detail: branch.remote && !branch.local ? t('branchSelect.onRemote', { remote: branch.remote }) : undefined,
  }));
  const typed = bareName(query);
  const typedIssue = branchNameIssue(typed);
  const items: ComboboxItem[] = [
    // The empty icon keeps the row's check at the end, where the branches have theirs.
    ...(required ? [] : [{ value: '', label: placeholder, icon: <span /> }]),
    ...(value && !branches.some((branch) => branch.name === value) ? [branchItem(value)] : []),
    ...listed,
  ]
    // Enter takes the first row, so the branch typed in full comes before the names that only contain it.
    .sort((a, b) => Number(b.value === typed) - Number(a.value === typed));

  return (
    <Combobox
      ariaLabel={t('projectResources.baseBranch')}
      menuLabel={t('projectResources.baseBranch')}
      size="sm"
      width="100%"
      value={value}
      groups={[{ key: 'branches', name: null, items }]}
      filter={(item, _query, contains) => contains(item.label, typed)}
      typedItem={typed && !typedIssue && !items.some((item) => item.value === typed)
        ? { value: typed, label: t('branchSelect.useName', { name: typed }) }
        : null}
      onQueryChange={setQuery}
      placeholder={placeholder}
      renderValue={() => <span className={value ? 'truncate' : 'truncate text-ink-4'}>{value || placeholder}</span>}
      searchPlaceholder={t('branchSelect.searchPlaceholder')}
      searchAriaLabel={t('branchSelect.searchPlaceholder')}
      emptyText={typedIssue || (loading || error ? '' : undefined)}
      footer={error
        ? <p role="alert" className="m-0 px-3.5 py-2 text-sm text-danger [overflow-wrap:anywhere]">{error}</p>
        : loading ? <p role="status" className="m-0 px-3.5 py-2 text-sm text-ink-3">{t('branchSelect.loading')}</p> : null}
      disabled={disabled}
      onOpenChange={(open) => { if (open) void load(); }}
      onValueChange={(name) => {
        const remote = branches.find((branch) => branch.name === name)?.remote ?? null;
        // Picking the saved name again, before the list says where it is, changes nothing.
        if (name !== value || remote) onChange(name || null, remote);
      }}
    />
  );
}
