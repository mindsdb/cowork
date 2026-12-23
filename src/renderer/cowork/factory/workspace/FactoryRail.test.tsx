import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { FactoryRail } from './FactoryRail';
import type { FactoryRailProps } from './types';

function renderRail(overrides: Partial<FactoryRailProps> = {}) {
  const props: FactoryRailProps = { view: 'start', views: {}, onOpen: vi.fn(), ...overrides };
  render(<FactoryRail {...props} />);
  return props;
}

describe('FactoryRail', () => {
  it('draws one icon button per row, in order', () => {
    renderRail();
    const nav = screen.getByRole('group', { name: 'Factory' });
    const names = within(nav).getAllByRole('button').map((button) => button.getAttribute('aria-label'));
    expect(names).toEqual(['Inbox', 'Agents', 'Library', 'Coordinator', 'Projects', 'Connectors']);
    for (const button of within(nav).getAllByRole('button')) {
      expect(button).toHaveClass('sidebar-rail__btn');
      expect(button.textContent).toBe('');
    }
  });

  it('draws search after New work item and before the rows, named "Search" with the Cmd-K tip, and opens the search', async () => {
    const onOpenSearch = vi.fn();
    renderRail({ onStartWork: vi.fn(), onOpenSearch });
    const nav = screen.getByRole('group', { name: 'Factory' });
    const names = within(nav).getAllByRole('button').map((button) => button.getAttribute('aria-label'));
    expect(names).toEqual([expect.stringMatching(/^New work item \((⌘N|Ctrl\+N)\)$/), 'Search',
      'Inbox', 'Agents', 'Library', 'Coordinator', 'Projects', 'Connectors']);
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
    for (const name of ['Inbox', 'Agents', 'Coordinator', 'Projects', 'Connectors']) {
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

  it('draws a primary New work item only when it has a handler, with its key', async () => {
    const { unmount } = render(<FactoryRail view="start" views={{}} onOpen={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /^New work item/ })).toBeNull();
    unmount();
    const onStartWork = vi.fn();
    renderRail({ onStartWork });
    const start = screen.getByRole('button', { name: /^New work item/ });
    expect(start).toHaveClass('sidebar-rail__btn--primary');
    expect(start).toHaveAttribute('aria-keyshortcuts', expect.stringMatching(/^(Meta|Control)\+N$/));
    await userEvent.click(start);
    expect(onStartWork).toHaveBeenCalledTimes(1);
  });

  it('marks the open row as the current page', () => {
    renderRail({ view: 'library', views: { library: <div /> } });
    const library = screen.getByRole('button', { name: 'Library' });
    expect(library).toHaveAttribute('aria-current', 'page');
    expect(library).toHaveClass('active');
  });

  /* The tone of the dot on a row's button, or null with no dot. */
  const dotOf = (button: HTMLElement) => {
    const dot = button.querySelector('.factory-rail__dot');
    if (!dot) return null;
    expect(dot).toHaveClass('factory-dot');
    expect(dot).toHaveAttribute('aria-hidden', 'true');
    return dot.classList.contains('factory-dot--warning') ? 'warning' : dot.classList.contains('factory-dot--running') ? 'running' : 'none';
  };
  const button = (name: string) => screen.getByRole('button', { name });

  it.each([
    { counts: { openAsks: 1, agents: 2, agentsWaiting: 0 }, inbox: 'Inbox, 1 open ask', agents: 'Agents, 2 running', dots: ['warning', 'running'] },
    { counts: { openAsks: 0, agents: 2, agentsWaiting: 1 }, inbox: 'Inbox', agents: 'Agents, 2 running', dots: [null, 'warning'] },
    { counts: { openAsks: 1, agents: 1, agentsWaiting: 1 }, inbox: 'Inbox, 1 open ask', agents: 'Agents, 1 running', dots: ['warning', 'warning'] },
    { counts: { openAsks: 0, agents: 0, agentsWaiting: 0 }, inbox: 'Inbox', agents: 'Agents', dots: [null, null] },
    { counts: { openAsks: null, agents: null, agentsWaiting: null }, inbox: 'Inbox', agents: 'Agents', dots: [null, null] },
  ])('shows a dot and no number for $counts, and keeps the count in the name', ({ counts, inbox, agents, dots }) => {
    renderRail({ counts });
    expect([dotOf(button(inbox)), dotOf(button(agents))]).toEqual(dots);
    for (const name of [inbox, agents, 'Library', 'Coordinator']) expect(button(name).textContent).toBe('');
    expect(dotOf(button('Library'))).toBeNull();
  });

  it('never shows a cyan dot on Inbox, even while agents work', () => {
    renderRail({ counts: { openAsks: 0, agents: 3, agentsWaiting: 0 } });
    expect(dotOf(button('Inbox'))).toBeNull();
  });

  it('shows Coordinator\'s amber dot while it waits, in the same dot as the other rows', () => {
    renderRail({ counts: { coordinatorWaiting: true, openAsks: 1 } });
    expect(dotOf(button('Coordinator, waits on you'))).toBe('warning');
    expect(dotOf(button('Inbox, 1 open ask'))).toBe('warning');
  });
});
