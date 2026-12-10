import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Columns2, PanelLeftClose, PanelRightClose, Book, SquareMenu, House, List, Plus, X } from 'lucide-react';

import { useTranslation } from '../../../lib/i18n';
import { tabKeyTarget } from '../../components/doc/tabKeyTarget';
import StatusDot from '../../components/collection/StatusDot';
import { useToastManager } from '../../components/ui/Toast';
import { GROUP_TONES } from '../agents/AgentRow';
import { dialogOwnsFactoryKeys, factoryEditorOwnsFormatKey, factoryTerminalOwnsControl } from '../keys/factoryKeys';
import type { AgentGroup } from '../inbox/inboxModel';
import { Icon } from '../../components/ui/Icon';
import { shortcut, usesMacShortcuts } from '../../lib/shortcutLabel';
import { onClosingSaveFailure, type ClosingSaveFailure } from '../library/closingSaveFailures';
import { useTabEditMarks, type PageEditMark } from '../library/pageEditMarks';
import { tabEditSave } from '../library/pageEditSaves';
import { TERMINAL_HEIGHT, terminalHeight, useTerminalHeight } from '../../terminal/panelState';
import { FACTORY_ROW_GLYPHS, START_WORK_SHORTCUT, useFactoryRowLabels } from './FactorySideBar';
import { FactoryStartColumn } from './FactoryStartColumn';
import { ResizeHandle } from './ResizeHandle';
import type { FactoryPage, FactoryWorkspaceProps } from './types';
import { WorkspaceTabContext } from './workspaceTabContext';
import { PanelLookProvider, type PanelLook } from './panelVisible';
import { routeKey, selectedTab, type WorkspaceRoute } from './workspaceModel';
import './factory-workspace.css';

const GLYPHS = { welcome: House, inbox: List, agents: List, library: FACTORY_ROW_GLYPHS.library,
  start: Plus, workItem: SquareMenu, page: Book };
const TAB_DRAG = 'application/x-factory-workspace-tab';

/* A dot after the label of a tab that holds a page edit with unsaved text,
   or a save on its way. Its words, the page bar's own, are the tab's
   description, so the tab keeps its title alone as its name. */
