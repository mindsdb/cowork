// A project as a collection item: a card in the grid (ProjectCard) or a
// row in the list (ProjectRow). Both are built from one slot set on the
// collection kit — name-led, the latest task as the description, and a
// quiet meta line (last activity, running tasks, stats). Pin + ⋯ sit in
// the kit's item actions.
// The title is a real button stretched over the item, so it opens on
// click, Enter or Space anywhere outside the actions.

import { useEffect, useRef, useState } from 'react';
import { projectEditableName, projectLabel } from '../../lib/projectLabel';
import Ico from '../Icons';
import { Button, Tooltip } from '../ui';
import { cn } from '../../lib/cn';
import { ItemCard, ListItem, StatusDot } from '../collection';
import { fetchMemory, fetchArtifacts, countNonEmptyMemory } from '../../api';
import { relativeAge } from '../../lib/formatTime';
import { belongsToProject } from '../../lib/artifactProject';
import SharedResourceAttribution from '../SharedResourceAttribution';
import SharedProjectReference from './SharedProjectReference';
import { isReservedProject } from '../../lib/sharedResourceAccess';
import { isCloudItem } from '../../lib/cloudItems';
import ProjectPlaceIcon from '../cloud/ProjectPlaceIcon';
import CloudBadge from '../cloud/CloudBadge';
import i18n, { useTranslation } from '../../../lib/i18n';

function tasksFor(project, tasks) {
  if (project?.shared) return [];
  return (tasks || []).filter((t) =>
    t.projectName === project?.name || t.projectPath === project?.path,
  );
}

// Compute "active" — at least one task in this project has a running
// stream OR has been touched within the last hour.
function isProjectActive(project, tasks) {
  const list = tasksFor(project, tasks);
  if (list.some((t) => t.status === 'active')) return true;
  const HOUR = 60 * 60 * 1000;
  return list.some((t) => {
    const ts = Date.parse(t.updatedAt || t.subtitle || '');
    return Number.isFinite(ts) && Date.now() - ts < HOUR;
  });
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
  return {
    text: top?.title || i18n.t('projectCard.untitledTask', { ns: 'projects' }),
    time: relativeAge(top?.updatedAt) || top?.subtitle || '',
  };
}

function useProjectStats(project, { tasks = [], scheduled = [] }) {
  const [memCount, setMemCount] = useState(null);
  const [artCount, setArtCount] = useState(null);

  // A cloud project's memory and artifacts are the cloud's, not this server's.
  const cloud = isCloudItem(project);
  useEffect(() => {
    if (cloud || project?.shared || (!project?.id && !project?.path)) return;
    let cancelled = false;
    fetchMemory(project).then((data) => {
      if (cancelled) return;
      setMemCount(countNonEmptyMemory(data));
    }).catch(() => setMemCount(0));
    return () => { cancelled = true; };
  }, [cloud, project?.id, project?.path, project?.shared]);

  useEffect(() => {
    if (cloud || !project?.path) return;
    let cancelled = false;
    fetchArtifacts().then((data) => {
      if (cancelled || !Array.isArray(data)) return;
      setArtCount(data.filter((a) => belongsToProject(a, project)).length);
    }).catch(() => setArtCount(0));
    return () => { cancelled = true; };
  }, [cloud, project?.path]);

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

const NO_ITEMS = Object.freeze([]);

// The pin and kebab are small ghost icon Buttons, like the kit's item menus.
// The legacy class keeps their 44px coarse-pointer tap target (globals.css).
const ACTION_TRIGGER = 'project-action-trigger';

// One slot set for the grid card and the list row.
function useProjectSlots({
  project,
  isSelected = false,
  tasks: givenTasks = [],
  scheduled: givenScheduled = [],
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
  // A project in the person's Cowork Cloud (ENG-4938): marked, opened in the
  // browser, and never matched against this computer's tasks and schedules,
  // which can name a local project of the same name.
  const inCloud = isCloudItem(project);
  const tasks = inCloud ? NO_ITEMS : givenTasks;
  const scheduled = inCloud ? NO_ITEMS : givenScheduled;
  const stats = useProjectStats(project, { tasks, scheduled });
  const cardStats = visibleStats(stats);
  const summary = activitySummary(project, tasks);
  const active = isProjectActive(project, tasks);
  // App.jsx sets task.status to 'active' while a turn streams, so this is
  // the project's live in-flight work.
  const running = tasksFor(project, tasks).filter((t) => t.status === 'active').length;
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
      {!isReserved && !inCloud && (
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

  const when = summary?.time || '—';

  return {
    leading: <ProjectPlaceIcon cloud={inCloud} className="inline-flex" />,
    title,
    actions: actions || undefined,
    badges: (inCloud ? <CloudBadge /> : sharingTag) || undefined,
    selected: isSelected || editing,
    busy: deleting,
    onActivate: editing ? undefined : () => onOpen?.(project),
    description: deleting ? t('projectCard.deleting')
      : inCloud ? t('projectCard.inCloud')
      : project.shared ? t('projectCard.sharedReadOnly')
      : summary ? summary.text
      : <span className="italic text-ink-4">{t('projectCard.noActivity')}</span>,
    children: <SharedProjectReference project={project} />,
    // One quiet line, dot separated (ENG-5106): last activity, what runs, the
    // counts, then who made it and when, in the same type.
    meta: (
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
        {active ? <StatusDot tone="success">{when}</StatusDot> : <span className="whitespace-nowrap">{when}</span>}
        {running > 0 && <span className="whitespace-nowrap text-accent"><span aria-hidden="true" className="text-ink-4">· </span>{t('projectCard.running', { count: running })}</span>}
        {cardStats.length > 0 && <span className="min-w-0"><span aria-hidden="true">· </span>{cardStats.map((s) => s.label).join(' · ')}</span>}
        <SharedResourceAttribution resource={project} viewerEmail={viewerEmail} leadingSeparator inline />
      </span>
    ),
  };
}

/** Grid layout: a project is a place you open and work in. */
export function ProjectCard(props) {
  return <ItemCard {...useProjectSlots(props)} />;
}

/** List layout: the same slots as a row, meta inline instead of columns. */
export function ProjectRow(props) {
  return <ListItem {...useProjectSlots(props)} />;
}
