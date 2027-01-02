import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Plus, X } from 'lucide-react';
import type { PersonalHarness } from '../../../shared/factory-cli';
import type { Translate } from '../../../shared/i18n/translate';
import type { UserTerminalBridge, UserTerminalForeground, UserTerminalTab } from '../../../shared/user-terminal';
import { USER_TERMINAL_NAME_MAX_CHARS } from '../../../shared/user-terminal';
import { ctrlTerminalChord, type UserTerminalChord } from '../../../shared/user-terminal-chords';
import { useTranslation } from '../../lib/i18n';
import { userTerminal } from '../../platform/host';
import { ConfirmModal } from '../components/ConfirmModal';
import Button from '../components/ui/Button';
import Menu from '../components/ui/Menu';
import Tooltip from '../components/ui/Tooltip';
import { Icon } from '../components/ui/Icon';
import { usesMacShortcuts } from '../lib/shortcutLabel';
import { dialogOwnsFactoryKeys } from '../factory/keys/factoryKeys';
import { ResizeHandle } from '../factory/workspace/ResizeHandle';
import { TEXT_SLOT, withTextSlot } from '../lib/textSlot';
import { TERMINAL_HEIGHT, terminalHeight, terminalPanel, useTerminalHeight, useTerminalPanel } from './panelState';
import { signInTabTakesFocus } from './signInTab';
import { loadTerminalSettings, useTerminalSettings } from './terminalSettings';
import { terminalShortcut, terminalShortcutAria } from './terminalShortcut';
import { TerminalView, type TerminalReadyInfo, type TerminalSource } from './TerminalView';
import { useTerminalList } from './useTerminalList';
import { displayFolder, folderChoices, tabLabel, type FolderChoice, type ProjectFolder } from './userTerminalLabels';
import { terminalToggleButton } from './UserTerminalToggle';
import './user-terminal.css';

/* A close that asks first: the program the tab runs, or null when the host
   couldn't tell whether one runs. */
interface CloseCheck {
  readonly tab: UserTerminalTab;
  readonly program: string | null;
}

/* The one line under the header after a failed action, or after a new tab
   opened in the home folder instead of its project. */
interface PanelNotice {
  readonly text: string;
  readonly error: boolean;
}

interface DockProps {
  /* Whether the factory route answers: without it there is no Terminal. */
  readonly available: boolean;
  readonly project: ProjectFolder | null;
  readonly projects: readonly ProjectFolder[];
  readonly bridge?: UserTerminalBridge | null;
  /* Factory's Terminal slot, below its tabs and split, while Factory is on
     screen: the panel draws there, and draws nothing until the slot mounts.
     Left out, the panel draws in place, below the main area. */
  readonly slot?: HTMLElement | null;
}

type ChordEvent = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'defaultPrevented'>;

/* Whether a key event is the Terminal's own chord: Cmd+J or Cmd+T alone on a
   Mac, Ctrl+` or Ctrl+Shift+` elsewhere. A held key's repeats match too, so
   the key handler can keep them from the app menu before it drops them. */
export function terminalChord(event: ChordEvent, mac = usesMacShortcuts()): UserTerminalChord | null {
  if (event.defaultPrevented) return null;
  if (!mac) return ctrlTerminalChord(event);
  if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null;
  const key = event.key.toLowerCase();
  if (key === 'j') return 'toggle';
  if (key === 't') return 'new';
  return null;
}

const SIGN_IN_HARNESS = { claudeOwn: 'harnessMenu.claude', codexOwn: 'harnessMenu.codex' } as const satisfies Record<PersonalHarness, string>;

/* A tab's name as the panel shows it: "Sign in to Claude" on a tab that runs
   a vendor's own login, unless the user renamed it. */
function tabName(tab: UserTerminalTab, home: string, t: Translate): string {
  if (tab.signIn && !tab.name) return t('harnessMenu.signInTo', { harness: t(SIGN_IN_HARNESS[tab.signIn]) });
  return tabLabel(tab, home);
}

