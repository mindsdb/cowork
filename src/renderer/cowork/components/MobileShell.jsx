import { House, MessagesSquare, Folder, Files, ChevronLeft, Menu } from 'lucide-react';
import { tapFeedback } from '../../lib/mobileFeedback';
import { TabBar } from './ui/TabBar';
import { useRef, useState, useMemo, useEffect, useCallback } from 'react';
import { projectLabel, projectLabelByName } from '../lib/projectLabel';
import Ico from './Icons';
import { MobileChatHeaderTarget } from './MobileChatHeader';
import { Badge } from './ui';
import { brandLogoUrl, productName } from '../../lib/deploymentBrand';
import { STOCK_PRODUCT_NAME } from '../../../shared/product-name';
import { ConfirmModal } from './ConfirmModal';
import { useLogout, LOGOUT_CONFIRM_COPY } from '../hooks/useLogout';
import DesktopOfferModal from './DesktopOfferModal';
import { desktopOfferAvailable } from '../lib/desktopOffer';
import { UsageGaugeBar } from './usage/UsageGauge';
import { sharedTranslator, useTranslation } from '../../lib/i18n';
import { organizationLabel } from '../../../shared/minds-orgs';
import { useMindsOrgs } from '../hooks/useMindsOrgs';
import { rememberLastOrg } from '../lib/orgLanding';

