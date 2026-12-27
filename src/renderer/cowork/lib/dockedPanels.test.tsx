import { describe, expect, it } from 'vitest';
import { act, render, renderHook } from '@testing-library/react';
import { DockedPanelsProvider, panelCrowdsSidebar, sidebarMaxWidth, useDockedPanelOpen, useDockedPanels } from './dockedPanels';
import { SidePanel } from '../components/SidePanel';
import { AppHeaderScope } from '../components/appHeader';

describe('panelCrowdsSidebar', () => {
  it('leaves the sidebar open while the page beside a docked panel keeps 560px', () => {
    // 1200 − 256 (sidebar) − 320 = 624
    expect(panelCrowdsSidebar(1200, 320)).toBe(false);
    // 1100 − 256 − 320 = 524
    expect(panelCrowdsSidebar(1100, 320)).toBe(true);
    // A wider panel needs a wider window: 1400 − 256 − 560 = 584; 1300 − 256 − 560 = 484
    expect(panelCrowdsSidebar(1400, 560)).toBe(false);
    expect(panelCrowdsSidebar(1300, 560)).toBe(true);
  });

  it('never crowds without a docked panel', () => {
    expect(panelCrowdsSidebar(720, 0)).toBe(false);
  });
});

describe('sidebarMaxWidth', () => {
  it('stops where the page would drop under 560px, and never under the default', () => {
    expect(sidebarMaxWidth(1600, 320)).toBe(400);
    expect(sidebarMaxWidth(1200, 320)).toBe(320);
    expect(sidebarMaxWidth(1000, 320)).toBe(256);
  });
});

describe('useDockedPanelOpen', () => {
  const resize = (width: number) => act(() => {
    window.innerWidth = width;
    window.dispatchEvent(new Event('resize'));
  });
  const setup = (width: number) => {
    resize(width);
    const { result } = renderHook(() => useDockedPanelOpen());
    return { open: () => result.current[0], toggle: () => act(() => result.current[1]()) };
  };

  it('closes when the window gets narrow and comes back when it widens', () => {
    const panel = setup(1440);
    expect(panel.open()).toBe(true);
    resize(1200);
    expect(panel.open()).toBe(false);
    resize(1440);
    expect(panel.open()).toBe(true);
  });

  it('stays open in a narrow window once the person opens it', () => {
    const panel = setup(1200);
    panel.toggle();
    expect(panel.open()).toBe(true);
    resize(1000);
    expect(panel.open()).toBe(true);
    panel.toggle();
    expect(panel.open()).toBe(false);
  });

  it('keeps a panel the person closed shut as the window changes', () => {
    const panel = setup(1440);
    panel.toggle();
    resize(1200);
    resize(1440);
    expect(panel.open()).toBe(false);
  });
});

function Probe({ children, onWidest }: { children: React.ReactNode; onWidest: (w: number) => void }) {
  const panels = useDockedPanels();
  onWidest(panels.widest);
  return <DockedPanelsProvider register={panels.register}>{children}</DockedPanelsProvider>;
}

describe('SidePanel reporting', () => {
  const widestOf = (ui: React.ReactNode) => {
    let widest = -1;
    const result = render(<Probe onWidest={(w) => { widest = w; }}>{ui}</Probe>);
    return { widest: () => widest, ...result };
  };

  it('reports the widest docked, open panel on screen, and none that is closed', () => {
    const view = widestOf(<><SidePanel floating={false} width={560} /><SidePanel floating={false} /></>);
    expect(view.widest()).toBe(560);
    const closed = widestOf(<SidePanel floating={false} width={560} open={false} />);
    expect(closed.widest()).toBe(0);
  });

  it('ignores floating panels and panels in the workspace off screen', () => {
    expect(widestOf(<SidePanel floating width={560} />).widest()).toBe(0);
    expect(widestOf(<AppHeaderScope active={false}><SidePanel floating={false} width={560} /></AppHeaderScope>).widest()).toBe(0);
    expect(widestOf(<SidePanel floating={false} dockWidth={440} width="50%" />).widest()).toBe(440);
  });
});
