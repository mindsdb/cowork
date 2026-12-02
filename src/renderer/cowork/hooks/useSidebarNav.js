import { useState, useEffect } from 'react';

// Where the collapsed/expanded choice is kept, per device (ENG-4923).
export const SIDEBAR_COLLAPSED_KEY = 'cowork.sidebarCollapsed';

function readCollapsed() {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

function writeCollapsed(collapsed) {
  try {
    window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0');
  } catch {
    // Storage blocked (private window, quota): the choice lasts this session.
  }
}

// Nav-shell layout state: whether the docked sidebar is collapsed to its icon
// rail, whether the off-canvas popout is open, and the derived "use the popout
// instead of the docked sidebar" flag.
//
// Narrow band (640–900): the docked sidebar becomes an off-canvas popout
// opened by the floating hamburger. Docked ≥900; MobileShell owns <640.
//
// The docked sidebar collapses on every route (ENG-4923): collapsed, it is a
// slim rail of icons rather than nothing, so navigation stays one click away
// wherever the person is. The choice is remembered across routes and reloads.
export function useSidebarNav({ isNarrow }) {
  const [sidebarCollapsed, setSidebarCollapsedState] = useState(readCollapsed);
  const [navPopoutOpen, setNavPopoutOpen] = useState(false);

  useEffect(() => { writeCollapsed(sidebarCollapsed); }, [sidebarCollapsed]);

  // Close the popout on Escape (no-op outside the narrow band, where it stays
  // closed). Backdrop-click and navigation close it too.
  useEffect(() => {
    if (!navPopoutOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setNavPopoutOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navPopoutOpen]);

  // Only the genuine narrow/tablet band uses an overlay drawer. Code uses the
  // same docked, collapsible sidebar as Cowork.
  const sidebarPopout = isNarrow;

  return {
    sidebarCollapsed,
    setSidebarCollapsed: setSidebarCollapsedState,
    navPopoutOpen,
    setNavPopoutOpen,
    sidebarPopout,
  };
}
