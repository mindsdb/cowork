// A project as a collection item: a card in the grid (ProjectCard) or a
// row in the list (ProjectRow). Both are built from one slot set on the
// collection kit — name-led, the latest task as the description, and a
// quiet meta line (last activity, running tasks, stats). Pin + ⋯ sit in
// the kit's item actions.
// The title is a real button stretched over the item, so it opens on
// click, Enter or Space anywhere outside the actions.

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { projectEditableName, projectLabel } from '../../lib/projectLabel';
import Ico from '../Icons';
import { Button, Tooltip } from '../ui';
import { cn } from '../../lib/cn';
import { ItemCard, ListItem } from '../collection';
import { fetchMemory, fetchArtifacts, countNonEmptyMemory } from '../../api';
import { belongsToProject } from '../../lib/artifactProject';
import { isSameEmail } from '../SharedResourceAttribution';
import SharedProjectReference from './SharedProjectReference';
import { isReservedProject, sharedResourceAttribution } from '../../lib/sharedResourceAccess';
import { DefaultProjectBadge, showsDefaultBadge } from './ProjectAccessTag';
import i18n, { useTranslation } from '../../../lib/i18n';

function tasksFor(project, tasks) {
  if (project?.shared) return [];
  return (tasks || []).filter((t) =>
    t.projectName === project?.name || t.projectPath === project?.path,
  );
}

// Pull the most recent task title as the activity line. The handoff
// asks for ~50–80 chars clamped to 2 lines via -webkit-line-clamp.
function activitySummary(project, tasks) {
  const list = tasksFor(project, tasks);
  if (list.length === 0) return null;
  const sorted = [...list].sort((a, b) => {
    const ta = Date.parse(a.updatedAt || '') || 0;
    const tb = Date.parse(b.updatedAt || '') || 0;
    return tb - ta;
  });
  const top = sorted[0];
  return { text: top?.title || i18n.t('projectCard.untitledTask', { ns: 'projects' }) };
}

function useProjectStats(project, { tasks = [], scheduled = [] }) {
  const [memCount, setMemCount] = useState(null);
  const [artCount, setArtCount] = useState(null);

  // The effect asks again when the project's id or path changes, not when a
  // refetched list hands over an equal project object.
  const readMemory = useEffectEvent(() => fetchMemory(project));
  useEffect(() => {
    if (project?.shared || (!project?.id && !project?.path)) return;
    let cancelled = false;
    readMemory().then((data) => {
      if (cancelled) return;
      setMemCount(countNonEmptyMemory(data));
    }).catch(() => setMemCount(0));
    return () => { cancelled = true; };
  }, [project?.id, project?.path, project?.shared]);

  const projectId = project?.id;
  const projectPath = project?.path;
  useEffect(() => {
    if (!projectPath) return;
    const identity = { id: projectId, path: projectPath };
    let cancelled = false;
    fetchArtifacts().then((data) => {
      if (cancelled || !Array.isArray(data)) return;
      setArtCount(data.filter((a) => belongsToProject(a, identity)).length);
    }).catch(() => { if (!cancelled) setArtCount(0); });
    return () => { cancelled = true; };
  }, [projectId, projectPath]);

  return {
    tasks: tasksFor(project, tasks).length,
    memories: memCount ?? 0,
    schedules: project?.shared || !project?.id ? 0
      : (scheduled || []).filter((s) => s.projectId === project.id).length,
    artifacts: artCount ?? 0,
  };
}

// Full-word pluralized labels for the stats row, keyed the same as the
// `useProjectStats` shape (catalog keys projectCard.stats.<key>, ICU plurals).
// Pure — exported so the pluralization + zero-filtering logic can be
// unit-tested without mounting the card.

// Zero/undefined stats are omitted entirely (not dimmed) — a quieter
// take on "nothing here yet" than the old D1Stat's ink-5 treatment.
export function visibleStats(stats = {}) {
  const out = [];
  for (const key of ['tasks', 'memories', 'schedules', 'artifacts']) {
    const value = Number(stats?.[key]) || 0;
    if (value <= 0) continue;
    out.push({ key, label: i18n.t(`projectCard.stats.${key}`, { ns: 'projects', count: value }) });
  }
  return out;
}

// The pin and kebab are small ghost icon Buttons, like the kit's item menus.
// The legacy class keeps their 44px coarse-pointer tap target (globals.css).
const ACTION_TRIGGER = 'project-action-trigger';

