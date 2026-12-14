import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';

import type { ConnectorConnection } from '../../api';
import { codingApi } from '../../code/api';
import { ProjectSettingsModal } from '../../code/ProjectSettingsModal';
import { useCodeProjects } from '../../code/useCodeProjects';
import { SkillScopeContext } from '../../code/useSkillLibrary';
import Alert from '../../components/ui/Alert';
import { Modal, ModalBody, ModalHeader } from '../../components/ui/Modal';
import type { ModelPickerMeta, ModelPickerSource } from '../../lib/modelPickerOptions';
import { useTranslation } from '../../../lib/i18n';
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
  onOpenConnectors: () => void;
  /** Opens Cowork's Skills page, on the skill with this label when one is
   *  given, and with its Adapt dialog open when `adapt` asks. */
  onOpenSkills: (label?: string, options?: SkillsLibraryRequestOptions) => void;
  onOpenProjectKinds?: (projectId: string) => void;
  /** Closes Settings and shows Factory. The skill view waits while either
   *  covers it (App's `suspended`), so opening a skill from Settings' Kinds
   *  of work calls this first. */
  onShowFactory?: () => void;
}

export interface OpenFactorySkillOptions {
  /** The Project whose winning skill the view names, or null for the one a
   *  new Project gets. */
  projectId: string | null;
}

/** Opens a Factory skill, by its bare name, in Factory's read-only view. */
export type OpenFactorySkill = (slug: string, options: OpenFactorySkillOptions) => void;

interface FactoryProjectSettingsOpeners {
  openProjectSettings: (projectId: string) => void;
  openSkill: OpenFactorySkill;
}

const OpenProjectSettingsContext = createContext<FactoryProjectSettingsOpeners | null>(null);

/* A skill open read only, and the project whose layers it shows; null
   shows what a new Project gets. */
interface OpenSkill {
  label: string;
  projectId: string | null;
}

/* Holds which project Factory's views have open and draws its Project
   settings, and the read-only view of a skill picked there or in Settings'
   Kinds of work. App mounts one at its root, so a Factory view opens either
   with one call and mounts none of its own. Nothing loads until a view asks.
   The skill view takes the place of Project settings while it shows: that
   project's settings stay mounted but suspended, as for Code mode's
   Connectors detour, so the "Project settings" link brings them back with
   any unsaved edits. */
export function FactoryProjectSettingsProvider({
  children,
  suspended = false,
  ...sources
}: FactoryProjectSettingsSources & { children: ReactNode; suspended?: boolean }) {
  const [projectId, setProjectId] = useState<string | null>(null);
  const [skill, setSkill] = useState<OpenSkill | null>(null);
  const [dialogScope, setDialogScope] = useState(sources.skillScopeKey);
  if (dialogScope !== sources.skillScopeKey) {
    setDialogScope(sources.skillScopeKey);
    setProjectId(null);
    setSkill(null);
  }
  /* The openers below are made once, so they read App's latest
     onShowFactory through this ref when a click calls them. */
  const showFactory = useRef(sources.onShowFactory);
  useEffect(() => { showFactory.current = sources.onShowFactory; });
  const [openers] = useState<FactoryProjectSettingsOpeners>(() => ({
    openProjectSettings: (id) => {
      setSkill(null);
      setProjectId(id);
    },
    openSkill: (label, { projectId: id }) => {
      showFactory.current?.();
      // Only that project's open settings stay behind it; any other closes.
      setProjectId((open) => (open === id ? open : null));
      setSkill({ label, projectId: id });
    },
  }));
  const closeAll = () => {
    setSkill(null);
    setProjectId(null);
  };
  const skillProjectId = skill?.projectId ?? null;
  return (
    <OpenProjectSettingsContext.Provider value={openers}>
      {children}
      {projectId && (
        <FactoryProjectSettingsDialog key={projectId} projectId={projectId} suspended={suspended || skill !== null}
          onClose={() => setProjectId(null)} onOpenSkill={(slug, id) => openers.openSkill(slug, { projectId: id })} {...sources} />
      )}
      {skill && !suspended && (
        /* The view reads a team skill through Code mode's skill library,
           whose cache is keyed by the account, as Project settings' is. */
        <SkillScopeContext.Provider value={sources.skillScopeKey}>
          <FactorySkillDialog
            key={skill.label}
            label={skill.label}
            projectId={skillProjectId}
            onClose={closeAll}
            /* Back to the Project settings the skill was opened from. Opened
               from elsewhere, as from Kinds of work, the view has no back
               link, since openSkill closed any other project's settings. */
            onBack={projectId !== null && projectId === skillProjectId ? () => openers.openProjectSettings(projectId) : undefined}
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

/** Opens Project settings for a Cowork project by id. */
export function useOpenFactoryProjectSettings(): (projectId: string) => void {
  return useOpeners('useOpenFactoryProjectSettings').openProjectSettings;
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

function FactoryProjectSettingsDialog({
  projectId,
  suspended = false,
  onClose,
  connections,
  defaultEngineId,
  defaultModel,
  models,
  modelMeta,
  skillScopeKey,
  onOpenConnectors,
  onOpenProjectKinds,
  onOpenSkill,
}: FactoryProjectSettingsSources & {
  projectId: string;
  /** Hidden while a skill opened from it shows, keeping its draft. */
  suspended?: boolean;
  onClose: () => void;
  /** Opens a team skill named in Team sources in Factory's reader, by its slug. */
  onOpenSkill?: (slug: string, projectId: string) => void;
}) {
  const { t } = useTranslation('code');
  const { t: tFactory } = useTranslation('factory');
  const titleId = useId();
  const projects = useCodeProjects();
  const [busy, setBusy] = useState(false);
  const project = projects.projects.find((item) => item.id === projectId) || null;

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
        baseBranchPlaceholder={tFactory('repositories.baseBranchPlaceholder')}
        unified={projects.unified}
        project={project}
        connections={connections}
        busy={busy}
        defaultEngineId={defaultEngineId}
        defaultModel={defaultModel}
        models={models}
        modelMeta={modelMeta}
        onClose={onClose}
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
        /* Factory's Skills group is Team sources, in place of Code's picker
           and its way to the Skills page. */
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
