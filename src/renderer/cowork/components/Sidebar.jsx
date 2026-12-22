import { PLATFORM_UI } from '../../lib/deployment';
import { cn } from '../lib/cn';
import { useEffect, useRef, useState } from 'react';
import Ico from './Icons';
import { Spinner, Kbd, Badge, Input, Button, Tooltip, Menu, Collapsible } from './ui';
import { TaskMenu } from './TaskMenu';
import { useRevealOnHover } from '../hooks/useRevealOnHover';
import { host } from '../../platform/host';
import { shortcut } from '../lib/shortcutLabel';
import { debInstallStep } from '../../../shared/update-banner';
import { relativeAge } from '../lib/formatTime';
import { useAccountUser } from '../hooks/useAccountUser';
import UserMenu, { SidebarPlanStatus } from './UserMenu';
import { ProviderIcon } from './ProviderIcon';
import NoticeBell, { badgeText, useNoticeMenuItems } from './NoticeBell';
import { Bell } from 'lucide-react';
import { Icon } from './ui/Icon';
import WorkspaceSelector from './WorkspaceSelector';
import { WORKSPACE_SELECTOR_ENABLED } from '../lib/workspaceSelectorFlag';
import OnboardingChecklist from './onboarding/OnboardingChecklist';
import FirstArtifactTip from './onboarding/FirstArtifactTip';
import { CodeSidebarSessions } from '../code/CodeSidebarSessions';
import WorkspaceModeSwitch from './WorkspaceModeSwitch';
import { UsageGaugeBar, UsageGaugeRail } from './usage/UsageGauge';
import RailRecentTasks, { railRecents } from './RailRecentTasks';
import { surfaceCopy } from '../lib/surface';
import { brandLogoUrl, productName } from '../../lib/deploymentBrand';
import { STOCK_PRODUCT_NAME, STOCK_WORDMARK } from '../../../shared/product-name';
import { sharedTranslator, useTranslation } from '../../lib/i18n';
import { scheduleRunResolver } from '../lib/scheduleRuns';
import { UserTerminalToggle } from '../terminal/UserTerminalToggle';

// Tone → banner palette (the only place tone becomes pixels). `ready`/`progress`
// share sage (progress is the same banner mid-download); `error` goes amber.
const UPDATE_TONE_CLASS = {
  ready: {
    box: 'bg-[color-mix(in_srgb,var(--sage-500)_12%,transparent)] border-[color-mix(in_srgb,var(--sage-500)_30%,transparent)] hover:bg-[color-mix(in_srgb,var(--sage-500)_22%,transparent)]',
    dot: 'bg-[var(--sage-500,#5D9287)]',
    action: 'text-[var(--sage-500,#5D9287)]',
  },
  progress: {
    box: 'bg-[color-mix(in_srgb,var(--sage-500)_12%,transparent)] border-[color-mix(in_srgb,var(--sage-500)_30%,transparent)]',
    dot: 'bg-[var(--sage-500,#5D9287)]',
    action: 'text-[var(--sage-500,#5D9287)]',
  },
  error: {
    box: 'bg-[rgba(196,127,0,0.12)] border-[rgba(196,127,0,0.30)] hover:bg-[rgba(196,127,0,0.22)]',
    dot: 'bg-[var(--warning,#c47f00)]',
    action: 'text-[var(--warning,#c47f00)]',
  },
};


function NavItem({ icon, label, tooltip, active, onClick, badge, comingSoon, elementRef }) {
  const { t } = useTranslation('shell');
  const row = (
    <button
      ref={elementRef}
      className={`nav-item${active ? ' active' : ''}`}
      onClick={comingSoon ? undefined : onClick}
      aria-label={label}
      data-coming-soon={comingSoon ? '' : undefined}
      style={comingSoon ? { opacity: 0.55, cursor: 'default' } : undefined}
    >
      <span className="nav-row__icon inline-flex shrink-0 items-center">{icon}</span>
      {/* Keep long labels ("Connected Apps and Data") on one line — at the
          narrow end of the sidebar's clamp they'd otherwise wrap to two rows.
          min-w-0 lets the flex item shrink below its content so the ellipsis
          can engage instead of forcing a wrap. */}
      <span className="nav-row__label flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{label}</span>
      {badge != null && (
        <Badge variant="muted" size="xs">{badge}</Badge>
      )}
      {comingSoon && (
        <Badge variant="muted" size="xs">{t('sidebar.soon')}</Badge>
      )}
    </button>
  );
  return tooltip ? <Tooltip content={tooltip} side="right">{row}</Tooltip> : row;
}

// The Agent group's pages: it opens on its own when one of them is showing.
const AGENT_ROUTES = new Set(['memory', 'skills']);

// One destination on the collapsed sidebar's icon rail (ENG-4923): the same
// place its NavItem goes, with the label as tooltip and accessible name.
// `primary`: the rail's New task, tinted like the full sidebar's New task
// button so the main action reads the same collapsed or expanded.
function RailButton({ icon, label, tooltip, active = false, primary = false, onClick, elementRef, disabled = false }) {
  return (
    <Tooltip content={tooltip || label} side="right">
      <button
        ref={elementRef}
        type="button"
        className={`icon-btn sidebar-rail__btn [-webkit-app-region:no-drag]${active ? ' active' : ''}${primary ? ' sidebar-rail__btn--primary' : ''}`}
        onClick={onClick}
        disabled={disabled}
        aria-label={label}
        aria-current={active ? 'page' : undefined}
      >
        {icon}
      </button>
    </Tooltip>
  );
}

// The rail's "More" (ENG-4923, after Perplexity's): the destinations used
// less often — search, notifications, memories, skills, compare — behind one
// ⋯ button, so the rail keeps to the everyday ones. Notifications fly out as
// the bell's own list.
function RailMoreMenu({ items, notices, active = false }) {
  const { t } = useTranslation('shell');
  const [open, setOpen] = useState(false);
  const noticeMenu = useNoticeMenuItems(notices || {});
  const unread = notices?.available ? notices.unreadCount || 0 : 0;
  const all = [...items];
  if (notices?.available) {
    all.splice(1, 0, {
      id: 'notifications',
      icon: <Icon of={Bell} size={14} />,
      label: t('notices.title'),
      hint: unread > 0 ? badgeText(unread) : undefined,
      submenu: noticeMenu.items,
    });
  }
  return (
    <Menu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        // The notices load when their list is first shown, as the bell's do.
        if (next && notices?.available) notices.showList?.();
      }}
      side="right"
      align="start"
      width={220}
      ariaLabel={t('sidebar.more')}
      tooltip={t('sidebar.more')}
      items={all}
      trigger={(
        <button
          type="button"
          className={`icon-btn sidebar-rail__btn sidebar-rail__more [-webkit-app-region:no-drag]${active ? ' active' : ''}`}
          aria-label={t('sidebar.more')}
        >
          {Ico.more(16)}
        </button>
      )}
    />
  );
}

