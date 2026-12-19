import type { TFunction } from 'i18next';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { fetchFactoryProjectConnections, updateFactoryProjectConnections } from '../../api';
import type { ConnectorConnection, FactoryProjectConnections, FactoryProjectConnectionsPatch } from '../../api';
import { connectionUnavailable } from '../../code/developerTools';
import type { ProjectResource, RepositoryResource } from '../../code/resourceModels';
import { useConfirm } from '../../components/ConfirmModal';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import Checkbox from '../../components/ui/Checkbox';
import { Field, FieldSet } from '../../components/ui/Field';
import Input from '../../components/ui/Input';
import Select, { type SelectOption } from '../../components/ui/Select';
import { listedConnectionIdentity } from './typedShell';

type Provider = 'github' | 'linear';
type Changes = Partial<FactoryProjectConnections>;
type Draft = FactoryProjectConnectionsPatch;
type Bindings = FactoryProjectConnections['repository_connections'];

function linearAccount(connections: FactoryProjectConnections['connections']) {
  const accounts = connections.filter((item) => item.provider === 'linear');
  return accounts.length === 1 ? accounts[0].name : null;
}

/** The picks that differ from the saved accounts, for repositories `resources` still lists and the read listed. */
export function changedBindings(saved: Bindings, picks: Bindings | undefined, resources: ProjectResource[]): Bindings {
  return Object.fromEntries(Object.entries(picks ?? {}).filter(([id, name]) =>
    resources.some((row) => row.kind === 'repository' && row.id === id)
      && Object.hasOwn(saved, id) && saved[id] !== name));
}

function settingsPatch(saved: FactoryProjectConnections, draft: Draft, conditionalWrites: boolean, resources: ProjectResource[]): Draft {
  const patch: Draft = {};
  const selected = draft.connections;
  if (selected && (selected.length !== saved.connections.length || selected.some((choice) =>
    !saved.connections.some((item) => item.provider === choice.provider && item.name === choice.name)))) {
    patch.connections = selected;
  }
  const bindings = changedBindings(saved.repository_connections, draft.repository_connections, resources);
  if (Object.keys(bindings).length) patch.repository_connections = bindings;

  if (draft.linear_team !== undefined) {
    const team = draft.linear_team?.trim().toUpperCase() || null;
    const workspaceChanged = selected && linearAccount(selected) !== linearAccount(saved.connections);
    if (team !== (workspaceChanged ? null : saved.linear_team)) patch.linear_team = team;
  }
  if (conditionalWrites && (patch.connections || patch.linear_team !== undefined)) {
    patch.expected_linear_connection = draft.expected_linear_connection;
  }
  return patch;
}

export function repositoryLabel(row: RepositoryResource, rows: RepositoryResource[]) {
  const name = row.repository || row.name;
  if (!rows.some((other) => other.id !== row.id && (other.repository || other.name).toLowerCase() === name.toLowerCase())) return name;
  const remote = row.source_url ?? '';
  try {
    /* Turn a Git SCP remote into a URL so SSH, HTTPS and enterprise ports keep their host. */
    const url = new URL(remote.replace(/^(?:[^/@:]+@)?(\[[^\]]+\]|[^/:]+):(?=[^/])/, 'ssh://$1/'));
    return `${url.host}/${name}`;
  } catch {
    return `${name} (${row.id})`;
  }
}

export interface AccountOption {
  value: string;
  label: string;
  disabled: boolean;
  status?: ConnectorConnection['status'];
}

export function accountOptions(provider: Provider, inventory: ConnectorConnection[], selected: FactoryProjectConnections['connections']): AccountOption[] {
  const options: AccountOption[] = inventory.filter((item) => item.engine === provider).map((item) => ({
    value: item.name,
    label: listedConnectionIdentity(item, inventory).subtitle || item.name,
    disabled: connectionUnavailable(item),
    status: item.status,
  }));
  /* Keep a saved name visible if its account was removed from Connect Apps and Data. */
  for (const item of selected) {
    if (item.provider === provider && !options.some((option) => option.value === item.name)) {
      options.push({ value: item.name, label: item.name, disabled: true, status: 'missing' });
    }
  }
  return options;
}