/* The tab strip's button for a tab, found by its id. */
function tabButton(root: Element | null, id: string): HTMLElement | null {
  const buttons = root?.querySelectorAll<HTMLElement>('[data-tab-id]') ?? [];
  return Array.from(buttons).find((button) => button.dataset.tabId === id) ?? null;
}

/* Whether focus has nowhere to be: on the body, or gone with an element. */
function focusIsLost(): boolean {
  const focused = document.activeElement;
  return !focused || focused === document.body;
}

/*
 * The Terminal: the user's own login shells in tabs, below the main area in
 * Cowork and Code, and in the Terminal slot below Factory's tabs and split.
 * One panel moves between them, so its active tab survives a switch. Desktop
 * main owns the shells, so hiding the panel, switching modes or reloading
 * leaves each shell running, and a view that mounts again replays its tab's
 * output. The panel, its keys and View › Terminal exist only while the
 * factory route answers, and the saved tabs' shells start only once the
 * panel first shows.
 */
export function UserTerminalDock({ available, project, projects, bridge = userTerminal, slot }: DockProps) {
  if (!bridge) return null;
  return <Dock available={available} project={project} projects={projects} bridge={bridge} slot={slot} />;
}

function Dock({ available, project, projects, bridge, slot }: DockProps & { bridge: UserTerminalBridge }) {
  const { t } = useTranslation('factory');
  const { shown, focusRequest } = useTerminalPanel();
  const panelOpen = available && shown;
  /* The first list read starts the saved tabs' shells, so it waits until the
     panel first shows in this run. */
  const [everShown, setEverShown] = useState(panelOpen);
  if (panelOpen && !everShown) setEverShown(true);
  const { list, failed, retry } = useTerminalList(bridge, available && everShown);
  const { settings } = useTerminalSettings({ enabled: available, bridge });
  const [activeId, setActiveId] = useState<string | null>(null);
  const [askedClose, setCloseCheck] = useState<CloseCheck | null>(null);
  const closeConfirmed = useRef(false);
  const [notice, setNotice] = useState<PanelNotice | null>(null);
  const wantFocus = useRef(false);
  const focusRef = useRef<(() => void) | null>(null);
  /* The element Cmd+Esc in a tab gives focus back to. The panel holds it, so
     a view that mounts for a new tab, a Restart or the next tab after a close
     still knows where focus came from into the Terminal. */
  const returnFocusRef = useRef<HTMLElement | null>(null);
  /* Each run, by tab id and run, that a view has shown in this panel. */
  const shownRunsRef = useRef(new Set<string>());
  /* The tabs whose close is under way. A second click on a close button does
     nothing while the first runs, rather than report the closed tab as a
     failed close. */
  const closingRef = useRef(new Set<string>());
  const sectionRef = useRef<HTMLElement | null>(null);
  /* Set by a New terminal made before the list answers: the tab opens once
     the home folder is known. */
  const openWhenHomeKnown = useRef(false);
  /* The tab a close took away and the tab whose button takes focus after it. */
  const focusAfterClose = useRef<{ closed: string; next: string | null } | null>(null);
  const home = list?.home ?? '';
  const defaultFolder = project?.path || home;
  const tabs = useMemo(() => list?.tabs ?? [], [list]);
  const active = tabs.find((tab) => tab.id === activeId) ?? tabs[0] ?? null;
  /* A question about a program that ended meanwhile goes away, and stays away after Restart. */
  const closeCheck = askedClose && tabs.some(({ id, state }) => id === askedClose.tab.id && (state.kind === 'running' || state.kind === 'opening')) ? askedClose : null;
  if (askedClose && !closeCheck) setCloseCheck(null);
  const tabsRef = useRef(tabs);
  useLayoutEffect(() => { tabsRef.current = tabs; }, [tabs]);

  useEffect(() => {
    bridge.setAvailable(available);
  }, [bridge, available]);

  /* A first settings read that failed leaves Screen reader mode off; the
     list's first answer is a second chance. */
  const listLoaded = list !== null;
  useEffect(() => {
    if (available && listLoaded && !settings) void loadTerminalSettings(bridge);
  }, [available, listLoaded, settings, bridge]);

  /* Opens a tab in `folder` and makes it active. A New terminal whose folder
     fails, such as a project folder that was moved, opens in the home folder
     and says so. */
  const open = useCallback(async (folder: string, homeOnFailure: boolean) => {
    setNotice(null);
    const attempt = (where: string) => bridge.open(where).catch(() => null);
    let tab = await attempt(folder);
    if (!tab && homeOnFailure && home && folder !== home) {
      tab = await attempt(home);
      if (tab) setNotice({ text: t('userTerminal.openedHome', { folder: displayFolder(folder, home) }), error: false });
    }
    if (!tab) {
      setNotice({ text: t('userTerminal.newFailed'), error: true });
      return;
    }
    wantFocus.current = true;
    setActiveId(tab.id);
  }, [bridge, home, t]);

  /* A New terminal made before the list answers waits for the home folder,
     so a project folder that fails still falls back to it. */
  const openNew = useCallback(() => {
    if (list !== null && defaultFolder) void open(defaultFolder, true);
    else openWhenHomeKnown.current = true;
  }, [list, defaultFolder, open]);

  useEffect(() => {
    if (!home || !openWhenHomeKnown.current) return;
    openWhenHomeKnown.current = false;
    void open(project?.path || home, true);
  }, [home, open, project?.path]);

  useEffect(() => {
    if (!available) return undefined;
    /* View › Terminal, or its key pressed while the in-app browser has focus.
       The browser's page can hold the keyboard, so the window's page takes it
       before a shown panel focuses its terminal. Under a dialog, both this
       and the new tab key below do nothing. */
    const stopToggle = bridge.onToggle(() => {
      if (dialogOwnsFactoryKeys(document.activeElement)) return;
      if (!terminalPanel.get().shown) bridge.focusWindow();
      terminalPanel.toggle();
    });
    /* The new tab key pressed while the in-app browser has focus. */
    const stopNewTab = bridge.onNewTab(() => {
      if (dialogOwnsFactoryKeys(document.activeElement)) return;
      bridge.focusWindow();
      terminalPanel.show();
      openNew();
    });
    const onKey = (event: KeyboardEvent) => {
      const chord = terminalChord(event);
      if (!chord || event.isComposing) return;
      /* Prevented even when the checks below drop it: on macOS a chord the
         page leaves alone reaches View › Terminal's menu item, which would
         toggle the panel behind a dialog, and once for each repeat of a held
         key. */
      event.preventDefault();
      if (event.repeat || dialogOwnsFactoryKeys(event.target)) return;
      if (chord === 'toggle') {
        terminalPanel.toggle();
      } else {
        terminalPanel.show();
        openNew();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      stopToggle();
      stopNewTab();
      window.removeEventListener('keydown', onKey);
    };
  }, [available, bridge, openNew]);

  /* Focuses the active tab's terminal now, or once it can take focus. */
  const focusTerminal = useCallback(() => {
    const focus = focusRef.current;
    wantFocus.current = focus === null;
    focus?.();
  }, []);

  /* Desktop main opened a vendor's login in a tab, or a second Sign in asks
     for it again. The tab takes focus, except under a dialog that stays open,
     which keeps it. */
  const [signInFocus, setSignInFocus] = useState(0);
  useEffect(() => {
    if (!available) return undefined;
    return bridge.onShowTab?.((id) => {
      wantFocus.current = false;
      if (signInTabTakesFocus()) setSignInFocus((count) => count + 1);
      terminalPanel.reveal();
      setActiveId(id);
    });
  }, [available, bridge]);

  /* The menu or dialog Sign in was in closes in the same commit
     (signInTab.ts), but Base UI's popup lets go of the focus only in the one
     after it, so a terminal that is already open takes focus on the next
     turn. */
  useEffect(() => {
    if (signInFocus === 0) return undefined;
    wantFocus.current = true;
    const timer = setTimeout(() => { if (wantFocus.current) focusTerminal(); });
    return () => clearTimeout(timer);
  }, [signInFocus, focusTerminal]);

  /* Only a request made after the panel mounts moves focus, whatever count
     the shared state started from. */
  const focusRequestAtMount = useRef(focusRequest);
  useEffect(() => {
    if (focusRequest !== focusRequestAtMount.current) focusTerminal();
  }, [focusRequest, focusTerminal]);

  /* Each failed run has no terminal to take focus, so a focus owed to it
     ends there rather than passing to the next view that mounts. That holds
     for the focus a show asks for over a failed tab too: this effect runs
     after the ones above. */
  const activeFailed = active?.state.kind === 'failed';
  useEffect(() => {
    if (activeFailed) wantFocus.current = false;
  }, [activeFailed, active?.id, active?.run, focusRequest, signInFocus]);

  /* Hiding the panel gives focus back to the element that had it before the
     panel showed, else to the side bar's Terminal button, when focus was in
     the panel or went with it. It also drops the element Cmd+Esc returns
     to: after the next show, Cmd+Esc returns only to an element focus left
     for the Terminal since that show. */
  useLayoutEffect(() => {
    if (!panelOpen) return undefined;
    const before = document.activeElement;
    const returnTo = before instanceof HTMLElement && before !== document.body ? before : null;
    const section = sectionRef.current;
    return () => {
      returnFocusRef.current = null;
      const inPanel = section?.contains(document.activeElement) ?? false;
      if (!inPanel && !focusIsLost()) return;
      (returnTo?.isConnected ? returnTo : terminalToggleButton())?.focus();
    };
  }, [panelOpen]);

  /* After a close, focus moves to the next tab, else New terminal, once the
     closed tab has left the strip and taken focus with it. Focus the user put
     elsewhere meanwhile stays there. */
  const moveFocusAfterClose = useCallback(() => {
    const pending = focusAfterClose.current;
    const section = sectionRef.current;
    if (!pending || tabsRef.current.some((tab) => tab.id === pending.closed)) return;
    focusAfterClose.current = null;
    if (!section || !focusIsLost()) return;
    const target = pending.next ? tabButton(section, pending.next) : null;
    (target ?? section.querySelector<HTMLElement>('.user-terminal__new'))?.focus();
  }, []);
  useEffect(() => { moveFocusAfterClose(); }, [tabs, moveFocusAfterClose]);

  const close = useCallback(async (tab: UserTerminalTab, checked = false) => {
    const closing = closingRef.current;
    if (closing.has(tab.id)) return;
    closing.add(tab.id);
    try {
      setNotice(null);
      if (!checked && (tab.state.kind === 'running' || tab.state.kind === 'opening')) {
        const unknown: UserTerminalForeground = { kind: 'unknown' };
        const foreground = await bridge.foreground(tab.id).catch(() => unknown);
        if (foreground.kind !== 'idle') {
          closeConfirmed.current = false;
          setCloseCheck({ tab, program: foreground.kind === 'program' ? foreground.name : null });
          return;
        }
      }
      /* The strip as it stands now: the foreground check can take a while. */
      const before = tabsRef.current;
      const index = before.findIndex((item) => item.id === tab.id);
      const next = before[index + 1] ?? before[index - 1] ?? null;
      const closed = await bridge.close(tab.id).catch(() => false);
      if (!closed) {
        setNotice({ text: t('userTerminal.closeFailed'), error: true });
        return;
      }
      setActiveId((current) => (current === tab.id ? next?.id ?? null : current));
      focusAfterClose.current = { closed: tab.id, next: next?.id ?? null };
      moveFocusAfterClose();
    } finally {
      closing.delete(tab.id);
    }
  }, [bridge, moveFocusAfterClose, t]);

  const rename = useCallback(async (tab: UserTerminalTab, name: string | null) => {
    setNotice(null);
    const renamed = await bridge.rename(tab.id, name).catch(() => null);
    if (!renamed) setNotice({ text: t('userTerminal.renameFailed'), error: true });
  }, [bridge, t]);

  const choose = useCallback(async () => {
    const folder = await bridge.chooseFolder().catch(() => null);
    if (folder) await open(folder, false);
  }, [bridge, open]);

  const restart = useCallback(async (id: string) => {
    setNotice(null);
    wantFocus.current = true;
    const tab = await bridge.restart(id).catch(() => null);
    if (tab) return;
    wantFocus.current = false;
    setNotice({ text: t('userTerminal.openFailed'), error: true });
  }, [bridge, t]);

  const onReady = useCallback(({ interrupted }: TerminalReadyInfo) => {
    if (!wantFocus.current) return;
    wantFocus.current = false;
    /* A key, a click or a focus move elsewhere while the terminal loaded
       keeps its place, and so does a rename begun meanwhile. */
    if (interrupted || document.activeElement?.closest('.user-terminal__rename')) return;
    focusRef.current?.();
  }, []);

  if (!panelOpen || slot === null) return null;

  const panel = (
    <section ref={sectionRef} className="user-terminal [-webkit-app-region:no-drag]" aria-label={t('userTerminal.title')}>
      <Header
        tabs={tabs}
        active={active}
        home={home}
        choices={folderChoices(project, projects, home)}
        onSelect={(tab) => {
          if (tab.id === active?.id) {
            focusRef.current?.();
            return;
          }
          wantFocus.current = true;
          setActiveId(tab.id);
        }}
        onOpen={(folder) => void open(folder, false)}
        onNew={openNew}
        onChoose={() => void choose()}
        onClose={(tab) => void close(tab)}
        onRename={(tab, name) => void rename(tab, name)}
        onRenameStart={() => { wantFocus.current = false; }}
      />
      {notice && (
        <div className={`user-terminal__notice${notice.error ? ' is-error' : ''}`} role={notice.error ? 'alert' : 'status'} title={notice.text}>
          {notice.text}
        </div>
      )}
      <div className="user-terminal__body">
        {!list ? (
          failed ? (
            <div className="user-terminal__state" role="alert">
              <span className="user-terminal__error">{t('userTerminal.listFailed')}</span>
              <Button size="sm" onClick={retry}>{t('userTerminal.retry')}</Button>
            </div>
          ) : (
            <div className="user-terminal__state" role="status">{t('userTerminal.opening')}</div>
          )
        ) : !active ? (
          <div className="user-terminal__state">
            <span className="user-terminal__message">{t('userTerminal.empty')}</span>
            <Button size="sm" onClick={openNew}>{t('userTerminal.emptyNew')}</Button>
          </div>
        ) : (
          <TabScreen
            key={`${active.id}:${active.run}`}
            bridge={bridge}
            tab={active}
            home={home}
            screenReaderMode={settings?.screenReaderMode ?? false}
            focusRef={focusRef}
            returnFocusRef={returnFocusRef}
            shownRunsRef={shownRunsRef}
            onReady={onReady}
            onRestart={() => void restart(active.id)}
          />
        )}
      </div>
      <ConfirmModal
        open={closeCheck !== null}
        title={closeCheck ? t('userTerminal.closeTitle', { label: tabName(closeCheck.tab, home, t) }) : ''}
        message={closeCheck === null ? '' : closeCheck.program === null
          ? t('userTerminal.closeUnknown')
          : withTextSlot(t('userTerminal.closeMessage', { program: TEXT_SLOT }), <code className="user-terminal__program">{closeCheck.program}</code>)}
        confirmLabel={t('userTerminal.closeConfirm')}
        cancelLabel={t('userTerminal.cancel')}
        destructive
        onConfirm={() => {
          const tab = closeCheck?.tab;
          closeConfirmed.current = true;
          setCloseCheck(null);
          if (tab) void close(tab, true);
        }}
        onClose={() => setCloseCheck(null)}
        /* A tab that stays keeps the focus in the panel, its terminal once it has one. */
        finalFocus={() => closeConfirmed.current || (sectionRef.current?.querySelector<HTMLElement>('.user-terminal__screen textarea')
          ?? (active && tabButton(sectionRef.current, active.id)) ?? true)}
      />
    </section>
  );
  return slot ? createPortal(panel, slot) : <InPlaceFrame>{panel}</InPlaceFrame>;
}

/* The panel in place under the main area in Cowork and Code: Factory's
   resize handle above it, at the height Factory's Terminal slot shares. A
   frame of its own, so a drag redraws only the frame. */
function InPlaceFrame({ children }: { children: ReactNode }) {
  const { t } = useTranslation('factory');
  const height = useTerminalHeight();
  return (
    <div className="user-terminal-dock" style={{ '--user-terminal-height': `${height}px` } as CSSProperties}>
      <ResizeHandle label={t('workspace.resizeTerminal')} min={TERMINAL_HEIGHT.min} max={TERMINAL_HEIGHT.max}
        value={height} step={TERMINAL_HEIGHT.step} onChange={terminalHeight.set} />
      {children}
    </div>
  );
}

interface HeaderProps {
  tabs: readonly UserTerminalTab[];
  active: UserTerminalTab | null;
  home: string;
  choices: readonly FolderChoice[];
  onSelect(tab: UserTerminalTab): void;
  onOpen(folder: string): void;
  onNew(): void;
  onChoose(): void;
  onClose(tab: UserTerminalTab): void;
  onRename(tab: UserTerminalTab, name: string | null): void;
  /* A rename began, so a terminal still loading leaves focus in its box. */
  onRenameStart(): void;
}

/* The header: the tabs as a list of buttons, the current one marked with
   aria-current, each with its close button beside it. */
function Header({ tabs, active, home, choices, onSelect, onOpen, onNew, onChoose, onClose, onRename, onRenameStart }: HeaderProps) {
  const { t } = useTranslation('factory');
  const newLabel = t('userTerminal.newKey', { shortcut: terminalShortcut('new') });
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const cancelled = useRef(false);
  /* The tab whose button takes focus back when its rename ends. */
  const refocus = useRef<string | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const renameInput = useRef<HTMLInputElement>(null);
  const [cut, setCut] = useState({ start: false, end: false });

  /* The strip scrolls sideways once its tabs outgrow the panel; the active
     tab, a new one included, scrolls into view. */
  const activeId = active?.id;
  useEffect(() => {
    stripRef.current?.querySelector('.user-terminal__tab.is-active')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeId, tabs.length]);

  /* An edge with tabs scrolled past it fades, so a tab cut at the edge never
     shows a stray piece of its label or close button. */
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return undefined;
    const measure = () => {
      const start = strip.scrollLeft > 0;
      const end = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
      setCut((now) => (now.start === start && now.end === end ? now : { start, end }));
    };
    measure();
    strip.addEventListener('scroll', measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    return () => {
      strip.removeEventListener('scroll', measure);
      observer.disconnect();
    };
  }, [tabs]);

  /* A rename starts with focus in its box, which selects the name. */
  useLayoutEffect(() => {
    if (renaming !== null) renameInput.current?.focus();
  }, [renaming]);

  /* A rename that ends with its box gone puts focus back on the tab. A blur
     that ends it leaves focus where the user put it. */
  useEffect(() => {
    const id = refocus.current;
    if (renaming !== null || id === null) return;
    refocus.current = null;
    if (focusIsLost()) tabButton(stripRef.current, id)?.focus();
  }, [renaming]);

  const begin = (tab: UserTerminalTab) => {
    onRenameStart();
    cancelled.current = false;
    setDraft(tabName(tab, home, t));
    setRenaming(tab.id);
  };
  const end = (tab: UserTerminalTab) => {
    refocus.current = tab.id;
    setRenaming(null);
  };
  const commit = (tab: UserTerminalTab) => {
    end(tab);
    const name = draft.trim();
    if (name !== tabName(tab, home, t)) onRename(tab, name || null);
  };

  return (
    <header className="user-terminal__header">
      <span className="user-terminal__title">{t('userTerminal.title')}</span>
      <div ref={stripRef} className={`user-terminal__tabs${cut.start ? ' is-cut-start' : ''}${cut.end ? ' is-cut-end' : ''}`} role="list" aria-label={t('userTerminal.tabs')}>
        {tabs.map((tab) => {
          const label = tabName(tab, home, t);
          const current = tab.id === active?.id;
          const ended = tab.state.kind === 'exited' || tab.state.kind === 'failed' ? tab.state : null;
          return (
            <div key={tab.id} role="listitem" className={`user-terminal__tab${current ? ' is-active' : ''}`}>
              {renaming === tab.id ? (
                <input
                  ref={renameInput}
                  className="user-terminal__rename"
                  aria-label={t('userTerminal.renameLabel', { label })}
                  value={draft}
                  /* Cut by characters, as desktop main cuts the name: maxLength
                     counts UTF-16 units, which stops an emoji short of the end. */
                  onChange={(event) => setDraft(Array.from(event.target.value).slice(0, USER_TERMINAL_NAME_MAX_CHARS).join(''))}
                  onFocus={(event) => event.currentTarget.select()}
                  onBlur={() => {
                    if (cancelled.current) cancelled.current = false;
                    else commit(tab);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') commit(tab);
                    if (event.key === 'Escape') {
                      event.stopPropagation();
                      cancelled.current = true;
                      end(tab);
                    }
                  }}
                />
              ) : (
                <Tooltip content={t('userTerminal.renameHint')}>
                  <button
                    type="button"
                    className="user-terminal__tab-select"
                    data-tab-id={tab.id}
                    aria-current={current ? 'true' : undefined}
                    onClick={() => onSelect(tab)}
                    onDoubleClick={() => begin(tab)}
                    onKeyDown={(event) => { if (event.key === 'F2') begin(tab); }}
                  >
                    <span className="user-terminal__tab-label" title={label}>{label}</span>
                    {ended && (
                      <span className="user-terminal__exited">
                        {ended.signal !== undefined
                          ? t('userTerminal.exitedSignal', { signal: ended.signal })
                          : ended.exitCode === null ? t('userTerminal.exitedNoCode') : t('userTerminal.exited', { code: ended.exitCode })}
                      </span>
                    )}
                  </button>
                </Tooltip>
              )}
              <button type="button" className="user-terminal__icon-btn" aria-label={t('userTerminal.close', { label })} onClick={() => onClose(tab)}>
                <Icon of={X} size={12} />
              </button>
            </div>
          );
        })}
      </div>
      <Tooltip content={newLabel}>
        <button type="button" className="user-terminal__icon-btn user-terminal__new" aria-label={newLabel}
          aria-keyshortcuts={terminalShortcutAria('new')} onClick={onNew}>
          <Icon of={Plus} size={12} />
        </button>
      </Tooltip>
      <Menu
        side="top"
        align="start"
        width={260}
        ariaLabel={t('userTerminal.newIn')}
        trigger={(
          <button type="button" className="user-terminal__icon-btn" aria-label={t('userTerminal.newInAnother')}>
            <Icon of={ChevronDown} size={12} />
          </button>
        )}
        items={[
          { heading: <span className="user-terminal__menu-heading">{t('userTerminal.newIn')}</span> },
          ...choices.map((choice) => ({
            key: choice.folder,
            label: choice.hint === 'home' ? t('userTerminal.home') : choice.label,
            hint: choice.hint === 'project' ? t('userTerminal.thisProject') : choice.hint === 'home' ? '~' : undefined,
            onClick: () => onOpen(choice.folder),
          })),
          { separator: true },
          { key: 'choose', label: t('userTerminal.chooseFolder'), onClick: onChoose },
        ]}
      />
      <button type="button" className="user-terminal__hide" aria-keyshortcuts={terminalShortcutAria('toggle')}
        onClick={() => terminalPanel.hide()}>
        {t('userTerminal.hide')}<kbd>{terminalShortcut('toggle')}</kbd>
      </button>
    </header>
  );
}

