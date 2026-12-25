import { useEffect, useRef, useState, type ReactNode } from 'react';

import { useTranslation } from '../../../lib/i18n';
import { fetchFactoryProjectConnections, updateFactoryProjectConnections } from '../../api';
import type { ConnectorConnection, FactoryProjectConnections } from '../../api';
import type { ProjectResource, RepositoryResource } from '../../code/resourceModels';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { accountOptions, changedBindings, repositoryLabel, RepositoryAccountField } from '../projects/ProjectConnections';

type Bindings = FactoryProjectConnections['repository_connections'];

/* The read of the Project's saved accounts. It lists each repository a GitHub
   account can serve. A 403 (a shared deployment) or a 404 (no such route or
   Project) means the dialog has no picker; any other failure offers a retry. */
type SavedRead =
  | { kind: 'loading' }
  | { kind: 'loaded'; saved: Bindings }
  | { kind: 'refused' }
  | { kind: 'failed' };

const GITHUB_KEY = 'github:';

export interface RepositoryAccounts {
  /** The picker's line under a repository's row, or null while the read hasn't listed the repository. */
  line: (resource: RepositoryResource) => ReactNode;
  /** The read's failure with Try again, or null. */
  notice: ReactNode;
  /** Each repository's picked account, by resource id. A repository the user hasn't picked for is absent. */
  picks: Bindings;
  /**
   * Saves the picks that change a saved account through the Projects view's
   * write, for the repositories `resources` still lists. False, after it
   * hands the error to `onError`, when the write fails.
   */
  save: () => Promise<boolean>;
}

/* The line under a repository's row that holds its picker. When Project
   settings opened for its repository, the line scrolls into view and its
   picker takes the keyboard focus, so a key press reaches the picker the
   link named, and then it tells `onFocused`. A picker that is off takes no
   focus. */
function RepositoryAccountLine({ resourceId, inView, onFocused, children }: {
  resourceId: string;
  inView: boolean;
  onFocused: (resourceId: string) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!inView) return;
    ref.current?.scrollIntoView?.({ block: 'nearest' });
    ref.current?.querySelector<HTMLElement>('[role="combobox"]')?.focus({ preventScroll: true });
    onFocused(resourceId);
  }, [inView, onFocused, resourceId]);
  return <div ref={ref}>{children}</div>;
}

/**
 * The Projects view's per-repository GitHub account picker for Project
 * settings. The Connections card's checked accounts are the ones a
 * repository can take, so a pick holds no account list of its own. With
 * none checked, the picker lists the user's usable GitHub accounts, and a
 * pick checks its account through `onAttach`. The pickers keep listing them
 * while every checked GitHub account is one a pick checked, and a pick that
 * moves off such an account unchecks it through `onDetach` once nothing
 * else uses it. A pick waits for the dialog's Save, which saves the project
 * first, so an account checked in the same edit is attached before the pick
 * names it.
 */
