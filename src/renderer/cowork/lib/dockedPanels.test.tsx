import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { DockedPanelsProvider, panelCrowdsSidebar, useDockedPanels } from './dockedPanels';
import { SidePanel } from '../components/SidePanel';
import { AppHeaderScope } from '../components/appHeader';

describe('panelCrowdsSidebar', () => {
  it('leaves the sidebar open while the page beside a docked panel keeps 400px', () => {
    // 1000 − 268 (sidebar) − 320 = 412
    expect(panelCrowdsSidebar(1000, 320)).toBe(false);
    // 900 − 268 − 320 = 312
    expect(panelCrowdsSidebar(900, 320)).toBe(true);
    // A wider panel needs a wider window: 1300 − 312 − 560 = 428; 1200 − 288 − 560 = 352
    expect(panelCrowdsSidebar(1300, 560)).toBe(false);
    expect(panelCrowdsSidebar(1200, 560)).toBe(true);
  });

  it('never crowds without a docked panel', () => {
    expect(panelCrowdsSidebar(720, 0)).toBe(false);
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
