import { useCallback, useState, useEffect } from 'react';

// Where the collapsed/expanded choice is kept, per device (ENG-4923).
export const SIDEBAR_COLLAPSED_KEY = 'cowork.sidebarCollapsed';

// The saved choice: true, false, or null when the person never made one.
function readCollapsed() {
  try {
    const saved = window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY);
    return saved === '1' ? true : saved === '0' ? false : null;
  } catch {
    return null;
  }
}

function writeCollapsed(collapsed: boolean) {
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
// The desktop app always docks the sidebar: its window has a minimum width
// (720) that leaves the sidebar under 40% of it. A browser has no minimum,
// so on web the narrow band (640–900) uses an off-canvas popout;
// MobileShell owns <640.
//
// The docked sidebar collapses on every route (ENG-4923): collapsed, it is a
// slim rail of icons rather than nothing, so navigation stays one click away
// wherever the person is. The choice is remembered across routes and reloads.
//
// Before any choice it starts open, except on a new person's first visit
// (`firstRun`, ENG-5349), where it starts as the rail so Home and the Use
// Case Gallery get the room. That start is saved as their choice, so the
// sidebar does not spring open by itself once their first task exists; their
// own click opens it.
export function useSidebarNav({ isNarrow, firstRun = false, alwaysDocked = false }: { isNarrow: boolean; firstRun?: boolean; alwaysDocked?: boolean }) {
  const [choice, setChoice] = useState(readCollapsed);
  const [navPopoutOpen, setNavPopoutOpen] = useState(false);
  const sidebarCollapsed = choice ?? firstRun;

  // A first visit's rail becomes the person's choice, kept until they change it.
  if (choice === null && firstRun) setChoice(true);
  useEffect(() => { if (choice !== null) writeCollapsed(choice); }, [choice]);
  const setSidebarCollapsed = useCallback((next: React.SetStateAction<boolean>) => {
    setChoice((current) => (typeof next === 'function' ? next(current ?? false) : next));
  }, []);

  // Close the popout on Escape (no-op outside the narrow band, where it stays
  // closed). Backdrop-click and navigation close it too.
  useEffect(() => {
    if (!navPopoutOpen) return undefined;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setNavPopoutOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navPopoutOpen]);

  // Only the genuine narrow/tablet band uses an overlay drawer. Code uses the
  // same docked, collapsible sidebar as Cowork.
  const sidebarPopout = isNarrow && !alwaysDocked;

  return {
    sidebarCollapsed,
    setSidebarCollapsed,
    navPopoutOpen,
    setNavPopoutOpen,
    sidebarPopout,
  };
}
