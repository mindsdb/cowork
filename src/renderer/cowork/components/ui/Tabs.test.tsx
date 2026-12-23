import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Tabs, TabList, Tab, TabPanel, type TabListProps } from './Tabs';

function Fixture(props: React.ComponentProps<typeof Tabs>) {
  return (
    <Tabs {...props}>
      <TabList>
        <Tab value="overview">Overview</Tab>
        <Tab value="activity">Activity</Tab>
      </TabList>
      <TabPanel value="overview">overview panel</TabPanel>
      <TabPanel value="activity">activity panel</TabPanel>
    </Tabs>
  );
}

describe('Tabs', () => {
  it('exposes tablist/tab/tabpanel roles and selects defaultValue', () => {
    render(<Fixture defaultValue="overview" />);
    expect(screen.getByRole('tablist')).toBeTruthy();
    const overview = screen.getByRole('tab', { name: 'Overview' });
    const activity = screen.getByRole('tab', { name: 'Activity' });
    expect(overview.getAttribute('aria-selected')).toBe('true');
    expect(activity.getAttribute('aria-selected')).toBe('false');
    // Only the active panel is exposed (inactive ones are hidden/unmounted).
    expect(screen.getByRole('tabpanel').textContent).toBe('overview panel');
  });

  it('switches the selected tab and panel on click (uncontrolled)', () => {
    render(<Fixture defaultValue="overview" />);
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(screen.getByRole('tab', { name: 'Activity' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('false');
    expect(screen.getByRole('tabpanel').textContent).toBe('activity panel');
  });

  it('honors controlled value + onValueChange', () => {
    const onValueChange = vi.fn();
    const { rerender } = render(<Fixture value="overview" onValueChange={onValueChange} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(onValueChange).toHaveBeenCalledWith('activity', expect.anything());
    // Controlled: stays on overview until the parent updates the prop.
    expect(screen.getByRole('tabpanel').textContent).toBe('overview panel');
    rerender(<Fixture value="activity" onValueChange={onValueChange} />);
    expect(screen.getByRole('tabpanel').textContent).toBe('activity panel');
  });

  it('does not select a disabled tab', () => {
    render(
      <Tabs defaultValue="overview">
        <TabList>
          <Tab value="overview">Overview</Tab>
          <Tab value="activity" disabled>Activity</Tab>
        </TabList>
        <TabPanel value="overview">overview panel</TabPanel>
        <TabPanel value="activity">activity panel</TabPanel>
      </Tabs>,
    );
    const activity = screen.getByRole('tab', { name: 'Activity' });
    expect(activity.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(activity);
    expect(screen.getByRole('tabpanel').textContent).toBe('overview panel');
  });

  it('forwards a custom className on every part alongside its base classes', () => {
    render(
      <Tabs defaultValue="overview" className="mt-4">
        <TabList className="gap-6">
          <Tab value="overview" className="uppercase">Overview</Tab>
        </TabList>
        <TabPanel value="overview" className="pl-6">overview panel</TabPanel>
      </Tabs>,
    );
    const list = screen.getByRole('tablist');
    // Root carries the passed className alongside the base w-full.
    expect(list.parentElement!.className).toContain('mt-4');
    // Each part merges its custom className with its base classes.
    expect(list.className).toContain('gap-6');
    expect(list.className).toContain('border-b'); // base retained
    const tab = screen.getByRole('tab', { name: 'Overview' });
    expect(tab.className).toContain('uppercase');
    expect(tab.className).toContain('border-b-2'); // base retained
    const panel = screen.getByRole('tabpanel');
    expect(panel.className).toContain('pl-6');
    expect(panel.className).toContain('pt-3'); // base retained
  });

  it('gives a bare panel only its caller\'s classes', () => {
    render(
      <Tabs defaultValue="overview">
        <TabList><Tab value="overview">Overview</Tab></TabList>
        <TabPanel bare value="overview" className="host-panel">overview panel</TabPanel>
      </Tabs>,
    );
    expect(screen.getByRole('tabpanel')).toHaveAttribute('class', 'host-panel');
  });

  it('points a tab at its panel only when it has one', () => {
    render(
      <Tabs defaultValue="overview">
        <TabList>
          <Tab value="overview">Overview</Tab>
          <Tab value="activity">Activity</Tab>
        </TabList>
        <TabPanel value="overview">overview panel</TabPanel>
      </Tabs>,
    );
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-controls', screen.getByRole('tabpanel').id);
    expect(screen.getByRole('tab', { name: 'Activity' })).not.toHaveAttribute('aria-controls');
  });
});

function Pills(props: TabListProps) {
  return (
    <Tabs defaultValue="open">
      <TabList {...props}>
        <Tab value="open" count={8}>Open</Tab>
        <Tab value="done" count="12+">Done</Tab>
        <Tab value="all">All</Tab>
        <Tab value="dropped" count={0} disabled>Dropped</Tab>
      </TabList>
    </Tabs>
  );
}

describe('TabList variant', () => {
  it('underlines its tabs by default', () => {
    render(<Pills />);
    expect(screen.getByRole('tablist')).toHaveClass('border-b');
    expect(screen.getByRole('tab', { name: 'All' })).toHaveClass('border-b-2');
    expect(screen.getByRole('tab', { name: 'All' })).not.toHaveClass('h-[26px]');
  });

  it('draws every tab as a pill, stated once on the list', () => {
    render(<Pills variant="pill" />);
    expect(screen.getByRole('tablist')).not.toHaveClass('border-b');
    for (const tab of screen.getAllByRole('tab')) {
      expect(tab).toHaveClass('h-[26px]', 'rounded-[7px]', 'border-solid', 'border-line-2', 'text-[12.5px]', 'text-ink-2');
      expect(tab).not.toHaveClass('border-b-2');
    }
  });

  it('dims a disabled pill, which a press does not open', async () => {
    render(<Pills variant="pill" />);
    const dropped = screen.getByRole('tab', { name: 'Dropped 0' });
    expect(dropped).toHaveAttribute('data-disabled');
    expect(dropped).toHaveClass('data-[disabled]:opacity-50', 'data-[disabled]:cursor-default');
    await userEvent.click(dropped);
    expect(dropped).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tab', { name: 'Open 8' })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('Tab count', () => {
  it('shows a number, zero or "12+" after the label, muted, and nothing without one', () => {
    render(<Pills variant="pill" />);
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Open 8', 'Done 12+', 'All', 'Dropped 0']);
    expect(screen.getByText('12+')).toHaveClass('font-medium', 'text-ink-3');
    expect(screen.getByRole('tab', { name: 'All' }).children).toHaveLength(0);
  });
});

describe('arrow keys', () => {
  it('move focus and wait for a press to select', async () => {
    render(<Pills variant="pill" />);
    await userEvent.tab();
    await userEvent.keyboard('{ArrowRight}');
    const done = screen.getByRole('tab', { name: 'Done 12+' });
    expect(done).toHaveFocus();
    expect(done).toHaveAttribute('aria-selected', 'false');
    await userEvent.keyboard('{Enter}');
    expect(done).toHaveAttribute('aria-selected', 'true');
  });

  it('select as they move with activateOnFocus', async () => {
    render(<Pills variant="pill" activateOnFocus />);
    await userEvent.tab();
    await userEvent.keyboard('{ArrowRight}');
    const done = screen.getByRole('tab', { name: 'Done 12+' });
    expect(done).toHaveFocus();
    expect(done).toHaveAttribute('aria-selected', 'true');
  });
});
