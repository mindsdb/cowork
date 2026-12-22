import { useMemo, useState } from 'react';

import i18n, { useTranslation } from '../../lib/i18n';
import Ico from '../components/Icons';
import Button from '../components/ui/Button';
import { Collapsible } from '../components/ui/Collapsible';
import Input from '../components/ui/Input';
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

function matchesSession(session: CodingSession, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  return `${session.title} ${repositoryLabel(session)} ${projectLabel(session)}`
    .toLowerCase()
    .includes(normalizedQuery);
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
  const [query, setQuery] = useState('');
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

  const normalizedQuery = query.trim().toLowerCase();
  const visibleSessions = useMemo(() => sessions.map((session) => (
    session.id in pinOverrides ? { ...session, pinned: pinOverrides[session.id] } : session
  )), [pinOverrides, sessions]);
  const ordered = useMemo(() => visibleSessions
    .filter((session) => !session.archived && matchesSession(session, normalizedQuery))
    .sort((left, right) => compareSessions(left, right, sortOrder)), [normalizedQuery, sortOrder, visibleSessions]);
  const pinned = ordered.filter((session) => session.pinned);
  const unpinned = ordered.filter((session) => !session.pinned);
  const archived = useMemo(() => visibleSessions
    .filter((session) => session.archived && matchesSession(session, normalizedQuery))
    .sort((left, right) => Date.parse(right.updated_at) - Date.parse(left.updated_at)), [normalizedQuery, visibleSessions]);
  // Archived stays folded until you open it, or until the selected task is one of them.
  const selectedArchived = archived.some((session) => session.id === selectedId);
  const [archivedOpen, setArchivedOpen] = useState(selectedArchived);
  const [wasSelectedArchived, setWasSelectedArchived] = useState(selectedArchived);
  if (wasSelectedArchived !== selectedArchived) {
    setWasSelectedArchived(selectedArchived);
    if (selectedArchived) setArchivedOpen(true);
  }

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

  const sessionRow = (session: CodingSession) => {
    const status = codingSessionStatus(session);
    const repository = repositoryLabel(session);
    const updated = compactAge(session.updated_at);
    const isPinned = Boolean(session.pinned);
    const unread = isUnread(session);
    // Colour and a label are kept for work in motion and for what needs the
    // user; a finished task only earns a mark until it has been seen.
    const working = status.tone === 'accent';
    const needsYou = status.tone === 'warning' || status.tone === 'danger';
    const resting = !working && !needsYou && !unread;
    // Live status always shows; the date only with counters on, as in
    // Cowork's rows. With nothing to show, the title runs to the row's end.
    const restingLabel = needsYou ? status.label : (showCounters ? updated : null);
    const hasAside = working || needsYou || unread || !!restingLabel;
    const name = session.title || t('sidebarSessions.untitledLower');
    const title = session.title || t('sidebarSessions.untitled');
    return (
      <div
        key={session.id}
        className={`code-sidebar-session-row${selectedId === session.id ? ' is-selected' : ''}${isPinned ? ' is-pinned' : ''}${resting ? ' is-resting' : ''}${hasAside ? ' has-aside' : ''}`}
      >
        {/* One line, like Cowork's recent rows: the title, then the live
            status (a spinner while it runs, or what needs you in its colour) or, at rest,
            when it last changed. The project is left to the tooltip and
            accessible name: rows mostly share one, and Organize › Projects
            groups by it. */}
        <button
          type="button"
          className="code-sidebar-session"
          onClick={() => onSelect(session.id)}
          aria-current={selectedId === session.id ? 'page' : undefined}
          aria-label={t('sidebarSessions.rowAriaLabel', { title, status: status.label, unread: unread ? 'yes' : 'no', repository, updated })}
          title={`${title} · ${repository}`}
        >
          <span className="code-sidebar-session__title">{title}</span>
          {hasAside && (
            <span className={`code-sidebar-session__aside${needsYou ? ` is-${status.tone}` : ''}`}>
              {working && <span className="code-sidebar-session__spinner" aria-hidden="true" />}
              {!working && needsYou && <span className={`code-status-dot is-${status.tone}`} aria-hidden="true" />}
              {!working && !needsYou && unread && <span className="code-status-dot is-unread" aria-hidden="true" />}
              {!working && restingLabel && <span className="code-sidebar-session__aside-label">{restingLabel}</span>}
            </span>
          )}
        </button>
        <Menu
          side="bottom"
          align="end"
          width={200}
          ariaLabel={t('sidebarSessions.actionsFor', { name })}
          trigger={(
            <Button icon size="xxs" variant="subtle" className="code-sidebar-session__menu" aria-label={t('sidebarSessions.actionsFor', { name })}>
              {Ico.moreVert(12)}
            </Button>
          )}
          items={taskMenu.items(session, { pinBusy: pinBusy.has(session.id) })}
        />
      </div>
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
          trigger={(
            <Button size="xxs" variant="subtle" className="code-sidebar-organize-trigger" aria-label={t('sidebarSessions.organizeAriaLabel')}>
              {Ico.slider(12)}<span>{t('sidebarSessions.organize')}</span>
            </Button>
          )}
          items={menuItems}
          side="bottom"
          align="end"
          width={190}
          ariaLabel={t('sidebarSessions.organizeAriaLabel')}
        />
      </div>
      {sessions.length >= 5 && (
        <Input
          type="search"
          value={query}
          onChange={setQuery}
          size="sm"
          leading={Ico.search(12)}
          wrapperClassName="code-sidebar-session-search"
          placeholder={t('sidebarSessions.searchPlaceholder')}
          aria-label={t('sidebarSessions.searchAriaLabel')}
        />
      )}
      {rowError && <div className="code-sidebar-sessions__error" role="status">{rowError}</div>}
      <div className="scroll-clean code-sidebar-sessions__list">
        {ordered.length === 0 && archived.length === 0 && (
          <div className="code-sidebar-sessions__empty">
            {normalizedQuery ? t('sidebarSessions.noMatch') : t('sidebarSessions.empty')}
          </div>
        )}
        {sessionGroup(t('sidebarSessions.pinned'), pinned)}
        {organization === 'project'
          ? projects.map(([label, items]) => sessionGroup(label, items))
          // One list either way: priority order already puts what needs you
          // first and work in motion next, and each row's status shows why.
          : unpinned.map(sessionRow)}
        {archived.length > 0 && (
          <Collapsible
            open={archivedOpen}
            onOpenChange={setArchivedOpen}
            variant="compact"
            className="code-sidebar-archived"
            triggerClassName="px-2.5"
            panelClassName="code-sidebar-archived__panel"
            title={t('sidebarSessions.archived')}
            meta={archived.length}
          >
            {archived.map(sessionRow)}
          </Collapsible>
        )}
      </div>
      {taskMenu.dialogs}
    </div>
  );
}