/* Why a picked account can't be used, or nothing while it can. */
function unavailableHint(t: TFunction, account?: AccountOption) {
  if (!account?.disabled) return undefined;
  const status = account.status === 'needs_reconnect' ? t('code:connectors.status.reconnectNeeded') : t('code:connectors.status.notConnected');
  return t('connections.accountUnavailable', { name: account.label, status, page: t('shell:sidebar.nav.connectApps') });
}

/**
 * One repository's GitHub account picker: the Project's GitHub accounts, an
 * empty choice that names what a launch uses when none is picked, and the
 * warning look while two or more accounts leave the repository without one.
 * With `attachable`, it lists the user's usable accounts instead, and the
 * caller attaches the one picked; with no GitHub account on the Project yet,
 * the picker keeps the warning look until a pick. The Projects view's
 * Connections card and Factory's Project settings both draw it.
 */
export function RepositoryAccountField({ label, name, account, gitNames, gitAccounts, attachable, disabled, className, onChange }: {
  label: ReactNode;
  /** The repository's name, which names the picker. */
  name: string;
  /** The account picked for the repository; null or undefined for none. */
  account: string | null | undefined;
  /** The Project's GitHub account names. */
  gitNames: string[];
  /** The GitHub accounts as accountOptions lists them. */
  gitAccounts: AccountOption[];
  /** Offers the usable `gitAccounts` in place of the Project's own, and `onChange` attaches the one picked. */
  attachable?: boolean;
  disabled?: boolean;
  className?: string;
  onChange: (account: string | null) => void;
}) {
  const { t } = useTranslation('factory');
  const projectAccounts = gitAccounts.filter((option) => gitNames.includes(option.value));
  const offered = attachable ? gitAccounts.filter((option) => !option.disabled) : [];
  const choices = offered.length ? offered : projectAccounts;
  /* With no account on the Project, a launch has none to fall back on. */
  const unset = !gitNames.length && offered.length > 0;
  const ambiguous = !account && (gitNames.length > 1 || unset);
  let empty = { value: '', label: t('connections.none') };
  if (gitNames.length === 1) {
    const only = projectAccounts[0];
    empty = { value: '', label: only.disabled ? only.label : t('connections.useAccount', { name: only.label }) };
  }
  if (gitNames.length > 1 || unset) empty = { value: '', label: t('connections.pickGitHub') };
  const options: SelectOption[] = [empty, ...choices];
  if (account && !choices.some((option) => option.value === account)) options.push({ value: account, label: account, disabled: true });
  let effectiveAccount = gitNames.length === 1 ? projectAccounts[0] : undefined;
  if (account) {
    effectiveAccount = gitAccounts.find((option) => option.value === account)
      ?? { label: account, value: account, status: 'missing', disabled: true };
  }
  return <Field label={label} help={unavailableHint(t, effectiveAccount)} className={className}>
    <Select size="sm" value={account ?? ''} ariaLabel={name} placeholder={empty.label} disabled={disabled || (!account && !choices.length)}
      className={ambiguous ? 'border-warning [&_[data-placeholder]]:text-warning-text' : undefined}
      options={options}
      onValueChange={(value) => onChange(value || null)} />
  </Field>;
}

