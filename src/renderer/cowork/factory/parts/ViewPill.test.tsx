import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { TabPanel, Tabs } from '../../components/ui/Tabs';
import { PillsRow, ViewPill } from './ViewPill';

function Views() {
  return (
    <Tabs defaultValue="open">
      <PillsRow label="Work items" actions={<button type="button">Filter</button>}>
        <ViewPill value="open" count={8}>Open</ViewPill>
        <ViewPill value="done" count={14}>Done</ViewPill>
        <ViewPill value="all">All</ViewPill>
      </PillsRow>
      <TabPanel bare value="open">open items</TabPanel>
      <TabPanel bare value="done">done items</TabPanel>
      <TabPanel bare value="all">all items</TabPanel>
    </Tabs>
  );
}

describe('ViewPill', () => {
  it('draws each pill as a tab, the selected one marked', () => {
    render(<Views />);
    const list = screen.getByRole('tablist', { name: 'Work items' });
    expect(within(list).getAllByRole('tab')).toHaveLength(3);
    expect(screen.getByRole('tab', { name: 'Open 8' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Done 14' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tab', { name: 'All' })).toHaveClass('h-[26px]');
  });

  it('shows a count after the name, in its own muted span', () => {
    render(<Views />);
    expect(screen.getByText('8')).toHaveClass('text-ink-3');
    expect(within(screen.getByRole('tab', { name: 'All' })).queryByText(/\d/)).toBeNull();
  });

  it('moves along the pills with the arrow keys', async () => {
    render(<Views />);
    await userEvent.tab();
    expect(screen.getByRole('tab', { name: 'Open 8' })).toHaveFocus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Done 14' })).toHaveFocus();
  });

  it('tells a press of a pill, the one that shows and Enter included, from a move onto it with the arrow keys', async () => {
    const press = vi.fn();
    const pills = (disabled: boolean) => <Tabs defaultValue="open">
      <PillsRow label="Work items">
        <ViewPill value="open">Open</ViewPill>
        <ViewPill value="done" disabled={disabled} onPress={press}>Done</ViewPill>
      </PillsRow>
    </Tabs>;
    const view = render(pills(false));
    await userEvent.tab();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Done' })).toHaveFocus();
    expect(press).not.toHaveBeenCalled();
    await userEvent.keyboard('{Enter}');
    expect(press).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('tab', { name: 'Done' }));
    expect(press).toHaveBeenCalledTimes(2);
    view.rerender(pills(true));
    await userEvent.click(screen.getByRole('tab', { name: 'Done' }));
    expect(press).toHaveBeenCalledTimes(2);
  });

  it('dims a disabled pill, which a press doesn\'t open', async () => {
    render(<Tabs defaultValue="open">
      <PillsRow label="Work items">
        <ViewPill value="open" count={8}>Open</ViewPill>
        <ViewPill value="done" count={14} disabled>Done</ViewPill>
      </PillsRow>
    </Tabs>);
    const done = screen.getByRole('tab', { name: 'Done 14' });
    expect(done).toHaveAttribute('aria-disabled', 'true');
    expect(done).toHaveAttribute('data-disabled');
    expect(screen.getByRole('tab', { name: 'Open 8' })).not.toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(done);
    expect(done).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tab', { name: 'Open 8' })).toHaveAttribute('aria-selected', 'true');
  });

  it('keeps the actions outside the tablist', () => {
    render(<Views />);
    const filter = screen.getByRole('button', { name: 'Filter' });
    expect(within(screen.getByRole('tablist')).queryByRole('button', { name: 'Filter' })).toBeNull();
    expect(filter.closest('.factory-pills-row')).not.toBeNull();
  });
});
