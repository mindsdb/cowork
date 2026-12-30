import { useEffect } from 'react';
import Ico from '../Icons';
import Button from '../ui/Button';
import { SidePanel } from '../SidePanel';
import './browser-panel.css';
import { useTranslation } from '../../../lib/i18n';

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

   `below` sits above the stage; `footer` sits below it. `resizer` is the
   divider on the pane's left edge; the caller passes it only when docked. */

const NO_CLOSE = () => {};

/**
 * @param {{
 *   hint?: import('react').ReactNode,
 *   actions?: import('react').ReactNode,
 *   below?: import('react').ReactNode,
 *   footer?: import('react').ReactNode,
 *   resizer?: import('react').ReactNode,
 *   stageRef?: import('react').Ref<HTMLDivElement>,
 *   onClose: () => void,
 *   floating?: boolean,
 *   extraActions?: import('react').ReactNode,
 *   dock?: { collapsed: boolean, onToggle: () => void } | null,
 *   children?: import('react').ReactNode,
 * }} props
 */
export function BrowserFrame({ hint = null, actions = null, below = null, footer = null, resizer = null, stageRef, onClose, floating = false, extraActions = null, dock = null, children }) {
  const close = dock ? (dock.collapsed ? NO_CLOSE : dock.onToggle) : onClose;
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
    // A phone's dock lays the pane out itself; elsewhere it floats where the
    // caller says (away from a task), or below the width that fits it.
    <SidePanel
      floating={dock ? false : floating || undefined}
      floatWidth={900}
      // Docked it takes a track of at least min(440px, 60%) (browserGridColumns).
      dockWidth={440}
      onDismiss={dock ? undefined : onClose}
      dismissLabel={t('browser.close')}
      className={`browser-panel${dock ? ' is-docked' : ''}${collapsed ? ' is-collapsed' : ''}`}
      aria-label={t('browser.shared')}
    >
        {resizer}
        {dock && !collapsed && (
          <Button variant="default" icon size="lg" className="browser-panel__dock-min" aria-label={t('browser.minimize')} onClick={dock.onToggle}>
            <span className="browser-panel__minus" aria-hidden="true" />
          </Button>
        )}
        {(!dock || collapsed) && (
        <header
          className="side-panel__header browser-panel__header"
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
              {hint && <div className="browser-panel__hint">{hint}</div>}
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
    </SidePanel>
  );
}