// The top of the icon rail (ENG-4923): the organization's logo, or the
// MindsHub mark without one, that turns into the expand control on hover or
// focus. Unread notices show as a count on its corner, which opens the same
// list as Notifications in More.
function RailBrand({ logo, onExpand, expandTooltip, notices }) {
  const { t } = useTranslation('shell');
  const [inboxOpen, setInboxOpen] = useState(false);
  const noticeMenu = useNoticeMenuItems(notices || {});
  const unread = notices?.available ? notices.unreadCount || 0 : 0;
  return (
    <div className="sidebar-rail__brand">
      <Tooltip content={expandTooltip} side="right">
        <button
          type="button"
          className="icon-btn sidebar-rail__btn sidebar-rail__brand-btn [-webkit-app-region:no-drag]"
          onClick={onExpand}
          disabled={typeof onExpand !== 'function'}
          aria-label={t('sidebar.expand')}
        >
          <span className="sidebar-rail__brand-logo" aria-hidden="true">
            {logo ? <img src={logo} alt="" /> : <ProviderIcon maker="mindshub" size={20} />}
          </span>
          <span className="sidebar-rail__brand-expand" aria-hidden="true">{Ico.sidebarExpandRight(16)}</span>
        </button>
      </Tooltip>
      {unread > 0 && (
        <Menu
          open={inboxOpen}
          onOpenChange={(next) => {
            setInboxOpen(next);
            if (next) notices.showList?.();
          }}
          side="right"
          align="start"
          width={300}
          ariaLabel={t('notices.title')}
          items={noticeMenu.items}
          trigger={(
            <button type="button" className="sidebar-rail__inbox [-webkit-app-region:no-drag]" aria-label={noticeMenu.label}>
              {badgeText(unread)}
            </button>
          )}
        />
      )}
    </div>
  );
}

function RecentItem({ task, onClick, projects, onPin, onUnpin, onRename, onDelete, onMoveToProject, showTimestamp = true, isActive = false, finished = null, selected = false, agentLabel }) {
  const { t } = useTranslation('shell');
  const [menuOpen, setMenuOpen] = useState(false);
  const [anchorRect, setAnchorRect] = useState(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const triggerRef = useRef(null);
  // One-shot latch: Enter commits once (the trailing unmount-blur is a
  // no-op), and Escape arms it so the same blur can't commit the cancel.
  const renameDone = useRef(false);
  const { revealed: showKebab, hoverProps } = useRevealOnHover(menuOpen);

  const startRename = () => {
    setDraft(task.title || '');
    renameDone.current = false;
    setEditing(true);
  };
  const submitRename = () => {
    if (renameDone.current) return;
    renameDone.current = true;
    setEditing(false);
    const next = draft.trim();
    if (!next || next === (task.title || '').trim()) return;
    onRename?.(task.id, next);
  };

  const openMenu = (e) => {
    e.stopPropagation();
    e.preventDefault();
    // Toggle: a second click on the kebab closes the menu (the menu's
    // own outside-press dismiss ignores clicks on the trigger, so the
    // close has to come from here).
    if (menuOpen) { setMenuOpen(false); return; }
    if (!triggerRef.current) return;
    setAnchorRect(triggerRef.current.getBoundingClientRect());
    setMenuOpen(true);
  };

  // The right slot holds the timestamp or active dot, with the kebab
  // cross-fading over it on hover. It takes room in the row only while it
  // shows something at rest; otherwise it floats over the row's end, so the
  // title runs to the edge and fades out early only while the kebab shows.
  const age = showTimestamp ? (relativeAge(task.updatedAt || task.subtitle) || task.subtitle || '') : '';
  // An answer that finished while the task wasn't on screen shows a dot in
  // place of the timestamp until the task is opened, as Code's sidebar does.
  const mark = isActive ? null : finished;
  const markLabel = mark === 'unseen' ? 'sidebar.updatedUnseen'
    : mark === 'failed' ? 'sidebar.failedUnseen' : 'sidebar.finishedUnseen';
  const slotAtRest = isActive || !!mark || !!age;
  return (
    <div
      className="relative flex"
      {...hoverProps}
    >
      {editing ? (
        <Input
          size="sm"
          value={draft}
          onChange={setDraft}
          aria-label={t('sidebar.renameTask')}
          autoFocus
          onFocus={(e) => { try { e.target.select(); } catch {} }}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') { e.preventDefault(); submitRename(); }
            else if (e.key === 'Escape') {
              e.preventDefault();
              renameDone.current = true;
              setEditing(false);
            }
          }}
          onBlur={submitRename}
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          className="flex-1 min-w-0"
        />
      ) : (
      <button className={`recent-item${selected ? ' is-selected' : ''} relative flex-1 min-w-0`} onClick={onClick} aria-label={task.title}>
        <span className={`recent-row__title flex-1 min-w-0${showKebab && !slotAtRest ? ' is-clipped' : ''}`}>
          {task.title || t('recents.untitled')}
          {/* Schedule-group entries — append a muted "· N runs"
              suffix so the title still reads clean while the count
              is visually separated from the schedule name. Painted
              in --ink-4 (one tone below the title) and the bullet
              uses --ink-5 so the separator recedes further still. */}
          {task._scheduleGroup && (() => {
            const n = task._scheduleGroup.runs;
            return (
              <span className="text-ink-4 font-normal ml-1.5 whitespace-nowrap">
                <span className="text-ink-5 mr-1">·</span>
                {t('sidebar.runs', { count: n })}
              </span>
            );
          })()}
        </span>

        {/* Right slot: as wide as the timestamp, and never narrower than the
            kebab that cross-fades over it. In the row it pulls 6px into the
            row's 10px right padding (-mr-1.5); floating, it sits at the same
            spot (right-1), so the kebab never moves between the two. */}
        <span className={slotAtRest
          ? 'relative min-w-[22px] h-[18px] -mr-1.5 shrink-0 inline-flex items-center justify-end'
          : 'absolute right-1 top-1/2 -translate-y-1/2 w-[22px] h-[18px] inline-flex items-center justify-end'}
        >
          <span
            className="inline-flex items-center justify-end font-[family-name:var(--font-sans)] text-xs text-ink-4 gap-1.5 whitespace-nowrap [transition:opacity_var(--dur-hover)_ease]"
            style={{ opacity: (showKebab || !slotAtRest) ? 0 : 1 }}
          >
            {isActive ? (
              <span
                className="pulse-dot inline-block w-[7px] h-[7px] mr-[7.5px] rounded-full bg-accent shadow-[0_0_0_2px_color-mix(in_srgb,var(--sage-500)_18%,transparent)]"
                title={t('sidebar.agentWorking', { agent: agentLabel || 'Anton' })}
                aria-label={t('sidebar.active')}
              />
            ) : mark ? (
              <span
                className={`inline-block w-1.5 h-1.5 mr-2 rounded-full ${mark === 'unseen' ? 'bg-[var(--ink-3)]' : mark === 'failed' ? 'bg-[var(--danger)]' : 'bg-accent'}`}
                title={t(markLabel)}
                aria-label={t(markLabel)}
              />
            ) : age}
          </span>
          <span
            ref={triggerRef}
            role="button"
            aria-label={t('sidebar.taskMenu')}
            onClick={openMenu}
            className="absolute right-0 top-1/2 -translate-y-1/2 inline-flex w-[22px] h-[22px] items-center justify-center text-ink-3 rounded-[5px] cursor-pointer hover:bg-surface-2 hover:text-ink [transition:opacity_var(--dur-hover)_ease,background_var(--dur-hover)_ease,color_var(--dur-hover)_ease]"
            style={{ opacity: showKebab ? 1 : 0, pointerEvents: showKebab ? 'auto' : 'none' }}
          >
            {Ico.moreVert(14)}
          </span>
        </span>
      </button>
      )}

      <TaskMenu
        task={task}
        projects={projects}
        agentLabel={agentLabel}
        open={menuOpen}
        anchorRect={anchorRect}
        onClose={() => setMenuOpen(false)}
        onPin={() => onPin?.(task)}
        onUnpin={() => onUnpin?.(task.id)}
        hideRename={!onRename}
        onRename={startRename}
        onDelete={() => onDelete?.(task.id)}
        hideMoveToProject={!onMoveToProject}
        onMoveToProject={() => onMoveToProject?.(task)}
      />
    </div>
  );
}

