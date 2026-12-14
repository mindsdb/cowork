import { createContext, useContext, useId, useState, type ReactNode } from 'react';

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
}

/** Where Project settings opens. */
export interface ProjectSettingsTarget {
  /** A repository resource's id: its GitHub account picker scrolls into view and takes the focus. */
  repositoryId?: string;
}

interface FactoryProjectSettingsOpeners {
  openProjectSettings: (projectId: string, target?: ProjectSettingsTarget) => void;
  openSkill: (label: string, projectId: string) => void;
}

const OpenProjectSettingsContext = createContext<FactoryProjectSettingsOpeners | null>(null);

/* A skill open read only, and the project whose settings it came from. */
interface OpenSkill {
  label: string;
  projectId: string;
}

/* Holds which project Factory's views have open and draws its Project
   settings, and the read-only view of a skill picked there. App mounts one at
   its root, so a Factory view opens either with one call and mounts none of
   its own. Nothing loads until a view asks. The skill view takes the place of
   Project settings while it shows: that project's settings stay mounted but
   suspended, as for Code mode's Connectors detour, so the "Project settings"
   link brings them back with any unsaved edits. */
export function FactoryProjectSettingsProvider({
  children,
  suspended = false,
  ...sources
}: FactoryProjectSettingsSources & { children: ReactNode; suspended?: boolean }) {
  const [projectId, setProjectId] = useState<string | null>(null);
  const [repositoryId, setRepositoryId] = useState<string | null>(null);
  const [skill, setSkill] = useState<OpenSkill | null>(null);
  const [dialogScope, setDialogScope] = useState(sources.skillScopeKey);
  if (dialogScope !== sources.skillScopeKey) {
    setDialogScope(sources.skillScopeKey);
    setProjectId(null);
    setRepositoryId(null);
    setSkill(null);
  }
  const [openers] = useState<FactoryProjectSettingsOpeners>(() => ({
    openProjectSettings: (id, target) => {
      setSkill(null);
      setProjectId(id);
      setRepositoryId(target?.repositoryId ?? null);
    },
    openSkill: (label, id) => {
      // Only that project's open settings stay behind it; any other closes.
      setProjectId((open) => (open === id ? open : null));
      setSkill({ label, projectId: id });
    },
  }));
  const closeAll = () => {
    setSkill(null);
    setProjectId(null);
  };
  return (
    <OpenProjectSettingsContext.Provider value={openers}>
      {children}
      {projectId && (
        <FactoryProjectSettingsDialog key={projectId} projectId={projectId} repositoryId={repositoryId} suspended={suspended || skill !== null}
          onClose={() => setProjectId(null)} {...sources} />
      )}
      {skill && !suspended && (
        <FactorySkillDialog
          key={skill.label}
          label={skill.label}
          onClose={closeAll}
          onBack={() => openers.openProjectSettings(skill.projectId)}
          onEditInSkillsLibrary={(label: string, options?: SkillsLibraryRequestOptions) => {
            closeAll();
            sources.onOpenSkills(label, options);
          }}
        />
      )}
    </OpenProjectSettingsContext.Provider>
  );
}

function useOpeners(hook: string): FactoryProjectSettingsOpeners {
  const openers = useContext(OpenProjectSettingsContext);
  if (!openers) throw new Error(`${hook} needs a FactoryProjectSettingsProvider above it; App mounts one at its root.`);
  return openers;
}

/** Opens Project settings for a Cowork project by id, with a repository's GitHub account picker in view and focused when `target` names one. */
export function useOpenFactoryProjectSettings(): (projectId: string, target?: ProjectSettingsTarget) => void {
  return useOpeners('useOpenFactoryProjectSettings').openProjectSettings;
}

/**
 * Opens a skill from Cowork's Skills library read only, by its label, in place
 * of the Project settings of `projectId`, which its back link brings back
 * with any unsaved edits.
 */
export function useOpenFactorySkill(): (label: string, projectId: string) => void {
  return useOpeners('useOpenFactorySkill').openSkill;
}

function FactoryProjectSettingsDialog({
  projectId,
  repositoryId,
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
}: FactoryProjectSettingsSources & {
  projectId: string;
  /** The repository whose GitHub account picker opens in view, with the focus. */
  repositoryId: string | null;
  /** Hidden while a skill opened from it shows, keeping its draft. */
  suspended?: boolean;
  onClose: () => void;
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
        repositoryAccounts={{ inView: repositoryId }}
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
        /* Opening Connectors or Skills leaves the project settings. */
        onOpenConnectors={() => {
          onClose();
          onOpenConnectors();
        }}
        onOpenSkills={() => {
          onClose();
          onOpenSkills();
        }}
      />
    </SkillScopeContext.Provider>
  );
}