export function ProjectConnections({ projectId, inventory, resources, revision, conditionalWrites, onRetryVersion, onSavingChange, onOpenApps }: {
  projectId: string;
  inventory: ConnectorConnection[];
  resources: ProjectResource[];
  revision: number;
  conditionalWrites: boolean;
  onRetryVersion?: () => void;
  onSavingChange?: (saving: boolean) => void;
  onOpenApps: () => void;
}) {
  const { t } = useTranslation('factory');
  const [confirm, confirmation] = useConfirm();
  const [saved, setSaved] = useState<FactoryProjectConnections | null>(null);
  const [changes, setChanges] = useState<Draft>({});
  const [readError, setReadError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const [draftConditionalWrites, setDraftConditionalWrites] = useState(conditionalWrites);
  if (draftConditionalWrites !== conditionalWrites) {
    // Account and team edits require a new selection when the write contract changes.
    setDraftConditionalWrites(conditionalWrites);
    setChanges({ repository_connections: changes.repository_connections });
    setSaveError('');
  }

  useEffect(() => {
    const controller = new AbortController();
    fetchFactoryProjectConnections(projectId, controller.signal).then((result) => {
      if (!controller.signal.aborted) {
        setSaved(result);
        setChanges((current) => {
          if (!current.repository_connections) return current;
          const accounts = current.connections ?? result.connections;
          const bindings = Object.entries(current.repository_connections).filter(([id, name]) =>
            Object.hasOwn(result.repository_connections, id) && (!name || accounts.some((item) => item.provider === 'github' && item.name === name)));
          return { ...current, repository_connections: Object.fromEntries(bindings) };
        });
        setReadError('');
      }
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setReadError(error instanceof Error ? error.message : t('connections.loadFailed'));
    });
    return () => controller.abort();
  }, [projectId, revision, retry, conditionalWrites, t]);

  const readFailure = readError && <div className="grid gap-2">
    <Alert variant="danger">{readError}</Alert>
    <Button size="sm" onClick={() => setRetry((value) => value + 1)}>{t('code:repositoryPicker.tryAgain')}</Button>
  </div>;
  if (!saved) {
    return readFailure || <span role="status" className="text-sm text-ink-3">{t('shell:loadStatus.loading', { what: t('connections.title') })}</span>;
  }

  const patch = settingsPatch(saved, changes, conditionalWrites, resources);
  const dirty = Object.keys(patch).length > 0;
  const selected = changes.connections ?? saved.connections;
  const assignments = { ...saved.repository_connections, ...changes.repository_connections };
  const gitNames = selected.filter((item) => item.provider === 'github').map((item) => item.name);
  const gitAccounts = accountOptions('github', inventory, selected);
  const linearNames = selected.filter((item) => item.provider === 'linear').map((item) => item.name);
  const linearOptions = accountOptions('linear', inventory, selected);
  const rows = resources.filter((resource): resource is RepositoryResource =>
    resource.kind === 'repository' && Object.hasOwn(saved.repository_connections, resource.id));
  const noAccount = { value: '', label: t('connections.none') };
  const appsPage = t('shell:sidebar.nav.connectApps');
  const savedTeam = linearAccount(selected) === linearAccount(saved.connections) ? saved.linear_team : null;
  const selectedTeam = changes.linear_team === undefined ? savedTeam : changes.linear_team;
  const linearHint = linearNames.length === 1 ? unavailableHint(t, linearOptions.find((option) => option.value === linearNames[0])) : undefined;
  const edit = (fields: Changes) => {
    setSaveError('');
    setChanges((current) => {
      const next = { ...current, ...fields };
      if ((fields.connections || fields.linear_team !== undefined) && patch.expected_linear_connection === undefined) {
        next.expected_linear_connection = linearAccount(saved.connections);
      }
      const pending = settingsPatch(saved, next, conditionalWrites, resources);
      /* Keep what the user is typing until Save, but release values restored to the
         saved baseline so a later refresh can show another editor's changes. */
      if (pending.linear_team !== undefined) pending.linear_team = next.linear_team;
      return pending;
    });
  };
  const save = async () => {
    setSaving(true);
    onSavingChange?.(true);
    setSaveError('');
    try {
      const updated = await updateFactoryProjectConnections(projectId, patch);
      setSaved(updated);
      setChanges({});
    } catch (error) {
      const status = (error as { status?: number })?.status;
      if (status === 409 || status === 422) onRetryVersion?.();
      if (status === 409) {
        setChanges((current) => ({ repository_connections: current.repository_connections }));
        setSaveError(t('connections.workspaceChanged'));
        setRetry((value) => value + 1);
      } else {
        setSaveError(error instanceof Error ? error.message : t('connections.saveFailed'));
      }
    } finally {
      setSaving(false);
      onSavingChange?.(false);
    }
  };

  return <div className="grid gap-4 pt-2">
    {readFailure}
    <FieldSet legend={t('connections.github')}>
      <p className="m-0 mb-2 text-xs text-ink-3">{t('connections.fromApps', { page: appsPage })}</p>
      <div className="grid gap-2">
        {gitAccounts.length === 0 && <span className="text-sm text-ink-3">{noAccount.label}</span>}
        {gitAccounts.map((account) => {
          const checked = gitNames.includes(account.value);
          const bound = Object.values(assignments).includes(account.value);
          return <label key={account.value} className="flex items-center gap-2 text-sm text-ink-2">
            <Checkbox size="sm" checked={checked}
              disabled={saving || (checked ? bound : account.disabled)}
              onCheckedChange={(use) => edit({ connections: use
                ? [...selected, { provider: 'github', name: account.value }]
                : selected.filter((item) => item.provider !== 'github' || item.name !== account.value) })} />
            <span className="break-all">{account.label}</span>
          </label>;
        })}
      </div>
      {rows.map((resource) => {
        const name = repositoryLabel(resource, rows);
        return <RepositoryAccountField key={resource.id} label={name} name={name} account={assignments[resource.id]}
          gitNames={gitNames} gitAccounts={gitAccounts} disabled={saving} className="mt-3"
          onChange={(account) => edit({ repository_connections: { ...changes.repository_connections, [resource.id]: account } })} />;
      })}
    </FieldSet>
    <FieldSet legend={t('connections.linear')}>
      <p className="m-0 mb-2 text-xs text-ink-3">{t('connections.fromApps', { page: appsPage })}</p>
      <Select size="sm" value={linearNames.length > 1 ? undefined : (linearNames[0] ?? '')} ariaLabel={t('connections.linear')} disabled={saving || !conditionalWrites}
        placeholder={linearNames.length > 1 ? t('connections.pickLinear') : noAccount.label}
        options={[noAccount, ...linearOptions]}
        onValueChange={(name) => {
          const connections = selected.filter((item) => item.provider !== 'linear');
          if (name) connections.push({ provider: 'linear', name });
          edit({ connections, linear_team: undefined });
        }} />
      {linearHint && <p className="text-xs text-ink-3">{linearHint}</p>}
      {!conditionalWrites && <div className="flex items-center gap-2">
        <p className="text-xs text-ink-3">{t('connections.updateSidecar')}</p>
        {onRetryVersion && <Button size="sm" variant="subtle" onClick={onRetryVersion}>{t('code:repositoryPicker.tryAgain')}</Button>}
      </div>}
      <Field className="mt-3" label={t('connections.linearTeam')} help={t('connections.teamHelp')}>
        <Input size="sm" value={selectedTeam ?? ''} disabled={saving || !conditionalWrites || linearNames.length !== 1} spellCheck={false}
          onChange={(value) => edit({ linear_team: value || null })} />
      </Field>
    </FieldSet>
    <button type="button" disabled={saving} onClick={async () => {
      if (dirty && !await confirm({ title: t('connections.discardBeforeApps', { page: appsPage }), confirmLabel: t('code:personalSkill.discard.confirm') })) return;
      onOpenApps();
    }} className="w-fit cursor-pointer border-0 bg-transparent p-0 text-left text-sm text-accent hover:underline">
      {t('connections.openApps', { page: appsPage })}
    </button>
    {saveError && <Alert variant="danger">{saveError}</Alert>}
    <div className="flex gap-2">
      <Button size="sm" variant="primary" onClick={save} disabled={saving || !dirty}>{t('code:projectSettings.save')}</Button>
      {dirty && <Button size="sm" variant="subtle" disabled={saving} onClick={() => {
        setChanges({}); setSaveError('');
      }}>{t('code:projectSettings.cancel')}</Button>}
    </div>
    {confirmation}
  </div>;
}