// One slot set for the grid card and the list row.
function useProjectSlots({
  project,
  isSelected = false,
  // The project in use, for a grid that stays when a card is picked.
  isCurrent = false,
  tasks = [],
  scheduled = [],
  pinned = false,
  editing = false,
  // The server is still working through this project's delete. The item stays
  // put until DELETE succeeds, so it says it is waiting and drops the actions
  // that would fire a second one.
  deleting = false,
  onOpen,
  onTogglePin,
  onMenuOpen,
  onRenameSubmit,
  onRenameCancel,
  // Who can see it, in MindsHub mode (ENG-4943): the access tag on the
  // caller's own project, or who shared someone else's. Null otherwise.
  sharingTag = null,
  // The signed-in person's email: their own project reads "Created by you".
  viewerEmail = null,
}) {
  const { t } = useTranslation('projects');
  const stats = useProjectStats(project, { tasks, scheduled });
  const cardStats = visibleStats(stats);
  const summary = activitySummary(project, tasks);
  const running = tasksFor(project, tasks).filter((t) => t.status === 'active').length;
  const { t: tl } = useTranslation('library');
  const createdBy = sharedResourceAttribution(project)?.createdBy;
  const triggerRef = useRef(null);
  const renameInputRef = useRef(null);
  const isReserved = isReservedProject(project);

  // When entering edit mode, focus + select the entire name on the
  // next paint so the user can type immediately to replace it (or
  // arrow-key into the existing name to tweak).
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

  const title = editing ? (
    <input
      ref={renameInputRef}
      type="text"
      defaultValue={projectEditableName(project)}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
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
      className="w-full min-w-0 rounded-md border border-solid border-accent bg-surface-2 px-1.5 py-0.5 font-body text-[length:inherit] font-medium text-ink [outline:none]"
    />
  ) : projectLabel(project);

  // Withheld (not hidden) while the delete is on the wire, and the kebab for
  // a reserved project, so no stylesheet can revive a control that must not fire.
  const actions = !deleting && (
    <>
      <Tooltip content={pinned ? t('projectCard.unpin') : t('projectCard.pin')}>
        <Button
          icon
          size="sm"
          variant="subtle"
          onClick={(e) => { e.stopPropagation(); onTogglePin?.(project, !pinned); }}
          onKeyDown={(e) => e.stopPropagation()}
          aria-label={pinned ? t('projectCard.unpin') : t('projectCard.pin')}
          aria-pressed={pinned}
          className={ACTION_TRIGGER}
        >
          {/* A pinned project's pin keeps the accent, hover included. */}
          <span className={cn('inline-flex', pinned && 'text-accent')}>{Ico.pin(14)}</span>
        </Button>
      </Tooltip>
      {!isReserved && (
        <Tooltip content={t('projectCard.menu')}>
          <Button
            ref={triggerRef}
            icon
            size="sm"
            variant="subtle"
            onClick={(e) => {
              e.stopPropagation();
              onMenuOpen?.(project, triggerRef.current?.getBoundingClientRect());
            }}
            onKeyDown={(e) => e.stopPropagation()}
            aria-label={t('projectCard.menu')}
            className={ACTION_TRIGGER}
          >
            {Ico.moreVert(16)}
          </Button>
        </Tooltip>
      )}
    </>
  );

  return {
    leading: Ico.folder(14),
    title,
    actions: actions || undefined,
    // The caller's default for new tasks (ENG-5823) sits beside the name.
    badges: showsDefaultBadge(project) ? <DefaultProjectBadge project={project} /> : undefined,
    sharingTag,
    selected: isSelected || isCurrent || editing,
    'aria-current': isCurrent || undefined,
    busy: deleting,
    onActivate: editing ? undefined : () => onOpen?.(project),
    // App.jsx marks a task active while a turn streams: the project's live work.
    state: running > 0 ? { tone: 'accent', label: t('projectCard.running', { count: running }) } : undefined,
    description: deleting ? t('projectCard.deleting')
      : project.shared ? t('projectCard.sharedReadOnly')
      : summary ? summary.text
      : <span className="italic text-ink-4">{t('projectCard.noActivity')}</span>,
    children: <SharedProjectReference project={project} />,
    context: cardStats.map((s) => s.label).join(' · ') || undefined,
    // Who made it says something only when it wasn't you.
    meta: createdBy && !(viewerEmail && isSameEmail(createdBy, viewerEmail))
      ? <span>{tl('attribution.createdBy', { name: createdBy })}</span>
      : undefined,
  };
}

/** Grid layout: a project is a place you open and work in. */
export function ProjectCard(props) {
  const { sharingTag, context, ...slots } = useProjectSlots(props);
  // The name gets its line: who can see it leads the footer instead.
  const footer = sharingTag || context ? <span className="inline-flex min-w-0 items-center gap-3">{sharingTag}{context}</span> : undefined;
  return <ItemCard {...slots} context={footer} />;
}

/** List layout: one line, so the latest activity and who made it stay on
 *  the card; the row keeps its state and counts. */
export function ProjectRow(props) {
  const { description, children: _c, meta: _m, sharingTag, badges, ...slots } = useProjectSlots(props);
  // A row has room beside the name for who can see it.
  // With no description line, a delete in flight says so in the context column.
  return <ListItem {...slots} badges={badges || sharingTag ? <>{badges}{sharingTag}</> : undefined} context={slots.busy ? description : slots.context} />;
}
