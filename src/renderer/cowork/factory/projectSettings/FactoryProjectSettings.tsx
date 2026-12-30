import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';

import type { WorkKind } from '../../../../shared/factory-contract';
import type { ConnectorConnection } from '../../api';
import { codingApi } from '../../code/api';
import { ProjectSettingsModal } from '../../code/ProjectSettingsModal';
import { useCodeProjects } from '../../code/useCodeProjects';
import { SkillScopeContext } from '../../code/useSkillLibrary';
import Alert from '../../components/ui/Alert';
import { Modal, ModalBody, ModalHeader } from '../../components/ui/Modal';
import type { ModelPickerMeta, ModelPickerSource } from '../../lib/modelPickerOptions';
import { useTranslation } from '../../../lib/i18n';
import {
  ClaudeTrustAfterSettings, useClaudeTrustTargetKeys, type ClaudeTrustAfterSettingsAsk,
} from '../projects/ClaudeTrustAfterSettings';
import { FactorySkillDialog } from '../skills/FactorySkillView';
import type { SkillsLibraryRequestOptions } from '../skills/skillsLibraryRequest';

/* What the dialog reads from the app, the same values App hands CodeView for
   its own Project settings, and App's openers for the pages the dialog's
   Connections and Skills buttons lead to. */
export interface FactoryProjectSettingsSources {
  connections: ConnectorConnection[];
  defaultEngineId: string;
  defaultModel: string;
  models: ModelPickerSource[];
  modelMeta: ModelPickerMeta;
  skillScopeKey: string;
  onOpenBackendSettings?: () => void;
  onOpenConnectors: () => void;
  /** Opens Cowork's Skills page, on the skill with this label when one is
   *  given, and with its Adapt dialog open when `adapt` asks. */
  onOpenSkills: (label?: string, options?: SkillsLibraryRequestOptions) => void;
  onOpenProjectKinds?: (projectId: string | null, focusKind?: WorkKind) => void;
  /** Closes Settings and shows Factory. The skill view waits while either
   *  covers it (App's `suspended`), so opening a skill from Settings' Kinds
   *  of work calls this first. */
  onShowFactory?: () => void;
}

export interface OpenFactorySkillOptions {
  /** The Project whose winning skill the view names, or null for the one a
   *  new Project gets. */
  projectId: string | null;
  /** Where the view shows: Factory, which it brings forward, unless the
   *  Project settings it opens from show in Cowork. */
  workspace?: ProjectSettingsWorkspace;
}

/** Opens a Factory skill, by its bare name, in Factory's read-only view. */
export type OpenFactorySkill = (slug: string, options: OpenFactorySkillOptions) => void;

/** The workspace Project settings shows in: Factory's views open it in
 *  Factory, and Cowork's project page opens it in Cowork. */
export type ProjectSettingsWorkspace = 'factory' | 'cowork';

export interface OpenProjectSettingsOptions {
  /** Where it shows; Factory when not given. */
  workspace?: ProjectSettingsWorkspace;
  /** Called once the dialog closes, or another opening replaces it, so the
   *  view that opened it can read the project again. */
  onClose?: () => void;
  /** A repository resource's id: its GitHub account picker scrolls into view and takes the focus. */
  repositoryId?: string;
  /** A group of the settings that scrolls into view: `skills`, where Team
   *  sources apply a commit. */
  section?: 'skills';
  /** Closes Settings and brings Factory forward first (onShowFactory), as a
   *  skill opened from Settings' Kinds of work does. Settings covers Project
   *  settings, so a view inside Settings passes it. The settings then show
   *  in Factory, so it goes with no `workspace`. */
  showFactory?: boolean;
}

interface FactoryProjectSettingsOpeners {
  openBackendSettings?: () => void;
  openProjectKinds?: FactoryProjectSettingsSources['onOpenProjectKinds'];
  openProjectSettings: (projectId: string, options?: OpenProjectSettingsOptions) => void;
  openSkill: OpenFactorySkill;
  openSkillsLibrary: () => void;
}

/* One project's open settings: the repository whose account picker opens in
   view, and who to tell when they close. */
interface OpenSettings {
  projectId: string;
  repositoryId: string | null;
  section: 'skills' | null;
  onClose?: () => void;
}

const WORKSPACES: readonly ProjectSettingsWorkspace[] = ['cowork', 'factory'];
const NO_SETTINGS: Record<ProjectSettingsWorkspace, OpenSettings | null> = { cowork: null, factory: null };

