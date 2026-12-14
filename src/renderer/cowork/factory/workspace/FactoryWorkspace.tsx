import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Columns2, Folder, MoreHorizontal, PanelRightClose } from 'lucide-react';

import { useTranslation } from '../../../lib/i18n';
import StatusDot from '../../components/collection/StatusDot';
import Menu, { type MenuItem } from '../../components/ui/Menu';
import Kbd from '../../components/ui/Kbd';
import { useToastManager } from '../../components/ui/Toast';
import { dialogOwnsFactoryKeys, factoryEditorOwnsFormatKey, factoryTerminalOwnsControl } from '../keys/factoryKeys';
import { Icon } from '../../components/ui/Icon';
import { shortcut, usesMacShortcuts } from '../../lib/shortcutLabel';
import { onClosingSaveFailure, type ClosingSaveFailure } from '../library/closingSaveFailures';
import { useViewEditMarks, type PageEditMark } from '../library/pageEditMarks';
import { viewEditSave } from '../library/pageEditSaves';
import { SearchField } from '../parts/SearchField';
import { NO_FACTORY_SEARCH, useFactorySearchQuery, type FactorySearchStore } from '../search/useFactorySearchQuery';
import { TERMINAL_HEIGHT, terminalHeight, useTerminalHeight } from '../../terminal/panelState';
import { FACTORY_ROW_GLYPHS, START_WORK_GLYPH, START_WORK_SHORTCUT, useFactoryRowLabels } from './FactorySideBar';
import { WorkItemGlyph } from '../parts/glyphs';
import { FactoryStartColumn } from './FactoryStartColumn';
import { ResizeHandle } from './ResizeHandle';
import type { FactoryPage, FactoryWorkspaceProps, ViewRenderContext } from './types';
import { WorkspaceBarMenuContext, WorkspaceViewContext } from './workspaceViewContext';
import { PanelLookProvider, type PanelLook } from './panelVisible';
import { backSteps, currentView, routeKey, stepTarget, type WorkspaceLayout, type WorkspaceRoute } from './workspaceModel';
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

/* The element after a pane bar's breadcrumb that the shown view's "⋯" menu
   draws into (WorkspaceBarMenu). It reports the element once it mounts, and
   null as it goes. */
function BarMenuSlot({ pane, onSlot }: { pane: number; onSlot: (pane: number, element: HTMLElement | null) => void }) {
  const [element, setElement] = useState<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    onSlot(pane, element);
    return () => onSlot(pane, null);
  }, [pane, element, onSlot]);
  return <span ref={setElement} className="factory-workspace__view-menu" />;
}

/* A list or Welcome can show in both panes, so each pane mounts its own. An
   item shows in one pane only, so it mounts once, and a move to the other
   pane keeps its reader, scroll and Terminal. */
function mountKey(pane: number, key: string) {
  return key.includes(':') || key === 'start' ? key : `${pane}:${key}`;
}

interface Mounted { pane: number; key: string; route: WorkspaceRoute; visible: boolean }

/* The views each pane keeps mounted, and the step each one stands for: the
   one the pane shows, or its nearest step before or after. */
function mountedViews(layout: WorkspaceLayout): Mounted[] {
  const seen = new Set<string>();
  const views: Mounted[] = [];
  /* The pane that shows an item claims it before a pane that keeps it hidden. */
  const panes = layout.panes.map((_, pane) => pane);
  for (const pane of panes) {
    const { history, index } = layout.panes[pane];
    const shownKey = routeKey(currentView(layout.panes[pane]));
    if (!seen.has(mountKey(pane, shownKey))) {
      seen.add(mountKey(pane, shownKey));
      views.push({ pane, key: shownKey, route: history[index], visible: true });
    }
  }
  for (const pane of panes) {
    const { history, index, shown } = layout.panes[pane];
    for (const key of shown) {
      const mount = mountKey(pane, key);
      if (seen.has(mount)) continue;
      let at = -1;
      for (let step = index; step >= 0 && at < 0; step -= 1) if (routeKey(history[step]) === key) at = step;
      for (let step = index; step < history.length && at < 0; step += 1) if (routeKey(history[step]) === key) at = step;
      if (at < 0) continue;
      seen.add(mount);
      views.push({ pane, key, route: history[at], visible: false });
    }
  }
  return views;
}

