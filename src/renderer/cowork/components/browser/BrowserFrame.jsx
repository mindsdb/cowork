import { useEffect } from 'react';
import Ico from '../Icons';
import Button from '../ui/Button';
import './browser-panel.css';
import { useTranslation } from '../../../lib/i18n';
import { isEditable } from '../../lib/editable';

/* The browser pane's frame, shared by the web viewer and the desktop's own
   browser: the chat's right-hand column (or, below the inline width, a panel
   floating over the chat with a scrim), with a header and a stage. Escape on
   the page and the close buttons close it.

   `dock` (phones, in a task): the pane sits at the top of the chat, no taller
   than half the screen, with no scrim. Its header button minimizes it to the
   header alone instead of closing it, and the minimized header expands it
   again: `dock` is {collapsed, onToggle}. Expanded, it covers the top of
   the screen (browser-panel.css) with no header of its own: the page's own
   address row, and a Minimize button floating at its right end.

   `below` sits above the stage; `footer` sits below it. */

/**
 * Whether the pane may move the keyboard into `element`, its viewer's frame.
 * It may take the keyboard only from where it would otherwise be lost. From
 * the page body, or from nothing, it may take it only when `fromBody` says
 * the person wants the keyboard in the pane. The body holds the keyboard
 * after a mouse click anywhere in the app, and after the pane replaced a
 * frame that had it; a key there (Escape, Tab, Enter) is the app's. Inside
 * the pane's aside, it may take it from the viewer itself, from a field that
 * turned off, as the start page's does when it sends, and from `askedFrom`:
 * the control the person pressed to ask for this viewer (Reload, Try again
 * or the start page's send), where the keyboard can stay after a press from
 * the keyboard. The send button turns off as it sends, and Chrome then drops
 * the keyboard on the page body, where `fromBody` covers it. Every other
 * control keeps its focus, in the pane or elsewhere: a field the person can
 * type in (isEditable), and a control they put the keyboard on, such as the
 * pane note's summary.
 *
 * @param {Element | null} element
 * @param {{ fromBody: boolean, askedFrom?: Element | null }} options
 * @returns {boolean}
 */
export function paneMayTakeFocus(element, { fromBody, askedFrom = null }) {
  const active = document.activeElement;
  if (!active || active === document.body) return fromBody;
  if (!element?.closest('.browser-panel')?.contains(active)) return false;
  if (isEditable(active)) return Boolean(/** @type {HTMLInputElement} */ (active).disabled);
  return active === element || active === askedFrom;
}

/**
 * @param {{
 *   hint: import('react').ReactNode,
 *   actions?: import('react').ReactNode,
 *   below?: import('react').ReactNode,
 *   footer?: import('react').ReactNode,
 *   stageRef?: import('react').Ref<HTMLDivElement>,
 *   onClose: () => void,
 *   floating?: boolean,
 *   extraActions?: import('react').ReactNode,
 *   dock?: { collapsed: boolean, onToggle: () => void } | null,
 *   children?: import('react').ReactNode,
 * }} props
 */
export function BrowserFrame({ hint, actions = null, below = null, footer = null, stageRef, onClose, floating = false, extraActions = null, dock = null, children }) {
  const close = dock ? (dock.collapsed ? () => {} : dock.onToggle) : onClose;
  const { t } = useTranslation('chat');
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && event.target === document.body) close();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [close]);

  const collapsed = Boolean(dock?.collapsed);
  return (
    <>
      {!dock && <button type="button" className={`browser-panel-scrim${floating ? ' is-floating' : ''}`} aria-label={t('browser.close')} onClick={onClose} />}
      <aside
        className={`browser-panel${floating && !dock ? ' is-floating' : ''}${dock ? ' is-docked' : ''}${collapsed ? ' is-collapsed' : ''}`}
        aria-label={t('browser.shared')}
      >
        {dock && !collapsed && (
          <button type="button" className="browser-panel__dock-min" aria-label={t('browser.minimize')} onClick={dock.onToggle}>
            <span className="browser-panel__minus" aria-hidden="true" />
          </button>
        )}
        {(!dock || collapsed) && (
        <header
          className="browser-panel__header"
          onClick={collapsed ? dock.onToggle : undefined}
          role={collapsed ? 'button' : undefined}
          tabIndex={collapsed ? 0 : undefined}
          aria-label={collapsed ? t('browser.expand') : undefined}
          onKeyDown={collapsed ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); dock.onToggle(); } } : undefined}
        >
          <div className="browser-panel__heading">
            <span className="browser-panel__icon">{Ico.globe(14)}</span>
            <div className="browser-panel__heading-text">
              <div className="browser-panel__title">{t('browser.title')}</div>
              <div className="browser-panel__hint">{hint}</div>
            </div>
          </div>
          <div className="browser-panel__actions">
            {!collapsed && actions}
            {/* The app's own controls beside the X: the project's browsers. */}
            {!collapsed && extraActions}
            {dock ? (
              <Button
                icon
                size="sm"
                variant="subtle"
                aria-label={collapsed ? t('browser.expand') : t('browser.minimize')}
                onClick={(e) => { e.stopPropagation(); dock.onToggle(); }}
              >
                {collapsed ? Ico.chevDown(14) : <span className="browser-panel__minus" aria-hidden="true" />}
              </Button>
            ) : (
              <Button icon size="sm" variant="subtle" aria-label={t('browser.close')} onClick={onClose}>{Ico.close(14)}</Button>
            )}
          </div>
        </header>
        )}
        {/* Kept mounted while minimized, so the page keeps running. */}
        <div className="browser-panel__body" hidden={collapsed}>
          {below}
          <div className="browser-panel__stage" ref={stageRef}>
            {children}
          </div>
          {footer}
        </div>
      </aside>
    </>
  );
}

export default BrowserFrame;
