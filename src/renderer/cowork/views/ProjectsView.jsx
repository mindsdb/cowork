// Projects page.
//
// Header (title + subtitle + accent "+ New project") • Filter row
// (search ⌘K + sort + count + grid/list toggle) • cards (default) or
// rows on the collection kit. A project is a place you work in, so it
// reads as a card; the list is the same item with its meta inline.
// See components/project/ProjectCard.jsx.

import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { projectEditableName, projectLabel, projectMatches } from '../lib/projectLabel';
import Ico from '../components/Icons';
import Composer from '../components/Composer';
import { WorkingFolderBox, ContextBox, ScheduledBox } from '../components/rail';
import { TaskList } from '../components/task';
import { ProjectCard, ProjectRow } from '../components/project/ProjectCard';
import ProjectRepositories from '../components/project/ProjectRepositories';
import { UnifiedProjectsContext } from '../code/UnifiedProjectsContext';
import { useOpenFactoryProjectSettingsIfMounted } from '../factory/projectSettings/FactoryProjectSettings';
import NewProjectModal from '../components/project/NewProjectModal';
import SharedProjectFiles from '../components/project/SharedProjectFiles';
import {
  PageHeader,
  FilterRow,
  SearchInput,
  SortPill,
  ViewToggle,
  CollectionState,
  CardGrid,
  ListGroup,
  useCollectionShortcut,
  useCollectionView,
} from '../components/collection';
import {
  renameProject,
  revealProjectInFinder,
} from '../api';
import { Button, Menu, Tooltip } from '../components/ui';
import { Crumb, CrumbSep, CrumbCurrent } from '../components/ui/Crumb';
import { useRevealOnHover } from '../hooks/useRevealOnHover';
import { host } from '../../platform/host';
import SharedResourceAttribution from '../components/SharedResourceAttribution';
import { SharingSectionTitle } from '../components/SharingSectionTitle';
import { useAccountUser } from '../hooks/useAccountUser';
import {
  canRunProject,
  canUseSharedResource,
  isPersonalProject,
  isReservedProject,
  isUndeletableProject,
  ownerDisplayName,
} from '../lib/sharedResourceAccess';
import { useTranslation } from '../../lib/i18n';
import { useKnownPeople, useMindsHubTeams, useSharingCapabilities, useSharingOrgName } from '../hooks/useOrgSharing';
import {
  builtinStaysPrivate, canMakeDefaultProject, defaultStaysPrivate, groupProjectsBySection, isProjectSharingOn, projectSection, readProjectAccess,
} from '../lib/orgSharing';
import { ProjectShareButton } from '../components/share/ProjectShareDialog';
import { DefaultProjectBadge, ProjectAccessTag, ProjectSharedTags } from '../components/project/ProjectAccessTag';
import { ProjectSharedNotice } from '../components/project/ProjectSharedNotice';

// ─── Pin persistence (localStorage) ──────────────────────────────────────
//
// The server doesn't track project pin state today, so we keep it client-
// side. Format: a JSON array of project names. Reserved/missing keys are
// ignored gracefully. Any caller that mutates the list re-emits a
// 'storage' event-equivalent via a custom event so the components can
// react without coupling to the storage primitive directly.
const PIN_KEY = 'anton:pinned-projects';
const PIN_EVENT = 'anton:pinned-projects:change';

