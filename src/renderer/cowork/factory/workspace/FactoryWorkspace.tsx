import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Toast } from '@base-ui/react/toast';
import { useNativeOverlay } from '../../lib/nativeOverlay';
import { ChevronLeft, ChevronRight, Folder, MoreHorizontal } from 'lucide-react';

import { useTranslation } from '../../../lib/i18n';
import { StatusDot } from '../../components/collection/StatusDot';
import { AppHeader } from '../../components/appHeader';
import Button from '../../components/ui/Button';
import Menu, { type MenuItem } from '../../components/ui/Menu';
import Kbd from '../../components/ui/Kbd';
import { useToastManager } from '../../components/ui/Toast';
import { dialogOwnsFactoryKeys, factoryChordKey, factoryEditorOwnsFormatKey, factoryTerminalOwnsControl, factoryTerminalTakesShift } from '../keys/factoryKeys';
import { Icon } from '../../components/ui/Icon';
import { shortcut, usesMacShortcuts } from '../../lib/shortcutLabel';
import { onClosingSaveFailure, type ClosingSaveFailure } from '../library/closingSaveFailures';
import { useViewEditMarks, type PageEditMark } from '../library/pageEditMarks';
import { viewEditSave } from '../library/pageEditSaves';
import { TERMINAL_HEIGHT, terminalHeight, useTerminalHeight } from '../../terminal/panelState';
import { FACTORY_ROW_GLYPHS, START_WORK_GLYPH, START_WORK_SHORTCUT, useFactoryRowLabels } from './FactorySideBar';
import { WorkItemTabStrip } from './WorkItemTabStrip';
import { useNativeWorkspaceClose } from './useWorkspaceRestore';
import { agentRuns } from '../inbox/inboxModel';
import { agentTitle } from '../agents/agentsLabels';
import { WorkItemGlyph } from '../parts/glyphs';
import { ResizeHandle } from './ResizeHandle';
import type { FactoryPage, FactoryWorkspaceProps, ViewRenderContext } from './types';
import { WorkspaceBarMenuContext, WorkspaceViewContext, WorkspaceViewShownContext } from './workspaceViewContext';
import { PanelLookProvider, type PanelLook } from './panelVisible';
import { backSteps, currentView, routeKey, stepTarget, type WorkspaceLayout, type WorkspaceTab, type WorkspaceRoute } from './workspaceModel';
import './factory-workspace.css';

/* How long a press on Back holds before it opens the "Back to" menu. */
const HOLD_MS = 500;

/* A dot after the breadcrumb's last part while the view holds a page edit
   with unsaved text, or a save on its way. Its words, the page bar's own,
   are the breadcrumb's description. */
function EditMark({ mark }: { mark: PageEditMark }) {
  const { t } = useTranslation('artifacts');
  const words = t(mark === 'saving' ? 'revisionBar.saving' : 'revisionBar.unsaved');
  return <>
    <span className="factory-workspace__edit-mark" title={words} aria-hidden="true" />
    <span className="sr-only">{words}</span>
  </>;
}

/* Shows each closing save that failed once its page's editor was gone as a
   toast that names the page. It mounts only while a failure waits, so a
   workspace mounted without the app's ToastProvider, as a test of its keys
   mounts one, needs a provider only when such a save fails. Each toast
   takes its failure's id, so a second run of the effect, as React's
   development remount runs it, shows it once. */
function ClosingSaveToasts({ failures, onShown }: {
  failures: readonly ClosingSaveFailure[];
  onShown: (shown: readonly ClosingSaveFailure[]) => void;
}) {
  const { t } = useTranslation('factoryLibrary');
  const { add } = useToastManager();
  useEffect(() => {
    for (const failure of failures) {
      add({ id: failure.id, title: t('edit.closingNotSaved', { title: failure.title }), type: 'warning' });
    }
    onShown(failures);
  }, [failures, add, onShown, t]);
  return null;
}

interface Mounted { tab: WorkspaceTab; key: string; route: WorkspaceRoute; visible: boolean }