const OpenProjectSettingsContext = createContext<FactoryProjectSettingsOpeners | null>(null);

/* A skill open read only, and the project whose layers it shows; null
   shows what a new Project gets. */
interface OpenSkill {
  label: string;
  projectId: string | null;
  workspace: ProjectSettingsWorkspace;
}

/* Holds which project each workspace has open and draws its Project
   settings, and the read-only view of a skill picked there or in Settings'
   Kinds of work. App mounts one at its root, so a Factory view opens either
   with one call and mounts none of its own. Nothing loads until a view asks.
   The skill view takes the place of Project settings while it shows: that
   project's settings stay mounted but suspended, as for Code mode's
   Connectors detour, so the "Project settings" link brings them back with
   any unsaved edits. Settings opened in one workspace leave the other's as
   they are, unsaved edits included. Settings shown in Factory that close
   with a repository or extra folder they didn't list when they opened ask
   the Project's Claude Code trust question (ClaudeTrustAfterSettings).
   Settings shown in Cowork leave it to the Projects page's Repositories
   card, which asks once the settings it opened close. */
export function FactoryProjectSettingsProvider({
  children,
  suspended = false,
  endSignInWait = null,
  workspace,
  ...sources
}: FactoryProjectSettingsSources & {
  children: ReactNode;
  /* True while Settings covers the window, or a sign-in tab needs the Terminal. */
  suspended?: boolean;
  /* Set in the second case (useWaitForSignInTab), and an opener calls it. */
  endSignInWait?: (() => void) | null;
  /* The workspace on screen. Project settings shows only in the workspace
     that opened it, and the skill view only in Factory. Not given, as in a
     visual fixture, both show wherever they are. */
  workspace?: string;
}) {
  const [opened, setOpened] = useState(NO_SETTINGS);
  const [skill, setSkill] = useState<OpenSkill | null>(null);
  /* The Project whose settings closed in Factory, while its trust question
     decides whether to open. */
  const [trustAsk, setTrustAsk] = useState<ClaudeTrustAfterSettingsAsk | null>(null);
  const doneAsking = useCallback(() => setTrustAsk(null), []);
  const [dialogScope, setDialogScope] = useState(sources.skillScopeKey);
  if (dialogScope !== sources.skillScopeKey) {
    setDialogScope(sources.skillScopeKey);
    setOpened(NO_SETTINGS);
    setSkill(null);
    setTrustAsk(null);
  }
  /* Keep the openers stable when App updates its Factory and Skills callbacks. */
  const showFactory = useRef(sources.onShowFactory);
  useEffect(() => { showFactory.current = sources.onShowFactory; });
  const libraryOpener = useRef(sources.onOpenSkills);
  useEffect(() => { libraryOpener.current = sources.onOpenSkills; });
  /* Ends a wait for a sign-in tab, and answers whether the workspace holds
     another project's settings out of sight. An opener then does nothing
     more: those settings come back with their edits instead. */
  const bringBack = useRef<(where: ProjectSettingsWorkspace, projectId: string | null) => boolean>(() => false);
  const openers = useMemo<FactoryProjectSettingsOpeners>(() => ({
    openBackendSettings: sources.onOpenBackendSettings,
    openProjectKinds: sources.onOpenProjectKinds,
    openProjectSettings: (id, options = {}) => {
      const where = options.workspace ?? 'factory';
      if (options.showFactory) showFactory.current?.();
      if (bringBack.current(where, id)) {
        options.onClose?.();
        return;
      }
      setSkill(null);
      setOpened((open) => ({ ...open, [where]: {
        projectId: id,
        repositoryId: options.repositoryId ?? null,
        section: options.section ?? null,
        onClose: options.onClose,
      } }));
    },
    openSkillsLibrary: () => {
      if (bringBack.current('factory', null)) return;
      setSkill(null);
      setOpened((open) => ({ ...open, factory: null }));
      libraryOpener.current();
    },
    openSkill: (label, { projectId: id, workspace: where = 'factory' }) => {
      if (where === 'factory') showFactory.current?.();
      if (bringBack.current(where, id)) return;
      /* In its workspace, only that project's settings stay behind it; any other closes. */
      setOpened((open) => (open[where]?.projectId === id ? open : { ...open, [where]: null }));
      setSkill({ label, projectId: id, workspace: where });
    },
  }), [sources.onOpenBackendSettings, sources.onOpenProjectKinds]);
  /* Settings that close, or that another opening or an account change
     replaces, tell their opener once. The effect compares with the settings it
     saw last, so a repeated run calls nothing twice. */
  const shownSettings = useRef(opened);
  useEffect(() => {
    const before = shownSettings.current;
    shownSettings.current = opened;
    for (const where of WORKSPACES) if (before[where] !== opened[where]) before[where]?.onClose?.();
  }, [opened]);
  const closeSettings = (where: ProjectSettingsWorkspace) => setOpened((open) => ({ ...open, [where]: null }));
  const onScreen = (where: ProjectSettingsWorkspace) => workspace === undefined || workspace === where;
  const skillAway = skill !== null && !onScreen(skill.workspace);
  const closeSkill = () => {
    setSkill(null);
    if (skill) closeSettings(skill.workspace);
  };
  /* Whether Project settings or the skill view shows in this workspace. */
  const dialogShows = WORKSPACES.some((where) => opened[where] !== null && onScreen(where)) || (skill !== null && !skillAway);
  useEffect(() => {
    bringBack.current = (where, projectId) => {
      endSignInWait?.();
      const held = opened[where];
      return held !== null && held.projectId !== projectId && (endSignInWait !== null || !onScreen(where));
    };
  });
  return (
    <OpenProjectSettingsContext.Provider value={openers}>
      {children}
      {WORKSPACES.map((where) => {
        const settings = opened[where];
        return settings && <FactoryProjectSettingsDialog key={`${where} ${settings.projectId}`} projectId={settings.projectId}
          repositoryId={settings.repositoryId} skillsInView={settings.section === 'skills'}
          suspended={suspended || !onScreen(where) || skill?.workspace === where}
          onClose={() => closeSettings(where)}
          onClosed={(ask) => {
            /* Settings reopened on the same Project before its question
               decided keep the folders it had when the first ones opened, so
               a folder added there still counts as added. */
            if (where === 'factory') {
              setTrustAsk((pending) => (pending?.projectId === ask.projectId ? { ...ask, before: pending.before } : ask));
            }
            closeSettings(where);
          }}
          onOpenSkill={(slug, id) => openers.openSkill(slug, { projectId: id, workspace: where })} {...sources} />;
      })}
      {/* In Factory, where the settings closed, and only while no settings or
          skill view shows, as the Repositories card asks only once its
          settings close. Away or behind those, it waits and reads again once
          it can show. */}
      {trustAsk && !dialogShows && !suspended && (workspace === undefined || workspace === 'factory')
        && <ClaudeTrustAfterSettings key={trustAsk.projectId} {...trustAsk} onDone={doneAsking} />}
      {skill && !suspended && !skillAway && (
        /* The view reads a team skill through Code mode's skill library,
           whose cache is keyed by the account, as Project settings' is. */
        <SkillScopeContext.Provider value={sources.skillScopeKey}>
          <FactorySkillDialog
            key={skill.label}
            label={skill.label}
            projectId={skill.projectId}
            onClose={closeSkill}
            /* Back to the Project settings the skill was opened from. Opened
               from elsewhere, as from Kinds of work, the view has no back
               link, since openSkill closed any other project's settings. */
            onBack={skill.projectId !== null && opened[skill.workspace]?.projectId === skill.projectId ? () => setSkill(null) : undefined}
            onEditInSkillsLibrary={(label: string, options?: SkillsLibraryRequestOptions) => {
              closeSkill();
              sources.onOpenSkills(label, options);
            }}
          />
        </SkillScopeContext.Provider>
      )}
    </OpenProjectSettingsContext.Provider>
  );
}