function readPinned() {
  try {
    const raw = localStorage.getItem(PIN_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

function writePinned(set) {
  try {
    localStorage.setItem(PIN_KEY, JSON.stringify([...set]));
    window.dispatchEvent(new Event(PIN_EVENT));
  } catch {
    // Storage might be disabled (private browsing). Silently ignore —
    // the pin state simply won't persist across reloads.
  }
}

function usePinnedProjects() {
  const [pinned, setPinned] = useState(() => readPinned());
  useEffect(() => {
    const sync = () => setPinned(readPinned());
    window.addEventListener(PIN_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(PIN_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  const togglePin = (name, next) => {
    const cur = readPinned();
    if (next === undefined) next = !cur.has(name);
    if (next) cur.add(name);
    else cur.delete(name);
    writePinned(cur);
  };
  return { pinned, togglePin };
}

// ─── Helpers ─────────────────────────────────────────────────────────────

function timestampOfProject(project, tasks) {
  if (project?.shared) return Date.parse(project.modified_at || '') || 0;
  const list = (tasks || []).filter((t) =>
    t.projectName === project?.name || t.projectPath === project?.path,
  );
  let max = 0;
  for (const t of list) {
    const ts = Date.parse(t.updatedAt || t.subtitle || '') || 0;
    if (ts > max) max = ts;
  }
  return max;
}

/* Equality probe for the server-owned fields the detail refresh tracks. Both are
   small plain payloads, so a serialized compare is enough to tell "the server
   said the same thing again" from "hand the detail subtree a new object".
   `?? null` folds a missing field and an explicit null into one value so an
   omitted block reads the same either way. */
function sameServerField(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

// ─── Header ──────────────────────────────────────────────────────────────

// Reuse the global `.btn-primary` styling — same accent button used for
// "+ Schedule task" and the rest of the page-header CTAs. Keeps the
// type, height, padding and accent-glow consistent across pages.
function NewProjectButton({ onClick }) {
  const { t } = useTranslation('projects');
  return (
    <Button variant="primary" className="proj-new-action" onClick={onClick}>
      {Ico.plus(14)} {t('projectsView.newProject')}
    </Button>
  );
}

// Page padding of the card grid and the row group, shared with their
// loading skeletons so loading does not shift the layout.
const GRID_CLASS = 'px-8 max-sm:px-3.5 pb-[60px]';
const LIST_CLASS = 'mx-8 max-sm:mx-3.5 mb-[60px]';

// Sort options for the projects collection. Kept here (and not in
// the kit) because the choices are page-specific. Labels translate at render.
function sortOptions(t) {
  return [
    { id: 'recent',       label: t('projectsView.sort.recent') },
    { id: 'name',         label: t('projectsView.sort.name') },
    { id: 'most-active',  label: t('projectsView.sort.mostActive') },
    { id: 'least-active', label: t('projectsView.sort.leastActive') },
  ];
}

function ProjectsCounts({ search, total, filtered, pinnedCount }) {
  const { t } = useTranslation('projects');
  const filterActive = (search || '').trim().length > 0;
  const countText = filterActive
    ? t('projectsView.counts.filtered', { filtered, total })
    : t('projectsView.counts.total', { count: total });
  return (
    <>
      {countText}
      {pinnedCount > 0 && (
        <>
          {' · '}
          <span className="text-accent">{t('projectsView.counts.pinned', { count: pinnedCount })}</span>
        </>
      )}
    </>
  );
}

// ─── Project menu (kebab popover) ────────────────────────────────────────

function ProjectMenu({ open, anchorRect, project, pinned, isReserved, undeletable = false, hideOpen = false, hidePin = false, onClose, onOpen, onRename, onTogglePin, onReveal, onDelete, onMakeDefault }) {
  const { t } = useTranslation('projects');
  const canRename = !isReserved && canUseSharedResource(project, 'canRename');
  const directoryIsExternal = project?.capabilities?.directoryIsExternal === true;
  const canDelete = !isReserved && canUseSharedResource(project, 'canDelete');
  const items = [
    !hideOpen && {
      id: 'open',
      label: t('projectsView.menu.open'),
      icon: Ico.folder(14),
      onClick: () => onOpen?.(project),
    },
    !hidePin && {
      id: 'pin',
      label: pinned ? t('projectsView.menu.unpin') : t('projectsView.menu.pin'),
      icon: Ico.pin(14),
      onClick: () => onTogglePin?.(project, !pinned),
    },
    !isReserved && {
      id: 'rename',
      label: t('projectsView.menu.rename'),
      icon: Ico.edit(14),
      disabled: !canRename,
      // Older desktop servers disallow renaming a chosen folder.
      hint: !canRename
        ? (directoryIsExternal ? t('projectsView.menu.chosenFolderHint') : t('projectsView.menu.adminOrCreatorHint'))
        : undefined,
      title: !canRename
        ? (directoryIsExternal
            ? t('projectsView.menu.chosenFolderRenameTitle')
            : t('projectsView.noRenamePermission'))
        : undefined,
      onClick: () => onRename?.(project),
    },
    // A private project the caller owns can be where new tasks start
    // (ENG-5823); the one that already is isn't offered it.
    onMakeDefault && canMakeDefaultProject(project) && {
      id: 'make-default',
      label: t('projectsView.menu.makeDefault'),
      icon: Ico.check(14),
      onClick: () => onMakeDefault(project),
    },
    onReveal && {
      id: 'reveal',
      label: t('projectsView.menu.revealInFinder'),
      icon: Ico.externalLink(14),
      onClick: () => onReveal?.(project),
    },
    { divider: true },
    {
      id: 'delete',
      label: t('projectsView.menu.delete'),
      icon: Ico.trash(14),
      danger: true,
      disabled: undeletable || !canDelete,
      hint: !undeletable && !canDelete ? t('projectsView.menu.adminOrCreatorHint') : undefined,
      title: undeletable
        ? t(isReserved ? 'projectsView.menu.generalUndeletable' : 'projectsView.menu.personalUndeletable')
        : !canDelete
          ? t('projectsView.menu.noDeletePermission')
          : undefined,
      onClick: () => onDelete?.(project),
    },
  ].filter(Boolean);

  return (
    <Menu
      open={open}
      anchor={anchorRect}
      onClose={onClose}
      align="end"
      width={200}
      zIndex={60}
      ariaLabel={t('projectsView.menu.ariaLabel')}
      items={items}
    />
  );
}

// ─── Project detail (per-project workspace) ──────────────────────────────
//
// Same shape as ChatView. Header crumb is `Projects › [name]`; left
// column is composer-on-top + per-project task list; right rail is
// Working folder + Context + Scheduled. Restored after a brief detour
// where I'd accidentally folded this into the home route — the user
// wants the in-page detail view to stay.

function ProjectDetail({
  project, projects, tasks, scheduled, models, modelMeta, onSend, onSelectTask,
  onDeleteTask, onMoveTaskToProject, onShowAll,
  model, onModelChange,
  effort, onEffortChange,
  codingModeEnabled = false,
  attachments = [],
  connectors = [],
  onAttachFiles,
  onAddGoogleDriveFiles,
  onAddNotionPages,
  onAddGoogleDriveProjectFiles,
  onAddSharePointFiles,
  onFetchGoogleDriveProjectFiles,
  onRemoveGoogleDriveProjectFile,
  onAddNotionProjectPages,
  onFetchNotionProjectPages,
  onRemoveNotionProjectPage,
  onRemoveAttachment,
  disabledConnections = [],
  onUpdateConnectorMute,
  onStartVoiceCall = null,
  // The voice call's button, in Send's place while the box is empty (Composer's voiceCall).
  composerVoiceCall = null,
  dictationAvailable = false,
  // The browser and call icons, in the header beside New project.
  topShortcuts = null,
  browserSwitch = null,
  onNavigateToConnectors,
  // Header kebab + inline rename — lets users rename / reveal / delete
  // the active project without bouncing back to the grid. Pin is
  // intentionally absent: the only pin store today is localStorage on
  // the grid cards, and exposing the toggle here would imply the
  // detail view participates in that state.
  editing = false,
  // The server is still working through this project's delete.
  deleting = false,
  onRenameStart,
  onRenameSubmit,
  onRenameCancel,
  onReveal,
  onDelete,
  // Clicking a row inside the rail's Scheduled Tasks card routes to
  // the schedule detail page. Wired by App.jsx — same handler the
  // ScheduledView grid uses.
  onOpenSchedule,
  onOpenSettings,
  codingModelDefault,
  harnessClaudeCodeEnabled,
  showMobileContext = false,
  // MindsHub mode's project sharing (ENG-4943): `{ capabilities, orgName }`
  // when it shows, else null; `onSharingChanged` gets the save's answer.
  sharing = null,
  onSharingChanged,
  // Makes a project the caller's default for new tasks (ENG-5823).
  onMakeDefault,
}) {
  // The signed-in person, so the attribution beside the project name reads
  // "Created by you" for their own project. Read only when there is one.
  const accountUser = useAccountUser(false, { active: !!project?.attribution });
  const { t } = useTranslation('projects');
  const projectMerge = useContext(UnifiedProjectsContext);
  const openFactoryProjectSettings = useOpenFactoryProjectSettingsIfMounted();
  const projectTasks = (tasks || [])
    .filter((t) => t.projectName === project.name || t.projectPath === project.path)
    .sort((a, b) => timestampOfProject(b, []) - timestampOfProject(a, []) || 0);
  // Schedules name their project only by id.
  const projectSchedules = (scheduled || []).filter((s) => project.id && s.projectId === project.id);

  const [railOpen, setRailOpen] = useState(true);
  const [shareOpen, setShareOpen] = useState(false);
  // The Share dialog belongs to the project it was opened on.
  const [shareProjectId, setShareProjectId] = useState(project.id);
  if (shareProjectId !== project.id) {
    setShareProjectId(project.id);
    setShareOpen(false);
  }
  const access = sharing ? readProjectAccess(project) : null;
  // A viewer of a shared project reads it and starts no task in it (ENG-5283);
  // the server refuses one too. Older servers send no `canRun`: runnable.
  const canRun = canRunProject(project);
  const [menuRect, setMenuRect] = useState(null);
  const [actionFocused, setActionFocused] = useState(false);
  const kebabRef = useRef(null);
  const renameInputRef = useRef(null);
  const isReserved = isReservedProject(project);
  // Why the default can't be shared, shown when its tag is clicked.
  const [explainOpen, setExplainOpen] = useState(false);
  const { revealed, hoverProps } = useRevealOnHover(!!menuRect);
  /* Reveal state only, never the reserved check. A reserved project's kebab is
     withheld by not rendering it at all, so no stylesheet can hand a coarse
     pointer a tappable trigger into a menu with nothing but a disabled Delete. */
  const showKebab = showMobileContext || revealed || actionFocused;

  // Focus + select-all the inline input on mount of the editing state.
  useEffect(() => {
    if (!editing) return;
    const id = requestAnimationFrame(() => {
      const el = renameInputRef.current;
      if (!el) return;
      el.focus();
      try { el.select(); } catch {}
    });
    return () => cancelAnimationFrame(id);
  }, [editing]);

  const submitRename = () => {
    const next = renameInputRef.current?.value ?? projectEditableName(project);
    onRenameSubmit?.(next);
  };

  // Share / Shared (ENG-4943, ENG-5283): the Share dialog, read-only for
  // anyone the project is shared with. Always just left of the side panel's
  // toggle. The caller's default project and their built-in one stay
  // private (ENG-5823): no Share, and the access tag says why.
  const isDefault = !!project.is_default;
  const staysPrivate = isDefault ? defaultStaysPrivate() : isPersonalProject(project) ? builtinStaysPrivate() : null;
  const shareControl = access && !editing && !staysPrivate ? (
    <ProjectShareButton
      project={project}
      capabilities={sharing.capabilities}
      orgName={sharing.orgName}
      open={shareOpen}
      onOpenChange={setShareOpen}
      onSaved={onSharingChanged}
    />
  ) : null;
  // Who can see it, beside its name (ENG-5823): opens Share, or, on a
  // project that stays private, says why.
  const accessTag = access && !editing ? (
    <span className="inline-flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
      <ProjectAccessTag
        project={project}
        orgName={sharing.orgName}
        teams={sharing.teams || []}
        testId="project-header-access-tag"
        onClick={staysPrivate ? () => setExplainOpen(true) : () => setShareOpen(true)}
        hint={staysPrivate}
        hintOpen={staysPrivate ? explainOpen : undefined}
        onHintOpenChange={staysPrivate ? setExplainOpen : undefined}
      />
      <DefaultProjectBadge project={project} />
    </span>
  ) : null;

  return (
    <div className={`project-detail-root flex-1 min-h-0 grid grid-rows-[1fr] bg-transparent font-body text-ink-2 relative overflow-hidden [transition:grid-template-columns_var(--dur-layout)_var(--ease-out)] ${railOpen ? 'grid-cols-[minmax(0,1fr)_320px]' : 'grid-cols-[minmax(0,1fr)_0px]'}`}>
      <div className="relative overflow-hidden grid grid-rows-[auto_1fr] min-w-0 min-h-0">
        {/* Header — Projects › [project] crumb. Top padding honours the
            shell's --titlebar-safe-top so the crumb drops below the traffic
            lights when the sidebar isn't docked (0 → normal 14px), staying
            left-aligned with the detail below. */}
        <div className={`flex items-center justify-between pt-[max(14px,var(--titlebar-safe-top,0px))] pb-[14px] ${!showMobileContext && !railOpen ? 'pr-3.5' : 'pr-7'} pl-7 max-sm:px-3.5 border-b border-t-0 border-x-0 border-solid border-line bg-transparent shrink-0 min-w-0 overflow-hidden`}>
          <div className="flex items-center gap-2 min-w-0 flex-[1_1_0] overflow-hidden">
            <Crumb label={t('projectsView.title')} onClick={onShowAll} title={t('projectsView.allProjects')} />
            <CrumbSep />
            <div
              {...hoverProps}
              className="flex items-center gap-1 min-w-0 flex-[1_1_0]"
            >
              {editing ? (
                <input
                  ref={renameInputRef}
                  type="text"
                  defaultValue={projectEditableName(project)}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      submitRename();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      onRenameCancel?.();
                    }
                  }}
                  onBlur={submitRename}
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  className="flex-[1_1_0] min-w-0 font-display font-semibold text-[13px] tracking-normal text-ink bg-surface-2 border border-solid border-accent rounded-[5px] py-0.5 px-1.5 outline-none"
                />
              ) : (
                <CrumbCurrent
                  label={projectLabel(project)}
                  className="flex-[0_1_auto]"
                />
              )}
              {accessTag}
              {deleting && (
                <span
                  aria-live="polite"
                  className="text-xs text-ink-4 shrink-0"
                >
                  {t('projectsView.deleting')}
                </span>
              )}
              {!editing && !isReserved && !deleting && (
                <button
                  ref={kebabRef}
                  type="button"
                  aria-label={t('projectsView.projectMenu')}
                  onClick={(e) => {
                    e.stopPropagation();
                    const rect = kebabRef.current?.getBoundingClientRect();
                    setMenuRect(rect || null);
                  }}
                  onFocus={() => setActionFocused(true)}
                  onBlur={() => setActionFocused(false)}
                  className={`project-action-trigger w-[22px] h-[22px] rounded-[5px] bg-transparent hover:bg-surface-2 border-0 text-ink-3 hover:text-ink inline-grid place-items-center shrink-0 cursor-pointer [-webkit-app-region:no-drag] [transition:opacity_var(--dur-hover)_ease,color_var(--dur-hover)_ease,background_var(--dur-hover)_ease] ${showKebab ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'}`}
                >
                  {Ico.moreVert(14)}
                </button>
              )}
            </div>
          </div>
          {/* The row's end: Share, then, with the side panel closed, the
              browser and call icons and the Expand button. With the panel open
              they sit in its top row instead, so Share is always just left of
              the panel's toggle. */}
          {(showMobileContext || !railOpen) && (
            <div className="flex items-center gap-2 shrink-0 ml-3 [-webkit-app-region:no-drag]">
              {shareControl}
              {!showMobileContext && topShortcuts}
              {!showMobileContext && (
                <Tooltip content={t('projectsView.expandPanel')}>
                  <button
                    type="button"
                    onClick={() => setRailOpen(true)}
                    aria-label={t('projectsView.expandPanel')}
                    className="project-detail-rail-toggle w-7 h-7 rounded-md inline-grid place-items-center cursor-pointer bg-transparent hover:bg-surface-2 border-0 text-ink-3 hover:text-ink [-webkit-app-region:no-drag]"
                  >
                    {Ico.panelExpandLeft(16)}
                  </button>
                </Tooltip>
              )}
            </div>
          )}
        </div>

        <ProjectMenu
          open={!!menuRect}
          anchorRect={menuRect}
          project={project}
          isReserved={isReserved}
          undeletable={isUndeletableProject(project)}
          hideOpen
          hidePin
          onClose={() => setMenuRect(null)}
          onRename={() => onRenameStart?.(project)}
          onMakeDefault={onMakeDefault}
          onReveal={host.isWeb ? undefined : () => onReveal?.(project)}
          onDelete={() => onDelete?.(project)}
        />

        <div data-scroll="true" className="min-h-0 overflow-y-auto overflow-x-hidden pt-8 px-7 max-sm:px-3.5 max-sm:pt-4 pb-[60px] bg-transparent [-webkit-app-region:no-drag]">
          {/* Composer caps itself at --composer-max-width (640px by default);
              widen it to match the task list below. */}
          <div className="max-w-[720px] mx-auto flex flex-col gap-7 [--composer-max-width:720px]">
            {access && (
              <ProjectSharedNotice
                project={project}
                orgName={sharing.orgName}
                onChange={() => setShareOpen(true)}
                onKept={() => onSharingChanged?.({ access: { ...project.access, shared_notice: false } })}
              />
            )}
            <div className="flex flex-col gap-2">
              <Composer
                onSend={onSend}
                project={project}
                onProjectChange={() => {}}
                model={model}
                onModelChange={onModelChange}
                effort={effort}
                onEffortChange={onEffortChange}
                projects={projects || []}
                models={models || []}
                modelMeta={modelMeta}
                attachments={attachments}
                connectors={connectors}
                onNavigateToConnectors={onNavigateToConnectors}
                onAttachFiles={onAttachFiles}
                onAddGoogleDriveFiles={onAddGoogleDriveFiles}
                onAddNotionPages={onAddNotionPages}
                onAddSharePointFiles={onAddSharePointFiles}
                onRemoveAttachment={onRemoveAttachment}
                disabledConnections={disabledConnections}
                onUpdateConnectorMute={onUpdateConnectorMute}
                onStartVoiceCall={onStartVoiceCall}
                voiceCall={composerVoiceCall}
                dictationAvailable={dictationAvailable}
                browserSwitch={browserSwitch}
                metaReadOnly
                modelReadOnly={false}
                codingModeEnabled={codingModeEnabled}
                onOpenSettings={onOpenSettings}
                codingModelDefault={codingModelDefault}
                harnessClaudeCodeEnabled={harnessClaudeCodeEnabled}
                sendsMeta
                disabled={!canRun}
                placeholder={canRun
                  ? t('projectsView.composerPlaceholder', { project: projectLabel(project) })
                  : t('projectsView.viewerCantRun')}
                // Who can see the project, as its header says (ENG-5823).
                metaProjectTag={access ? (
                  <ProjectAccessTag project={project} orgName={sharing.orgName} teams={sharing.teams || []} compact testId="composer-project-access" />
                ) : null}
                // Who made the project, beside its name under the composer.
                metaTrailing={(
                  <SharedResourceAttribution
                    resource={project}
                    viewerEmail={accountUser?.email}
                    leadingSeparator
                    className="items-center"
                  />
                )}
                // Keyed on the id, not the name: renaming a project must not
                // orphan the draft the user is in the middle of typing.
                draftKey={`project:${project.id || project.name}`}
              />
            </div>

            {showMobileContext && (
              <div className="project-detail-mobile-context">
                <ContextBox
                  defaultOpen={false}
                  project={project}
                  onAddGoogleDriveFiles={onAddGoogleDriveProjectFiles}
                  onAddSharePointFiles={onAddSharePointFiles}
                  onFetchGoogleDriveFiles={onFetchGoogleDriveProjectFiles}
                  onRemoveGoogleDriveFile={onRemoveGoogleDriveProjectFile}
                  onAddNotionPages={onAddNotionProjectPages}
                  onFetchNotionPages={onFetchNotionProjectPages}
                  onRemoveNotionPage={onRemoveNotionProjectPage}
                />
              </div>
            )}

            <TaskList
              tasks={projectTasks}
              schedules={scheduled || []}
              onSelectTask={onSelectTask}
              onOpenSchedule={onOpenSchedule}
              onDeleteTask={onDeleteTask}
              onMoveTaskToProject={onMoveTaskToProject}
            />
          </div>
        </div>
      </div>

      {!showMobileContext && (
        <aside className={`project-detail-rail bg-transparent pt-[14px] px-[14px] pb-[22px] flex flex-col gap-[10px] overflow-x-hidden overflow-y-auto min-w-0 [-webkit-app-region:no-drag] [transition:opacity_var(--dur-layout)_ease] ${railOpen ? 'visible opacity-100' : 'invisible opacity-0'}`}>
          <div className="project-detail-rail-toggle-row flex items-center justify-end gap-2 shrink-0">
            {/* Here only while the panel shows: closed, it stays mounted but
                hidden, and Share moves to the header's end. */}
            {railOpen && shareControl}
            {topShortcuts}
            <Tooltip content={t('projectsView.collapsePanel')}>
              <button
                type="button"
                onClick={() => setRailOpen(false)}
                aria-label={t('projectsView.collapsePanel')}
                className="project-detail-rail-toggle cursor-pointer bg-transparent hover:bg-surface-2 border-0 w-[26px] h-[26px] rounded-md inline-grid place-items-center text-ink-3 hover:text-ink [-webkit-app-region:no-drag]"
              >
                {Ico.panelCollapseRight(16)}
              </button>
            </Tooltip>
          </div>
          {projectMerge.enabled && project.id && (
            <ProjectRepositories key={JSON.stringify([projectMerge.accountScope, project.id])} project={project} connections={projectMerge.connections}
              allowRepositoryImport={projectMerge.factoryAvailable && canRunProject(project) && !!projectMerge.accountScope && projectMerge.accountScope !== 'signed-out'}
              onOpenProjectKinds={canRunProject(project) ? projectMerge.onOpenProjectKinds : undefined} suspended={projectMerge.projectSettingsSuspended}
              /* With Factory on, Project settings is Factory's whole dialog, Skills and Team sources included. */
              onOpenProjectSettings={projectMerge.factoryAvailable && canRunProject(project) && openFactoryProjectSettings
                ? (onClose) => openFactoryProjectSettings(project.id, { workspace: 'cowork', onClose }) : undefined}
              onNavigateToConnectors={onNavigateToConnectors} />
          )}
          <WorkingFolderBox project={project} />
          <ContextBox
            projects={projects}
            project={project}
            onAddGoogleDriveFiles={onAddGoogleDriveProjectFiles}
            onAddSharePointFiles={onAddSharePointFiles}
            onFetchGoogleDriveFiles={onFetchGoogleDriveProjectFiles}
            onRemoveGoogleDriveFile={onRemoveGoogleDriveProjectFile}
            onAddNotionPages={onAddNotionProjectPages}
            onFetchNotionPages={onFetchNotionProjectPages}
            onRemoveNotionPage={onRemoveNotionProjectPage}
          />
          <ScheduledBox items={projectSchedules} onSelect={onOpenSchedule} />
        </aside>
      )}
    </div>
  );
}

// ─── Composed view ───────────────────────────────────────────────────────

export default function ProjectsView({
  projects = [],
  selectedProject,
  tasks = [],
  // Forwarded to TaskList so the project's task list collapses a
  // schedule's runs the same way TasksView does.
  scheduled = [],
  models = [],
  modelMeta,
  model,
  onModelChange,
  effort,
  onEffortChange,
  loading = false,
  onSelectProject,
  // Factory's Projects page: opening a project calls this and the grid stays,
  // in place of the project's own page.
  onPickProject,
  onCreateProject,
  onDeleteProject,
  // Makes a project the caller's default for new tasks (ENG-5823): the
  // parent calls the server, says how it went and refetches.
  onMakeDefaultProject,
  // Keys (id, else name) of the projects whose DELETE the server is still
  // working through. Their card, row, and detail header say so and stop
  // offering the actions that would fire a second one.
  deletingProjectKeys = [],
  onSendInProject,
  codingModeEnabled = false,
  onSelectTask,
  onDeleteTask,
  onMoveTaskToProject,
  attachments = [],
  connectors = [],
  onAttachFiles,
  onAddGoogleDriveFiles,
  onAddNotionPages,
  onAddGoogleDriveProjectFiles,
  onAddSharePointFiles,
  onFetchGoogleDriveProjectFiles,
  onRemoveGoogleDriveProjectFile,
  onAddNotionProjectPages,
  onFetchNotionProjectPages,
  onRemoveNotionProjectPage,
  onRemoveAttachment,
  disabledConnections = [],
  onUpdateConnectorMute,
  onStartVoiceCall = null,
  // The voice call's button, in Send's place while the box is empty (Composer's voiceCall).
  composerVoiceCall = null,
  dictationAvailable = false,
  topShortcuts = null,
  browserSwitch = null,
  onNavigateToConnectors,
  // Forwarded to ProjectDetail's rail Scheduled Tasks card —
  // clicking a row routes to the schedule detail page.
  onOpenSchedule,
  agentLabel,
  onOpenSettings,
  codingModelDefault,
  harnessClaudeCodeEnabled,
}) {
  const { t } = useTranslation('projects');
  const { pinned, togglePin } = usePinnedProjects();
  // Phones always get the grid; see ViewToggle.
  const { view, setView, effectiveView, isMobile } = useCollectionView('anton:projects-view');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('recent');
  const [menuFor, setMenuFor] = useState(null); // { project, rect }
  // Card whose title is currently in inline-edit mode. Only one at a
  // time — null means no card is editing. The card owns the input;
  // we own the "which card" state.
  const [editingProjectName, setEditingProjectName] = useState(null);
  const searchRef = useRef(null);

  // Project sharing in MindsHub mode (ENG-4943): sections, access tags and
  // the Share button, only when the server says who can see each project.
  const sharingState = useSharingCapabilities();
  const sharingOn = isProjectSharingOn(sharingState.capabilities, projects);
  const orgName = useSharingOrgName(sharingOn);
  const teams = useMindsHubTeams(sharingOn).teams;
  const ownerIds = useMemo(() => (sharingOn ? [...new Set(projects
    .filter((project) => projectSection(project) === 'shared_with_me')
    .map((project) => readProjectAccess(project)?.ownerUserId)
    .filter(Boolean))] : []), [sharingOn, projects]);
  const { people: owners } = useKnownPeople(ownerIds);
  const ownerNameOf = (project) => {
    const id = readProjectAccess(project)?.ownerUserId;
    return id ? ownerDisplayName(owners.find((person) => person.id === id)) : null;
  };
  const projectSharing = sharingOn ? { capabilities: sharingState.capabilities, orgName, teams } : null;
  const handleSharingChanged = (answer) => {
    if (answer?.access) {
      setDetailProject((current) => (current ? { ...current, access: { ...current.access, ...answer.access } } : current));
    }
    window.dispatchEvent(new CustomEvent('anton:projects-changed'));
  };

  // Detail-mode state — when a project is "open" the page swaps from
  // the grid/list to the per-project workspace. Seeded from the
  // app-level selectedProject so the chat-header crumb (which sets
  // selectedProject + routes here) lands directly in detail.
  const [detailProject, setDetailProject] = useState(selectedProject || null);
  useEffect(() => { setDetailProject(selectedProject || null); }, [selectedProject]);
  /* A refetch can carry changed role capabilities or newer attribution while the
     detail page stays mounted, so those two server-owned fields are the only
     ones copied across. Name and path stay local: a list response that started
     before a rename lands after it, and spreading it would flip the breadcrumb
     back to the old name. Capabilities are assigned rather than merged so a
     response that omits them drops the previous decision instead of holding an
     allow open. An unchanged pair returns the same object so the composer,
     context box, and task list do not re-render on every poll. */
  useEffect(() => {
    setDetailProject((current) => {
      if (!current) return current;
      const fresh = projects.find((project) => (
        (current.id && project.id === current.id)
        || (!current.id && project.name === current.name)
      ));
      if (!fresh) return current.shared ? null : current;
      // Recipients cannot rename locally; the owner's current descriptor wins.
      if (current.shared) return sameServerField(current, fresh) ? current : fresh;
      // A list request begun before our rename can finish after it. Only a
      // newer server revision can replace the local name and folder.
      const newer = Date.parse(fresh.modified_at) > (Date.parse(current.modified_at) || 0);
      if (
        !newer && sameServerField(current.capabilities, fresh.capabilities)
        && sameServerField(current.attribution, fresh.attribution)
        && sameServerField(current.access, fresh.access)
        && sameServerField(current.display_label, fresh.display_label)
        && sameServerField(current.is_default, fresh.is_default)
      ) return current;
      return {
        ...current,
        ...(newer && { name: fresh.name, display_name: fresh.display_name, path: fresh.path, modified_at: fresh.modified_at }),
        capabilities: fresh.capabilities,
        attribution: fresh.attribution,
        // Who can see it, and its `org-<name>` label (ENG-4943).
        access: fresh.access,
        display_label: fresh.display_label,
        // Whether it is the caller's default for new tasks (ENG-5823).
        is_default: fresh.is_default,
      };
    });
  }, [projects]);

  // ⌘K focuses the search input.
  useCollectionShortcut(searchRef);

  // Create flow — the "+ New project" button (header, empty-state,
  // trailing dashed card) opens the NewProjectModal. The modal owns
  // the full create + anton.md + file-upload pipeline; this view
  // only needs to know "did a project get created?" to refetch.
  const [creating, setCreating] = useState(false);
  const handleNewProject = () => {
    setCreating(true);
  };

  // External open trigger — fired by the mobile FAB menu's "New
  // project" option. The modal lives inside ProjectsView, so the FAB
  // navigates to this route and dispatches the event once we're
  // mounted (App.jsx handles the timing).
  useEffect(() => {
    const onOpen = () => setCreating(true);
    window.addEventListener('anton:open-new-project', onOpen);
    return () => window.removeEventListener('anton:open-new-project', onOpen);
  }, []);
  const isDeleting = (project) => (
    !!project && deletingProjectKeys.includes(project.id || project.name)
  );

  const handleOpen = (project) => {
    if (onPickProject) {
      onPickProject(project);
      return;
    }
    onSelectProject?.(project);
    setDetailProject(project);
  };

  // Inline rename — clicking "Rename…" in the kebab puts the card into
  // edit mode. The card's title becomes an <input>; the parent owns
  // the editing-target state so only one card edits at a time.
  const handleRenameStart = (project) => {
    if (!canUseSharedResource(project, 'canRename')) return;
    setEditingProjectName(project.name);
  };
  const handleRenameCancel = () => {
    setEditingProjectName(null);
  };
  const handleRenameSubmit = async (oldName, rawNext) => {
    /* Leave edit mode before any guard can bail out. Every early return below
       used to strand the header as an input that blur and Enter both ignored,
       with Escape the only way back to the project name. */
    setEditingProjectName(null);
    /* The list is not the only place the project is known: detail can be seeded
       from selectedProject before the list loads, and a second rename is
       submitted before the refetch carrying the first one lands. */
    const sourceProject = projects.find((project) => !project.shared && project.name === oldName)
      || (detailProject?.name === oldName ? detailProject : null);
    if (!sourceProject) return;
    if (!canUseSharedResource(sourceProject, 'canRename')) {
      alert(t('projectsView.noRenamePermission'));
      return;
    }
    const next = (rawNext || '').trim();
    if (!next || next === projectEditableName(sourceProject)) return;
    try {
      const result = await renameProject(sourceProject, next);
      const finalName = result?.name || next;
      const finalPath = result?.path || sourceProject.path;
      // If we're sitting in detail mode for the renamed project, swap
      // the local detailProject so the breadcrumb shows the new name
      // immediately — App.jsx's selectedProject won't update until the
      // user re-enters the project from the grid.
      setDetailProject((current) => {
        if (!current) return current;
        const isRenamedProject = sourceProject.id && current.id
          ? sourceProject.id === current.id
          : current.name === oldName;
        return isRenamedProject
          ? { ...current, ...result, name: finalName, path: finalPath }
          : current;
      });
      // App-level listener refetches projects on this event.
      window.dispatchEvent(new CustomEvent('anton:projects-changed'));
    } catch (e) {
      alert(t('projectsView.renameFailed', { error: String(e?.message || e) }));
    }
  };

  const handleReveal = async (project) => {
    if (!project?.path) return;
    try { await revealProjectInFinder(project.path); } catch {}
  };

  // Filter + sort, with pinned items always at the top.
  const visibleProjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = [...projects];
    // Label OR slug: searching only the slug loses the project the user
    // can see in the list (ENG-1676).
    if (q) list = list.filter((p) => projectMatches(p, q));

    const ts = (p) => timestampOfProject(p, tasks);
    const taskCountOf = (p) => p.shared ? 0 : (tasks || []).filter((t) =>
      t.projectName === p.name || t.projectPath === p.path,
    ).length;

    list.sort((a, b) => {
      switch (sort) {
        // By the label, not the slug: an A-Z sort keyed on `untitled-project-2`
        // renders as no order at all for a non-Latin project (ENG-1676).
        case 'name':         return (projectLabel(a) || '').localeCompare(projectLabel(b) || '');
        case 'most-active':  return taskCountOf(b) - taskCountOf(a);
        case 'least-active': return taskCountOf(a) - taskCountOf(b);
        case 'recent':
        default:             return ts(b) - ts(a);
      }
    });

    // Pinned to top, preserving relative sort within each group.
    const pinnedList   = list.filter((p) => pinned.has(p.shared ? p.id : p.name));
    const unpinnedList = list.filter((p) => !pinned.has(p.shared ? p.id : p.name));
    return [...pinnedList, ...unpinnedList];
  }, [projects, tasks, search, sort, pinned]);

  // The signed-in person, so their own projects read "Created by you". Read
  // only when a project carries who made it.
  const listViewer = useAccountUser(false, { active: (projects || []).some((p) => p?.attribution) });
  // What the card and the row share; the card adds selection.
  const itemProps = (p) => ({
    viewerEmail: listViewer?.email ?? null,
    project: p,
    tasks,
    scheduled,
    pinned: pinned.has(p.shared ? p.id : p.name),
    editing: !p.shared && editingProjectName === p.name,
    deleting: isDeleting(p),
    onOpen: handleOpen,
    onTogglePin: (proj, next) => togglePin(proj.shared ? proj.id : proj.name, next),
    onMenuOpen: (proj, rect) => setMenuFor({ project: proj, rect }),
    onRenameSubmit: (next) => handleRenameSubmit(p.name, next),
    onRenameCancel: handleRenameCancel,
    sharingTag: !sharingOn ? null
      : projectSection(p) === 'mine'
        ? <ProjectAccessTag project={p} orgName={orgName} teams={teams} />
        : <ProjectSharedTags project={p} ownerName={ownerNameOf(p)} orgName={orgName} teams={teams} />,
  });
  const sections = sharingOn ? groupProjectsBySection(visibleProjects) : null;
  const renderGrid = (list, className) => (
    <CardGrid className={className}>
      {list.map((p) => (
        <ProjectCard key={p.id || p.name || p.path} {...itemProps(p)} isSelected={selectedProject?.id === p.id} />
      ))}
    </CardGrid>
  );
  const renderList = (list, className, groupProps = {}) => (
    <ListGroup className={className} {...groupProps}>
      {list.map((p) => (
        <ProjectRow key={p.id || p.name || p.path} {...itemProps(p)} />
      ))}
    </ListGroup>
  );

  if (detailProject?.shared) {
    return <SharedProjectFiles key={detailProject.id} project={detailProject} onShowAll={() => setDetailProject(null)} />;
  }

  if (detailProject) {
    return (
      <ProjectDetail
        project={detailProject}
        projects={projects}
        tasks={tasks}
        scheduled={scheduled}
        models={models}
        modelMeta={modelMeta}
        model={model}
        onModelChange={onModelChange}
        effort={effort}
        onEffortChange={onEffortChange}
        onSend={onSendInProject}
        onSelectTask={onSelectTask}
        onDeleteTask={onDeleteTask}
        onMoveTaskToProject={onMoveTaskToProject}
        codingModeEnabled={codingModeEnabled}
        attachments={attachments}
        connectors={connectors}
        onNavigateToConnectors={onNavigateToConnectors}
        onAttachFiles={onAttachFiles}
        onAddGoogleDriveFiles={onAddGoogleDriveFiles}
        onAddNotionPages={onAddNotionPages}
        onAddSharePointFiles={onAddSharePointFiles}
        onAddGoogleDriveProjectFiles={onAddGoogleDriveProjectFiles}
        onFetchGoogleDriveProjectFiles={onFetchGoogleDriveProjectFiles}
        onRemoveGoogleDriveProjectFile={onRemoveGoogleDriveProjectFile}
        onAddNotionProjectPages={onAddNotionProjectPages}
        onFetchNotionProjectPages={onFetchNotionProjectPages}
        onRemoveNotionProjectPage={onRemoveNotionProjectPage}
        onRemoveAttachment={onRemoveAttachment}
        disabledConnections={disabledConnections}
        onUpdateConnectorMute={onUpdateConnectorMute}
        onStartVoiceCall={onStartVoiceCall}
        composerVoiceCall={composerVoiceCall}
        dictationAvailable={dictationAvailable}
        topShortcuts={topShortcuts}
        browserSwitch={browserSwitch}
        onOpenSettings={onOpenSettings}
        codingModelDefault={codingModelDefault}
        harnessClaudeCodeEnabled={harnessClaudeCodeEnabled}
        showMobileContext={isMobile}
        sharing={projectSharing}
        onSharingChanged={handleSharingChanged}
        onMakeDefault={onMakeDefaultProject}
        onShowAll={() => setDetailProject(null)}
        editing={editingProjectName === detailProject.name}
        deleting={isDeleting(detailProject)}
        onRenameStart={handleRenameStart}
        onRenameSubmit={(rawNext) => handleRenameSubmit(detailProject.name, rawNext)}
        onRenameCancel={handleRenameCancel}
        onReveal={handleReveal}
        onDelete={(proj) => {
          onDeleteProject?.(proj);
        }}
        onOpenSchedule={onOpenSchedule}
      />
    );
  }

  return (
    // Background intentionally omitted so the gravity-field canvas
    // painted behind the React root shows through. Earlier this was
    // `background: 'var(--bg)'`, which masked the field on this view.
    <div className="scroll-clean flex-1 overflow-y-auto flex flex-col">
      <PageHeader
        title={t('projectsView.title')}
        subtitle={t('projectsView.subtitle', { agent: agentLabel ?? t('projectsView.theAgent') })}
        // No browser shortcut on the list (ENG-5106): nothing here runs in it;
        // a project's own page and its tasks keep it.
        actions={<NewProjectButton onClick={handleNewProject} />}
        // Bake the breathing room into the header itself rather than a
        // sibling spacer. The previous 18px spacer div collapsed in
        // some grid-view layouts (the flex column let it disappear
        // under certain content heights), which made the gap between
        // subtitle and the search bar look smaller in grid than in
        // list. Embedding it as `marginBottom` on the subtitle makes
        // the spacing immune to whatever the body below decides to do.
      />

      {(loading || projects.length > 0) && (
        <FilterRow
          search={
            <SearchInput
              value={search}
              onChange={setSearch}
              inputRef={searchRef}
              placeholder={t('projectsView.searchPlaceholder')}
            />
          }
          sort={<SortPill value={sort} onChange={setSort} options={sortOptions(t)} />}
          view={<ViewToggle value={view} onValueChange={setView} />}
          counts={loading ? null : (
            <ProjectsCounts
              search={search}
              total={projects.length}
              filtered={visibleProjects.length}
              pinnedCount={visibleProjects.filter((p) => pinned.has(p.name)).length}
            />
          )}
        />
      )}

      <CollectionState
        loading={loading}
        total={projects.length}
        shown={visibleProjects.length}
        query={search}
        onClear={() => setSearch('')}
        // The skeleton takes the loaded layout's own wrapper classes.
        skeleton={effectiveView === 'grid' ? 'cards' : 'group'}
        skeletonClassName={effectiveView === 'grid' ? GRID_CLASS : LIST_CLASS}
        empty={{
          icon: Ico.folder(20),
          title: t('projectsView.empty.title'),
          description: t('projectsView.empty.description'),
          // proj-new-action: hidden on phones, where the FAB is the create entry.
          action: { label: t('projectsView.empty.action'), onClick: handleNewProject, className: 'proj-new-action' },
          className: 'mx-8 max-sm:mx-3.5 mb-8',
        }}
      >
        {sections ? (
          // "Yours" and "Shared by others", as the Artifacts page (ENG-4943).
          effectiveView === 'grid' ? (
            <div className={`${GRID_CLASS} flex flex-col gap-6`}>
              {sections.map((section) => (
                <section key={section.id} aria-label={section.title} className="flex flex-col gap-3">
                  <div className="flex items-center gap-2 font-body text-[13px] font-semibold text-ink">
                    <SharingSectionTitle section={section} className="m-0 text-[13px] font-semibold" />
                    <span className="font-normal text-ink-4" data-testid="section-count">{section.projects.length}</span>
                  </div>
                  {renderGrid(section.projects, '')}
                </section>
              ))}
            </div>
          ) : (
            <div className={`${LIST_CLASS} flex flex-col gap-6`}>
              {sections.map((section) => (
                <div key={section.id}>
                  {renderList(section.projects, '', {
                    'aria-label': section.title,
                    title: <SharingSectionTitle section={section} className="m-0 text-[13px] font-semibold" />,
                    description: <span data-testid="section-count">{section.projects.length}</span>,
                  })}
                </div>
              ))}
            </div>
          )
        ) : effectiveView === 'grid' ? renderGrid(visibleProjects, GRID_CLASS) : renderList(visibleProjects, LIST_CLASS)}
      </CollectionState>

      <ProjectMenu
        open={!!menuFor}
        anchorRect={menuFor?.rect}
        project={menuFor?.project}
        pinned={menuFor ? pinned.has(menuFor.project.shared ? menuFor.project.id : menuFor.project.name) : false}
        isReserved={isReservedProject(menuFor?.project)}
        undeletable={isUndeletableProject(menuFor?.project)}
        onClose={() => setMenuFor(null)}
        onMakeDefault={onMakeDefaultProject}
        onOpen={handleOpen}
        onRename={handleRenameStart}
        onTogglePin={(proj, next) => togglePin(proj.shared ? proj.id : proj.name, next)}
        onReveal={host.isWeb ? undefined : handleReveal}
        onDelete={(proj) => onDeleteProject?.(proj)}
      />

      {/* "Start a new project" modal — replaces the inline-edit
          dashed card pattern. Owns name + instructions + file
          uploads, then notifies the parent so the projects list
          refetches and the new project appears in the grid. */}
      <NewProjectModal
        from="projects_page"
        open={creating}
        cloneRepositories
        onClose={() => setCreating(false)}
        onCreated={(result) => {
          // Reuse the existing parent callback so the App-level
          // listener refetches projects and updates the active
          // project pointer. `result.name` is the canonical
          // sanitised name returned by the server.
          onCreateProject?.({ name: result?.name, _alreadyCreated: true });
        }}
      />
    </div>
  );
}