/* A key identifies the same editor, reader or terminal even if late ownership
   information moves its history step to a different tab. */
function mountedViews(layout: WorkspaceLayout): Mounted[] {
  const byKey = new Map<string, Mounted>();
  for (const tab of layout.tabs) {
    const current = currentView(tab);
    for (const key of tab.shown) {
      const visible = tab.key === layout.activeTab && key === routeKey(current);
      if (byKey.has(key) && !visible) continue;
      const route = visible ? current : tab.history.slice(0, tab.index + 1).reverse().find(step => key === routeKey(step))
        ?? tab.history.slice(tab.index + 1).find(step => key === routeKey(step));
      if (route) byKey.set(key, { tab, route, key, visible });
    }
  }
  return [...byKey.values()];
}

function ClosedTabToasts({ shown }: { shown: boolean }) {
  const { t } = useTranslation('shell');
  const { toasts } = Toast.useToastManager();
  useNativeOverlay(shown && toasts.length > 0);
  return <Toast.Viewport className="factory-tabs__notifications">
    {toasts.map(toast => <Toast.Root key={toast.id} toast={toast} className="factory-tabs__notice">
      <Toast.Title className="factory-tabs__notice-title">{toast.title}</Toast.Title>
      <Toast.Action className="factory-tabs__undo" />
      <Toast.Close className="sr-only focus:not-sr-only" aria-label={t('ui.toast.dismiss')}>×</Toast.Close>
    </Toast.Root>)}
  </Toast.Viewport>;
}

/* The mounted views in the order they first mounted in, so a step never
   moves a view's DOM, which would reload an iframe in it and drop focus
   inside it. The previous order comes back when nothing changed. */
function keptOrder(previous: readonly string[], views: readonly Mounted[]): readonly string[] {
  const mounts = views.map(view => view.key);
  const kept = previous.filter(mount => mounts.includes(mount));
  const next = [...kept, ...mounts.filter(mount => !kept.includes(mount))];
  return next.length === previous.length && next.every((mount, at) => mount === previous[at]) ? previous : next;
}

