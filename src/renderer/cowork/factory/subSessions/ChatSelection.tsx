/*
 * New session and To-do on the text selected in an agent's Chat: a toolbar
 * over the selection, and a menu at a right-click on it. A right-click beside
 * the selection keeps desktop main's menu, as does one on no selection, where
 * macOS selects the word under the pointer first. The wrapper names
 * the Chat's session and agent, so a quote taken from it links back to that
 * session (captureSelection).
 */
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Menu from '../../components/ui/Menu';
import { menuItem } from '../../components/ui/MoreMenu';
import { Tooltip } from '../../components/ui/Tooltip';
import { copyText } from '../../lib/clipboard';
import { captureSelection, CHAT_AGENT_ATTRIBUTE, CHAT_SESSION_ATTRIBUTE, type SelectionCapture } from '../capture/captureSelection';
import { openCapture } from '../capture/captureStore';
import { isFactoryField } from '../keys/factoryKeys';
import { copyHint } from './copyHint';
import { useToolbarKeys } from '../library/useToolbarKeys';
import { useNewSession, useNewSessionItem, type NewSession } from './newSession';
import '../library/tray.css';
import './new-session.css';

const GAP = 6;

interface Selected {
  text: string;
  range: Range;
}

function selectedIn(root: HTMLElement | null): Selected | null {
  const selection = window.getSelection();
  if (!root || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const from = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const text = selection.toString().trim();
  return text && root.contains(range.startContainer) && root.contains(range.endContainer) && !isFactoryField(from) ? { text, range } : null;
}

/* The space between two lines of one selection, which no line's box covers. */
const LINE_SLACK = 4;

function isOver({ clientX: x, clientY: y }: PointerEvent, range: Range): boolean {
  return Array.from(range.getClientRects()).some(line =>
    x >= line.left && x <= line.right && y >= line.top - LINE_SLACK && y <= line.bottom + LINE_SLACK);
}

/* The part of the window the text around the range scrolls in. */
function viewOf(range: Range): { top: number; bottom: number } {
  let at = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  for (; at; at = at.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at.getBoundingClientRect();
  }
  return { top: 0, bottom: window.innerHeight };
}

function SelectionBar({ range, session, onNewSession, onTodo, onHide }: {
  range: Range; session: NewSession; onNewSession: () => void; onTodo: () => void; onHide: () => void;
}) {
  const { t } = useTranslation('factoryAgents');
  const { t: factory } = useTranslation('factory');
  const bar = useRef<HTMLDivElement>(null);
  /* What had focus before the bar took it, which Esc gives it back to. */
  const cameFrom = useRef<HTMLElement | null>(null);
  const onKeyDown = useToolbarKeys(bar, () => {
    cameFrom.current?.focus();
    onHide();
  });
  /* Follows the text as the Chat scrolls, and hides once the text has left the view. */
  useLayoutEffect(() => {
    const place = () => {
      const box = bar.current;
      if (!box) return;
      const at = range.getBoundingClientRect();
      const view = viewOf(range);
      const over = at.top - GAP - box.offsetHeight;
      box.style.visibility = at.bottom < view.top || at.top > view.bottom ? 'hidden' : 'visible';
      box.style.top = `${over >= view.top ? over : Math.min(at.bottom + GAP, view.bottom - box.offsetHeight - GAP)}px`;
      box.style.left = `${Math.max(GAP, Math.min(at.left, window.innerWidth - box.offsetWidth - GAP))}px`;
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [range]);
  /* A press on the bar keeps the selection its buttons act on. */
  return createPortal(<div ref={bar} role="toolbar" tabIndex={-1} aria-label={t('session.start.toolbar')} aria-orientation="horizontal"
    className="library-tray-toolbar factory-chat-selection-bar" onMouseDown={event => event.preventDefault()} onKeyDown={onKeyDown}
    onFocus={({ relatedTarget: from }) => {
      if (from instanceof HTMLElement && !bar.current?.contains(from)) cameFrom.current = from;
    }}>
    <Tooltip content={session.offReason}>
      <Button variant="subtle" size="sm" aria-disabled={session.offReason ? true : undefined}
        onClick={() => { if (!session.offReason) onNewSession(); }}>{t('session.start.new')}</Button>
    </Tooltip>
    <Button variant="subtle" size="sm" onClick={onTodo}>{factory('tray.toolbar.todo')}</Button>
  </div>, document.body);
}

export function ChatSelection({ sessionId, agentName, active, children }: {
  sessionId: string;
  agentName: string;
  /* The Chat shows. */
  active: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation('factory');
  const root = useRef<HTMLDivElement>(null);
  const session = useNewSession(sessionId);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [menu, setMenu] = useState<{ at: DOMRect; selected: Selected; capture: SelectionCapture | null } | null>(null);
  /* Whether the press that opens a menu began over the selection already there. Null with no such press, as from the keyboard. */
  const pressedOver = useRef<boolean | null>(null);
  const offered = active && session !== null;
  useEffect(() => {
    if (!offered) return;
    let dragging = false;
    const read = () => setSelected(selectedIn(root.current));
    /* The bar waits for the end of a drag, so it never sits under the pointer. */
    const change = () => { if (!dragging || !selectedIn(root.current)) read(); };
    const press = (event: PointerEvent) => {
      dragging = event.button === 0;
      const opensMenu = !dragging || event.ctrlKey;
      const now = opensMenu ? selectedIn(root.current) : null;
      pressedOver.current = opensMenu ? now !== null && isOver(event, now.range) : null;
    };
    const release = () => { dragging = false; read(); };
    document.addEventListener('selectionchange', change);
    document.addEventListener('pointerdown', press, true);
    document.addEventListener('pointerup', release, true);
    document.addEventListener('pointercancel', release, true);
    return () => {
      document.removeEventListener('selectionchange', change);
      document.removeEventListener('pointerdown', press, true);
      document.removeEventListener('pointerup', release, true);
      document.removeEventListener('pointercancel', release, true);
      setSelected(null);
    };
  }, [offered]);
  const start = ({ text, range }: Selected) => {
    session?.open(range.getBoundingClientRect(), { text, source: 'chat' }, { range });
    setSelected(null);
  };
  const item = useNewSessionItem(session, () => { if (menu) start(menu.selected); });
  function openMenu(event: MouseEvent) {
    const over = pressedOver.current ?? true;
    pressedOver.current = null;
    const now = offered && over && !isFactoryField(event.target) ? selectedIn(root.current) : null;
    if (!now) return;
    /* Keeps desktop main's own Copy menu from opening too. */
    event.preventDefault();
    setMenu({ at: new DOMRect(event.clientX, event.clientY, 0, 0), selected: now, capture: captureSelection() });
  }
  return <div ref={root} className="contents" {...{ [CHAT_SESSION_ATTRIBUTE]: sessionId, [CHAT_AGENT_ATTRIBUTE]: agentName }} onContextMenu={openMenu}>
    {children}
    {offered && session && selected && !menu && <SelectionBar range={selected.range} session={session} onNewSession={() => start(selected)}
      onTodo={() => openCapture(captureSelection() ?? undefined)} onHide={() => setSelected(null)} />}
    {menu && item && <Menu open anchor={menu.at} align="start" onClose={() => setMenu(null)} finalFocus={false} items={[
      menuItem(item),
      { id: 'todo', label: t('tray.toolbar.todo'), onClick: () => openCapture(menu.capture ?? undefined) },
      { id: 'copy', label: t('asks.copy'), hint: copyHint(), onClick: () => { void copyText(menu.selected.text); } },
    ]} />}
  </div>;
}
