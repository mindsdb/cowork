import { createContext, useCallback, useContext, useEffect, useId, useState, type ReactNode } from 'react';

type Register = (id: string, width: number) => () => void;

// The desktop app docks every right-hand panel. In a window too narrow for
// the sidebar, a panel and a readable page side by side, the sidebar steps
// down to its rail while the panel is open. Docked, open panels report their
// width here, and App works out whether the sidebar has to make room.
const RegisterContext = createContext<Register | null>(null);

// The narrowest the page beside a docked panel gets before the sidebar gives
// way. The sidebar's width follows --sidebar-w: clamp(268px, 24vw, 344px).
const MIN_PAGE_PX = 400;
const sidebarWidth = (windowWidth: number) => Math.min(344, Math.max(268, windowWidth * 0.24));

export function panelCrowdsSidebar(windowWidth: number, panelWidth: number): boolean {
  return panelWidth > 0 && windowWidth - sidebarWidth(windowWidth) - panelWidth < MIN_PAGE_PX;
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