export function FactoryWorkspace({ tabs, getTabEntry, renderRoute, describeRoute, keysActive, onOpenList, onOpenSearch, onToggleSidebar,
  onStartWork, modeSwitch, terminal, shown = true }: FactoryWorkspaceProps) {
  const { t } = useTranslation('factory');
  const labels = useFactoryRowLabels();
  /* One height with the Terminal panel in Cowork and Code. */
  const terminalPanelHeight = useTerminalHeight();
  const { layout } = tabs;
  const activeKey = layout.activeTab;
  const route = tabs.route;
  const [closeNotices] = useState(() => Toast.createToastManager());
  const closeTab = useCallback((key = activeKey) => {
    if (key === 'home') return;
    const agents = getTabEntry?.(key.slice('workItem:'.length))?.agents.filter(agentRuns) ?? [];
    const words = agents.length === 1 ? t('workspace.agentKeepsRunning', { agent: agentTitle(t, agents[0]) })
      : agents.length ? t('workspace.agentsKeepRunning', { count: agents.length }) : t('workspace.tabClosed');
    tabs.close(key);
    const id = closeNotices.add({ title: words, actionProps: {
      children: t('lifecycle.undo', { ns: 'factoryInbox' }),
      onClick: () => { tabs.reopen(key); closeNotices.close(id); },
    } });
  }, [activeKey, getTabEntry, tabs, closeNotices, t]);
  useNativeWorkspaceClose(Boolean(keysActive), closeTab);
  const rowTitle = (row: FactoryPage) => labels[row];
  const title = (route: WorkspaceRoute) => {
    const name = describeRoute?.(route)?.title ?? route.title;
    if (name) return name;
    switch (route.kind) {
      case 'agents': case 'library': case 'inbox': case 'projects': return rowTitle(route.kind);
      case 'connectors': return t('connections.title', { ns: 'library' });
      case 'start': return t('startBox.title');
      default: return t(`workspace.${route.kind}`);
    }
  };
  /* Where the user last pressed or moved focus: a view, by its
     data-factory-look name; null elsewhere in the window; undefined
     before either. Coming into one of them from elsewhere counts as a
     return, so a view there reads again what the user may have changed
     meanwhile, such as their own settings in Factory's Terminal under the
     tabs. That Terminal draws through a portal, so only the document's own
     events see it. */
  const lookedAt = useRef<string | null | undefined>(undefined);
  const [returns, setReturns] = useState(0);
  useEffect(() => {
    const look = (event: Event) => {
      const area = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-factory-look]')?.dataset.factoryLook ?? null : null;
      if (area !== null && lookedAt.current !== undefined && lookedAt.current !== area) setReturns(value => value + 1);
      lookedAt.current = area;
    };
    document.addEventListener('pointerdown', look, true);
    document.addEventListener('focusin', look, true);
    return () => {
      document.removeEventListener('pointerdown', look, true);
      document.removeEventListener('focusin', look, true);
    };
  }, []);
  const panelLook = (visible: boolean): PanelLook => ({ visible: shown && visible, returns });
  useEffect(() => {
    if (!keysActive) return;
    const handleKey = (event: KeyboardEvent) => {
      if ((!event.metaKey && !event.ctrlKey) || event.altKey || event.isComposing || event.defaultPrevented
        || dialogOwnsFactoryKeys(event.composedPath()[0])) return;
      const cycle = event.key === 'Tab' && event.ctrlKey && !event.metaKey;
      const reopen = event.key.toLowerCase() === 't' && event.shiftKey &&
        (usesMacShortcuts() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);
      /* In a terminal off a Mac, these chords take Shift, and nowhere else. */
      if (!cycle && !reopen && (event.shiftKey !== factoryTerminalTakesShift(event) || factoryTerminalOwnsControl(event) || factoryEditorOwnsFormatKey(event))) return;
      const key = factoryChordKey(event);
      let run: (() => void) | undefined;
      if (cycle) run = () => tabs.cycle(event.shiftKey ? -1 : 1);
      else if (reopen) run = () => tabs.reopen();
      else switch (key) {
        case '1': case '2': case '3': {
          const lists: FactoryPage[] = ['inbox', 'agents', 'library'];
          const kind = lists[Number(key) - 1];
          run = () => onOpenList ? onOpenList(kind) : tabs.open({ kind });
          break;
        }
        case 'k': run = onOpenSearch; break;
        case 'b': run = onToggleSidebar; break;
        case 'n': run = onStartWork; break;
        case 's': {
          /* Cmd-S, or Ctrl-S off macOS, saves the active view's page edit
             while focus sits on the document's body or on the tab's bar.
             Inside a view, the editor and the page take the key themselves. */
          const target = event.composedPath()[0];
          const outside = target === document.body || target === document.documentElement
            || (target instanceof Element && target.closest('[data-factory-key-bar]') !== null);
          const modifier = usesMacShortcuts() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
          if (outside && modifier) run = viewEditSave(routeKey(tabs.route));
          break;
        }
        case 'w': run = () => closeTab(); break;
        case '[': run = () => tabs.history(-1); break;
        case ']': run = () => tabs.history(1); break;
      }
      if (!run) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      run();
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [keysActive, onOpenList, onOpenSearch, onToggleSidebar, onStartWork, tabs, closeTab]);

  /* The closing saves that failed once their page's editor was gone, until
     their toasts show. */
  const [closingFailures, setClosingFailures] = useState<readonly ClosingSaveFailure[]>([]);
  useEffect(() => onClosingSaveFailure(failure => setClosingFailures(waiting => [...waiting, failure])), []);
  const closingFailuresShown = useCallback((shown: readonly ClosingSaveFailure[]) => {
    setClosingFailures(waiting => waiting.filter(failure => !shown.includes(failure)));
  }, []);

  const editMarks = useViewEditMarks();
  const viewElements = useRef(new Map<string, HTMLElement>());
  const views = mountedViews(layout);
  const [mountOrder, setMountOrder] = useState<readonly string[]>([]);
  const order = keptOrder(mountOrder, views);
  if (order !== mountOrder) setMountOrder(order);
  const orderedViews = [...views].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  /* A step hides the view that held focus, and the browser drops focus to
     the page. Focus moves to the view the active tab shows now, so the keys keep
     their place. A view that still shows keeps its claim, so a dialog that
     closed returns focus where it chooses. */
  const focusedView = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!keysActive || !focusedView.current || routeKey(route) === focusedView.current) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected && !active.closest('[hidden]')) return;
    viewElements.current.get(routeKey(route))?.focus({ preventScroll: true });
  }, [route, keysActive]);
  /* A notification's click shows its view in place. When an agent's Terminal
     in that view held the keyboard before the user left the app, the window
     gives it back, and their next key would answer a prompt they haven't
     read. So the keyboard moves to the view itself. */
  const { notification } = route;
  const viewKey = routeKey(route);
  useLayoutEffect(() => {
    if (!notification || !document.activeElement?.closest('.factory-agent__terminal')) return;
    viewElements.current.get(viewKey)?.focus({ preventScroll: true });
  }, [notification, viewKey]);

  const [barMenuSlot, setBarMenuSlot] = useState<HTMLSpanElement | null>(null);
  const [menu, setMenu] = useState<{ tab: string; anchor: Element } | null>(null);
  const [inboxMenu, setInboxMenu] = useState<Element | null>(null);
  const hold = useRef<{ timer: number; opened: boolean } | null>(null);
  const endHold = () => {
    if (hold.current) window.clearTimeout(hold.current.timer);
  };
  useEffect(() => endHold, []);
  const face = (route: WorkspaceRoute) => {
    if (route.kind !== 'agent') return <span className="factory-workspace__menu-space" />;
    return <StatusDot tone={describeRoute?.(route)?.tone ?? 'muted'} />;
  };
  /* Where a step sits: an agent's or page's work item, or what kind of view a work item or page is. */
  const context = (route: WorkspaceRoute) => {
    const described = describeRoute?.(route);
    if (route.kind === 'workItem') return t('workspace.workItem');
    if (described?.workItem) return described.workItem.title ?? t('workspace.workItem');
    if (route.kind === 'page') return t('workspace.page');
    return described?.row && route.kind === 'agent' ? rowTitle(described.row) : undefined;
  };
  const menuItems = (tab: string): MenuItem[] => [
    { heading: <span className="factory-workspace__menu-label">{t('workspace.tabHistory')}</span> },
    ...backSteps(layout, tab).map(({ index, route }) => {
      /* A step hidden with an unsaved page edit keeps its dot here, where the user can find it again. */
      const mark = editMarks.get(routeKey(route));
      return { key: String(index), icon: face(route), hint: context(route), onClick: () => tabs.goTo(tab, index),
        label: mark ? <span className="factory-workspace__menu-step">{title(route)}<EditMark mark={mark} /></span> : title(route) };
    }),
    { separator: true },
    { heading: <span className="factory-workspace__menu-keys">
      <Kbd>{shortcut('[')}</Kbd>{t('workspace.back')}<Kbd>{shortcut(']')}</Kbd>{t('workspace.forward')}
    </span> },
  ];

  const inboxMenuItems = (start: () => void): MenuItem[] => [
    { key: 'start', icon: <Icon of={START_WORK_GLYPH} size={16} />, label: t('startBox.title'), hint: START_WORK_SHORTCUT, onClick: start },
  ];

  /* The breadcrumb: the work item, project or list the view belongs to, as a
     link, then the view's own name. A work item's page or a list names itself
     alone. Each level starts with its line icon: a work item's page icon, a
     folder for a project, whose link opens its Library, a list's side bar
     icon, and the view's own icon when its description names one. */
  const breadcrumb = (route: WorkspaceRoute) => {
    const described = describeRoute?.(route);
    const mark = editMarks.get(routeKey(route));
    /* The view's own icon, or the Inbox's side bar icon on the Inbox. */
    const hereIcon = described?.icon ?? (route.kind === 'inbox' ? FACTORY_ROW_GLYPHS.inbox : undefined);
    const parent = route.kind === 'workItem' ? undefined : described?.workItem
      ? { name: described.workItem.title ?? t('workspace.workItem'), icon: WorkItemGlyph,
        open: () => tabs.open({ kind: 'workItem', id: described.workItem!.id, title: described.workItem!.title }) }
      : described?.project
        ? { name: described.project.name, icon: Folder,
          open: () => tabs.open({ kind: 'library', projectId: described.project!.id }) }
        : described?.row && described.row !== route.kind
          ? { name: rowTitle(described.row), icon: FACTORY_ROW_GLYPHS[described.row],
            open: () => { if (onOpenList) onOpenList(described.row!); else tabs.open({ kind: described.row! }); } }
          : undefined;
    return <nav className="factory-workspace__crumb" aria-label={t('workspace.whereYouAre')}>
      {parent && <><Icon of={parent.icon} size={14} className="factory-workspace__crumb-icon" aria-hidden="true" />
        <Button variant="link" className="factory-workspace__crumb-link" onClick={parent.open}>{parent.name}</Button>
        <span className="factory-workspace__crumb-sep" aria-hidden="true">›</span></>}
      {hereIcon && <Icon of={hereIcon} size={14} aria-hidden="true"
        className={`factory-workspace__crumb-icon${route.kind === 'inbox' ? ' factory-workspace__crumb-icon--inbox' : ''}`} />}
      <span className="factory-workspace__crumb-here" aria-current="page">{title(route)}</span>
      {mark && <EditMark mark={mark} />}
      {route.kind === 'inbox' && onStartWork && <button type="button" className="icon-btn factory-workspace__crumb-more"
        aria-label={t('workspace.inboxOptions')} aria-haspopup="menu" aria-expanded={Boolean(inboxMenu)}
        data-open={inboxMenu ? true : undefined}
        onClick={event => setInboxMenu(event.currentTarget)}>
        <Icon of={MoreHorizontal} size={16} />
      </button>}
    </nav>;
  };
  const back = stepTarget(layout, activeKey, -1) >= 0;
  const forward = stepTarget(layout, activeKey, 1) >= 0;
  const backName = t('workspace.back');
  return (
    <div className="factory-workspace">
      {/* The strip fills the window's title bar row. With no title bar mounted,
          it heads the workspace, without the padding a page's header takes. */}
      <AppHeader as="div" className="factory-titlebar items-stretch p-0 max-sm:p-0">
        <WorkItemTabStrip tabs={tabs} getTabEntry={getTabEntry} describeRoute={describeRoute} title={title} close={closeTab} />
      </AppHeader>
      <div className="factory-workspace__body">
        <div className="factory-workspace__grid">
          <div className="factory-workspace__bar" data-factory-key-bar={keysActive ? '' : undefined}>
            <div className="factory-workspace__history" role="group" aria-label={t('workspace.history')}>
              <button type="button" className="icon-btn factory-workspace__nav" aria-label={backName}
                aria-haspopup="menu" aria-expanded={menu?.tab === activeKey}
                data-open={menu?.tab === activeKey}
                title={`${backName} (${shortcut('[')})`} aria-disabled={!back || undefined}
                onClick={() => {
                  if (hold.current?.opened || !back) return;
                  tabs.history(-1);
                }}
                onContextMenu={event => {
                  event.preventDefault();
                  if (back) setMenu({ tab: activeKey, anchor: event.currentTarget });
                }}
                onPointerDown={event => {
                  if (event.button !== 0 || !back) return;
                  endHold();
                  const anchor = event.currentTarget;
                  const state = { opened: false, timer: 0 };
                  state.timer = window.setTimeout(() => {
                    state.opened = true;
                    setMenu({ tab: activeKey, anchor });
                  }, HOLD_MS);
                  hold.current = state;
                }}
                onPointerUp={endHold} onPointerLeave={endHold}>
                <Icon of={ChevronLeft} size={16} />
              </button>
              <button type="button" className="icon-btn factory-workspace__nav" aria-label={t('workspace.forward')}
                title={`${t('workspace.forward')} (${shortcut(']')})`} aria-disabled={!forward || undefined}
                onClick={() => tabs.history(1)}>
                <Icon of={ChevronRight} size={16} />
              </button>
            </div>
            {breadcrumb(route)}
            <span ref={setBarMenuSlot} className="factory-workspace__view-menu" />
            <span className="factory-workspace__bar-end">
              {modeSwitch && <div className="factory-workspace__switch">{modeSwitch}</div>}
            </span>
          </div>
          {orderedViews.map(({ tab, key, route, visible }) => {
            const context: ViewRenderContext = { tabKey: tab.key, viewKey: key, pageOpen: tab.pageOpens[key], visible, active: visible,
              open: tabs.open,
              back: () => {
                if (stepTarget(layout, tab.key, -1) >= 0) tabs.history(-1, tab.key);
                else tabs.open({ kind: 'inbox' });
              },
              removePage: tabs.removePage, openSearch: onOpenSearch,
              workItemTab: subview => {
                if (route.kind === 'workItem' && route.id) tabs.workItemTab(tab.key, route.id, subview);
              } };
            return <div key={key} className="factory-workspace__panel"
              hidden={!visible} role="region" aria-label={title(route)} tabIndex={-1} data-factory-look={`view:${key}`}
              ref={element => {
                if (element) viewElements.current.set(key, element);
                else viewElements.current.delete(key);
              }}
              data-factory-key-view={keysActive && visible ? '' : undefined}
              onFocusCapture={() => { focusedView.current = key; }}>
              <WorkspaceViewContext.Provider value={key}>
                <WorkspaceViewShownContext.Provider value={visible}>
                  <WorkspaceBarMenuContext.Provider value={visible ? barMenuSlot : null}>
                    <PanelLookProvider value={panelLook(context.visible)}>{renderRoute(route, context)}</PanelLookProvider>
                  </WorkspaceBarMenuContext.Provider>
                </WorkspaceViewShownContext.Provider>
              </WorkspaceViewContext.Provider>
            </div>;
          })}
        </div>
      </div>
      {menu && menu.tab === activeKey && <Menu open anchor={menu.anchor} align="start" width={270}
        popupClassName="factory-tabs__menu" ariaLabel={t('workspace.backTo')} items={menuItems(menu.tab)}
        onClose={() => { setMenu(null); if (hold.current) hold.current.opened = false; }} />}
      {inboxMenu && route.kind === 'inbox' && onStartWork && <Menu open anchor={inboxMenu} align="start" ariaLabel={t('workspace.inboxOptions')}
        items={inboxMenuItems(onStartWork)} onClose={() => setInboxMenu(null)} />}
      {terminal && <>
        <ResizeHandle label={t('workspace.resizeTerminal')} min={TERMINAL_HEIGHT.min} max={TERMINAL_HEIGHT.max}
          value={terminalPanelHeight} step={TERMINAL_HEIGHT.step} onChange={terminalHeight.set} />
        <div className="factory-workspace__terminal" onFocusCapture={() => { focusedView.current = null; }} style={{ height: terminalPanelHeight }}>{terminal}</div>
      </>}
      <Toast.Provider toastManager={closeNotices} limit={Number.POSITIVE_INFINITY}>
        <ClosedTabToasts shown={shown} />
      </Toast.Provider>
      {closingFailures.length > 0 && <ClosingSaveToasts failures={closingFailures} onShown={closingFailuresShown} />}
    </div>
  );
}

export default FactoryWorkspace;
