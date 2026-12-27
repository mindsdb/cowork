import { useWindowWidth } from '../hooks/useBreakpoint';
import { createContext, useCallback, useContext, useEffect, useId, useState, type ReactNode } from 'react';

type Register = (id: string, width: number) => () => void;

// The desktop app docks every right-hand panel. In a window too narrow for
// the sidebar, a panel and a readable page side by side, the sidebar steps
// down to its rail while the panel is open. Docked, open panels report their
// width here, and App works out whether the sidebar has to make room.
const RegisterContext = createContext<Register | null>(null);

// The narrowest the page beside a docked panel gets before the sidebar gives
// way, and the width the sidebar starts at (--sidebar-w).
const MIN_PAGE_PX = 560;
export const SIDEBAR_DEFAULT_PX = 256;

// How wide the sidebar can be dragged: up to 400px while the page keeps its
// minimum. It gives its extra width up before it steps down to the rail, so
// both checks below count it at its default.
export function sidebarMaxWidth(windowWidth: number, panelWidth: number): number {
  return Math.min(400, Math.max(SIDEBAR_DEFAULT_PX, windowWidth - panelWidth - MIN_PAGE_PX));
}

export function panelCrowdsSidebar(windowWidth: number, panelWidth: number): boolean {
  return panelWidth > 0 && windowWidth - SIDEBAR_DEFAULT_PX - panelWidth < MIN_PAGE_PX;
}

// The panel chat and projects show by default takes room nobody asked it to,
// so it needs more: a full reading column beside it and the open sidebar.
// Judged by the window alone, so collapsing the sidebar never opens a panel.
const DEFAULT_PANEL_PX = 320;
const ROOMY_PAGE_PX = 720;

export function panelOpensByDefault(windowWidth: number): boolean {
  return windowWidth - SIDEBAR_DEFAULT_PX - DEFAULT_PANEL_PX >= ROOMY_PAGE_PX;
}

// Whether that panel is open, and its toggle. With room it stays as the person
// left it. Without, it closes; opening it keeps it open.
export function useDockedPanelOpen(): [boolean, () => void] {
  const roomy = panelOpensByDefault(useWindowWidth());
  const [closed, setClosed] = useState(false);
  const [openThoughCrowded, setOpenThoughCrowded] = useState(false);
  if (roomy && openThoughCrowded) setOpenThoughCrowded(false);
  const open = roomy ? !closed : openThoughCrowded;
  const toggle = () => {
    if (roomy || !open) setClosed(open);
    if (!roomy) setOpenThoughCrowded(!open);
  };
  return [open, toggle];
}

// App's side: the widest docked, open panel (0 with none).
export function useDockedPanels() {
  const [panels, setPanels] = useState(() => new Map<string, number>());
  const register = useCallback<Register>((id, width) => {
    setPanels((current) => new Map(current).set(id, width));
    return () => setPanels((current) => {
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  }, []);
  return { register, widest: Math.max(0, ...panels.values()) };
}

export function DockedPanelsProvider({ register, children }: { register: Register; children: ReactNode }) {
  return <RegisterContext.Provider value={register}>{children}</RegisterContext.Provider>;
}

// A panel's side: report while docked and open.
export function useReportDockedPanel(active: boolean, width: number) {
  const register = useContext(RegisterContext);
  const id = useId();
  useEffect(() => (active && register ? register(id, width) : undefined), [active, width, register, id]);
}