function useOpeners(hook: string): FactoryProjectSettingsOpeners {
  const openers = useContext(OpenProjectSettingsContext);
  if (!openers) throw new Error(`${hook} needs a FactoryProjectSettingsProvider above it; App mounts one at its root.`);
  return openers;
}

export function useOpenFactoryProjectKinds() {
  return useContext(OpenProjectSettingsContext)?.openProjectKinds;
}

export function useOpenBackendSettings() {
  return useOpeners('useOpenBackendSettings').openBackendSettings;
}

/** Opens Project settings for a Cowork project by id, with a repository's GitHub account picker in view and focused when the options name one. */
export function useOpenFactoryProjectSettings(): FactoryProjectSettingsOpeners['openProjectSettings'] {
  return useOpeners('useOpenFactoryProjectSettings').openProjectSettings;
}

/** The same opener for a Cowork view, such as a project's page, or null
 *  where no provider sits above it, as in a test of that view alone. */
export function useOpenFactoryProjectSettingsIfMounted(): FactoryProjectSettingsOpeners['openProjectSettings'] | null {
  return useContext(OpenProjectSettingsContext)?.openProjectSettings ?? null;
}

/**
 * Opens a skill read only, by its label, with the layer that wins it for
 * `projectId` (or, with null, for a new Project), and the team source's own
 * text when a team skill wins. It closes Settings and shows Factory first,
 * through App's onShowFactory, so Settings' Kinds of work and Project
 * settings' Team sources rows both call it. When the settings of
 * `projectId` are open, the view takes their place and its back link brings
 * them back with any unsaved edits; opened from anywhere else it has no back
 * link.
 */