/* The mounted views in the order they first mounted in, so a step never
   moves a view's DOM, which would reload an iframe in it and drop focus
   inside it. The previous order comes back when nothing changed. */
function keptOrder(previous: readonly string[], views: readonly Mounted[]): readonly string[] {
  const mounts = views.map(view => mountKey(view.pane, view.key));
  const kept = previous.filter(mount => mounts.includes(mount));
  const next = [...kept, ...mounts.filter(mount => !kept.includes(mount))];
  return next.length === previous.length && next.every((mount, at) => mount === previous[at]) ? previous : next;
}

/* A pane bar's search field. It reads the query from the store itself, so a
   keystroke in the search re-renders the fields and not the workspace. */
function PaneSearchField({ store, onOpen }: { store: FactorySearchStore; onOpen: () => void }) {
  const [query] = useFactorySearchQuery(store);
  return <SearchField query={query} onOpen={onOpen} />;
}

export function FactoryWorkspace({ panes, renderRoute, describeRoute, keysActive, onOpenList, onOpenSearch, onToggleSidebar,
  onStartWork, modeSwitch, startBox, terminal, shown = true, searchStore = NO_FACTORY_SEARCH }: FactoryWorkspaceProps) {
  const { t } = useTranslation('factory');
  const labels = useFactoryRowLabels();
  /* One height with the Terminal panel in Cowork and Code. */
  const terminalPanelHeight = useTerminalHeight();
  const { layout } = panes;
  const split = layout.panes.length > 1;
  const resize = panes.resize;
  const resizeSplit = useCallback((percent: number) => resize(percent / 100), [resize]);
  const rowTitle = (row: FactoryPage) => labels[row];
  const title = (route: WorkspaceRoute) => {
    const name = describeRoute?.(route)?.title ?? route.title;
    if (name) return name;
    switch (route.kind) {
      case 'agents': case 'library': case 'inbox': return rowTitle(route.kind);
      case 'start': return t('workspace.startWork');
      default: return t(`workspace.${route.kind}`);
    }
  };
  /* Where the user last pressed or moved focus: a view, by its
     data-factory-look name; null elsewhere in the window; undefined
     before either. Coming into one of them from elsewhere counts as a
     return, so a view there reads again what the user may have changed
     meanwhile, such as their own settings in Factory's Terminal under the
     panes. That Terminal draws through a portal, so only the document's own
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
      if ((!event.metaKey && !event.ctrlKey) || event.altKey || event.shiftKey
        || event.isComposing || event.defaultPrevented || dialogOwnsFactoryKeys(event.composedPath()[0])
        || factoryTerminalOwnsControl(event) || factoryEditorOwnsFormatKey(event)) return;
      let run: (() => void) | undefined;
      switch (event.key.toLowerCase()) {
        case '1': case '2': case '3': {
          const lists: FactoryPage[] = ['inbox', 'agents', 'library'];
          const kind = lists[Number(event.key) - 1];
          run = () => onOpenList ? onOpenList(kind) : panes.open({ kind });
          break;
        }
        case 'k': run = onOpenSearch; break;
        case 'b': run = onToggleSidebar; break;
        case 'n': run = onStartWork; break;
        case 's': {
          /* Cmd-S, or Ctrl-S off macOS, saves the active view's page edit
             while focus sits on the document's body or on the pane's bar.
             Inside a view, the editor and the page take the key themselves. */
          const target = event.composedPath()[0];
          const outside = target === document.body || target === document.documentElement
            || (target instanceof Element && target.closest('[data-factory-key-bar]') !== null);
          const modifier = usesMacShortcuts() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
          if (outside && modifier) run = viewEditSave(routeKey(panes.route));
          break;
        }
        case 'w': run = panes.closeSecondPane; break;
        case '[': run = () => panes.history(-1); break;
        case ']': run = () => panes.history(1); break;
        case '\\': run = panes.split; break;
      }
      if (!run) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      run();
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [keysActive, onOpenList, onOpenSearch, onToggleSidebar, onStartWork, panes]);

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
  const orderedViews = [...views].sort((a, b) => order.indexOf(mountKey(a.pane, a.key)) - order.indexOf(mountKey(b.pane, b.key)));
  /* A step hides the view that held focus, and the browser drops focus to
     the page. Focus moves to the view the pane shows now, so the keys keep
     their place. A view that still shows keeps its claim, so a dialog that
     closed returns focus where it chooses. */
  const focusedView = useRef<{ pane: number; mount: string } | null>(null);
  useLayoutEffect(() => {
    const focused = focusedView.current;
    if (!keysActive || focused === null || !layout.panes[focused.pane]) return;
    const shown = mountKey(focused.pane, routeKey(currentView(layout.panes[focused.pane])));
    if (shown === focused.mount) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected && !active.closest('[hidden]')) return;
    viewElements.current.get(shown)?.focus({ preventScroll: true });
  }, [layout, keysActive]);

  const [barMenus, setBarMenus] = useState<readonly (HTMLElement | null)[]>([]);
  const barMenuSlot = useCallback((pane: number, element: HTMLElement | null) => {
    setBarMenus(slots => {
      if ((slots[pane] ?? null) === element) return slots;
      const next = [...slots];
      next[pane] = element;
      return next;
    });
  }, []);

  const [menu, setMenu] = useState<{ pane: number; anchor: Element } | null>(null);
  /* The Inbox's own menu, opened from the "···" after its name in the breadcrumb. */
  const [inboxMenu, setInboxMenu] = useState<{ pane: number; anchor: Element } | null>(null);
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
  const menuItems = (pane: number): MenuItem[] => [
    { heading: <span className="factory-workspace__menu-label">{t('workspace.backTo')}</span> },
    ...backSteps(layout, pane).map(({ index, route }) => {
      /* A step hidden with an unsaved page edit keeps its dot here, where the user can find it again. */
      const mark = editMarks.get(routeKey(route));
      return { key: String(index), icon: face(route), hint: context(route), onClick: () => panes.goTo(pane, index),
        label: mark ? <span className="factory-workspace__menu-step">{title(route)}<EditMark mark={mark} /></span> : title(route) };
    }),
    { separator: true },
    { heading: <span className="factory-workspace__menu-keys">
      <Kbd>{shortcut('[')}</Kbd>{t('workspace.back')}<Kbd>{shortcut(']')}</Kbd>{t('workspace.forward')}
    </span> },
  ];

  const inboxMenuItems = (): MenuItem[] => [
    ...(onStartWork ? [{ key: 'start', icon: <Icon of={START_WORK_GLYPH} size={16} />, label: t('workspace.startWork'),
      hint: START_WORK_SHORTCUT, onClick: onStartWork }] : []),
    { key: 'split', icon: <Icon of={Columns2} size={16} />, label: t('workspace.splitRight'), hint: shortcut('\\'),
      disabled: split, onClick: panes.split },
  ];

  /* The breadcrumb: the work item, project or list the view belongs to, as a
     link, then the view's own name. A work item's page or a list names itself
     alone. Each level starts with its line icon: a work item's page icon, a
     folder for a project, whose link opens its Library, a list's side bar
     icon, and the view's own icon when its description names one. */
  const breadcrumb = (pane: number, route: WorkspaceRoute) => {
    const described = describeRoute?.(route);
    const mark = editMarks.get(routeKey(route));
    /* The view's own icon, or the Inbox's side bar icon on the Inbox. */
    const hereIcon = described?.icon ?? (route.kind === 'inbox' ? FACTORY_ROW_GLYPHS.inbox : undefined);
    const parent = route.kind === 'workItem' ? undefined : described?.workItem
      ? { name: described.workItem.title ?? t('workspace.workItem'), icon: WorkItemGlyph,
        open: () => panes.open({ kind: 'workItem', id: described.workItem!.id }, { pane }) }
      : described?.project
        ? { name: described.project.name, icon: Folder,
          open: () => panes.open({ kind: 'library', projectId: described.project!.id }, { pane }) }
        : described?.row && described.row !== route.kind
          ? { name: rowTitle(described.row), icon: FACTORY_ROW_GLYPHS[described.row],
            open: () => { panes.focus(pane); if (onOpenList) onOpenList(described.row!); else panes.open({ kind: described.row! }, { pane }); } }
          : undefined;
    return <nav className="factory-workspace__crumb" aria-label={t('workspace.whereYouAre')}>
      {parent && <><Icon of={parent.icon} size={14} className="factory-workspace__crumb-icon" aria-hidden="true" />
        <button type="button" className="factory-workspace__crumb-link" onClick={parent.open}>{parent.name}</button>
        <span className="factory-workspace__crumb-sep" aria-hidden="true">›</span></>}
      {hereIcon && <Icon of={hereIcon} size={14} aria-hidden="true"
        className={`factory-workspace__crumb-icon${route.kind === 'inbox' ? ' factory-workspace__crumb-icon--inbox' : ''}`} />}
      <span className="factory-workspace__crumb-here" aria-current="page">{title(route)}</span>
      {mark && <EditMark mark={mark} />}
      {route.kind === 'inbox' && <button type="button" className="icon-btn factory-workspace__crumb-more"
        aria-label={t('workspace.inboxOptions')} aria-haspopup="menu" aria-expanded={inboxMenu?.pane === pane}
        data-open={inboxMenu?.pane === pane || undefined}
        onClick={event => setInboxMenu({ pane, anchor: event.currentTarget })}>
        <Icon of={MoreHorizontal} size={16} />
      </button>}
    </nav>;
  };
  const slot = (route: WorkspaceRoute, context: ViewRenderContext): ReactNode => {
    if (route.kind !== 'welcome') return <PanelLookProvider value={panelLook(context.visible)}>{renderRoute(route, context)}</PanelLookProvider>;
    return <FactoryStartColumn title={t('workspace.welcomeTitle')} lead={t('workspace.welcomeLead')}>{startBox}</FactoryStartColumn>;
  };
  const splitLabel = t('workspace.splitRight');
  const closeLabel = t('workspace.closeSplit');
  return (
    <div className="factory-workspace">
      <div className="factory-workspace__body">
        <div className="factory-workspace__grid" data-split={split}
          style={{ '--factory-pane-fraction': `${layout.splitFraction * 100}%` } as CSSProperties}>
          {layout.panes.map((pane, index) => {
            const route = currentView(pane);
            const last = index === layout.panes.length - 1;
            /* Back and Forward stay focusable at either end of the history,
               so focus keeps its place as a step reaches the end. */
            const back = stepTarget(layout, index, -1) >= 0;
            const forward = stepTarget(layout, index, 1) >= 0;
            const backName = t('workspace.back');
            return (
              <div key={index} className="factory-workspace__bar" data-active={split && index === layout.activePane}
                data-factory-key-bar={keysActive && index === layout.activePane ? '' : undefined} style={{ gridColumn: index * 2 + 1 }}
                onPointerDownCapture={() => panes.focus(index)}>
                <div className="factory-workspace__history" role="group" aria-label={t('workspace.history')}>
                  <button type="button" className="icon-btn factory-workspace__nav" aria-label={backName}
                    aria-haspopup="menu" aria-expanded={menu?.pane === index}
                    data-open={menu?.pane === index}
                    title={`${backName} (${shortcut('[')})`} aria-disabled={!back || undefined}
                    onClick={() => {
                      if (hold.current?.opened || !back) return;
                      panes.history(-1, index);
                    }}
                    onContextMenu={event => {
                      event.preventDefault();
                      if (back) setMenu({ pane: index, anchor: event.currentTarget });
                    }}
                    onPointerDown={event => {
                      if (event.button !== 0 || !back) return;
                      endHold();
                      const anchor = event.currentTarget;
                      const state = { opened: false, timer: 0 };
                      state.timer = window.setTimeout(() => {
                        state.opened = true;
                        setMenu({ pane: index, anchor });
                      }, HOLD_MS);
                      hold.current = state;
                    }}
                    onPointerUp={endHold} onPointerLeave={endHold}>
                    <Icon of={ChevronLeft} size={16} />
                  </button>
                  <button type="button" className="icon-btn factory-workspace__nav" aria-label={t('workspace.forward')}
                    title={`${t('workspace.forward')} (${shortcut(']')})`} aria-disabled={!forward || undefined}
                    onClick={() => panes.history(1, index)}>
                    <Icon of={ChevronRight} size={16} />
                  </button>
                </div>
                {/* A press makes this pane active before the search opens. Pointer
                    presses do so already on the bar; Enter and Space do not. */}
                {onOpenSearch && <PaneSearchField store={searchStore} onOpen={() => { panes.focus(index); onOpenSearch(); }} />}
                {breadcrumb(index, route)}
                <BarMenuSlot pane={index} onSlot={barMenuSlot} />
                <span className="factory-workspace__bar-end">
                  {!split && <button type="button" className="icon-btn factory-workspace__nav factory-workspace__split"
                    aria-label={splitLabel} title={`${splitLabel} (${shortcut('\\')})`} onClick={panes.split}>
                    <Icon of={Columns2} size={16} /></button>}
                  {split && last && <button type="button" className="icon-btn factory-workspace__nav factory-workspace__split"
                    aria-label={closeLabel} title={`${closeLabel} (${shortcut('W')})`} onClick={panes.closeSecondPane}>
                    <Icon of={PanelRightClose} size={16} /></button>}
                  {last && modeSwitch && <div className="factory-workspace__switch">{modeSwitch}</div>}
                </span>
              </div>
            );
          })}
          {orderedViews.map(({ pane, key, route, visible }) => {
            const active = visible && layout.activePane === pane;
            const mount = mountKey(pane, key);
            const context: ViewRenderContext = { pane, viewKey: key, pageOpen: layout.panes[pane].pageOpens[key], visible, active,
              open: (next, options) => panes.open(next, { ...options, pane }),
              back: () => {
                if (stepTarget(layout, pane, -1) >= 0) panes.history(-1, pane);
                else panes.open({ kind: 'inbox' }, { pane });
              },
              removePage: panes.removePage, openSearch: onOpenSearch };
            return <div key={mount} className="factory-workspace__panel" style={{ gridColumn: pane * 2 + 1 }}
              hidden={!visible} role="region" aria-label={title(route)} tabIndex={-1} data-factory-look={`view:${mount}`}
              ref={element => {
                if (element) viewElements.current.set(mount, element);
                else viewElements.current.delete(mount);
              }}
              data-factory-key-view={keysActive && active ? '' : undefined}
              onFocusCapture={() => { focusedView.current = { pane, mount }; panes.focus(pane); }} onPointerDownCapture={() => panes.focus(pane)}>
              <WorkspaceViewContext.Provider value={key}>
                <WorkspaceBarMenuContext.Provider value={visible ? barMenus[pane] ?? null : null}>
                  {slot(route, context)}
                </WorkspaceBarMenuContext.Provider>
              </WorkspaceViewContext.Provider>
            </div>;
          })}
          {split && <ResizeHandle label={t('workspace.resizePanes')} vertical min={20} max={80}
            value={Math.round(layout.splitFraction * 100)} step={5} onChange={resizeSplit} />}
        </div>
      </div>
      {menu && layout.panes[menu.pane] && <Menu open anchor={menu.anchor} align="start" width={270}
        ariaLabel={t('workspace.backTo')} items={menuItems(menu.pane)}
        onClose={() => { setMenu(null); if (hold.current) hold.current.opened = false; }} />}
      {inboxMenu && <Menu open anchor={inboxMenu.anchor} align="start" ariaLabel={t('workspace.inboxOptions')}
        items={inboxMenuItems()} onClose={() => setInboxMenu(null)} />}
      {terminal && <>
        <ResizeHandle label={t('workspace.resizeTerminal')} vertical={false} min={TERMINAL_HEIGHT.min} max={TERMINAL_HEIGHT.max}
          value={terminalPanelHeight} step={TERMINAL_HEIGHT.step} onChange={terminalHeight.set} />
        <div className="factory-workspace__terminal" onFocusCapture={() => { focusedView.current = null; }} style={{ height: terminalPanelHeight }}>{terminal}</div>
      </>}
      {closingFailures.length > 0 && <ClosingSaveToasts failures={closingFailures} onShown={closingFailuresShown} />}
    </div>
  );
}

export default FactoryWorkspace;