function MobileOrganizationPicker({ user }) {
  const { t } = useTranslation('shell');
  const { orgs, activeOrg, switching, switchOrg } = useMindsOrgs(user);
  const [error, setError] = useState('');
  if (orgs.length < 2) return null;

  async function selectOrganization(event) {
    const id = event.target.value;
    setError('');
    const result = await switchOrg(id);
    if (result?.ok || result?.reloadRequired) {
      rememberLastOrg(user.sub, id);
    } else {
      setError(result?.error || t('userMenu.switchOrgFailed'));
    }
  }

  return (
    <div className="px-4 py-2">
      <label className="flex flex-col gap-1">
        <span className="section-label">{t('userMenu.organization')}</span>
        <select
          className="w-full min-h-11 rounded-lg border border-line bg-surface px-2 text-ink"
          value={activeOrg?.id ?? ''}
          onChange={selectOrganization}
          disabled={switching}
        >
          {!activeOrg && <option value="" disabled>{t('userMenu.organization')}</option>}
          {orgs.map((org) => (
            <option key={org.id} value={org.id}>{organizationLabel(org, sharedTranslator('app'))}</option>
          ))}
        </select>
      </label>
      {switching && <span role="status">{t('userMenu.changingOrg')}</span>}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

// Mobile chrome for the cowork SPA. Active at viewport widths < 640px
// (see useBreakpoint.isMobile). Replaces the desktop sidebar + main
// layout with a top bar, slide-in accordion drawer, and a project-FAB.
// Views (HomeView, ChatView, ProjectsView, etc.) render unchanged
// inside `children` — only the chrome around them swaps.

// How many chats the drawer lists under Chat before See all.
export const RECENT_CHATS = 4;

// `label` is a message key; translated at render.
const SECTIONS = [
  { key: 'projects',  label: 'sidebar.nav.projects',  route: 'projects' },
  { key: 'scheduled', label: 'sidebar.nav.scheduled', route: 'scheduled' },
];

function titleForRoute(t, route, { selectedProject, currentTask } = {}) {
  if (route === 'home') return selectedProject?.name ? projectLabel(selectedProject) : t('sidebar.newTask');
  if (route === 'task') return currentTask?.title || t('mobile.titles.conversation');
  if (route === 'projects') return projectLabel(selectedProject) || t('sidebar.nav.projects');
  if (route === 'scheduled' || route === 'schedule-detail') return t('mobile.titles.scheduled');
  if (route === 'artifacts') return t('rail.artifacts.title');
  if (route === 'tasks') return t('mobile.chats');
  if (route === 'customize') return t('mobile.titles.connect');
  if (route === 'settings') return t('sidebar.settings');
  if (route === 'memory') return t('sidebar.nav.memories');
  if (route === 'skills') return t('sidebar.nav.skills');
  if (route === 'compare') return t('sidebar.nav.compare');
  return productName(STOCK_PRODUCT_NAME);
}

function tasksForProject(tasks, project) {
  if (!project) return [];
  return tasks.filter((t) =>
    (project.name && t.projectName === project.name) ||
    (project.path && t.projectPath === project.path)
  );
}

function AccordionRow({ open, label, count, onToggle, children }) {
  return (
    <div className="mshell-accordion">
      <button
        type="button"
        className="mshell-accordion__head"
        aria-expanded={open}
        onClick={onToggle}
      >
        <span className="mshell-accordion__label">{label}</span>
        {typeof count === 'number' && count > 0 && (
          <span className="mshell-accordion__count">{count}</span>
        )}
        <span className={`mshell-accordion__chev ${open ? 'is-open' : ''}`}>
          {Ico.chevronRight(16)}
        </span>
      </button>
      <div className={`mshell-accordion__body ${open ? 'is-open' : ''}`}>
        <div className="mshell-accordion__inner">{children}</div>
      </div>
    </div>
  );
}

function ListRow({ primary, secondary, onClick, badge }) {
  return (
    <button type="button" className="mshell-row" onClick={onClick}>
      <span className="mshell-row__text">
        <span className="mshell-row__primary">{primary}</span>
        {secondary && <span className="mshell-row__secondary">{secondary}</span>}
      </span>
      {badge != null && badge !== '' && (
        <Badge variant="muted" className="min-w-[22px] justify-center font-semibold">{badge}</Badge>
      )}
      <span className="mshell-row__chev">{Ico.chevronRight(14)}</span>
    </button>
  );
}

/** Whether `el` takes typed text, so focusing it brings up the keyboard. */
export function isTextEntry(el) {
  if (!el || el === document.body) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return !el.readOnly && !el.disabled;
  if (el.tagName !== 'INPUT') return false;
  const type = (el.getAttribute('type') || 'text').toLowerCase();
  const noKeyboard = ['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'];
  return !noKeyboard.includes(type) && !el.readOnly && !el.disabled;
}

// Observe touches without claiming them. Native back gestures can cancel
// the sequence, and vertical scrolling stays under the browser's control.
function useDrawerSwipe(enabled, open) {
  const start = useRef(null);
  function reset() { start.current = null; }

  return {
    onTouchStart({ touches, target, currentTarget }) {
      reset();
      if (!enabled || touches.length !== 1 || touches[0].clientX > 32) return;
      // Portal events bubble through React even when a sheet covers the shell.
      if (!currentTarget.contains(target) || target.closest('input, textarea, select, [contenteditable], [role="slider"], [role="dialog"], [role="menu"], .phone-sheet')) return;
      for (let el = target; el !== currentTarget; el = el.parentElement) {
        if (el.scrollWidth > el.clientWidth && /^(auto|scroll)$/.test(getComputedStyle(el).overflowX)) return;
      }
      const { clientX, clientY } = touches[0];
      start.current = { x: clientX, y: clientY };
    },
    onTouchMove({ touches }) {
      if (!start.current) return;
      if (touches.length !== 1) return reset();
      const dx = touches[0].clientX - start.current.x;
      const dy = Math.abs(touches[0].clientY - start.current.y);
      if (dx < -8 || (dy > 10 && dy > dx)) reset();
    },
    onTouchCancel: reset,
    onTouchEnd({ touches, changedTouches }) {
      const origin = start.current;
      reset();
      if (!enabled || !origin || touches.length || changedTouches.length !== 1) return;
      const dx = changedTouches[0].clientX - origin.x;
      const dy = Math.abs(changedTouches[0].clientY - origin.y);
      if (dx >= 64 && dx >= 2 * dy) open();
    },
  };
}

const destinations = [
  ['home', 'mobile.home', House],
  ['tasks', 'mobile.chats', MessagesSquare],
  ['projects', 'sidebar.nav.projects', Folder],
  ['artifacts', 'sidebar.nav.artifacts', Files],
];

export default function MobileShell({
  route,
  currentTask,
  selectedProject,
  homeProjectPicker,
  tasks,
  projects,
  scheduled,
  artifacts,
  // Navigation handlers — wire through to App.jsx state.
  onNavigate,            // (routeKey) — same shape as App's navigate()
  onSelectTask,          // (taskId)
  onSelectProject,       // (project) — show project detail (has-tasks branch)
  onNewTaskInProject,    // (project) — open composer with project preselected
  onOpenSchedule,        // (scheduleId)
  onNewTask,             // () — fresh task, no project pinned
  onNewProject,          // () — open the "New project" modal (via projects route)
  navTitle = null,       // Settings → Appearance → Sidebar title override
  navLogo = null,        // Settings → Appearance → Sidebar logo override
  navLogoWide = false,   // the org's wordmark logo, not a square icon
  navTitleHidden = false, // the org chose logo only: no title, not even the product name
  // The voice call icon beside the browser's ({label, onClick, live,
  // disabled}, as the composer's voiceCall); null hides it.
  callShortcut = null,
  // The account's wallet can pay for voice (usageWarnings.walletCanPay): the
  // big round button starts a call instead of opening New task (ENG-4923).
  callPays = false,
  // The browser icon beside it: opens the task's browser, or the blank one.
  onShowBrowser = null,
  // The signed-in account (useAccountUser): the drawer's footer shows it and
  // logs out. null when nobody is signed in to MindsHub.
  accountUser = null,
  // Asks for a background refresh of `tasks`: opening the menu calls it, so
  // its chats include work done elsewhere (ENG-5491).
  onPeekTasks = null,
  children,
}) {
  const { t } = useTranslation('shell');
  const [chatHeader, setChatHeader] = useState(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // The drawer's Chat row lists the newest chats; See all opens the rest in place.
  const [allChats, setAllChats] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [codeOfferOpen, setCodeOfferOpen] = useState(false);
  const { loggingOut, waitNote, logout } = useLogout();
  const [openSection, setOpenSection] = useState(null);
  const [fabMenuOpen, setFabMenuOpen] = useState(false);
  // Whether a text field in the page has focus, so the keyboard is up.
  const [typing, setTyping] = useState(false);
  const drawerSwipe = useDrawerSwipe(!drawerOpen && !fabMenuOpen && !codeOfferOpen && !logoutOpen, () => {
    if (isTextEntry(document.activeElement)) document.activeElement.blur();
    setDrawerOpen(true);
    void tapFeedback();
  });

  // Close the FAB menu whenever the route changes — landing in a new
  // view should never leave the popover floating from the prior one.
  const [fabRoute, setFabRoute] = useState(route);
  if (fabRoute !== route) {
    setFabRoute(route);
    setFabMenuOpen(false);
  }

  // The round button tucks away while the person types (ENG-5288): the
  // keyboard shrinks the screen and the button, pinned bottom-right, lands on
  // the composer's Send. A call is still one tap away in the top bar.
  useEffect(() => {
    const sync = () => setTyping(isTextEntry(document.activeElement));
    document.addEventListener('focusin', sync);
    document.addEventListener('focusout', sync);
    return () => {
      document.removeEventListener('focusin', sync);
      document.removeEventListener('focusout', sync);
    };
  }, []);

  // Close FAB menu on Escape (keyboard users + iPad with kb).
  useEffect(() => {
    if (!fabMenuOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setFabMenuOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fabMenuOpen]);

  const projectsList = useMemo(() => projects || [], [projects]);
  const tasksList = useMemo(() => tasks || [], [tasks]);
  const schedulesList = useMemo(() => scheduled || [], [scheduled]);
  const artifactCount = artifacts?.length ?? 0;

  // Opening the menu refreshes the chats it lists, in the background: the
  // ones loaded show at once and the fresh list swaps in (ENG-5491).
  useEffect(() => {
    if (drawerOpen) onPeekTasks?.();
  }, [drawerOpen, onPeekTasks]);

  // Lock body scroll while the drawer is open so swipe-to-scroll
  // doesn't bleed through to the content underneath.
  useEffect(() => {
    if (!drawerOpen) return undefined;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, [drawerOpen]);

  // Close drawer on Escape — keyboard users + iPad with kb attached.
  useEffect(() => {
    if (!drawerOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setDrawerOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen]);

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    setOpenSection(null);
  }, []);

  const handleSectionTap = useCallback((section) => {
    setOpenSection((cur) => (cur === section.key ? null : section.key));
  }, []);

  const handleProjectTap = useCallback((project) => {
    closeDrawer();
    if (!project) return;
    const projTasks = tasksForProject(tasksList, project);
    if (projTasks.length === 0) {
      // No tasks yet — drop the user straight into a new chat for
      // this project. Composer (route=home) has the project
      // preselected; first send creates the task on the server.
      onNewTaskInProject?.(project);
    } else {
      // Has tasks — show the project detail (ProjectsView in detail
      // mode renders the task list, with the rail's cards stacked
      // below on mobile via the .mshell project-detail overrides).
      onSelectProject?.(project);
    }
  }, [closeDrawer, tasksList, onNewTaskInProject, onSelectProject]);

  const handleTaskTap = useCallback((taskId) => {
    closeDrawer();
    onSelectTask?.(taskId);
  }, [closeDrawer, onSelectTask]);

  const handleScheduleTap = useCallback((scheduleId) => {
    closeDrawer();
    onOpenSchedule?.(scheduleId);
  }, [closeDrawer, onOpenSchedule]);

  const handleNavigate = useCallback((key) => {
    closeDrawer();
    onNavigate?.(key);
  }, [closeDrawer, onNavigate]);

  const chatOrigin = useRef({ route: 'tasks' });
  useEffect(() => {
    if (route !== 'task') {
      chatOrigin.current = { route, project: route === 'projects' ? selectedProject : null };
    }
  }, [route, selectedProject]);
  const projectComposer = route === 'projects' && Boolean(selectedProject);
  const showTabs = !projectComposer && destinations.some(([key]) => key === route) && !typing && !drawerOpen;
  const title = titleForRoute(t, route, { selectedProject, currentTask });

  // FAB is the universal "create" affordance on mobile. Hidden on:
  //   • 'task'      — the chat composer already covers "new message".
  //   • 'settings'  — configuration surface; "create new" not relevant.
  //   • 'artifacts' — a read-only gallery; artifacts are produced by
  //                   tasks, not by an explicit "+ artifact" action.
  // Tap opens a 2-row menu: New task / New project. "New task" honors
  // the current project context if any.
  // Also hidden while typing (see `typing`).
  const showFab = !typing && !projectComposer && !['home', 'task', 'settings', 'artifacts'].includes(route);
  // With credits for voice, the round button is the call's (ENG-4923): New
  // task stays in the drawer, and the top bar drops its own call button.
  const fabCall = showFab && callPays && callShortcut?.onClick && !callShortcut.disabled ? callShortcut : null;
  const fabProject = route === 'projects' && selectedProject ? selectedProject : null;

  return (
    <div className="mshell" {...drawerSwipe} data-tabs={showTabs || undefined}>
      <header className="mshell__top">
        {route === 'task' || projectComposer ? (
          <button type="button" className="mshell__header-action" aria-label={t('mobile.back')}
            onClick={() => {
              if (projectComposer) return onNavigate?.('projects');
              const origin = chatOrigin.current;
              if (origin.project) onSelectProject?.(origin.project);
              else onNavigate?.(origin.route);
            }}>
            <ChevronLeft size={20} />
          </button>
        ) : (
          <button type="button" className="mshell__header-action" aria-expanded={drawerOpen}
            aria-label={drawerOpen ? t('mobile.closeMenu') : t('mobile.openMenu')}
            onClick={() => setDrawerOpen(!drawerOpen)}>
            <Menu size={20} strokeWidth={1.5} aria-hidden="true" />
          </button>
        )}
        {(route === 'task' || projectComposer) && <div className="mobile-chat-header" ref={setChatHeader} />}
        {homeProjectPicker
          ? <div className="mshell-project">{homeProjectPicker}</div>
          : <div className="mshell__title" title={title}>{title}</div>}
        {onShowBrowser && (
          <button type="button" className="mshell__header-action mshell__browser" aria-label={t('shortcuts.showBrowser')} onClick={onShowBrowser}>
            {Ico.globe(16)}
          </button>
        )}
        {callShortcut && !fabCall && (
          <button
            type="button"
            className={`mshell__header-action mshell__call${callShortcut.live ? ' is-live' : ''}`}
            aria-label={callShortcut.label}
            aria-disabled={callShortcut.disabled || undefined}
            onClick={callShortcut.disabled ? undefined : callShortcut.onClick}
          >
            {Ico.voice(20)}
          </button>
        )}
      </header>

      <MobileChatHeaderTarget.Provider value={chatHeader}>
        <div className="mshell__body">{children}</div>
      </MobileChatHeaderTarget.Provider>

      {showTabs && (
        <TabBar aria-label={t('mobile.navigation')}>
          {destinations.map(([key, label, Icon]) => (
            <TabBar.Item key={key} label={t(label)} icon={<Icon strokeWidth={1.75} />}
              active={route === key} onClick={() => {
                if (key === route) return;
                void tapFeedback();
                handleNavigate(key);
              }} />
          ))}
        </TabBar>
      )}

      {fabCall && (
        <button
          type="button"
          className={`mshell__fab mshell__fab--call${fabCall.live ? ' is-live' : ''}`}
          aria-label={fabCall.label}
          onClick={fabCall.onClick}
        >
          {Ico.voice(20)}
        </button>
      )}

      {showFab && !fabCall && (
        <>
          {/* Tap-outside scrim. Sits below the menu, above page content. */}
          <div
            className={`mshell__fab-scrim ${fabMenuOpen ? 'is-open' : ''}`}
            onClick={() => setFabMenuOpen(false)}
            aria-hidden="true"
          />
          <div className={`mshell__fab-menu ${fabMenuOpen ? 'is-open' : ''}`} role="menu">
            <button
              type="button"
              role="menuitem"
              className="mshell__fab-menu-item"
              onClick={() => {
                setFabMenuOpen(false);
                if (fabProject) onNewTaskInProject?.(fabProject);
                else onNewTask?.();
              }}
            >
              <span className="mshell__fab-menu-icon">{Ico.plus(16)}</span>
              <span className="mshell__fab-menu-text">
                <span className="mshell__fab-menu-primary">{t('sidebar.newTask')}</span>
                {fabProject && (
                  <span className="mshell__fab-menu-secondary">{t('mobile.inProject', { project: fabProject.name })}</span>
                )}
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="mshell__fab-menu-item"
              onClick={() => {
                setFabMenuOpen(false);
                onNewProject?.();
              }}
            >
              <span className="mshell__fab-menu-icon">{Ico.folder(16)}</span>
              <span className="mshell__fab-menu-text">
                <span className="mshell__fab-menu-primary">{t('mobile.newProject')}</span>
              </span>
            </button>
          </div>
          <button
            type="button"
            className={`mshell__fab ${fabMenuOpen ? 'is-open' : ''}`}
            aria-label={fabMenuOpen ? t('mobile.closeCreateMenu') : t('mobile.createNew')}
            aria-expanded={fabMenuOpen}
            aria-haspopup="menu"
            onClick={() => setFabMenuOpen((v) => !v)}
          >
            {Ico.plus(20)}
          </button>
        </>
      )}

      <div
        className={`mshell__scrim ${drawerOpen ? 'is-open' : ''}`}
        onClick={closeDrawer}
        aria-hidden="true"
      />

      <aside
        className={`mshell__drawer ${drawerOpen ? 'is-open' : ''}`}
        aria-hidden={!drawerOpen}
      >
        <div className="mshell__drawer-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            {(navLogo || brandLogoUrl()) && (
              <img src={navLogo || brandLogoUrl()} alt="" aria-hidden="true" className={navLogoWide ? 'mshell__drawer-logo mshell__drawer-logo--wide' : 'mshell__drawer-logo'} />
            )}
            {!navTitleHidden && <span className="mshell__drawer-title">{navTitle || productName(STOCK_PRODUCT_NAME)}</span>}
          </div>
          <button
            type="button"
            className="mshell__close"
            aria-label={t('mobile.closeMenu')}
            onClick={closeDrawer}
          >
            {Ico.close(16)}
          </button>
        </div>

        <nav className="mshell__drawer-body">
          {/* Wrapped in mshell-accordion so the row divider is a full-width,
              square border-bottom (matching the section rows) — a border on
              the rounded row button itself curved oddly at the corners. */}
          <div className="mshell-accordion">
            <button
              type="button"
              className={`mshell-row mshell-row--top ${route === 'home' || route === 'task' ? 'is-active' : ''}`}
              onClick={() => handleNavigate('home')}
            >
              <span className="mshell-row__text">
                <span className="mshell-row__primary">{t('mobile.chat')}</span>
                <span className="mshell-row__secondary">{t('mobile.chatSubtitle')}</span>
              </span>
              <span className="mshell-row__chev">{Ico.chevronRight(14)}</span>
            </button>
            {/* The newest chats, under Chat: a Recents line with See all at
                its end, then the chats on a guide line. See all opens every
                chat here, so the drawer needs no Tasks section. */}
            {tasksList.length > 0 && (
              <div className="mshell-recents">
                <div className="mshell-recents__head">
                  <span className="mshell-recents__label">{t('mobile.recents')}</span>
                  {tasksList.length > RECENT_CHATS && (
                    <button
                      type="button"
                      className="mshell-recents__more"
                      aria-expanded={allChats}
                      onClick={() => setAllChats((v) => !v)}
                    >
                      {allChats ? t('mobile.showFewer') : t('mobile.seeAllCount', { count: tasksList.length })}
                    </button>
                  )}
                </div>
                <div className="mshell-recent-chats">
                  {(allChats ? tasksList : tasksList.slice(0, RECENT_CHATS)).map((task) => (
                    <button
                      key={task.id}
                      type="button"
                      className={`mshell-recent-chat${route === 'task' && currentTask?.id === task.id ? ' is-active' : ''}`}
                      onClick={() => handleTaskTap(task.id)}
                    >
                      {task.title || t('mobile.untitledTask')}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* A phone's browser has no sidebar, so Code mode gets its row
              here. It opens the offer of the desktop app over the drawer;
              closing the offer leaves the drawer as it was. */}
          {desktopOfferAvailable() && (
            <div className="mshell-accordion">
              <button
                type="button"
                className="mshell-accordion__head"
                aria-haspopup="dialog"
                onClick={() => setCodeOfferOpen(true)}
              >
                <span className="mshell-accordion__label">{t('workspaceMode.code')}</span>
              </button>
            </div>
          )}

          {SECTIONS.map((section) => {
            const isOpen = openSection === section.key;
            let count = 0;
            let content = null;
            if (section.key === 'projects') {
              count = projectsList.length;
              content = projectsList.length === 0 ? (
                <div className="mshell-empty">{t('mobile.noProjects')}</div>
              ) : projectsList.map((p) => {
                const projTasks = tasksForProject(tasksList, p);
                return (
                  <ListRow
                    key={p.name || p.path}
                    primary={projectLabel(p) || p.path}
                    secondary={projTasks.length === 0
                      ? t('mobile.tapToStart')
                      : t('mobile.taskCount', { count: projTasks.length })}
                    onClick={() => handleProjectTap(p)}
                  />
                );
              });
            } else if (section.key === 'scheduled') {
              count = schedulesList.length;
              content = (
                <>
                  <ListRow
                    primary={t('projects:scheduleDetail.allScheduledTasks')}
                    onClick={() => handleNavigate('scheduled')}
                  />
                  {schedulesList.length === 0 ? (
                    <div className="mshell-empty">{t('mobile.noScheduled')}</div>
                  ) : schedulesList.map((s) => (
                    <ListRow
                      key={s.id}
                      primary={s.title || s.name || t('mobile.schedule')}
                      secondary={s.cron || s.schedule || ''}
                      onClick={() => handleScheduleTap(s.id)}
                    />
                  ))}
                </>
              );
            } else if (section.key === 'tasks') {
              // Show only recently-touched tasks in the drawer so the
              // accordion stays scannable; full list is one tap away.
              const recent = tasksList.slice(0, 12);
              count = tasksList.length;
              content = recent.length === 0 ? (
                <div className="mshell-empty">{t('mobile.noTasks')}</div>
              ) : (
                <>
                  {recent.map((task) => (
                    <ListRow
                      key={task.id}
                      primary={task.title || t('mobile.untitledTask')}
                      secondary={projectLabelByName(projects, task.projectName) || ''}
                      onClick={() => handleTaskTap(task.id)}
                    />
                  ))}
                  {tasksList.length > recent.length && (
                    <ListRow
                      primary={t('mobile.seeAllTasks')}
                      onClick={() => handleNavigate('tasks')}
                    />
                  )}
                </>
              );
            }
            return (
              <AccordionRow
                key={section.key}
                open={isOpen}
                label={t(section.label)}
                count={count}
                onToggle={() => handleSectionTap(section)}
              >
                {content}
                {section.key === 'projects' && onNewProject && (
                  <ListRow primary={t('mobile.newProject')} onClick={() => { closeDrawer(); onNewProject(); }} />
                )}
              </AccordionRow>
            );
          })}

          <div className="mshell-accordion">
            <button
              type="button"
              className="mshell-accordion__head"
              onClick={() => handleNavigate('artifacts')}
            >
              <span className="mshell-accordion__label">{t('sidebar.nav.artifacts')}</span>
              {artifactCount > 0 && <span className="mshell-accordion__count">{artifactCount}</span>}
              <span className="mshell-accordion__chev">{Ico.chevronRight(16)}</span>
            </button>
          </div>

          {/* Connect + Settings are top-level nav too, so render them with
              the same accordion-row markup as the sections above — matching
              padding, label weight, chevron, and hairline divider — instead
              of the lighter mshell-row. They don't expand; the chevron is a
              navigate affordance. The old inset mshell-divider is dropped so
              the drawer reads as one consistent list (the accordion
              border-bottom + :last-of-type rule handles separators). */}
          <div className="mshell-accordion">
            <button
              type="button"
              className="mshell-accordion__head"
              onClick={() => handleNavigate('customize')}
            >
              <span className="mshell-accordion__label">{t('sidebar.nav.connectApps')}</span>
              <span className="mshell-accordion__chev">{Ico.chevronRight(16)}</span>
            </button>
          </div>
          {/* Memories and Skills library are intentionally omitted —
              those surfaces are desktop-focused (file editor, skill
              code editor) and don't read well at phone widths. */}
          <div className="mshell-accordion">
            <button
              type="button"
              className="mshell-accordion__head"
              onClick={() => handleNavigate('settings')}
            >
              <span className="mshell-accordion__label">{t('sidebar.settings')}</span>
              <span className="mshell-accordion__chev">{Ico.chevronRight(16)}</span>
            </button>
          </div>
          {accountUser && <MobileOrganizationPicker key={accountUser.sub} user={accountUser} />}
        </nav>

        {accountUser && <UsageGaugeBar onManage={() => handleNavigate('settings:usage')} />}
        {/* Footer: who is signed in, and Log out, confirmed like the
            desktop account menu's (useLogout). */}
        {accountUser && (
          <div className="mshell__drawer-foot">
            <span className="mshell__drawer-account" title={accountUser.email || ''}>
              {accountUser.email || accountUser.name || t('mobile.signedIn')}
            </span>
            <button type="button" className="mshell__logout" onClick={() => setLogoutOpen(true)}>
              {t('mobile.logOut')}
            </button>
          </div>
        )}
      </aside>
      <DesktopOfferModal
        feature={codeOfferOpen ? 'code_mode' : null}
        entry="mobile_drawer"
        onClose={() => setCodeOfferOpen(false)}
      />
      <ConfirmModal
        open={logoutOpen}
        title={LOGOUT_CONFIRM_COPY.title}
        message={LOGOUT_CONFIRM_COPY.message}
        confirmLabel={LOGOUT_CONFIRM_COPY.confirmLabel}
        cancelLabel={t('common.cancel')}
        destructive
        busy={loggingOut}
        dismissableWhileBusy
        note={waitNote}
        busyLabel={t('userMenu.signingOut')}
        onConfirm={logout}
        onClose={() => setLogoutOpen(false)}
      />
    </div>
  );
}