export function useOpenFactorySkill(): OpenFactorySkill {
  return useOpeners('useOpenFactorySkill').openSkill;
}

export function useOpenFactorySkillsLibrary() {
  return useOpeners('useOpenFactorySkillsLibrary').openSkillsLibrary;
}

function FactoryProjectSettingsDialog({
  projectId,
  repositoryId,
  skillsInView = false,
  suspended = false,
  onClose,
  connections,
  defaultEngineId,
  defaultModel,
  models,
  modelMeta,
  skillScopeKey,
  onOpenConnectors,
  onOpenSkills,
  onOpenProjectKinds,
  onOpenSkill,
  onClosed,
}: FactoryProjectSettingsSources & {
  projectId: string;
  /** The repository whose GitHub account picker opens in view, with the focus. */
  repositoryId: string | null;
  /** The Skills group scrolls into view when the dialog opens. */
  skillsInView?: boolean;
  /** Hidden while a skill opened from it shows, keeping its draft. */
  suspended?: boolean;
  onClose: () => void;
  /** The dialog's own close, by Cancel, its close button or a Save, with
   *  the folders the Project's Claude Code agents got when it opened, so the
   *  trust question can ask about the ones added since. */
  onClosed: (ask: ClaudeTrustAfterSettingsAsk) => void;
  /** Opens a team skill named in Team sources in Factory's reader, by its slug. */
  onOpenSkill?: (slug: string, projectId: string) => void;
}) {
  const { t } = useTranslation('code');
  const { t: tFactory } = useTranslation('factory');
  const titleId = useId();
  const projects = useCodeProjects();
  const [busy, setBusy] = useState(false);
  const project = projects.projects.find((item) => item.id === projectId) || null;
  const trustBefore = useClaudeTrustTargetKeys(projectId, true);

  /* The modal fills its fields once, when it opens on a project, so it waits
     for the list rather than opening empty. */
  if (!project) {
    if (projects.loading) return null;
    return (
      <Modal open={!suspended} onClose={onClose} size="sm" labelledBy={titleId}>
        <ModalHeader id={titleId} title={t('projectSettings.title')} onClose={onClose} />
        <ModalBody>
          <Alert variant="danger">{projects.error || tFactory('projectSettings.notFound')}</Alert>
        </ModalBody>
      </Modal>
    );
  }

  return (
    <SkillScopeContext.Provider value={skillScopeKey}>
      <ProjectSettingsModal
        open={!suspended}
        suspended={suspended}
        requireBaseBranch
        cloneRepositories
        onRepositoriesImported={skillScopeKey && skillScopeKey !== 'signed-out' ? projects.replace : undefined}
        baseBranchPlaceholder={tFactory('repositories.baseBranchPlaceholder')}
        repositoryAccounts={{ inView: repositoryId }}
        skillsInView={skillsInView}
        unified={projects.unified}
        project={project}
        connections={connections}
        busy={busy}
        defaultEngineId={defaultEngineId}
        defaultModel={defaultModel}
        models={models}
        modelMeta={modelMeta}
        onClose={() => onClosed({ projectId: project.id, projectName: project.name, before: trustBefore })}
        onSave={async (values) => {
          setBusy(true);
          try {
            return await projects.save(project, values);
          } finally {
            setBusy(false);
          }
        }}
        /* After a save the server refused as stale, Refresh reads the
           project again, as Code mode's copy does. */
        onReload={async () => {
          projects.replace(await codingApi.project(project.id));
        }}
        onOpenProjectKinds={onOpenProjectKinds}
        onOpenSkills={() => { onClose(); onOpenSkills(); }}
        teamSources={{ onOpenSkill }}
        /* Opening Connectors leaves the project settings. */
        onOpenConnectors={() => {
          onClose();
          onOpenConnectors();
        }}
      />
    </SkillScopeContext.Provider>
  );
}
