import { useLayoutEffect, useRef } from 'react';

import { reportTitleRow } from '../lib/titleRow';
import Ico from './Icons';
import { Tooltip } from './ui';
import { useAppHeaderSlots } from './appHeader';

// The content column's share of the window's top band; the sidebar heads its
// own column. The active view's header portals in through <AppHeader>. In the
// web's narrow band the sidebar is a drawer, so the row starts with the
// button that opens it.
//
// The row is a drag region; its controls opt out through the global no-drag
// rule for buttons.
export default function AppTitlebar({ onOpenDrawer = null, openDrawerLabel = '', shortcut = '' }) {
  const { setHeader } = useAppHeaderSlots();
  const row = useRef(null);
  // Factory's row is shorter, and the window buttons drawn over it on Linux follow.
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(reportTitleRow);
    observer.observe(row.current);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={row} className={`app-titlebar${onOpenDrawer ? ' has-drawer' : ''}`} data-testid="app-titlebar">
      {onOpenDrawer && (
        <div className="app-titlebar__lead">
          <Tooltip content={shortcut ? `${openDrawerLabel}  (${shortcut})` : openDrawerLabel}>
            <button type="button" className="icon-btn" onClick={onOpenDrawer} aria-label={openDrawerLabel}>
              {Ico.sidebarExpandRight(16)}
            </button>
          </Tooltip>
        </div>
      )}
      <div ref={setHeader} className="app-titlebar__slot" />
    </div>
  );
}
