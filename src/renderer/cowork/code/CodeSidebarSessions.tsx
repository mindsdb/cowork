import { useMemo, useState } from 'react';

import i18n, { useTranslation } from '../../lib/i18n';
import Ico from '../components/Icons';
import { SidebarTaskRow, type TaskMarkState } from '../components/SidebarTaskRow';
import Button from '../components/ui/Button';
import Menu from '../components/ui/Menu';
import type { CodingSession } from './api';
import { compactAge } from '../lib/formatTime';
import { codingSessionStatus, repositoryLabel } from './presentation';
import { useTaskSeen } from './taskSeen';
import { useCodeTaskMenu } from './useCodeTaskMenu';


type Organization = 'project' | 'list';
type SortOrder = 'priority' | 'updated';

const PREFERENCES_KEY = 'cowork:code-task-navigation:v1';

function initialPreferences(): { organization: Organization; sortOrder: SortOrder } {
  try {
    const stored = JSON.parse(window.localStorage.getItem(PREFERENCES_KEY) || '{}');
    return {
      organization: stored.organization === 'project' ? 'project' : 'list',
      sortOrder: stored.sortOrder === 'updated' ? 'updated' : 'priority',
    };
  } catch {
    return { organization: 'list', sortOrder: 'priority' };
  }
}

function priority(session: CodingSession): number {
  const tone = codingSessionStatus(session).tone;
  if (tone === 'warning' || tone === 'danger') return 0;
  if (tone === 'accent') return 1;
  return 2;
}

function compareSessions(left: CodingSession, right: CodingSession, sortOrder: SortOrder): number {
  const priorityDelta = sortOrder === 'priority' ? priority(left) - priority(right) : 0;
  return priorityDelta || Date.parse(right.updated_at) - Date.parse(left.updated_at);
}

function projectLabel(session: CodingSession): string {
  return session.project_name?.trim() || i18n.t('sidebarSessions.noProject', { ns: 'code' });
}

