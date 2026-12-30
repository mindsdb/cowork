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
import { useHeldForSignInTab } from '../../terminal/signInTab';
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

/* One project's open settings: where they show, the repository whose
   account picker opens in view, and who to tell when they close. */
interface OpenSettings {
  projectId: string;
  workspace: ProjectSettingsWorkspace;
  repositoryId: string | null;
  section: 'skills' | null;
  onClose?: () => void;
}

const OpenProjectSettingsContext = createContext<FactoryProjectSettingsOpeners | null>(null);

/* A skill open read only, and the project whose layers it shows; null
   shows what a new Project gets. */
interface OpenSkill {
  label: string;
  projectId: string | null;
  workspace: ProjectSettingsWorkspace;
}

/* Holds which project Factory's views have open and draws its Project
   settings, and the read-only view of a skill picked there or in Settings'
   Kinds of work. App mounts one at its root, so a Factory view opens either
   with one call and mounts none of its own. Nothing loads until a view asks.
   The skill view takes the place of Project settings while it shows: that
   project's settings stay mounted but suspended, as for Code mode's
   Connectors detour, so the "Project settings" link brings them back with
   any unsaved edits. Settings shown in Factory that close with a repository
   or extra folder they didn't list when they opened ask the Project's
   Claude Code trust question (ClaudeTrustAfterSettings). Settings shown in
   Cowork leave it to the Projects page's Repositories card, which asks once
   the settings it opened close. */
export function FactoryProjectSettingsProvider({
  children,
  suspended = false,
  workspace,
  ...sources
}: FactoryProjectSettingsSources & {
  children: ReactNode;
  /* True while Settings covers the window, or a sign-in tab needs the Terminal. */
  suspended?: boolean;
  /* The workspace on screen. Project settings shows only in the workspace
     that opened it, and the skill view only in Factory. Not given, as in a
     visual fixture, both show wherever they are. */
  workspace?: string;
}) {
  const [opened, setOpened] = useState<OpenSettings | null>(null);
  const projectId = opened?.projectId ?? null;
  const [skill, setSkill] = useState<OpenSkill | null>(null);
  /* The Project whose settings closed in Factory, while its trust question
     decides whether to open. */
  const [trustAsk, setTrustAsk] = useState<ClaudeTrustAfterSettingsAsk | null>(null);
  const doneAsking = useCallback(() => setTrustAsk(null), []);
  const [dialogScope, setDialogScope] = useState(sources.skillScopeKey);
  if (dialogScope !== sources.skillScopeKey) {
    setDialogScope(sources.skillScopeKey);
    setOpened(null);
    setSkill(null);
    setTrustAsk(null);
  }
  /* Keep the openers stable when App updates its Factory and Skills callbacks. */
  const showFactory = useRef(sources.onShowFactory);
  useEffect(() => { showFactory.current = sources.onShowFactory; });
  const libraryOpener = useRef(sources.onOpenSkills);
  useEffect(() => { libraryOpener.current = sources.onOpenSkills; });
  const openers = useMemo<FactoryProjectSettingsOpeners>(() => ({
    openBackendSettings: sources.onOpenBackendSettings,
    openProjectKinds: sources.onOpenProjectKinds,
    openProjectSettings: (id, options = {}) => {
      if (options.showFactory) showFactory.current?.();
      setSkill(null);
      setOpened({
        projectId: id,
        workspace: options.workspace ?? 'factory',
        repositoryId: options.repositoryId ?? null,
        section: options.section ?? null,
        onClose: options.onClose,
      });
    },
    openSkillsLibrary: () => {
      setSkill(null);
      setOpened(null);
      libraryOpener.current();
    },
    openSkill: (label, { projectId: id, workspace: where = 'factory' }) => {
      if (where === 'factory') showFactory.current?.();
      /* Only that project's settings, open in the same workspace, stay
         behind it; any other closes. */
      setOpened((open) => (open?.projectId === id && open.workspace === where ? open : null));
      setSkill({ label, projectId: id, workspace: where });
    },
  }), [sources.onOpenBackendSettings, sources.onOpenProjectKinds]);
  /* Settings that close, or that another opening or an account change
     replaces, tell their opener once. The effect compares with the settings it
     saw last, so a repeated run calls nothing twice. */
  const shownSettings = useRef<OpenSettings | null>(null);
  useEffect(() => {
    const before = shownSettings.current;
    shownSettings.current = opened;
    if (before !== null && before !== opened) before.onClose?.();
  }, [opened]);
  const closeSettings = () => setOpened(null);
  const closeAll = () => {
    setSkill(null);
    closeSettings();
  };
  const settingsAway = workspace !== undefined && opened !== null && opened.workspace !== workspace;
  const skillAway = workspace !== undefined && skill !== null && skill.workspace !== workspace;
  const skillProjectId = skill?.projectId ?? null;
  /* Whether Project settings or the skill view shows in this workspace. */
  const dialogShows = (projectId !== null && !settingsAway) || (skill !== null && !skillAway);
  useHeldForSignInTab(dialogShows);
  return (
    <OpenProjectSettingsContext.Provider value={openers}>
      {children}
      {projectId && (
        <FactoryProjectSettingsDialog key={projectId} projectId={projectId} repositoryId={opened?.repositoryId ?? null}
          skillsInView={opened?.section === 'skills'}
          suspended={suspended || settingsAway || skill !== null}
          onClose={closeSettings}
          onClosed={(ask) => {
            /* Settings reopened on the same Project before its question
               decided keep the folders it had when the first ones opened, so
               a folder added there still counts as added. */
            if (opened?.workspace === 'factory') {
              setTrustAsk((pending) => (pending?.projectId === ask.projectId ? { ...ask, before: pending.before } : ask));
            }
            closeSettings();
          }}
          onOpenSkill={(slug, id) => openers.openSkill(slug, { projectId: id, workspace: opened?.workspace })} {...sources} />
      )}
      {/* In Factory, where the settings closed, and only while no settings or
          skill view shows, as the Repositories card asks only once its
          settings close. Away or behind those, it waits and reads again once
          it can show. */}
      {trustAsk && !dialogShows && !suspended && (workspace === undefined || workspace === 'factory')
        && <ClaudeTrustAfterSettings key={trustAsk.projectId} {...trustAsk} onDone={doneAsking} />}
      {skill && !skillAway && (
        /* The view reads a team skill through Code mode's skill library,
           whose cache is keyed by the account, as Project settings' is. */
        <SkillScopeContext.Provider value={sources.skillScopeKey}>
          <FactorySkillDialog
            key={skill.label}
            open={!suspended}
            label={skill.label}
            projectId={skillProjectId}
            onClose={closeAll}
            /* Back to the Project settings the skill was opened from. Opened
               from elsewhere, as from Kinds of work, the view has no back
               link, since openSkill closed any other project's settings. */
            onBack={projectId !== null && projectId === skillProjectId ? () => setSkill(null) : undefined}
            onEditInSkillsLibrary={(label: string, options?: SkillsLibraryRequestOptions) => {
              closeAll();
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
      <Modal open={!suspended} onClose={onClose} size="sm" labelledBy={titleId} waitsForSignInTab>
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