function EditMark({ id, mark }: { id: string; mark: PageEditMark }) {
  const { t } = useTranslation('artifacts');
  const words = t(mark === 'saving' ? 'revisionBar.saving' : 'revisionBar.unsaved');
  return <>
    <span className="factory-workspace__tab-mark" title={words} aria-hidden="true" />
    <span id={id} hidden>{words}</span>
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

export function FactoryWorkspace({ tabs, renderRoute, describeRoute, keysActive, onOpenList, onOpenSearch, onToggleSidebar,
  onStartWork, modeSwitch, startBox, coordinator, terminal, shown = true }: FactoryWorkspaceProps) {
  const { t } = useTranslation('factory');
  const labels = useFactoryRowLabels();
  const id = useId();
  const [dragging, setDragging] = useState<string | null>(null);
  /* One height with the Terminal panel in Cowork and Code. */
  const terminalPanelHeight = useTerminalHeight();
  const { layout } = tabs;
  const split = layout.panes.length > 1;
  const emptyPane = split ? layout.panes.findIndex(pane => !pane.tabs.length) : -1;
  const emptySplit = emptyPane >= 0;
  const splitIcon = emptySplit ? (emptyPane === 0 ? PanelLeftClose : PanelRightClose) : Columns2;
  const resize = tabs.resize;
  const resizeSplit = useCallback((percent: number) => resize(percent / 100), [resize]);
  const splitLabel = emptySplit ? t('chatView.header.collapsePanel', { ns: 'chat' }) : t('workspace.splitRight');
  const toggleSplit = emptySplit ? tabs.collapseEmpty : tabs.split;
  const dragSource = dragging ? layout.panes.findIndex(pane => pane.tabs.some(tab => tab.key === dragging)) : -1;
  const title = (route: WorkspaceRoute) => {
    const name = describeRoute?.(route)?.title ?? route.title;
    if (name) return name;
    switch (route.kind) {
      case 'agents': case 'library': return labels[route.kind];
      case 'inbox': return t('workItems', { ns: 'factoryInbox' });
      case 'start': return t('workspace.startWork');
      default: return t(`workspace.${route.kind}`);
    }
  };
  /* Where the user last pressed or moved focus: a tab's panel or the
     coordinator, by its data-factory-look name; null elsewhere in the
     window; undefined before either. Coming into one of them from elsewhere
     counts as a return, so a view there reads again what the user may have
     changed meanwhile, such as their own settings in Factory's Terminal
     under the panes. That Terminal draws through a portal, so only the
     document's own events see it. */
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
          run = () => onOpenList ? onOpenList(kind) : tabs.open({ kind });
          break;
        }
        case 'k': run = onOpenSearch; break;
        case 'b': run = onToggleSidebar; break;
        case 'n': run = onStartWork; break;
        case 's': {
          /* Cmd-S, or Ctrl-S off macOS, saves the active tab's page edit
             while focus sits on the document's body or on the tab strip, as
             it does after a mouse click on a tab. Inside a view, the editor
             and the page take the key themselves. */
          const target = event.composedPath()[0];
          const outside = target === document.body || target === document.documentElement
            || (target instanceof Element && target.closest('[data-factory-key-strip]') !== null);
          const modifier = usesMacShortcuts() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
          const active = selectedTab(tabs.layout);
          if (outside && modifier && active) run = tabEditSave(active.key);
          break;
        }
        case 'w': run = () => tabs.close(); break;
        case '[': run = () => tabs.history(-1); break;
        case ']': run = () => tabs.history(1); break;
        case '\\': run = toggleSplit; break;
      }
      if (!run) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      run();
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [keysActive, onOpenList, onOpenSearch, onToggleSidebar, onStartWork, tabs, toggleSplit]);

  /* The closing saves that failed once their page's editor was gone, until
     their toasts show. */
  const [closingFailures, setClosingFailures] = useState<readonly ClosingSaveFailure[]>([]);
  useEffect(() => onClosingSaveFailure(failure => setClosingFailures(waiting => [...waiting, failure])), []);
  const closingFailuresShown = useCallback((shown: readonly ClosingSaveFailure[]) => {
    setClosingFailures(waiting => waiting.filter(failure => !shown.includes(failure)));
  }, []);

  const tabId = (key: string) => `${id}-tab-${key}`;
  const panelId = (key: string) => `${id}-panel-${key}`;
  const markId = (key: string) => `${id}-mark-${key}`;
  const editMarks = useTabEditMarks();
  const focusedTab = useRef<string | null>(null);
  const previousSelection = useRef<string | null>(null);
  useLayoutEffect(() => {
    const previous = previousSelection.current;
    const current = selectedTab(layout)?.key;
    previousSelection.current = current ?? null;
    if (keysActive && previous && focusedTab.current === previous && current && !layout.panes.some(pane => pane.tabs.some(tab => tab.key === previous))) {
      document.getElementById(`${id}-tab-${current}`)?.focus({ preventScroll: true });
    }
  }, [layout, id, keysActive]);
  const focusTab = (pane: number, key: string) => {
    tabs.focus(pane, key);
    document.getElementById(tabId(key))?.focus();
  };
  const face = (route: WorkspaceRoute) => {
    if (route.kind !== 'agent') return <Icon of={GLYPHS[route.kind]} size={14} />;
    const group = describeRoute?.(route)?.state;
    return <StatusDot tone={group && Object.hasOwn(GROUP_TONES, group) ? GROUP_TONES[group as AgentGroup] : 'muted'} />;
  };
  const slot = (route: WorkspaceRoute, context: Parameters<typeof renderRoute>[1]): ReactNode => {
    if (route.kind !== 'welcome') return <PanelLookProvider value={panelLook(context.visible)}>{renderRoute(route, context)}</PanelLookProvider>;
    return <FactoryStartColumn title={t('workspace.welcomeTitle')} lead={t('workspace.welcomeLead')}>{startBox}</FactoryStartColumn>;
  };
  return (
    <div className="factory-workspace">
      <div className="factory-workspace__body">
        <div className="factory-workspace__grid" data-split={split}
          style={{ '--factory-pane-fraction': `${layout.splitFraction * 100}%` } as CSSProperties}>
          {layout.panes.map((pane, index) => {
            const active = selectedTab(layout);
            return (
              <div key={index} className="factory-workspace__strip" data-factory-key-strip={keysActive && index === layout.activePane ? '' : undefined} style={{ gridColumn: index * 2 + 1 }}>
                {index === 0 && <div className="factory-workspace__history" role="group" aria-label={t('workspace.history')}>
                  {[-1, 1].map(delta => {
                    const name = t(delta === -1 ? 'workspace.back' : 'workspace.forward');
                    return <button type="button" className="icon-btn factory-workspace__nav" key={delta} aria-label={name}
                      title={`${name} (${shortcut(delta < 0 ? '[' : ']')})`}
                      disabled={!active || !active.history[active.index + delta]} onClick={() => tabs.history(delta)}>
                      <Icon of={delta < 0 ? ChevronLeft : ChevronRight} size={16} />
                    </button>;
                  })}
                </div>}
                <div className="factory-workspace__tabs" role="tablist" aria-label={t('workspace.tabs')}>
                  {pane.tabs.map((tab, at) => {
                    const origin = tab.history[0];
                    const selected = tab.key === pane.active;
                    const mark = editMarks.get(tab.key);
                    return (
                      <div role="presentation" className="factory-workspace__tab-wrap" data-selected={selected} key={tab.key}
                        draggable onDragStart={event => {
                          event.dataTransfer.setData(TAB_DRAG, tab.key);
                          event.dataTransfer.effectAllowed = 'move';
                          setDragging(tab.key);
                        }}
                        onDragEnd={() => setDragging(null)}>
                        <button type="button" className="factory-workspace__tab" id={tabId(tab.key)} role="tab"
                          aria-selected={selected} aria-controls={panelId(tab.key)} tabIndex={selected ? 0 : -1}
                          aria-describedby={mark ? markId(tab.key) : undefined}
                          title={title(origin)} onFocus={() => { focusedTab.current = tab.key; tabs.focus(index, tab.key); }} onClick={() => tabs.focus(index, tab.key)}
                          onKeyDown={event => {
                            const to = tabKeyTarget(event.key, at, pane.tabs.length, false);
                            if (to == null) return;
                            event.preventDefault();
                            focusTab(index, pane.tabs[to].key);
                          }}>
                          {face(origin)}<span className="factory-workspace__tab-label">{title(origin)}</span>
                          {mark && <EditMark id={markId(tab.key)} mark={mark} />}
                        </button>
                        <button type="button" className="icon-btn factory-workspace__close" tabIndex={selected ? 0 : -1}
                          aria-label={`${t('workspace.closeTab')} · ${title(origin)}`}
                          title={`${t('workspace.closeTab')} (${shortcut('W')})`}
                          onFocus={() => { focusedTab.current = tab.key; tabs.focus(index, tab.key); }} onClick={() => tabs.close(tab.key)}><Icon of={X} size={12} /></button>
                      </div>
                    );
                  })}
                </div>
                {index === 0 && onStartWork && <button type="button" className="factory-workspace__start"
                  aria-label={`${t('workspace.startWork')} (${START_WORK_SHORTCUT})`}
                  onClick={() => { tabs.focus(index); onStartWork(); }} title={`${t('workspace.startWork')} (${START_WORK_SHORTCUT})`}>
                  <Icon of={Plus} size={14} />
                </button>}
                {index === layout.panes.length - 1 && <button type="button" disabled={split && !emptySplit} className="icon-btn factory-workspace__nav factory-workspace__split"
                  aria-label={splitLabel} title={`${splitLabel} (${shortcut('\\')})`}
                  onClick={toggleSplit}><Icon of={splitIcon} size={16} /></button>}
                {index === layout.panes.length - 1 && modeSwitch && <div className="factory-workspace__switch">{modeSwitch}</div>}
              </div>
            );
          })}
          {layout.panes.flatMap((pane, index) => pane.tabs.map(tab => {
            const visible = pane.active === tab.key;
            const active = visible && layout.activePane === index;
            const route = tab.history[tab.index];
            const origin = tab.history[0];
            const itemRoot = origin.kind === 'workItem';
            const child = itemRoot && routeKey(origin) !== routeKey(route);
            const context: Parameters<typeof renderRoute>[1] = { pane: index, tabKey: tab.key, pageOpen: tab.pageOpen, visible, active,
              open: (next, options) => tabs.open(next, { ...options, sourceKey: tab.key }),
              close: () => tabs.close(tab.key), removePage: tabs.removePage };
            return <div key={tab.key} className="factory-workspace__panel" style={{ gridColumn: index * 2 + 1 }}
              hidden={!visible} role="tabpanel" id={panelId(tab.key)} aria-labelledby={tabId(tab.key)} data-factory-look={`tab:${tab.key}`}
              data-factory-key-view={keysActive && active ? '' : undefined}
              onFocusCapture={() => { focusedTab.current = tab.key; tabs.focus(index, tab.key); }} onPointerDownCapture={() => tabs.focus(index, tab.key)}>
              <WorkspaceTabContext.Provider value={tab.key}>
                {child && <div className="factory-workspace__breadcrumb">
                  <span>{title(origin)}</span><Icon of={ChevronRight} size={12} /><span>{describeRoute?.(route)?.breadcrumb ?? title(route)}</span>
                </div>}
                {itemRoot && <div className="factory-workspace__work-item" hidden={child}>
                  {child ? slot(origin, { ...context, active: false, visible: false }) : slot(route, context)}
                </div>}
                {(!itemRoot || child) && slot(route, context)}
              </WorkspaceTabContext.Provider>
            </div>;
          }))}
          {split && <ResizeHandle label={t('workspace.resizePanes')} vertical min={20} max={80}
            value={Math.round(layout.splitFraction * 100)} step={5} onChange={resizeSplit} />}
          {[0, 1].map(index => {
            const empty = index === emptyPane;
            if (!empty && (!dragging || index === dragSource)) return null;
            return <div key={index} className="factory-workspace__drop" data-half={!split ? index : undefined}
              tabIndex={empty ? 0 : undefined}
              role={empty ? 'group' : undefined}
              aria-label={empty ? t('workspace.dropHere') : undefined}
              data-factory-key-view={keysActive && empty && index === layout.activePane ? '' : undefined}
              onFocus={() => split && tabs.focus(index)}
              style={{ gridColumn: !split ? 1 : index * 2 + 1 }} onPointerDown={() => split && tabs.focus(index)}
              onDragOver={event => { if (dragging) event.preventDefault(); }}
              onDrop={event => {
                if (!dragging || event.dataTransfer.getData(TAB_DRAG) !== dragging) return;
                event.preventDefault();
                tabs.move(dragging, index);
                setDragging(null);
              }}>{t('workspace.dropHere')}</div>;
          })}
        </div>
        {/* The coordinator's panel is its own labeled landmark. */}
        {coordinator && <div className="factory-workspace__coordinator" data-factory-look="coordinator">
          <PanelLookProvider value={panelLook(true)}>{coordinator}</PanelLookProvider>
        </div>}
      </div>
      {terminal && <>
        <ResizeHandle label={t('workspace.resizeTerminal')} vertical={false} min={TERMINAL_HEIGHT.min} max={TERMINAL_HEIGHT.max}
          value={terminalPanelHeight} step={TERMINAL_HEIGHT.step} onChange={terminalHeight.set} />
        <div className="factory-workspace__terminal" onFocusCapture={() => { focusedTab.current = null; }} style={{ height: terminalPanelHeight }}>{terminal}</div>
      </>}
      {closingFailures.length > 0 && <ClosingSaveToasts failures={closingFailures} onShown={closingFailuresShown} />}
    </div>
  );
}

export default FactoryWorkspace;
