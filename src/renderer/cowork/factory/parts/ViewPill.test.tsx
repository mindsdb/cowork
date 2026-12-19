import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import { describe, expect, it } from 'vitest';
import { PillsRow, ViewPill } from './ViewPill';

function Views() {
  return (
    <BaseTabs.Root defaultValue="open">
      <PillsRow label="Work items" actions={<button type="button">Filter</button>}>
        <ViewPill value="open" count={8}>Open</ViewPill>
        <ViewPill value="done" count={14}>Done</ViewPill>
        <ViewPill value="all">All</ViewPill>
      </PillsRow>
      <BaseTabs.Panel value="open">open items</BaseTabs.Panel>
      <BaseTabs.Panel value="done">done items</BaseTabs.Panel>
      <BaseTabs.Panel value="all">all items</BaseTabs.Panel>
    </BaseTabs.Root>
  );
}

describe('ViewPill', () => {
  it('draws each pill as a tab, the selected one marked', () => {
    render(<Views />);
    const list = screen.getByRole('tablist', { name: 'Work items' });
    expect(within(list).getAllByRole('tab')).toHaveLength(3);
    expect(screen.getByRole('tab', { name: 'Open 8' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Done 14' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tab', { name: 'All' })).toHaveClass('factory-pill');
  });

  it('shows a count after the name, in its own muted span', () => {
    render(<Views />);
    expect(screen.getByText('8')).toHaveClass('factory-pill__count');
    expect(within(screen.getByRole('tab', { name: 'All' })).queryByText(/\d/)).toBeNull();
  });

  it('moves along the pills with the arrow keys', async () => {
    render(<Views />);
    await userEvent.tab();
    expect(screen.getByRole('tab', { name: 'Open 8' })).toHaveFocus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Done 14' })).toHaveFocus();
  });

  it('dims a disabled pill, which a press doesn\'t open', async () => {
    render(<BaseTabs.Root defaultValue="open">
      <PillsRow label="Work items">
        <ViewPill value="open" count={8}>Open</ViewPill>
        <ViewPill value="done" count={14} disabled>Done</ViewPill>
      </PillsRow>
    </BaseTabs.Root>);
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