export function useRepositoryAccounts({ projectId, revision, resources, inventory, selectedConnections, disabled, inView, onAttach, onDetach, onError }: {
  /** The Project whose repositories get a picker; null reads nothing and draws none. */
  projectId: string | null;
  /** A new value reads the saved accounts again and drops the picks, as the dialog's Refresh does. */
  revision: number;
  /** The dialog's repository rows as the user edits them. */
  resources: ProjectResource[];
  /** Every account in Connect Apps and Data. */
  inventory: ConnectorConnection[];
  /** The Connections card's checked accounts, as `provider:name` keys. */
  selectedConnections: string[];
  disabled: boolean;
  /** The repository whose line scrolls into view, and whose picker takes the focus, the first time it draws in this opening. */
  inView: string | null;
  /** Checks a GitHub account the Connections card doesn't have checked, which a pick named. */
  onAttach: (name: string) => void;
  /** Unchecks a GitHub account that `onAttach` checked, once no pick and no repository uses it. */
  onDetach: (name: string) => void;
  onError: (message: string) => void;
}): RepositoryAccounts {
  const { t } = useTranslation('factory');
  const [read, setRead] = useState<SavedRead>({ kind: 'loading' });
  const [picks, setPicks] = useState<Bindings>({});
  /* The GitHub accounts a pick checked through `onAttach` since the picks were last empty. */
  const [pickChecked, setPickChecked] = useState<readonly string[]>([]);
  const [attempt, setAttempt] = useState(0);
  /* The repository whose line already took the view and the focus in this
     opening. The dialog draws its body again after a suspension, such as a
     skill opened from Team sources, and the line then leaves the focus and
     the scroll to the dialog, which puts the scroll back where the user left
     it. FactoryProjectSettingsProvider unmounts the dialog when it closes,
     so each opening starts with none. */
  const [focusedFor, setFocusedFor] = useState<string | null>(null);

  useEffect(() => {
    if (!projectId) return undefined;
    const controller = new AbortController();
    fetchFactoryProjectConnections(projectId, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setRead({ kind: 'loaded', saved: result.repository_connections });
      setPicks({});
      setPickChecked([]);
    }, (reason: unknown) => {
      if (controller.signal.aborted) return;
      const status = (reason as { status?: number } | null)?.status;
      /* A read that fails after one that succeeded keeps the accounts the earlier one returned. */
      setRead((current) => current.kind === 'loaded' ? current : { kind: status === 403 || status === 404 ? 'refused' : 'failed' });
    });
    return () => controller.abort();
  }, [projectId, revision, attempt]);

  const saved = read.kind === 'loaded' ? read.saved : null;
  const rows = saved ? resources.filter((resource): resource is RepositoryResource =>
    resource.kind === 'repository' && Object.hasOwn(saved, resource.id)) : [];
  const selected = selectedConnections.flatMap((key) =>
    key.startsWith(GITHUB_KEY) ? [{ provider: 'github' as const, name: key.slice(GITHUB_KEY.length) }] : []);
  const gitNames = selected.map((item) => item.name);
  const gitAccounts = accountOptions('github', inventory, selected);
  const attachable = gitNames.every((name) => pickChecked.includes(name));
  const pickFor = (resourceId: string) => Object.hasOwn(picks, resourceId) ? picks[resourceId] : saved?.[resourceId] ?? null;
  /* Whether a repository holds `name`, or another repository's pick names it. */
  const usedBesides = (resourceId: string, name: string) => resources.some((other) => other.kind === 'repository'
    && (other.connector_name === name || (other.id !== resourceId && pickFor(other.id) === name)));

  const line = (resource: RepositoryResource) => {
    if (!saved || !Object.hasOwn(saved, resource.id)) return null;
    const name = repositoryLabel(resource, rows);
    const picked = pickFor(resource.id);
    return <RepositoryAccountLine resourceId={resource.id} inView={inView === resource.id && focusedFor !== resource.id} onFocused={setFocusedFor}>
      <RepositoryAccountField label={t('connections.github')} name={name} account={picked}
        gitNames={gitNames} gitAccounts={gitAccounts} attachable={attachable} disabled={disabled} className="mt-3"
        onChange={(account) => {
          if (account && !gitNames.includes(account)) {
            onAttach(account);
            setPickChecked((names) => [...names, account]);
          }
          if (picked && picked !== account && pickChecked.includes(picked) && !usedBesides(resource.id, picked)) {
            onDetach(picked);
            setPickChecked((names) => names.filter((checked) => checked !== picked));
          }
          setPicks((current) => ({ ...current, [resource.id]: account }));
        }} />
    </RepositoryAccountLine>;
  };

  const notice = read.kind === 'failed' ? <Alert variant="danger" actions={
    <Button size="sm" onClick={() => {
      setRead({ kind: 'loading' });
      setAttempt((value) => value + 1);
    }}>{t('code:repositoryPicker.tryAgain')}</Button>
  }>{t('connections.loadFailed')}</Alert> : null;

  const save = async () => {
    if (!projectId || !saved) return true;
    const changes = changedBindings(saved, picks, resources);
    if (!Object.keys(changes).length) return true;
    try {
      const result = await updateFactoryProjectConnections(projectId, { repository_connections: changes });
      setRead({ kind: 'loaded', saved: result.repository_connections });
      setPicks({});
      setPickChecked([]);
      return true;
    } catch (reason) {
      onError(reason instanceof Error && reason.message ? reason.message : t('connections.saveFailed'));
      return false;
    }
  };

  return { line, notice, picks, save };
}
