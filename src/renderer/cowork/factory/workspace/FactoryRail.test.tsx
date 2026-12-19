import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { FactoryRail } from './FactoryRail';
import type { FactoryRailProps } from './types';

function renderRail(overrides: Partial<FactoryRailProps> = {}) {
  const props: FactoryRailProps = { view: 'welcome', views: {}, onOpen: vi.fn(), ...overrides };
  render(<FactoryRail {...props} />);
  return props;
}

describe('FactoryRail', () => {
  it('draws one icon button per row, in order', () => {
    renderRail();
    const nav = screen.getByRole('group', { name: 'Factory' });
    const names = within(nav).getAllByRole('button').map((button) => button.getAttribute('aria-label'));
    expect(names).toEqual(['Inbox', 'Agents', 'Library', 'Coordinator']);
    for (const button of within(nav).getAllByRole('button')) {
      expect(button).toHaveClass('sidebar-rail__btn');
      expect(button.textContent).toBe('');
    }
  });

  it('draws search after Start work and before the rows, named "Search" with the Cmd-K tip, and opens the search', async () => {
    const onOpenSearch = vi.fn();
    renderRail({ onStartWork: vi.fn(), onOpenSearch });
    const nav = screen.getByRole('group', { name: 'Factory' });
    const names = within(nav).getAllByRole('button').map((button) => button.getAttribute('aria-label'));
    expect(names).toEqual(['Start work', 'Search', 'Inbox', 'Agents', 'Library', 'Coordinator']);
    const search = screen.getByRole('button', { name: 'Search' });
    expect(search).toHaveClass('sidebar-rail__btn');
    expect(search).toHaveAttribute('aria-keyshortcuts', expect.stringMatching(/^(Meta|Control)\+K$/));
    search.focus();
    expect(await screen.findByText(/^Search \((⌘K|Ctrl\+K)\)$/)).toBeInTheDocument();
    await userEvent.click(search);
    expect(onOpenSearch).toHaveBeenCalledOnce();
  });

  it('draws no search when nothing opens it', () => {
    renderRail();
    expect(screen.queryByRole('button', { name: 'Search' })).toBeNull();
  });

  it('shows a row whose view is not on the build as disabled, and names it in its tooltip', async () => {
    const onOpen = vi.fn();
    renderRail({ views: { library: <div /> }, onOpen });
    for (const name of ['Inbox', 'Agents', 'Coordinator']) {
      const button = screen.getByRole('button', { name });
      expect(button).toHaveAttribute('aria-disabled', 'true');
      await userEvent.click(button);
    }
    expect(onOpen).not.toHaveBeenCalled();
    screen.getByRole('button', { name: 'Inbox' }).focus();
    expect(await screen.findByText('Inbox: not on this build yet')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Library' }));
    expect(onOpen).toHaveBeenCalledWith('library');
  });

  it('opens the coordinator when it has a handler, and marks its row while its page shows', async () => {
    const onOpenCoordinator = vi.fn();
    renderRail({ onOpenCoordinator, rowActive: { coordinator: true } });
    const coordinator = screen.getByRole('button', { name: 'Coordinator' });
    expect(coordinator).toHaveAttribute('aria-current', 'page');
    expect(coordinator).not.toHaveAttribute('aria-pressed');
    await userEvent.click(coordinator);
    expect(onOpenCoordinator).toHaveBeenCalledTimes(1);
  });

  it('draws a primary Start work only when it has a handler', async () => {
    const { unmount } = render(<FactoryRail view="welcome" views={{}} onOpen={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Start work' })).toBeNull();
    unmount();
    const onStartWork = vi.fn();
    renderRail({ onStartWork });
    const start = screen.getByRole('button', { name: 'Start work' });
    expect(start).toHaveClass('sidebar-rail__btn--primary');
    await userEvent.click(start);
    expect(onStartWork).toHaveBeenCalledTimes(1);
  });

  it('marks the open row as the current page', () => {
    renderRail({ view: 'library', views: { library: <div /> } });
    const library = screen.getByRole('button', { name: 'Library' });
    expect(library).toHaveAttribute('aria-current', 'page');
    expect(library).toHaveClass('active');
  });

  it('shows counts on the corner only when there is something to count', () => {
    const { rerender } = render(
      <FactoryRail view="welcome" views={{}} onOpen={vi.fn()} counts={{ openAsks: 1, agents: 2 }} />,
    );
    const inboxCount = within(screen.getByRole('button', { name: 'Inbox, 1 open ask' })).getByText('1');
    expect(inboxCount).toHaveClass('factory-rail__count--warning');
    expect(within(screen.getByRole('button', { name: 'Agents, 2 running' })).getByText('2')).toBeInTheDocument();
    for (const n of [0, null, undefined]) {
      rerender(<FactoryRail view="welcome" views={{}} onOpen={vi.fn()} counts={{ openAsks: n, agents: n }} />);
      expect(within(screen.getByRole('button', { name: 'Inbox' })).queryByText(/\d/)).toBeNull();
      expect(within(screen.getByRole('button', { name: 'Agents' })).queryByText(/\d/)).toBeNull();
    }
  });
});