interface TabScreenProps {
  bridge: UserTerminalBridge;
  tab: UserTerminalTab;
  home: string;
  screenReaderMode: boolean;
  focusRef: { current: (() => void) | null };
  returnFocusRef: RefObject<HTMLElement | null>;
  shownRunsRef: RefObject<Set<string>>;
  onReady(info: TerminalReadyInfo): void;
  onRestart(): void;
}

/* One run of a tab: its terminal, or why it has none. A view that can't
   open, such as when xterm fails to load, shows Retry, which opens the view
   again. */
function TabScreen({ bridge, tab, home, screenReaderMode, focusRef, returnFocusRef, shownRunsRef, onReady, onRestart }: TabScreenProps) {
  const { t } = useTranslation('factory');
  const [viewFailed, setViewFailed] = useState(false);
  const { id, run } = tab;
  const runKey = `${id}:${run}`;
  /* xterm answers the queries a replay holds, such as a shell's startup
     query, and those answers reach the shell only from the first view of a
     run that hadn't printed when the view mounted. A later view would answer
     them a second time. A run that printed before any view showed it asked
     while no view could answer, so the asker has stopped waiting. Either
     way, the answer would reach the shell as typed input. The lazy
     initializer reads the set once at mount, and the effect below writes it
     after the commit. The permission ends once the view is ready: a view
     connects again when its preface changes, as on a language switch, and
     that replay holds the queries the first one answered. */
  // eslint-disable-next-line react-hooks/refs
  const [answersStartupQueries, setAnswersStartupQueries] = useState(() => tab.state.kind === 'opening' && !shownRunsRef.current.has(runKey));
  useEffect(() => { shownRunsRef.current.add(runKey); }, [shownRunsRef, runKey]);
  const source = useMemo<TerminalSource>(() => ({
    page: (after) => bridge.page(id, run, after),
    subscribe: (onChunk) => bridge.onData((tabId, tabRun, chunk) => { if (tabId === id && tabRun === run) onChunk(chunk); }),
    write: (data) => bridge.write(id, data),
    resize: (cols, rows) => bridge.resize(id, cols, rows),
  }), [bridge, id, run]);
  const preface = tab.restored ? t('userTerminal.restored', { folder: displayFolder(tab.folder, home) }) : null;
  const opening = tab.state.kind === 'opening' && !tab.restored;

  if (tab.state.kind === 'failed') {
    const { exitCode, signal, missingFolder, unreadableFolder } = tab.state;
    /* A folder that wasn't there, or that the app couldn't read, ran no
       shell, so the line names the folder, not the shell. */
    const detail = missingFolder
      ? t('userTerminal.folderMissing', { folder: displayFolder(tab.folder, home) })
      : unreadableFolder ? t('userTerminal.folderUnreadable', { folder: displayFolder(tab.folder, home) })
      : signal !== undefined ? t('userTerminal.processExitedSignal', { signal })
        : exitCode === null ? t('userTerminal.openFailedNoCode', { shell: tab.shell })
          : t('userTerminal.openFailedCode', { shell: tab.shell, code: exitCode });
    return (
      <div className="user-terminal__state" role="alert">
        <span className="user-terminal__error">{t('userTerminal.openFailed')}</span>
        <span className="user-terminal__detail">{detail}</span>
        {!tab.signIn && <Button size="sm" onClick={onRestart}>{t('userTerminal.retry')}</Button>}
      </div>
    );
  }

  if (viewFailed) {
    return (
      <div className="user-terminal__state" role="alert">
        <span className="user-terminal__error">{t('userTerminal.openFailed')}</span>
        <Button size="sm" onClick={() => setViewFailed(false)}>{t('userTerminal.retry')}</Button>
      </div>
    );
  }

  return (
    <>
      <TerminalView
        source={source}
        className={`user-terminal__screen${opening ? ' is-opening' : ''}`}
        label={tabName(tab, home, t)}
        preface={preface}
        screenReaderMode={screenReaderMode}
        focusOnReady={false}
        focusRef={focusRef}
        returnFocusRef={returnFocusRef}
        answersStartupQueries={answersStartupQueries}
        onReady={(info) => {
          setAnswersStartupQueries(false);
          onReady(info);
        }}
        onError={() => setViewFailed(true)}
      />
      {opening && <div className="user-terminal__opening" role="status">{t('userTerminal.opening')}</div>}
      {tab.state.kind === 'exited' && (
        <div className="user-terminal__bar" role="status">
          <span className="user-terminal__message">
            {tab.state.signal !== undefined
              ? t('userTerminal.processExitedSignal', { signal: tab.state.signal })
              : tab.state.exitCode === null ? t('userTerminal.processExitedNoCode') : t('userTerminal.processExited', { code: tab.state.exitCode })}
          </span>
          {!tab.signIn && <Button size="sm" onClick={onRestart}>{t('userTerminal.restart')}</Button>}
        </div>
      )}
    </>
  );
}
