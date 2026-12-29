import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import Ico from '../components/Icons';
import Button from '../components/ui/Button';
import { Collapsible } from '../components/ui/Collapsible';
import { FieldSet } from '../components/ui/Field';
import Input from '../components/ui/Input';
import Tooltip from '../components/ui/Tooltip';
import type { ConnectorConnection } from '../api';
import { BaseBranchSelect } from './BaseBranchSelect';
import { RepositoryPicker, repositoryKey } from './RepositoryPicker';
import { RepositoryFolderImport, type RepositoryFolderImportProps } from '../factory/projectSettings/RepositoryFolderImport';
import { host } from '../../platform/host';
import {
  codingApi,
  type CodeComputer,
  type ProjectCommand,
  type ProjectResource,
  type RepositoryResource,
  type ResourceAvailability,
  type GitHubRepository,
} from './api';
import { useTranslation } from '../../lib/i18n';
import { formatCommandLine, parseCommandLine } from './commandLine';


function resourceId(value: string): string {
  const stem = value.replace(/[\\/]+$/, '').replace(/\.git$/i, '').split(/[\\/]/).filter(Boolean).at(-1) || 'resource';
  const slug = stem.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'resource';
  return `${slug}-${crypto.randomUUID().slice(0, 8)}`;
}


export function resourceLocation(resource: ProjectResource): string {
  return resource.kind === 'repository'
    ? resource.source_url || resource.local_path || resource.name
    : resource.path;
}


/* Factory starts an agent only on a checkout on this computer. With it, the
   editor clones a repository added by URL into a folder the user picks, an
   open row names its folder, and a checkout of a listed URL fills that row. A
   GitHub pick clones through its account. A clone takes seconds to minutes,
   and the editor may unmount meanwhile, so it hands each result to the host's
   `updateResources`, which applies it to the rows as they stand when the clone
   ends. Without it, as in Code mode, a URL row clones later on any computer. */
export interface CheckoutRequired {
  updateResources: (change: (current: ProjectResource[]) => ProjectResource[]) => void;
}

/* The clone the editor is running: its request id, which also names it to
   the stop route, and the repository's name. */
interface RunningClone {
  id: string;
  name: string;
}


/* What a GitHub pick records on its row: the repository, and the account a
   clone goes through. */
function pickedRepository(repository: GitHubRepository): Pick<RepositoryResource, 'provider' | 'repository' | 'connector_name' | 'use_connector_for_clone'> {
  return { provider: 'github', repository: repository.full_name, connector_name: repository.connection_name, use_connector_for_clone: true };
}


/* The rows once a clone lands. The clone fills the row `listedId` names, a
   row of the same repository with no checkout yet, keeping its id, commands,
   account and base branch. Otherwise it joins the list, with a GitHub pick's
   repository and account. */
function withClone(current: ProjectResource[], cloned: ProjectResource, listedId: string | undefined, repository?: GitHubRepository): ProjectResource[] {
  const row = current.find((item) => item.id === listedId);
  if (row?.kind === 'repository' && cloned.kind === 'repository') {
    return current.map((item) => item === row
      ? { ...row, local_path: cloned.local_path, computer_id: cloned.computer_id, default_branch: row.default_branch || cloned.default_branch || null }
      : item);
  }
  return [...current, cloned.kind === 'repository' && repository
    ? { ...cloned, ...pickedRepository(repository), default_branch: cloned.default_branch || repository.default_branch || null }
    : cloned];
}


function repositoryName(url: string): string {
  return url.replace(/[\\/]+$/, '').replace(/\.git$/i, '').split(/[/:]/).filter(Boolean).at(-1) || 'Repository';
}


type CommandPhase = ProjectCommand['phase'];

function commandValue(commands: ProjectCommand[], phase: CommandPhase): string {
  return formatCommandLine(commands.find((item) => item.phase === phase)?.argv || []);
}

// Preserve additional commands in imported resources. The editor changes only
// the first command in a phase and only when the user edited that field.
export function applyCommandDrafts(resources: ProjectResource[], drafts: Record<string, string>): ProjectResource[] {
  return resources.map((resource) => {
    const commands = [...resource.commands];
    for (const phase of ['setup', 'validate', 'run'] as const) {
      const value = drafts[`${resource.id}:${phase}`];
      if (value === undefined) continue;
      const index = commands.findIndex((entry) => entry.phase === phase);
      const previous = commands[index];
      if (previous && value === formatCommandLine(previous.argv)) continue;
      if (!value.trim()) {
        if (index >= 0) commands.splice(index, 1);
      } else {
        const argv = parseCommandLine(value);
        if (previous) commands[index] = { ...previous, argv };
        else commands.push({ id: `${resource.id}-${phase}`, phase, label: { setup: 'Set up', validate: 'Validate', run: 'Run' }[phase], argv });
      }
    }
    return { ...resource, commands };
  });
}


