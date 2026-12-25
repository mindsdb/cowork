import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { WorkItemTabStrip } from './WorkItemTabStrip';
import { useWorkspaceTabs } from './useWorkspaceTabs';
import { snapshot, workItem } from '../inbox/inboxFixtures';
import { buildEntries } from '../inbox/inboxModel';

function Strip() {
  const tabs = useWorkspaceTabs();
  const { open, focus } = tabs;
  useEffect(() => {
    for (const id of ['1', '2', '3', '4', '5']) {
      open({ kind: 'workItem', id, title: 'Item ' + id });
    }
    focus('home');
  }, [open, focus]);
  return <WorkItemTabStrip tabs={tabs} title={route => route.title ?? route.kind} close={tabs.close} />;
}

describe('the work item tab strip', () => {
  it('draws a tab the same before and after its entry loads', () => {
    const entry = buildEntries(snapshot({ work_items: [workItem(1, { work_kind: 'debug' })] }))[0]!;
    function LateEntry({ loaded }: { loaded: boolean }) {
      const tabs = useWorkspaceTabs();
      const { open } = tabs;
      useEffect(() => {
        open({ kind: 'workItem', id: entry.item.id, title: entry.item.title, workKind: 'debug' });
      }, [open]);
      return <WorkItemTabStrip tabs={tabs} title={route => route.title ?? 'Work item'} close={tabs.close}
        getTabEntry={id => loaded && id === entry.item.id ? entry : undefined} />;
    }
    const { rerender } = render(<LateEntry loaded={false} />);
    const before = screen.getByRole('tab', { name: entry.item.title }).outerHTML;
    rerender(<LateEntry loaded />);
    expect(screen.getByRole('tab', { name: entry.item.title }).outerHTML).toBe(before);
  });

  it('puts only the work items that do not fit in the menu and shows a selected overflow tab', async () => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(500);
    try {
      render(<Strip />);
      expect(screen.getAllByRole('tab').map(tab => tab.getAttribute('aria-label'))).toEqual(['start', 'Item 1', 'Item 2', 'Item 3']);
      await userEvent.click(screen.getByRole('button', { name: '2 more' }));
      expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Item 4', 'Item 5']);
      await userEvent.click(screen.getByRole('menuitem', { name: 'Item 5' }));
      expect(screen.getByRole('tab', { name: 'Item 5' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.queryByRole('tab', { name: 'Item 3' })).toBeNull();
    } finally { width.mockRestore(); }
  });

  it('moves a dragged work item before another and keeps the first tab fixed', () => {
    render(<Strip />);
    const home = screen.getByRole('tab', { name: 'start' });
    expect(home).not.toHaveAttribute('draggable', 'true');
    const drag = screen.getByRole('tab', { name: 'Item 4' }).parentElement!;
    const target = screen.getByRole('tab', { name: 'Item 2' }).parentElement!;
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 30));
    const transfer = { setData: vi.fn(), effectAllowed: '' };
    fireEvent.dragStart(drag, { dataTransfer: transfer });
    const drop = new MouseEvent('drop', { clientX: 30, bubbles: true, cancelable: true });
    fireEvent(target, drop);
    expect(screen.getAllByRole('tab').map(tab => tab.getAttribute('aria-label')))
      .toEqual(['start', 'Item 1', 'Item 4', 'Item 2', 'Item 3', 'Item 5']);
  });
});