export function CodeSidebarSessions({
  sessions,
  selectedId,
  onSelect,
  onSetPinned,
  onRename,
  onSetArchived,
  onDelete,
  showCounters = false,
}: {
  sessions: CodingSession[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onSetPinned: (id: string, pinned: boolean) => Promise<void>;
  onRename: (id: string, title: string) => Promise<void>;
  onSetArchived: (id: string, archived: boolean) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  /** The "Show nav-panel counters" setting: row dates and group counts, as in Cowork's rows. */
  showCounters?: boolean;
}) {
  const { t } = useTranslation('code');
  const preferences = useMemo(() => initialPreferences(), []);
  const isUnread = useTaskSeen(sessions, selectedId);
  const [organization, setOrganization] = useState<Organization>(preferences.organization);
  const [sortOrder, setSortOrder] = useState<SortOrder>(preferences.sortOrder);
  const [pinOverrides, setPinOverrides] = useState<Record<string, boolean>>({});
  const [pinBusy, setPinBusy] = useState<Set<string>>(() => new Set());
  const [rowError, setRowError] = useState<string | null>(null);

  const [syncedSessions, setSyncedSessions] = useState(sessions);
  if (syncedSessions !== sessions) {
    setSyncedSessions(sessions);
    setPinOverrides((current) => {
      const next = { ...current };
      let changed = false;
      sessions.forEach((session) => {
        if (session.id in next && Boolean(session.pinned) === next[session.id]) {
          delete next[session.id];
          changed = true;
        }
      });
      return changed ? next : current;
    });
  }

  const updatePreference = (nextOrganization: Organization, nextSortOrder: SortOrder) => {
    setOrganization(nextOrganization);
    setSortOrder(nextSortOrder);
    try {
      window.localStorage.setItem(PREFERENCES_KEY, JSON.stringify({
        organization: nextOrganization,
        sortOrder: nextSortOrder,
      }));
    } catch {
      // The preference remains valid for this window when storage is unavailable.
    }
  };

  const visibleSessions = useMemo(() => sessions.map((session) => (
    session.id in pinOverrides ? { ...session, pinned: pinOverrides[session.id] } : session
  )), [pinOverrides, sessions]);
  const ordered = useMemo(() => visibleSessions
    .filter((session) => !session.archived)
    .sort((left, right) => compareSessions(left, right, sortOrder)), [sortOrder, visibleSessions]);
  // Archived tasks stay in reach without a section of their own: last, greyed,
  // newest first.
  const archived = useMemo(() => visibleSessions
    .filter((session) => session.archived)
    .sort((left, right) => Date.parse(right.updated_at) - Date.parse(left.updated_at)), [visibleSessions]);
  const pinned = ordered.filter((session) => session.pinned);
  const unpinned = ordered.filter((session) => !session.pinned);

  const projectGroups = new Map<string, CodingSession[]>();
  unpinned.forEach((session) => {
    const label = projectLabel(session);
    projectGroups.set(label, [...(projectGroups.get(label) || []), session]);
  });
  const projects = [...projectGroups.entries()];

  const togglePinned = async (session: CodingSession) => {
    if (pinBusy.has(session.id)) return;
    const nextPinned = !session.pinned;
    setRowError(null);
    setPinOverrides((current) => ({ ...current, [session.id]: nextPinned }));
    setPinBusy((current) => new Set(current).add(session.id));
    try {
      await onSetPinned(session.id, nextPinned);
    } catch {
      setPinOverrides((current) => {
        const next = { ...current };
        delete next[session.id];
        return next;
      });
      setRowError(nextPinned ? t('sidebarSessions.errors.pin') : t('sidebarSessions.errors.unpin'));
    } finally {
      setPinBusy((current) => {
        const next = new Set(current);
        next.delete(session.id);
        return next;
      });
    }
  };

  const taskMenu = useCodeTaskMenu({
    onTogglePinned: (session) => void togglePinned(session),
    onRename,
    onSetArchived,
    onDelete,
    onError: setRowError,
  });

  const rename = (session: CodingSession, title: string) => {
    setRowError(null);
    onRename(session.id, title).catch(() => setRowError(t('renameTask.failed')));
  };

  const sessionRow = (session: CodingSession) => {
    const status = codingSessionStatus(session);
    const repository = repositoryLabel(session);
    const updated = compactAge(session.updated_at);
    const unread = isUnread(session);
    const archived = Boolean(session.archived);
    const title = session.title || t('sidebarSessions.untitled');
    // A mark is kept for work in motion and for what needs the user; a
    // finished task only earns one until it has been seen.
    const mark: TaskMarkState | null = status.tone === 'accent' ? { tone: 'working', label: status.label }
      : status.tone === 'warning' || status.tone === 'danger' ? { tone: status.tone, label: status.label, showLabel: true }
        : unread ? { tone: 'new', label: status.label } : null;
    return (
      <SidebarTaskRow
        key={session.id}
        title={title}
        label={t('sidebarSessions.rowAriaLabel', { title, status: archived ? t('sidebarSessions.archived') : status.label, unread: unread ? 'yes' : 'no', repository, updated })}
        // The project is left to the tooltip and accessible name: rows mostly
        // share one, and Organize › Projects groups by it.
        tooltip={`${title} · ${repository}`}
        mark={mark}
        // The date only with counters on, as in Cowork's rows.
        aside={archived ? t('sidebarSessions.archived') : (showCounters ? updated : null)}
        selected={selectedId === session.id}
        archived={archived}
        onOpen={() => onSelect(session.id)}
        menuLabel={t('sidebarSessions.actionsFor', { name: session.title || t('sidebarSessions.untitledLower') })}
        menuItems={(startRename) => taskMenu.items(session, { pinBusy: pinBusy.has(session.id), onRename: startRename })}
        onRename={(next) => rename(session, next)}
      />
    );
  };

  const sessionGroup = (label: string, items: CodingSession[]) => items.length ? (
    <section className="code-sidebar-session-group" key={label} aria-label={label}>
      <div className="code-sidebar-session-group__label"><span>{label}</span>{showCounters && <b>{items.length}</b>}</div>
      {items.map(sessionRow)}
    </section>
  ) : null;

  const menuItems = [
    { heading: <span className="code-sidebar-organize-menu__heading">{t('sidebarSessions.organize')}</span>, id: 'organize-heading' },
    {
      id: 'organize-project', icon: Ico.folder(14), label: t('sidebarSessions.projects'), hint: organization === 'project' ? '✓' : undefined,
      aria: { 'aria-current': organization === 'project' ? 'true' : undefined },
      onClick: () => updatePreference('project', sortOrder),
    },
    {
      id: 'organize-list', icon: Ico.list(14), label: t('sidebarSessions.taskList'), hint: organization === 'list' ? '✓' : undefined,
      aria: { 'aria-current': organization === 'list' ? 'true' : undefined },
      onClick: () => updatePreference('list', sortOrder),
    },
    { separator: true, id: 'organize-separator' },
    { heading: <span className="code-sidebar-organize-menu__heading">{t('sidebarSessions.sort')}</span>, id: 'sort-heading' },
    {
      id: 'sort-priority', icon: Ico.slider(14), label: t('sidebarSessions.priority'), hint: sortOrder === 'priority' ? '✓' : undefined,
      aria: { 'aria-current': sortOrder === 'priority' ? 'true' : undefined },
      onClick: () => updatePreference(organization, 'priority'),
    },
    {
      id: 'sort-updated', icon: Ico.clock(14), label: t('sidebarSessions.lastUpdated'), hint: sortOrder === 'updated' ? '✓' : undefined,
      aria: { 'aria-current': sortOrder === 'updated' ? 'true' : undefined },
      onClick: () => updatePreference(organization, 'updated'),
    },
  ];

  return (
    <div className="code-sidebar-sessions">
      <div className="section-label code-sidebar-sessions__label">
        <span>{t('sidebarSessions.title')}</span>
        <Menu
          // Icon-only, like the heading's peers: a labelled button made the
          // heading read as a toolbar.
          trigger={(
            <Button icon size="xxs" variant="subtle" className="code-sidebar-organize-trigger" aria-label={t('sidebarSessions.organizeAriaLabel')}>
              {Ico.slider(12)}
            </Button>
          )}
          tooltip={t('sidebarSessions.organize')}
          items={menuItems}
          side="bottom"
          align="end"
          width={190}
          ariaLabel={t('sidebarSessions.organizeAriaLabel')}
        />
      </div>
      {rowError && <div className="code-sidebar-sessions__error" role="status">{rowError}</div>}
      <div className="scroll-clean code-sidebar-sessions__list">
        {ordered.length === 0 && archived.length === 0 && (
          <div className="code-sidebar-sessions__empty">
            {t('sidebarSessions.empty')}
          </div>
        )}
        {sessionGroup(t('sidebarSessions.pinned'), pinned)}
        {organization === 'project'
          ? projects.map(([label, items]) => sessionGroup(label, items))
          // One list either way: priority order already puts what needs you
          // first and work in motion next, and each row's status shows why.
          : unpinned.map(sessionRow)}
        {archived.length > 0 && ordered.length > 0 && <div className="code-sidebar-sessions__divider" aria-hidden="true" />}
        {archived.map(sessionRow)}
      </div>
      {taskMenu.dialogs}
    </div>
  );
}