export function ProjectResourcesEditor({
  resources,
  computers,
  availability,
  commandDrafts,
  disabled,
  onChange,
  onCommandChange,
  onFirstResource,
  onError,
  connections,
  onRepositoryConnection,
  onOpenConnectors,
  allowMultiple = true,
  savedResourceCount = 0,
  resourceLimit = 24, // Older sidecars omit their capacity.
  title,
  checkout,
  baseBranchPlaceholder,
  onBusyChange,
  repositoryLine,
  repositoryImport,
}: {
  resources: ProjectResource[];
  computers: CodeComputer[];
  availability: ResourceAvailability[];
  commandDrafts: Record<string, string>;
  disabled?: boolean;
  onChange: (resources: ProjectResource[]) => void;
  onCommandChange: (resourceId: string, phase: CommandPhase, value: string) => void;
  onFirstResource?: (name: string) => void;
  onError: (message: string) => void;
  connections: ConnectorConnection[];
  onRepositoryConnection?: (name: string) => void;
  onOpenConnectors?: () => void;
  title?: ReactNode;
  // Creating a project takes one source; more are added from Project settings.
  allowMultiple?: boolean;
  savedResourceCount?: number;
  resourceLimit?: number;
  checkout?: CheckoutRequired;
  /** Given where every repository needs a base branch. Without it, none means the repository's own default. */
  baseBranchPlaceholder?: string;
  // Tells the host a clone is under way, from its folder pick to its answer, so it can hold Save and dismissal until the row lands.
  onBusyChange?: (busy: boolean) => void;
  /* A line under a repository's row that stays shown while the row is
     closed, such as Factory's GitHub account picker; null draws none. */
  repositoryLine?: (resource: RepositoryResource) => ReactNode;
  repositoryImport?: RepositoryFolderImportProps;
}) {
  const { t } = useTranslation('code');
  const { t: tFactory } = useTranslation('factory');
  const [repositoryOpen, setRepositoryOpen] = useState(false);
  const repositoryTrigger = useRef<HTMLButtonElement>(null);
  // The trigger swaps from the empty-state choice to "Add repository" once a
  // source exists, so focus returns after render to whichever one is mounted.
  const focusTrigger = useRef(false);
  useEffect(() => {
    if (repositoryOpen || !focusTrigger.current) return;
    repositoryTrigger.current?.focus();
    focusTrigger.current = false;
  }, [repositoryOpen]);
  const [adding, setAdding] = useState(false);
  /* A clone holds the editor from the click that starts it, through the
     folder pick, to its answer. The ref turns away a second click that lands
     before the held state renders. */
  const cloneHeld = useRef(false);
  const [cloneHolding, setCloneHolding] = useState(false);
  const [cloning, setCloning] = useState<RunningClone | null>(null);
  const [stopping, setStopping] = useState(false);
  const stopRequested = useRef<string | null>(null);
  const [stoppedName, setStoppedName] = useState<string | null>(null);
  const busy = !!disabled || cloneHolding;
  const [commandsOpen, setCommandsOpen] = useState<Set<string>>(() => new Set());
  const computersById = useMemo(() => new Map(computers.map((computer) => [computer.id, computer])), [computers]);
  const availabilityById = useMemo(() => new Map(availability.map((item) => [item.resource_id, item])), [availability]);
  const saveRemovalsFirst = savedResourceCount > resourceLimit && resources.length < resourceLimit;
  const addingDisabled = busy || saveRemovalsFirst;

  const addFromComputer = async () => {
    setStoppedName(null);
    try {
      const result = await host.pickCodeFolder();
      if (!result.ok || !result.path) {
        if (!result.cancelled) onError(result.reason || t('projectResources.errors.chooseFolder'));
        return;
      }
      const picked = result.path.toLowerCase();
      if (resources.some((item) => resourceLocation(item).toLowerCase() === picked
        || (item.kind === 'repository' && item.local_path?.toLowerCase() === picked))) {
        onError(t('projectResources.errors.duplicateResource'));
        return;
      }
      const name = result.path.split(/[\\/]/).filter(Boolean).at(-1) || 'Folder';
      setAdding(true);
      const resource = await codingApi.resolveLocalResource({
        id: resourceId(result.path), name, path: result.path, base_branch: null, commands: [],
      });
      const origin = checkout && resource.kind === 'repository' ? resource.source_url : null;
      const listed = origin ? resources.find((item) => item.kind === 'repository'
        && !!item.source_url && repositoryKey(item.source_url) === repositoryKey(origin)) : undefined;
      if (listed?.kind === 'repository' && listed.local_path) {
        onError(t('projectResources.errors.duplicateRepository'));
        return;
      }
      if (listed && resource.kind === 'repository') {
        onChange(resources.map((item) => item.id === listed.id && item.kind === 'repository'
          ? { ...item, local_path: resource.local_path, computer_id: resource.computer_id }
          : item));
        onError('');
        return;
      }
      onChange([...resources, resource]);
      if (!resources.length) onFirstResource?.(name);
      onError('');
    } catch (reason) {
      onError(reason instanceof Error && reason.message ? reason.message : t('projectResources.errors.inspectFolder'));
    } finally {
      setAdding(false);
    }
  };

  const closeRepositoryPicker = () => {
    focusTrigger.current = true;
    setRepositoryOpen(false);
  };

  const holdForClone = (held: boolean) => {
    cloneHeld.current = held;
    setCloneHolding(held);
    onBusyChange?.(held);
  };

  // Clone into a new folder inside one the user picks; null when nothing was cloned.
  const cloneIntoFolder = async (url: string, name: string, connectorName: string | null): Promise<ProjectResource | null> => {
    if (cloneHeld.current) return null;
    holdForClone(true);
    stopRequested.current = null;
    setStoppedName(null);
    const id = resourceId(url);
    try {
      const folder = await host.pickCodeFolder({
        title: tFactory('repositories.clone.pickTitle', { name }),
        buttonLabel: tFactory('repositories.clone.pickButton'),
        message: tFactory('repositories.clone.pickMessage', { name }),
        parent: true,
      });
      if (!folder.ok || !folder.path) {
        if (!folder.cancelled) onError(folder.reason || t('projectResources.errors.chooseFolder'));
        return null;
      }
      setCloning({ id, name });
      onError('');
      return await codingApi.cloneResource({
        id,
        source_url: url,
        parent_path: folder.path,
        ...(connectorName ? { connector_name: connectorName } : {}),
      });
    } catch (reason) {
      // A stopped clone's request fails too; that is the stop the user asked for.
      if (stopRequested.current === id) setStoppedName(name);
      else onError(reason instanceof Error && reason.message ? reason.message : tFactory('repositories.clone.failed', { name }));
      return null;
    } finally {
      stopRequested.current = null;
      setCloning(null);
      holdForClone(false);
    }
  };

  const stopClone = async (clone: RunningClone) => {
    stopRequested.current = clone.id;
    setStopping(true);
    try {
      const answer = await codingApi.stopClone(clone.id);
      // Nothing was running under that id: the clone's own answer stands.
      if (!answer.stopped && stopRequested.current === clone.id) stopRequested.current = null;
    } catch (reason) {
      if (stopRequested.current === clone.id) stopRequested.current = null;
      onError(reason instanceof Error && reason.message ? reason.message : tFactory('repositories.clone.stopFailed', { name: clone.name }));
    } finally {
      setStopping(false);
    }
  };

  const addRepository = async (value: string, repository?: GitHubRepository) => {
    const url = value.trim();
    if (!/^(https:\/\/|ssh:\/\/|git@)[^\s]+$/i.test(url)) {
      onError(t('projectResources.errors.invalidUrl', { example: 'https://github.com/org/repository.git' }));
      return;
    }
    const listed = resources.find((item): item is RepositoryResource => item.kind === 'repository'
      && !!item.source_url && repositoryKey(item.source_url) === repositoryKey(url));
    if (listed && (!checkout || listed.local_path)) {
      onError(t('projectResources.errors.duplicateRepository'));
      return;
    }
    const name = repositoryName(url);
    if (checkout) {
      /* A GitHub pick clones through the account picked; a typed URL that
         fills a listed row clones through the account that row holds. */
      const connectorName = repository?.connection_name
        ?? (listed?.use_connector_for_clone ? listed.connector_name ?? null : null);
      const cloned = await cloneIntoFolder(url, name, connectorName);
      if (!cloned) return;
      checkout.updateResources((current) => withClone(current, cloned, listed?.id, repository));
    } else {
      onChange([...resources, {
        kind: 'repository',
        id: resourceId(url),
        name,
        source_url: url,
        local_path: null,
        computer_id: null,
        default_branch: repository?.default_branch || null,
        ...(repository ? pickedRepository(repository) : {}),
        checkout_strategy: 'clone',
        commands: [],
      }]);
    }
    if (repository) onRepositoryConnection?.(repository.connection_name);
    if (!resources.length) onFirstResource?.(name);
    closeRepositoryPicker();
    onError('');
  };

  const updateRepository = (id: string, values: Partial<RepositoryResource>) => {
    onChange(resources.map((resource) => resource.id === id && resource.kind === 'repository'
      ? { ...resource, ...values }
      : resource));
  };

  const toggleCommands = (id: string) => setCommandsOpen((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const importTrigger = useRef<HTMLButtonElement>(null);
  const restoreImportFocus = useRef(false);
  useEffect(() => {
    if (!resources.length || !restoreImportFocus.current) return;
    // The empty picker unmounts with its dialog. Let its focus trap finish returning focus first.
    const frame = requestAnimationFrame(() => {
      importTrigger.current?.focus();
      restoreImportFocus.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, [resources.length]);
  const importButton = repositoryImport && <RepositoryFolderImport key={repositoryImport.projectId} {...repositoryImport}
    resources={resources} resourceLimit={resourceLimit} savedResourceCount={savedResourceCount}
    triggerRef={importTrigger} onImported={project => {
      restoreImportFocus.current = resources.length === 0;
      repositoryImport.onImported(project);
    }} disabled={addingDisabled || adding} />;
  const repositoryForm = repositoryOpen && (
    <RepositoryPicker connections={connections} disabled={busy}
      existingUrls={resources.flatMap((resource) => resource.kind === 'repository' && resource.source_url ? [resource.source_url] : [])}
      onChoose={(repository) => void addRepository(repository.clone_url, repository)} onAddUrl={(url) => void addRepository(url)}
      onOpenConnectors={onOpenConnectors} onClose={closeRepositoryPicker} />
  );

  return (
    <FieldSet legend={title ?? t('projectResources.title')}>

      {resources.length ? (
        <div className="code-project-list">
          {resources.map((resource) => {
            const state = availabilityById.get(resource.id);
            const owner = resource.computer_id ? computersById.get(resource.computer_id) : undefined;
            const ownerName = owner?.name || resource.computer_id;
            const portable = resource.kind === 'repository' && !!resource.source_url;
            const location = resourceLocation(resource);
            const offline = state?.status === 'offline' || (!state && !portable && owner?.status === 'offline');
            const status = offline
              ? (ownerName ? t('projectResources.status.offline', { computer: ownerName }) : t('projectResources.status.computerOffline'))
              : portable
                ? t('projectResources.status.anyComputer')
                : (ownerName ? t('projectResources.status.only', { computer: ownerName }) : t('projectResources.status.onlyThisComputer'));
            const commandsVisible = commandsOpen.has(resource.id);
            const phases = (['setup', 'validate', 'run'] as const).filter((phase) => (commandDrafts[`${resource.id}:${phase}`] ?? commandValue(resource.commands, phase)).trim());
            const commandsSummary = [resource.kind === 'repository' ? resource.default_branch : '', ...phases].filter(Boolean).join(' · ');
            const line = resource.kind === 'repository' ? repositoryLine?.(resource) : null;
            return (
              <div className="code-project-resource" key={resource.id}>
                {/* The row itself discloses the source's base branch and commands;
                    the remove control and the repository's line sit beside it,
                    outside the trigger, since a button can't hold another. */}
                <Collapsible
                  open={commandsVisible}
                  onOpenChange={() => toggleCommands(resource.id)}
                  disabled={busy}
                  triggerClassName="code-project-resource__row"
                  panelClassName="code-project-resource__commands"
                  title={(
                    <span className="code-project-resource__main">
                      <span className="code-project-resource__icon" aria-hidden="true">
                        {resource.kind === 'repository' ? Ico.code(16) : Ico.folder(16)}
                      </span>
                      <span className="code-project-resource__identity">
                        <strong>{resource.name}</strong>
                        <code title={location}>{location}</code>
                      </span>
                      {commandsSummary && <span className="code-project-resource__summary">{commandsSummary}</span>}
                      <span className={`code-project-resource__availability${offline ? ' is-offline' : ''}`}>
                        {status}
                      </span>
                    </span>
                  )}
                >
                    {checkout && resource.kind === 'repository' && resource.local_path && (
                      <div className="code-project-resource__field">
                        <span>{tFactory('repositories.checkoutFolder')}</span>
                        <code className="break-all">{resource.local_path}</code>
                      </div>
                    )}
                    {resource.kind === 'repository' && (
                      <div className="code-project-resource__field">
                        <span>{t('projectResources.baseBranch')}</span>
                        <BaseBranchSelect
                          // Another source has other branches, so its picker starts over.
                          key={`${resource.source_url}|${resource.local_path}`}
                          resource={resource}
                          required={baseBranchPlaceholder !== undefined}
                          placeholder={baseBranchPlaceholder ?? t('projectResources.baseBranchPlaceholder')}
                          disabled={busy}
                          onChange={(branch, remote) => updateRepository(resource.id, {
                            default_branch: branch,
                            ...((remote || resource.default_branch_remote) && { default_branch_remote: remote }),
                          })}
                        />
                      </div>
                    )}
                    <span className="code-project-resource__commands-label">{t('projectResources.commands')} <span className="code-project-optional">{t('projectResources.optional')}</span></span>
                    <label>
                      <span>{t('projectResources.setup')}</span>
                      <Input size="sm" variant="mono" aria-label={t('projectResources.setupAriaLabel')} value={commandDrafts[`${resource.id}:setup`] ?? commandValue(resource.commands, 'setup')} onChange={(value) => onCommandChange(resource.id, 'setup', value)} placeholder="npm install" />
                    </label>
                    <label>
                      <span>{t('projectResources.validate')}</span>
                      <Input size="sm" variant="mono" aria-label={t('projectResources.validateAriaLabel')} value={commandDrafts[`${resource.id}:validate`] ?? commandValue(resource.commands, 'validate')} onChange={(value) => onCommandChange(resource.id, 'validate', value)} placeholder="npm test" />
                    </label>
                    <label>
                      <span>{t('projectResources.run')}</span>
                      <Input size="sm" variant="mono" aria-label={t('projectResources.runAriaLabel')} value={commandDrafts[`${resource.id}:run`] ?? commandValue(resource.commands, 'run')} onChange={(value) => onCommandChange(resource.id, 'run', value)} placeholder="npm run dev" />
                    </label>
                </Collapsible>
                {line && <div className="code-project-resource__line">{line}</div>}
                <Tooltip content={t('projectResources.remove')}>
                  <Button icon size="sm" variant="subtle" className="code-project-resource__remove" disabled={busy} aria-label={t('projectResources.removeAriaLabel', { name: resource.name })} onClick={() => {
                    onChange(resources.filter((item) => item.id !== resource.id));
                  }}>{Ico.close(12)}</Button>
                </Tooltip>
              </div>
            );
          })}
          {allowMultiple && (resources.length < resourceLimit || importButton) && <div className="code-project-list__actions flex-wrap empty:hidden">
            {resources.length < resourceLimit && <>
              <Button size="sm" variant="subtle" disabled={addingDisabled || adding} onClick={() => void addFromComputer()}>
                {Ico.folder(14)} {adding ? t('projectResources.adding') : t('projectResources.addFolder')}
              </Button>
              <Button ref={repositoryTrigger} size="sm" variant="subtle" disabled={addingDisabled} aria-expanded={repositoryOpen} onClick={() => setRepositoryOpen((value) => !value)}>
                {Ico.plus(14)} {t('projectResources.addRepository')}
              </Button>
            </>}
            {importButton}
          </div>}
        </div>
      ) : (
        <div className="code-project-choices">
          <button type="button" className="code-project-choice" disabled={addingDisabled || adding} onClick={() => void addFromComputer()}>
            <span className="code-project-choice__icon" aria-hidden="true">{Ico.folder(16)}</span>
            <span><strong>{adding ? t('projectResources.adding') : t('projectResources.chooseFolder')}</strong><small>{t('projectResources.runsOnThisComputer')}</small></span>
          </button>
          <button ref={repositoryTrigger} type="button" className="code-project-choice" disabled={addingDisabled} aria-expanded={repositoryOpen} onClick={() => setRepositoryOpen((value) => !value)}>
            <span className="code-project-choice__icon" aria-hidden="true">{Ico.code(16)}</span>
            <span><strong>{t('projectResources.cloneRepository')}</strong><small>{t('projectResources.runsOnAnyComputer')}</small></span>
          </button>
          {importButton}
        </div>
      )}

      {cloning && (
        <div className="code-project-clone">
          <p role="status">{tFactory('repositories.clone.cloning', { name: cloning.name })}</p>
          <Button size="sm" variant="subtle" disabled={stopping} onClick={() => void stopClone(cloning)}>{t('composer.stop')}</Button>
        </div>
      )}
      {stoppedName && <p role="status">{tFactory('repositories.clone.stopped', { name: stoppedName })}</p>}
      {saveRemovalsFirst && <p role="status">{t('projectMerge.saveRemovalsFirst')}</p>}
      {!saveRemovalsFirst && resources.length < resourceLimit && repositoryForm}
    </FieldSet>
  );
}