export default function Sidebar({
  // A new person's first visit, before their first task (ENG-5349): the
  // sidebar shows only what starting one needs.
  firstRun = false,
  tasks,
  // The account's notices, from useNotices, for the header bell. Omitted, or
  // on a server without notices, there is no bell.
  notices = null,
  // 'loading' | 'ready' | 'failed' — lets the recents list tell an in-flight
  // load and a failed one apart from a genuinely empty account (ENG-2246).
  // Defaults to 'ready' so callers that don't pass it behave as before.
  tasksStatus = 'ready',
  onRetryTasks,
  pins = [],
  inFlightIds = null,
  // Unseen tasks, id → 'finished', 'failed', or 'unseen' while the transcript
  // is unknown (sidebarFinishedMarks), marked until they are opened.
  finishedMarks = null,
  // Asks for a background refresh of `tasks`: hovering the rail's recents
  // calls it, so the list is current by the time it opens (ENG-5491).
  onPeekTasks = null,
  scheduledCount = 0,
  projectsCount = 0,
  artifactsCount = 0,
  connectorsCount = 0,
  // Whether this build offers Compare Models (compareAvailable).
  showCompare = false,
  // Factory on the workspace switch, its amber dot, and the side bar body
  // and rail it draws in place of Cowork's or Code's navigation.
  showFactory = false,
  factoryDot = false,
  factoryBody = null,
  factoryFooterNotice = null,
  // Factory's project switcher, above the footer's line and the account's plan line.
  factoryFoot = null,
  factoryRail = null,
  activeRoute,
  activeTaskId,
  activeWorkspace = 'cowork',
  showWorkspaceSwitch = false,
  activeCodeRoute = null,
  codingSessions = [],
  activeCodingSessionId = null,
  serverOnline,
  serverBusy = false,
  serverBusyKind = 'starting', // 'starting' | 'stopping'
  onNavigate,
  // Opens Display settings (theme and style), from the account menu.
  onOpenDisplaySettings,
  onWorkspaceChange = () => {},
  onSelectTask,
  onNewTask,
  onSelectCodingSession,
  onSetCodingSessionPinned,
  onRenameCodingSession,
  onSetCodingSessionArchived,
  onDeleteCodingSession,
  onNewCodingTask,
  onOpenCodingProjects,
  onOpenCodingTasks,
  onOpenCodingConnectors,
  onOpenCodingSkills,
  onOpenSearch,
  collapsed = false,
  // Shows the Terminal button, only while the factory route answers.
  terminalToggle = false,
  // The voice call's card, docked above the footer while a call runs.
  callCard = null,
  onToggleCollapsed,
  onPinTask,
  onUnpinTask,
  onRenameTask,
  onDeleteTask,
  onMoveTaskToProject,
  projects = [],
  // Every run of one schedule collapses into a single synthesized
  // entry ("Daily digest · 3 runs") so the recents list isn't drowned
  // out by repeat scheduled-run conversations. A run is known by its
  // `scheduledId`, or through this list when the server left that off
  // (lib/scheduleRuns).
  schedules = [],
  onOpenSchedule,
  onShowServerHelp,
  // The single derived update banner (deriveUpdateBanner), or null.
  updateBanner = null,
  onUpdateAction, // (action: 'reload' | 'relaunch' | 'retry' | 'download' | 'open-download-page') => void
  onDismissUpdate, // dismisses the (dismissible) manual installer notice
  agentLabel,
  settingsActive = false,
  // Signed-in state, pushed from App — the user-menu hook re-reads the
  // access token when this flips (ENG-761 pattern), so the footer swaps
  // between the plain Settings row and the account row without a reload.
  isSsoConnected = false,
  // Settings → Personalization → Show nav-panel counters. When
  // false, hide the per-nav badge counts AND the time-since slot
  // on each Recent row. Default true.
  showCounters = false,
  // Settings → Appearance → Sidebar title/logo. Replaces the "MindsHub"
  // wordmark; null/empty falls back to the default (text-only, no logo).
  navTitle = null,
  navLogo = null,
  // The collapsed rail's square mark (orgBranding's railIcon); null: the logo.
  navRailIcon = null,
  // The org's logo is a wordmark, not a square icon, so it gets a
  // wider box than a logo uploaded in Settings.
  navLogoWide = false,
  // The org chose "None (logo only)": no title at all, not even
  // the product name.
  navTitleHidden = false,
  // Onboarding — "Get to know Cowork" checklist. Each step seeds a new
  // chat via this handler (App's send-from-home). Omit to hide the card
  // (tests, web shells that don't wire it).
  onStartChat = null,
  // Takes the "Try an example" row to Home, where the examples are.
  onOpenExamples = null,
  onOpenOwnWork = null,
  // First-artifact tip — App arms it (0 → 1 artifacts transition) and
  // owns the persistent dismissal; the sidebar anchors it to the Live
  // Artifacts nav row and adds the "clicking the row dismisses" path.
  artifactTipOpen = false,
  onArtifactTipDismiss,
}) {
  // The first task just arrived (ENG-5349): the rail's other icons play in,
  // once, instead of popping in. Only on that change in this visit, never on
  // a load that already has tasks.
  const [prevFirstRun, setPrevFirstRun] = useState(firstRun);
  const [railRevealed, setRailRevealed] = useState(false);
  if (prevFirstRun !== firstRun) {
    setPrevFirstRun(firstRun);
    if (prevFirstRun && !firstRun) setRailRevealed(true);
  }
  useEffect(() => {
    if (!railRevealed) return undefined;
    // Long enough for the last icon's entrance; after it, a re-mount (the
    // rail collapsed again later) shows them still.
    const timer = setTimeout(() => setRailRevealed(false), 1500);
    return () => clearTimeout(timer);
  }, [railRevealed]);
  const { t } = useTranslation('shell');
  const codeRoute = activeWorkspace === 'code';
  const factoryRoute = activeWorkspace === 'factory';
  // Signed-in account identity (null when signed out) — decides whether the
  // footer shows the account row + user menu or the plain Settings row.
  const accountUser = useAccountUser(isSsoConnected);
  const workspaceReturnFocusRef = useRef(null);

  // Footer states. The status pill wins over everything (Electron-only, the
  // server needs attention); otherwise a signed-in user gets the account row.
  // The quick toggles are keyed off "is the user menu actually rendered", not
  // "is the user signed in" — while the pill shows, the menu (which hosts the
  // theme switch) isn't on screen, so the toggles must stay.
  // The macOS desktop app hides its title bar and draws the traffic lights
  // over the sidebar's top-left corner. Windows and Linux keep a native one.
  const hasTrafficLights = !host.isWeb && host.isMac();
  const showsStatusPill = !host.isWeb && (!serverOnline || serverBusy);
  const showsUserMenu = !showsStatusPill && !!accountUser;
  // Which app this is (ENG-2172), and the note that explains an empty list
  // to someone whose work lives in the other one (ENG-2169).
  const surface = surfaceCopy(host.isWeb);

  // Decorate every task with its pinned state. Tasks come from the
  // conversations endpoint which doesn't know about pins (they live
  // in a separate /pins store), so without this the menu shows
  // "Pin" on items that are already pinned.
  const pinnedIds = new Set(
    (pins || []).filter((p) => p.item_type === 'conversation').map((p) => p.item_id)
  );
  const tasksWithPin = tasks.map((t) =>
    pinnedIds.has(t.id) ? { ...t, pinned: true } : t
  );

  // A task is "currently active" if any of its messages carries a
  // live `_streaming` placeholder (this window is streaming it) or the
  // server lists its conversation as in flight. The placeholder alone
  // isn't enough: a reload drops it, and it only comes back once the
  // task is opened and re-attaches, so a still-running task lost its
  // dot until then. The server list is fetched at boot, so it covers
  // that gap, as well as turns started from another client.
  const activeTaskIds = new Set(
    tasks
      .filter((t) => inFlightIds?.has?.(t.id)
        || (t.messages || []).some((m) => m && m.role === '_streaming'))
      .map((t) => t.id)
  );

  // Recents excludes pinned items so a task isn't surfaced twice.
  // The full pool — sliced down to whatever fits the viewport + a
  // "Show more" affordance below.
  const recentsRaw = tasksWithPin.filter((t) => !pinnedIds.has(t.id));

  // Collapse all conversations belonging to one schedule into a
  // single synthetic entry. Without this a daily/hourly schedule
  // floods the rail with repeat rows and the actual chat tasks
  // get pushed out of view. Each group entry inherits the most
  // recent run's timestamp so the grouping respects "newest first."
  const _ts = (raw) => {
    if (!raw) return 0;
    if (typeof raw === 'number') return raw;
    const t = Date.parse(raw);
    return Number.isFinite(t) ? t : 0;
  };
  const _scheduleById = new Map((schedules || []).map((s) => [s?.id, s]));
  const _resolveSchedId = scheduleRunResolver(schedules);

  const scheduledTaskFallback = t('sidebar.scheduledTask');
  const recentsAll = (() => {
    const out = [];
    const groups = new Map(); // scheduleId → synthesised group entry
    for (const t of recentsRaw) {
      const sid = _resolveSchedId(t);
      if (!sid) {
        out.push(t);
        continue;
      }
      let g = groups.get(sid);
      if (!g) {
        const sched = _scheduleById.get(sid);
        const baseTitle = sched?.title || t.title || scheduledTaskFallback;
        g = {
          id: `sched:${sid}`,
          title: baseTitle,
          subtitle: t.subtitle,
          updatedAt: t.updatedAt,
          // A run with no project resolves to "general" —
          // matches the server's _run_schedule fallback.
          projectName: t.projectName || 'general',
          // Marker fields the click handler / row renderer key off:
          _scheduleGroup: { scheduleId: sid, runs: 1, baseTitle },
        };
        groups.set(sid, g);
        out.push(g);
      } else {
        g._scheduleGroup.runs += 1;
        // Track the freshest timestamp across the group's runs so
        // sorting / "n minutes ago" reflects the most recent run.
        if (_ts(t.updatedAt || t.subtitle) > _ts(g.updatedAt || g.subtitle)) {
          g.subtitle = t.subtitle;
          g.updatedAt = t.updatedAt;
        }
      }
    }
    // Title stays as the schedule's base name; the run count is
    // surfaced separately so RecentItem can paint it in a muted
    // accent that distinguishes the schedule meta from the title.
    for (const g of out) {
      if (!g._scheduleGroup) continue;
      g.title = g._scheduleGroup.baseTitle;
    }
    // Sort by `updatedAt` descending so reviving a task (replying in
    // an open task — App.jsx's handleSendInTask bumps updatedAt at
    // send-time) or creating a new one immediately floats it to the
    // top of recents. Without this, the panel mirrors whatever order
    // `tasks` happens to be in: the server sorts on each fetch, but
    // in-session edits use `prev.map(...)` which keeps the array
    // order frozen until the next fetchSessions. Falling back to
    // `subtitle` (a parseable timestamp on schedule-run rows) keeps
    // legacy rows without an explicit updatedAt in roughly the right
    // place rather than dumping them at the bottom.
    out.sort((a, b) => _ts(b.updatedAt || b.subtitle) - _ts(a.updatedAt || a.subtitle));
    return out;
  })();

  // Strict hover state for the Recents heading row only. CSS
  // `:hover` was bleeding (or appearing to bleed) onto the recents
  // list below; pinning this to onMouseEnter/onMouseLeave on the
  // heading div makes the hit area exactly the heading's bounding
  // box and nothing else.
  // Render into the overflow container and let it scroll instead of
  // slicing the list to whatever fits the viewport (which left older
  // tasks unreachable). Capped at 100; View all, beside the heading, covers
  // anything beyond that.
  // ponytail: bump the cap or virtualize if row counts get huge.
  const recents = recentsAll.slice(0, 100);


  // Anchor for the first-artifact tip — the Live Artifacts nav row (the
  // count badge sits at its right edge, where the tip's arrow points).
  const artifactsNavRef = useRef(null);


  const pinnedTasks = (pins || [])
    .filter((pin) => pin.item_type === 'conversation')
    .map((pin) => {
      const found = tasksWithPin.find((task) => task.id === pin.item_id);
      return found
        ? { ...found, pinned: true }
        : { id: pin.item_id, title: pin.title || pin.item_id, status: 'idle', pinned: true };
    })
    .slice(0, 8);

  const openArtifacts = () => {
    // Opening the artifacts view IS the tip's goal — count it as a
    // dismissal, same as "Got it" / "Show me".
    if (artifactTipOpen) onArtifactTipDismiss?.();
    onNavigate('artifacts');
  };
  const connectorsLabel = connectorsCount > 0 ? t('sidebar.nav.connectedApps') : t('sidebar.nav.connectApps');

  // Collapsed, the sidebar is a slim rail of icons (ENG-4923) rather than
  // nothing: the same destinations as the full sidebar, one click away, with
  // the expand control at the top and the account at the bottom.
  const railSearchItem = { icon: Ico.search(14), label: t('search.ariaLabel'), hint: shortcut('K'), onClick: onOpenSearch };
  const rail = (
    <nav className="sidebar-rail" aria-label={t('sidebar.rail')}>
      {/* The macOS traffic lights sit over the rail's top; keep them clear
          and draggable like the full sidebar's chrome row. */}
      {hasTrafficLights && <div className="sidebar-rail__lights drag-region" aria-hidden="true" />}
      <RailBrand
        logo={navRailIcon || navLogo || brandLogoUrl()}
        onExpand={onToggleCollapsed}
        expandTooltip={`${t('sidebar.expand')}  (${shortcut('B')})`}
        notices={notices}
      />
      <div className="sidebar-rail__divider" aria-hidden="true" />
      {factoryRoute ? factoryRail : (<>
      <RailButton
        icon={Ico.plus(16)}
        label={codeRoute ? t('sidebar.newCodeTask') : t('sidebar.newTask')}
        tooltip={`${codeRoute ? t('sidebar.newCodeTask') : t('sidebar.newTask')}  (${shortcut('N')})`}
        onClick={codeRoute ? onNewCodingTask : onNewTask}
        primary
      />
      {codeRoute ? (
        <>
          <RailButton icon={Ico.folder(16)} label={t('sidebar.nav.projects')} onClick={onOpenCodingProjects} active={activeCodeRoute === 'projects'} />
          <RailButton icon={Ico.list(16)} label={t('sidebar.nav.allTasks')} onClick={onOpenCodingTasks} active={activeCodeRoute === 'tasks'} />
          <RailButton icon={Ico.plug(16)} label={t('sidebar.nav.connectors')} onClick={onOpenCodingConnectors} active={activeCodeRoute === 'connectors'} />
          <RailMoreMenu
            notices={notices}
            active={activeCodeRoute === 'skills'}
            items={[
              railSearchItem,
              { icon: Ico.cube(14), label: t('sidebar.nav.skills'), onClick: onOpenCodingSkills },
            ]}
          />
        </>
      ) : (
        <>
          {/* The rail before the first task (ENG-5349) holds New task and
              Connect Apps only; the rest arrives with the first task, played
              in once (`railRevealed`). The expanded sidebar always shows all. */}
          {!firstRun && (
            <div className={cn('sidebar-rail__group', railRevealed && 'sidebar-rail__group--reveal')} style={{ '--reveal-from': 0 }}>
              <RailButton icon={Ico.folder(16)} label={t('sidebar.nav.projects')} onClick={() => onNavigate('projects')} active={activeRoute === 'projects'} />
              <RailButton icon={Ico.clock(16)} label={t('sidebar.nav.scheduled')} onClick={() => onNavigate('scheduled')} active={activeRoute === 'scheduled'} />
              <RailButton icon={Ico.fileStack(16)} label={t('sidebar.nav.artifacts')} tooltip={t('sidebar.nav.artifactsHint')} onClick={openArtifacts} active={activeRoute === 'artifacts'} />
            </div>
          )}
          <RailButton icon={Ico.connectApps(16)} label={connectorsLabel} onClick={() => onNavigate('customize')} active={activeRoute === 'customize'} />
          {!firstRun && (
          <div className={cn('sidebar-rail__group', railRevealed && 'sidebar-rail__group--reveal')} style={{ '--reveal-from': 3 }}>
          <RailMoreMenu
            notices={notices}
            active={['memory', 'skills', 'compare'].includes(activeRoute)}
            items={[
              railSearchItem,
              { icon: Ico.brain(14), label: t('sidebar.nav.memories'), onClick: () => onNavigate('memory') },
              { icon: Ico.cube(14), label: t('sidebar.nav.skills'), onClick: () => onNavigate('skills') },
              showCompare && { icon: Ico.columns(14), label: t('sidebar.nav.compare'), onClick: () => onNavigate('compare') },
            ].filter(Boolean)}
          />
          <RailRecentTasks
            icon={Ico.chats(16)}
            label={t('sidebar.viewAllTasks')}
            active={activeRoute === 'tasks'}
            tasks={railRecents(pinnedTasks, recentsAll)}
            selectedId={activeTaskId}
            activeIds={activeTaskIds}
            agentLabel={agentLabel}
            onPeek={onPeekTasks}
            onViewAll={() => onNavigate('tasks')}
            onOpenTask={(task) => (task._scheduleGroup
              ? onOpenSchedule?.(task._scheduleGroup.scheduleId)
              : onSelectTask(task.id))}
          />
          </div>
          )}
        </>
      )}
      </>)}
      <div className="flex-1" />
      {updateBanner && (
        <RailButton
          icon={<span className="sidebar-rail__update">{Ico.download(16)}<span className="sidebar-rail__update-dot" /></span>}
          label={updateBanner.title}
          onClick={updateBanner.action ? () => onUpdateAction?.(updateBanner.action) : undefined}
          disabled={updateBanner.disabled}
        />
      )}
      {showsStatusPill && (
        <RailButton
          icon={<span className={'status-dot' + (serverBusy ? ' busy' : ' offline')} />}
          label={t('sidebar.status.details')}
          onClick={onShowServerHelp}
        />
      )}
      {/* Signed in, the account avatar ends the rail and its menu holds
          Settings (ENG-4923); otherwise the cog does. */}
      {/* The gauge is the Cowork chat's usage, so Factory's rail draws none. */}
      {showsUserMenu && !firstRun && !factoryRoute && (
        <div className={cn('sidebar-rail__group', railRevealed && 'sidebar-rail__group--reveal')} style={{ '--reveal-from': 5 }}>
          <UsageGaugeRail onManage={() => onNavigate('settings:usage')} />
        </div>
      )}
      {terminalToggle && <UserTerminalToggle rail />}
      {showsUserMenu ? (
        <UserMenu compact user={accountUser} onOpenSettings={() => onNavigate('settings')} onOpenAppearance={onOpenDisplaySettings} />
      ) : (
        <RailButton
          icon={Ico.settings(16)}
          label={t('sidebar.settings')}
          onClick={() => onNavigate('settings')}
          active={settingsActive}
        />
      )}
    </nav>
  );

  return (
    <aside
      data-factory-destination={factoryRoute ? '' : undefined}
      className={`app-sidebar${collapsed ? ' collapsed' : ''} shrink-0 h-full bg-[var(--sidebar-bg,var(--surface))] border border-solid border-line rounded-[14px] shadow-sh-2 origin-left flex flex-col overflow-hidden will-change-[width] [transition:width_var(--dur-layout)_var(--ease-out)]`}
      style={{
        // Dynamic-only: the transition lives in the className above.
        // Collapsed, the sidebar narrows to its icon rail (ENG-4923); on
        // macOS it stays wide enough for the traffic lights over its top.
        width: collapsed ? (hasTrafficLights ? 78 : 60) : 'clamp(240px, 24vw, 320px)',
      }}
    >
      {collapsed ? rail : (
      <>
      {/* Top chrome row: traffic-light pad + collapse/search + ANTON wordmark.
          padding-top reduced from 14 → 9 to bring the buttons + wordmark
          5px upward, so they line up with the macOS traffic lights at
          their new (x:18, y:22) position. */}
      <div
        className="anton-sidebar__chrome drag-region shrink-0"
        // cascade-forced: overrides .anton-sidebar__chrome's default
        // `padding: 14px 14px 8px` — also dynamic: only the macOS desktop
        // app draws traffic lights inside the window, so only it needs the
        // wide left inset. Windows and Linux keep their native title bar
        // (ENG-4415).
        style={{ padding: `9px 14px 8px ${hasTrafficLights ? 88 : 14}px` }}
      >
        {/* Collapse + search icons, then a middle-dot separator, then the
            ANTON wordmark. On macOS and the web the cluster sits against the
            right edge (on macOS the left half is the traffic-light pad). On
            Windows and Linux there is nothing to clear, so it starts at the
            left edge (ENG-4415). */}
        {(host.isWeb || hasTrafficLights) && <div className="flex-1" />}
        <div
          className={host.isWeb || hasTrafficLights ? 'anton-sidebar__chrome-left ml-auto' : 'anton-sidebar__chrome-left'}
          // cascade-forced: overrides .anton-sidebar__chrome-left's default
          // `gap: 14px` with a tighter 4px for this cluster.
          style={{ gap: 4 }}
        >
          <div className="anton-sidebar__chrome-buttons">
            {/* Collapse button — always mounted so the search icon
                next to it never shifts when the host route changes
                whether the toggle is allowed or not.
                  • allowed   (chat task)  → fully visible, clickable
                  • disallowed (other routes) → fades + scales out +
                    soft blur, but the layout slot stays put so the
                    search icon doesn't displace.
                The transition is gentle and a touch over-eased so
                the hide reads as deliberate without being theatrical. */}
            {(() => {
              const canToggle = typeof onToggleCollapsed === 'function';
              return (
                <Tooltip content={canToggle ? `${t('sidebar.collapse')}  (${shortcut('B')})` : ''}>
                  <button
                    className="icon-btn [-webkit-app-region:no-drag] origin-center"
                    onClick={canToggle ? onToggleCollapsed : undefined}
                    disabled={!canToggle}
                    aria-hidden={canToggle ? undefined : 'true'}
                    tabIndex={canToggle ? undefined : -1}
                    aria-label={canToggle ? t('sidebar.collapse') : undefined}
                    style={{
                      // All dynamic (canToggle-gated), plus `transition` stays
                      // inline: .icon-btn sets its own `transition: background
                      // var(--dur-hover), color var(--dur-hover)` — a Tailwind class would lose that
                      // cascade tie (same specificity, .icon-btn declared later
                      // in the stylesheet), silently dropping this custom
                      // opacity/transform/filter transition.
                      opacity: canToggle ? 1 : 0,
                      // Slight scale + tilt + blur on hide so the
                      // motion is recognisable from the corner of the
                      // eye but never noisy. Origin pinned to center
                      // so the slot's geometry stays symmetric.
                      transform: canToggle
                        ? 'scale(1) rotate(0deg)'
                        : 'scale(0.72) rotate(-8deg)',
                      filter: canToggle ? 'blur(0)' : 'blur(2px)',
                      pointerEvents: canToggle ? 'auto' : 'none',
                      cursor: canToggle ? 'pointer' : 'default',
                      transition:
                        'opacity var(--dur-layout) var(--ease-out), ' +
                        'transform var(--dur-layout) var(--ease-out), ' +
                        'filter var(--dur-layout) var(--ease-out)',
                    }}
                  >
                    {Ico.sidebarCollapseLeft(16)}
                  </button>
                </Tooltip>
              );
            })()}
            <Tooltip content={`${t('search.ariaLabel')}  (${shortcut('K')})`}>
              <button
                className="icon-btn [-webkit-app-region:no-drag]"
                onClick={onOpenSearch}
                aria-label={t('search.ariaLabel')}
              >
                {Ico.search(16)}
              </button>
            </Tooltip>
            {notices && <NoticeBell {...notices} />}
          </div>
          {(!navTitleHidden || navLogo || brandLogoUrl()) && (
            <span
              aria-hidden="true"
              className="text-ink-3 opacity-50 text-[13px] select-none"
            >·</span>
          )}
          {(navLogo || brandLogoUrl()) && (
            <img
              src={navLogo || brandLogoUrl()}
              alt=""
              aria-hidden="true"
              className={navLogoWide ? 'anton-sidebar__logo anton-sidebar__logo--wide' : 'anton-sidebar__logo'}
            />
          )}
          {!navTitleHidden && <div className="anton-sidebar__wordmark">{navTitle || productName(STOCK_WORDMARK)}</div>}
        </div>
      </div>

      {/* Body — fades + slides in slightly behind the container so
          the motion staggers. On appearance the body lags two stagger
          steps (--dur-stagger) so
          the surrounding chrome lands first; on dismissal it leads
          the container so the contents exit before the box does. */}
      <div className="flex-1 min-h-0 flex flex-col">
        {!host.isWeb && showWorkspaceSwitch && (
          <WorkspaceModeSwitch
            value={activeWorkspace}
            onChange={onWorkspaceChange}
            withFactory={showFactory}
            factoryDot={factoryDot}
          />
        )}
        {/* Desktop only. On the web, where Code only offers the desktop app,
            the sidebar stays clean: New task's own Cowork / Code switch is
            where people find Code mode. */}

        {factoryRoute ? factoryBody : (<>
        {/* The primary action follows the active workspace. Code tasks stay
            distinct from Cowork conversations, but use the same shell grammar. */}
        <div className="anton-sidebar__cta-wrap">
          <Button
            variant="tinted"
            block
            size="lg"
            onClick={codeRoute ? onNewCodingTask : onNewTask}
            // cascade-forced: .btn sets `gap: 6px`; match the nav rows' 9px.
            style={{ gap: 9 }}
          >
            {Ico.plus(14)}
            <span className="flex-1 text-left font-medium">{codeRoute ? t('sidebar.newCodeTask') : t('sidebar.newTask')}</span>
            <Kbd>{shortcut('N')}</Kbd>
          </Button>
        </div>

        {/* Cowork navigation belongs to Cowork. Keeping it out of Code avoids
            a mixed rail where switching products and navigating within one
            product look like the same action. */}
        {!codeRoute && (
          <div className="nav-list px-2.5 flex flex-col gap-px">
            <NavItem icon={Ico.folder(16)}  label={t('sidebar.nav.projects')} onClick={() => onNavigate('projects')}  active={activeRoute === 'projects'}  badge={showCounters ? (projectsCount  || null) : null} />
            <NavItem icon={Ico.clock(16)}   label={t('sidebar.nav.scheduled')} onClick={() => onNavigate('scheduled')} active={activeRoute === 'scheduled'} badge={showCounters ? (scheduledCount || null) : null} />
            <NavItem
              icon={Ico.fileStack(16)}
              label={t('sidebar.nav.artifacts')}
              tooltip={t('sidebar.nav.artifactsHint')}
              elementRef={artifactsNavRef}
              onClick={openArtifacts}
              active={activeRoute === 'artifacts'}
              badge={showCounters ? (artifactsCount || null) : null}
            />
            {/* Connect Apps and Data — replaces "Customize". Reuses the
                `customize` route key so existing in-flight links still
                work. The page now lists connected apps + datasources in
                a Projects-style grid.
                Label flips to "Connected Apps" once at least one app /
                data source is connected; the badge then reads as a
                live "you have N connections" indicator. */}
            <NavItem
              icon={Ico.connectApps(16)}
              label={connectorsLabel}
              onClick={() => onNavigate('customize')}
              active={activeRoute === 'customize'}
              badge={showCounters ? (connectorsCount || null) : null}
            />
            {/* Channels used to have a standalone entry here, web-only, purely
                because the web shell hid Settings entirely — Channels lives
                under Settings on desktop. Settings is now reachable on web too,
                so the workaround is removed and both platforms find Channels
                in the same place. */}
          </div>
        )}

        {codeRoute ? (
          <>
            <div className="nav-list px-2.5 flex flex-col gap-px code-sidebar-nav">
              <NavItem
                icon={Ico.folder(16)}
                label={t('sidebar.nav.projects')}
                onClick={onOpenCodingProjects}
                active={activeCodeRoute === 'projects'}
              />
              <NavItem
                icon={Ico.list(16)}
                label={t('sidebar.nav.allTasks')}
                onClick={onOpenCodingTasks}
                active={activeCodeRoute === 'tasks'}
              />
              <NavItem
                icon={Ico.plug(16)}
                label={t('sidebar.nav.connectors')}
                onClick={onOpenCodingConnectors}
                active={activeCodeRoute === 'connectors'}
              />
              <NavItem
                icon={Ico.cube(16)}
                label={t('sidebar.nav.skills')}
                onClick={onOpenCodingSkills}
                active={activeCodeRoute === 'skills'}
              />
            </div>
            <CodeSidebarSessions
              sessions={codingSessions}
              selectedId={activeCodingSessionId}
              onSelect={onSelectCodingSession}
              onSetPinned={onSetCodingSessionPinned}
              onRename={onRenameCodingSession}
              onSetArchived={onSetCodingSessionArchived}
              onDelete={onDeleteCodingSession}
              showCounters={showCounters}
            />
          </>
        ) : (
        <>
        {/* Agent — the agent's own brain: what it remembers (Memories)
            and what it can do (Skills library). Pulled out of the old
            bordered inset and presented as a labeled group, so it reads
            as a category alongside Pinned / Recent instead of a drawn
            box (fewer edges). Labels name what the user OWNS (plural
            collections) rather than the engine's abstract concepts. */}
        {/* Collapsed by default (ENG-5106), so the person's tasks get the
            room; open already when one of its pages is the one showing. */}
        <Collapsible
          variant="compact"
          title={t('sidebar.agent')}
          defaultOpen={AGENT_ROUTES.has(activeRoute)}
          triggerClassName="section-label"
          panelClassName="pt-0"
        >
          <div className="nav-list px-2.5 flex flex-col gap-px">
            <NavItem icon={Ico.brain(16)} label={t('sidebar.nav.memories')} onClick={() => onNavigate('memory')} active={activeRoute === 'memory'} />
            <NavItem icon={Ico.cube(16)}  label={t('sidebar.nav.skills')} onClick={() => onNavigate('skills')} active={activeRoute === 'skills'} />
          </div>
        </Collapsible>

        {/* Pinned — only rendered when there are pinned tasks; an empty
            section just wastes rail space. */}
        {pinnedTasks.length > 0 && (
          <>
            <div className="section-label">{t('sidebar.pinned')}</div>
            <div className="px-2.5 flex flex-col gap-px">
              {pinnedTasks.map((task) => (
                <RecentItem
                  key={task.id}
                  task={task}
                  projects={projects}
                  onClick={() => onSelectTask(task.id)}
                  onPin={onPinTask}
                  onUnpin={onUnpinTask}
                  onRename={onRenameTask}
                  onDelete={onDeleteTask}
                  onMoveToProject={onMoveTaskToProject}
                  showTimestamp={showCounters}
                  isActive={activeTaskIds.has(task.id)}
                  finished={finishedMarks?.get(task.id) ?? null}
                  selected={activeTaskId === task.id}
                  agentLabel={agentLabel}
                />
              ))}
            </div>
          </>
        )}

        {/* Recents — open by default and collapsible from its heading
            (ENG-5106), filling the rest of the sidebar while open. "View
            all" sits at the end of the list, always shown. */}
        <Collapsible
          variant="compact"
          fill
          defaultOpen
          title={t('search.recentTasks')}
          // The task list, beside its heading: shown while the heading is
          // hovered or the link has focus, as before ENG-5106.
          aside={(
            <Tooltip content={t('sidebar.viewAllTasks')}>
              <button
                type="button"
                onClick={() => onNavigate?.('tasks')}
                className="ml-2 cursor-pointer bg-transparent border-0 p-0 font-[family-name:var(--font-body)] text-xs normal-case text-ink-3 hover:text-accent opacity-0 group-hover/header:opacity-100 focus-visible:opacity-100 [transition:opacity_var(--dur-hover)_ease,color_var(--dur-hover)_ease]"
              >
                {t('sidebar.viewAll')}
              </button>
            </Tooltip>
          )}
          triggerClassName="section-label"
          panelClassName="pt-0"
        >
        {/* As tall as its tasks, and scrolling once they outrun the sidebar. */}
        <div className="scroll-clean px-2.5 min-h-0 overflow-y-auto flex flex-col gap-px">
          {/* Keyed on `tasksWithPin`, NOT `recents`: recents deliberately
              excludes pinned items, so keying on it told a user whose tasks
              are all pinned that they have none — while their pinned tasks
              were on screen above. */}
          {tasksStatus === 'loading' && tasksWithPin.length === 0 && (
            // Skeleton rows rather than a spinner: the list is about to be
            // rows, so reserving their shape avoids the jump when they land.
            <div aria-busy="true" aria-label={t('sidebar.loadingTasks')} className="flex flex-col gap-px">
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="px-2.5 py-2">
                  <div
                    className="animate-pulse rounded"
                    style={{ height: 10, width: `${72 - i * 9}%`, background: 'var(--border, rgba(128,128,128,0.25))' }}
                  />
                </div>
              ))}
            </div>
          )}
          {tasksStatus === 'failed' && tasksWithPin.length === 0 && (
            // Distinct from "No tasks yet" on purpose: an empty list after a
            // failed fetch reads as lost work, which is the bug this fixes.
            <div role="alert" className="px-2.5 py-3 text-xs" style={{ color: 'var(--text-secondary, #6b7280)' }}>
              <div>{t('sidebar.loadFailed')}</div>
              {onRetryTasks && (
                <button
                  type="button"
                  onClick={onRetryTasks}
                  className="mt-1 bg-transparent border-0 p-0 underline cursor-pointer text-xs"
                  style={{ color: 'inherit' }}
                >
                  {t('loadStatus.retry')}
                </button>
              )}
            </div>
          )}
          {tasksStatus === 'ready' && tasksWithPin.length === 0 && (
            <div className="px-2.5 py-3 text-xs" style={{ color: 'var(--text-secondary, #6b7280)' }}>
              <div>{t('sidebar.noTasks')}</div>
              {/* Where a returning user looks for missing work. The two apps
                  keep separate work by design, so the honest answer is to
                  point at the other one, not to imply the work is gone. */}
              {surface.tasksNote && <div className="mt-1 text-ink-4">{surface.tasksNote}</div>}
            </div>
          )}
          {recents.map((t) => {
            // Synthetic schedule-group entries route to the schedule
            // detail view (where the per-run history lives). Lone
            // tasks open the chat as before. Pin / move / delete /
            // rename are suppressed on group entries — those actions
            // belong to the underlying schedule, not the synthesised
            // row, and their per-run plumbing wouldn't apply cleanly.
            const isGroup = !!t._scheduleGroup;
            return (
              <RecentItem
                key={t.id}
                task={t}
                projects={projects}
                onClick={() => isGroup
                  ? onOpenSchedule?.(t._scheduleGroup.scheduleId)
                  : onSelectTask(t.id)}
                onPin={isGroup ? undefined : onPinTask}
                onUnpin={isGroup ? undefined : onUnpinTask}
                onRename={isGroup ? undefined : onRenameTask}
                onDelete={isGroup ? undefined : onDeleteTask}
                onMoveToProject={isGroup ? undefined : onMoveTaskToProject}
                showTimestamp={showCounters}
                isActive={!isGroup && activeTaskIds.has(t.id)}
                finished={isGroup ? null : finishedMarks?.get(t.id) ?? null}
                selected={!isGroup && activeTaskId === t.id}
                agentLabel={agentLabel}
              />
            );
          })}
        </div>
        </Collapsible>
        </>
        )}
        </>)}

        {/* Where the scrolling task list ends and the docked footer (plan,
            balance, settings) begins (ENG-5766): without it the balance read
            as one more task. */}
        <div className="sidebar-dock-divider" aria-hidden="true" />

        {/* Onboarding tracker — docked above the footer on every screen.
            Hides itself once dismissed (post-completion). */}
        {/* A running voice call, docked where the onboarding steps sit. */}
        {callCard}

        {!codeRoute && !factoryRoute && onStartChat && <OnboardingChecklist onStartChat={onStartChat} onOpenExamples={onOpenExamples} onOpenOwnWork={onOpenOwnWork} />}

        {/* One banner for all three update mechanisms, chosen by
            deriveUpdateBanner (shell-first). Exactly one banner or none. */}
        {updateBanner && (() => {
          const tone = UPDATE_TONE_CLASS[updateBanner.tone] || UPDATE_TONE_CLASS.ready;
          const box = `mt-0 mx-2.5 mb-1.5 py-2 px-3 border border-solid rounded-lg flex items-center gap-2 w-[calc(100%-20px)] [-webkit-app-region:no-drag] ${tone.box}`;
          const dot = <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${tone.dot}`} />;
          const label = (
            <span className="flex-1 text-[11.5px] text-left text-ink font-[family-name:var(--font-sans)]">
              {updateBanner.title}
            </span>
          );
          const action = updateBanner.actionLabel ? (
            <span className={`text-2xs tracking-[0.03em] uppercase font-semibold ${tone.action}`}>
              {updateBanner.actionLabel}
            </span>
          ) : null;

          // The manual installer notice is the only dismissible banner.
          if (updateBanner.dismissible) {
            return (
              <div className={box}>
                <Tooltip content={t(updateBanner.version ? 'sidebar.update.manualTooltipVersion' : 'sidebar.update.manualTooltip', {
                  product: STOCK_PRODUCT_NAME,
                  version: updateBanner.version,
                  step: updateBanner.debInstaller ? debInstallStep(updateBanner.version, sharedTranslator('app')) : t('sidebar.update.openToUpdate'),
                })}>
                  <button
                    type="button"
                    onClick={() => onUpdateAction?.(updateBanner.action)}
                    className="flex-1 flex items-center gap-2 bg-transparent border-0 p-0 m-0 cursor-pointer text-left font-[inherit]"
                  >
                    {dot}{label}{action}
                  </button>
                </Tooltip>
                <Tooltip content={t('ui.toast.dismiss')}>
                  <button
                    type="button"
                    onClick={onDismissUpdate}
                    aria-label={t('sidebar.update.dismiss')}
                    className="bg-transparent border-0 py-0 px-0.5 m-0 cursor-pointer text-ink-3 text-base leading-none shrink-0"
                  >
                    ×
                  </button>
                </Tooltip>
              </div>
            );
          }

          // One clickable pill; an in-flight download/install renders it disabled.
          const pill = (
            <button
              type="button"
              onClick={updateBanner.action ? () => onUpdateAction?.(updateBanner.action) : undefined}
              disabled={updateBanner.disabled}
              className={`${box} font-[inherit] cursor-pointer disabled:cursor-default [transition:background_var(--dur-hover)_ease]`}
            >
              {dot}{label}{action}
            </button>
          );
          // A `hint` says how the update lands without a click (ENG-2764).
          return updateBanner.hint
            ? <Tooltip content={updateBanner.hint}>{pill}</Tooltip>
            : pill;
        })()}

        {/* The MindsHub workspace this session is scoped to, docked with the
            account row rather than at the top of the rail. A workspace is a
            container inside the organization, not the thing a reader starts a
            task from, and the top of the rail is where the first task begins.
            Renders nothing until the org has a second workspace to move to.
            Hidden for now behind WORKSPACE_SELECTOR_ENABLED. */}
        {/* What is left of the allowance, or that the balance is paying, one
            click from the detail. Signed in only: there is no usage otherwise.
            Not in Factory: the gauge is the Cowork chat's usage.
            Above the workspace control, which stays docked with the account row. */}
        {/* The plan and its upgrade sit right above the usage they explain.
            Factory keeps the plan line, which is the account's, without the gauge. */}
        {/* Factory's project switcher sits above the footer's line, with the
            account's plan line and the account row below it. */}
        {factoryRoute && factoryFoot && <div className="px-2.5 pb-2">{factoryFoot}</div>}
        {showsUserMenu && <SidebarPlanStatus />}
        {showsUserMenu && !factoryRoute && <UsageGaugeBar onManage={() => onNavigate('settings:usage')} />}

        {WORKSPACE_SELECTOR_ENABLED && PLATFORM_UI && accountUser && <WorkspaceSelector user={accountUser} returnFocusRef={workspaceReturnFocusRef} />}

        {/* Footer — the settings / backend-status controls stay
            Electron-only: the FastAPI process IS the host on web, so
            start/stop/diagnostics don't apply. Settings itself is NOT
            Electron-only any more — the web shell used to hide it
            entirely, which also hid the only workaround for ENG-1042;
            see the gate below (ENG-932).

            Normal state: a settings nav row — no server noise when everything
            is working fine.
            Disconnected / busy: the status pill replaces the settings row so
            the problem is immediately visible. */}
        <div className="anton-sidebar__footer">
          {factoryRoute && factoryFooterNotice && <p role="status" className="px-2 text-xs text-ink-3">{factoryFooterNotice}</p>}
          {/* The controls keep one row of their own, so the notice over them takes none of its width. */}
          <div className="anton-sidebar__footer-row">
            {/* The status-pill variant is Electron-only — on web the FastAPI
                process IS the host, so there is no local server lifecycle to
                report on. But Settings itself must be reachable on web
                (ENG-932): it holds the reasoning-effort control, which is the
                only user-side workaround for a turn that burns its whole
                output budget and returns nothing (ENG-1042). So web always
                gets the plain Settings row; only the pill is gated. */}
            {showsStatusPill ? (
                <>
                  <Tooltip content={t('sidebar.status.details')}>
                    <button
                      type="button"
                      className={
                        'backend-status-control is-clickable flex-1 [-webkit-app-region:no-drag]' +
                        (serverBusy ? ' is-busy' : '')
                      }
                      onClick={onShowServerHelp}
                      aria-label={t('sidebar.status.details')}
                    >
                      <span className={'status-dot' + (serverBusy ? ' busy' : ' offline')} />
                      <span className="status-text">
                        <span className="status-text__faded">{t('sidebar.status.backend')}</span>{' '}
                        {serverBusy ? (
                          <>
                            <span className="status-text__live">{serverBusyKind === 'stopping' ? t('sidebar.status.stopping')
                              : serverBusyKind === 'starting' ? t('sidebar.status.starting')
                              : serverBusyKind}</span>{' '}
                            <Spinner />
                          </>
                        ) : (
                          <span className="status-text__faded">{t('sidebar.status.offline')}</span>
                        )}
                      </span>
                    </button>
                  </Tooltip>
                  <Tooltip content={t('sidebar.settings')}>
                    <button
                      ref={workspaceReturnFocusRef}
                      className={'chrome-btn--small shrink-0 [-webkit-app-region:no-drag]' + (settingsActive ? ' is-on' : '')}
                      onClick={() => onNavigate('settings:backend')}
                      aria-label={t('sidebar.settings')}
                    >
                      {Ico.settings(14)}
                    </button>
                  </Tooltip>
                </>
              ) : showsUserMenu ? (
                // Signed in: the account row + user menu (ENG-1408), curated to
                // the account destinations (Settings, Billing & Usage, Members,
                // Help & Feedback, Logout).
                <>
                  <UserMenu
                    user={accountUser}
                    onOpenSettings={() => onNavigate('settings')}
                    onOpenAppearance={onOpenDisplaySettings}
                  />
                  {/* Quick shortcut — kept visible even with the user menu
                      present, so Settings stays one click away rather than
                      buried behind opening the menu first. The status-pill
                      and signed-out states already show a Settings button
                      directly, so this only adds value here. Display
                      settings (theme/8-bit/coding mode) moved to the
                      floating corner button — see App.jsx. */}
                  <Tooltip content={t('sidebar.settings')}>
                    <button
                      ref={workspaceReturnFocusRef}
                      // Level with the account row's 36px, not centred on the plan line under it.
                      className="chrome-btn--small shrink-0 ml-auto self-start mt-[7px] [-webkit-app-region:no-drag]"
                      onClick={() => onNavigate('settings')}
                      aria-label={t('sidebar.openSettings')}
                    >
                      {Ico.settings(16)}
                    </button>
                  </Tooltip>
                </>
              ) : (
                <button
                  ref={workspaceReturnFocusRef}
                  className={'anton-sidebar__footer-settings flex-1 min-w-0 [-webkit-app-region:no-drag]' + (settingsActive ? ' is-on' : '')}
                  onClick={() => onNavigate('settings')}
                  aria-label={t('sidebar.settings')}
                >
                  <span className="inline-flex shrink-0">{Ico.settings(14)}</span>
                  <span>{t('sidebar.settings')}</span>
                </button>
              )}
            {terminalToggle && <UserTerminalToggle />}
          </div>
        </div>

        {/* Version is shown on the Settings page — no need to repeat here. */}
      </div>
      </>
      )}


      <FirstArtifactTip
        // Hold the tip while the sidebar is collapsed — the anchor is
        // invisible (opacity 0) and the popover would point at nothing.
        // The arm state survives, so it shows on the next expand.
        open={artifactTipOpen && !collapsed}
        anchorRef={artifactsNavRef}
        onGotIt={() => onArtifactTipDismiss?.()}
        onShowMe={() => {
          onArtifactTipDismiss?.();
          onNavigate('artifacts');
        }}
      />

    </aside>
  );
}
