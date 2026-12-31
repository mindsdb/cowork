import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { FactorySideBar } from './FactorySideBar';
import type { FactorySideBarProps } from './types';

function renderSideBar(overrides: Partial<FactorySideBarProps> = {}) {
  const props: FactorySideBarProps = { view: 'start', views: {}, onOpen: vi.fn(), ...overrides };
  render(<FactorySideBar {...props} />);
  return props;
}

const ROWS = ['Inbox', 'Agents', 'Library', 'Coordinator', 'Projects', 'Connectors'];

describe('FactorySideBar', () => {
  it('names itself and draws the rows in order', () => {
    renderSideBar();
    const nav = screen.getByRole('navigation', { name: 'Factory' });
    const names = within(nav).getAllByRole('button').map((button) => button.getAttribute('aria-label'));
    expect(names).toEqual(ROWS);
  });

  it("keeps the terminal on the Agents row, though the Agents tab draws a list", () => {
    renderSideBar({ views: { agents: <div /> } });
    const row = screen.getByRole('button', { name: 'Agents' });
    expect(row.querySelector('svg.lucide-square-terminal')).not.toBeNull();
    expect(row.querySelector('svg.lucide-list')).toBeNull();
  });

  it('shows a row whose view is not on the build as disabled, and keeps it focusable', async () => {
    const onOpen = vi.fn();
    renderSideBar({ views: { library: <div /> }, onOpen });
    expect(screen.getByRole('button', { name: 'Library' })).not.toHaveAttribute('aria-disabled');
    for (const name of ['Inbox', 'Agents', 'Coordinator', 'Projects', 'Connectors']) {
      const row = screen.getByRole('button', { name });
      expect(row).toHaveAttribute('aria-disabled', 'true');
      expect(row).not.toHaveAttribute('title');
      row.focus();
      expect(row).toHaveFocus();
      await userEvent.click(row);
    }
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('says on hover which row is not on the build', async () => {
    renderSideBar();
    await userEvent.hover(screen.getByRole('button', { name: 'Agents' }));
    expect(await screen.findByText('Agents: not on this build yet')).toBeInTheDocument();
  });

  it('names the Inbox and Library rows after their own views', () => {
    renderSideBar({ views: { inbox: <div />, library: <div /> } });
    expect(screen.getByRole('button', { name: 'Inbox' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Library' })).toBeInTheDocument();
  });

  it('opens a row that is on the build', async () => {
    const onOpen = vi.fn();
    renderSideBar({ views: { library: <div /> }, onOpen });
    await userEvent.click(screen.getByRole('button', { name: 'Library' }));
    expect(onOpen).toHaveBeenCalledWith('library');
  });

  it('opens Projects and Connectors as pages of Factory', async () => {
    const onOpen = vi.fn();
    renderSideBar({ views: { projects: true, connectors: true }, view: 'projects', onOpen });
    expect(screen.getByRole('button', { name: 'Projects' })).toHaveAttribute('aria-current', 'page');
    await userEvent.click(screen.getByRole('button', { name: 'Projects' }));
    await userEvent.click(screen.getByRole('button', { name: 'Connectors' }));
    expect(onOpen.mock.calls).toEqual([['projects'], ['connectors']]);
  });

  it('enables Coordinator only with its handler', async () => {
    const onOpenCoordinator = vi.fn();
    renderSideBar({ onOpenCoordinator });
    await userEvent.click(screen.getByRole('button', { name: 'Coordinator' }));
    expect(onOpenCoordinator).toHaveBeenCalledTimes(1);
  });

  it('shows New only when it has a handler', () => {
    renderSideBar();
    expect(screen.queryByRole('button', { name: /New work item/ })).toBeNull();
    expect(screen.queryByText('New')).toBeNull();
  });

  it('draws one New button, named New work item with its key, that opens the page', async () => {
    const onStartWork = vi.fn();
    renderSideBar({ onStartWork });
    const buttons = screen.getAllByRole('button', { name: /^New work item \((⌘N|Ctrl\+N)\)$/ });
    expect(buttons).toHaveLength(1);
    expect(within(buttons[0]).getByText('New')).toBeInTheDocument();
    expect(buttons[0]).toHaveAttribute('aria-keyshortcuts', expect.stringMatching(/^(Meta|Control)\+N$/));
    await userEvent.click(buttons[0]);
    expect(onStartWork).toHaveBeenCalledTimes(1);
  });

  it('counts open asks on Inbox only when there are some, and says the count in its name', () => {
    const { rerender } = render(<FactorySideBar view="start" views={{}} onOpen={vi.fn()} counts={{ openAsks: 1 }} />);
    expect(within(screen.getByRole('button', { name: 'Inbox, 1 open ask' })).getByText('1')).toBeInTheDocument();
    rerender(<FactorySideBar view="start" views={{}} onOpen={vi.fn()} counts={{ openAsks: 140 }} />);
    expect(within(screen.getByRole('button', { name: 'Inbox, 140 open asks' })).getByText('99+')).toBeInTheDocument();
    for (const openAsks of [0, null, undefined]) {
      rerender(<FactorySideBar view="start" views={{}} onOpen={vi.fn()} counts={{ openAsks }} />);
      expect(within(screen.getByRole('button', { name: 'Inbox' })).queryByText(/\d/)).toBeNull();
    }
  });

  it('counts running agents on Agents only when there are some', () => {
    const { rerender } = render(<FactorySideBar view="start" views={{}} onOpen={vi.fn()} counts={{ agents: 3 }} />);
    expect(within(screen.getByRole('button', { name: 'Agents, 3 running' })).getByText('3')).toBeInTheDocument();
    expect(within(screen.getByRole('button', { name: 'Inbox' })).queryByText(/\d/)).toBeNull();
    for (const agents of [0, null, undefined]) {
      rerender(<FactorySideBar view="start" views={{}} onOpen={vi.fn()} counts={{ agents }} />);
      expect(within(screen.getByRole('button', { name: 'Agents' })).queryByText(/\d/)).toBeNull();
    }
  });

  it('keeps the counts in the expanded side bar, with no dot beside them, and Coordinator\'s dot', () => {
    render(<FactorySideBar view="start" views={{}} onOpen={vi.fn()} counts={{ openAsks: 2, agents: 3, agentsWaiting: 1, coordinatorWaiting: true }} />);
    const inbox = screen.getByRole('button', { name: 'Inbox, 2 open asks' });
    const agents = screen.getByRole('button', { name: 'Agents, 3 running' });
    expect(within(inbox).getByText('2')).toBeInTheDocument();
    expect(within(agents).getByText('3')).toBeInTheDocument();
    expect(inbox.querySelector('.factory-dot')).toBeNull();
    expect(agents.querySelector('.factory-dot')).toBeNull();
    expect(screen.getByRole('button', { name: 'Coordinator, needs you' }).querySelector('.factory-dot--warning')).not.toBeNull();
  });

  it('draws New, then the rows, then the groups slot', () => {
    renderSideBar({ onStartWork: vi.fn(), groups: <div>Needs you</div> });
    const nav = screen.getByRole('navigation', { name: 'Factory' });
    const order = [screen.getByRole('button', { name: /New work item/ }), screen.getByRole('button', { name: 'Inbox' }), screen.getByText('Needs you')];
    for (let i = 1; i < order.length; i += 1) {
      expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(nav).toContainElement(order[2]);
  });

  it('draws the status line after the scrolling list, so a long list never pushes it below the foot', () => {
    renderSideBar({ onStartWork: vi.fn(), groups: <div>Needs you</div>, status: <p>Reconnecting to Cowork…</p> });
    const nav = screen.getByRole('navigation', { name: 'Factory' });
    const scroller = nav.querySelector('.factory-sidebar__scroll');
    const status = screen.getByText('Reconnecting to Cowork…');
    expect(scroller).toContainElement(screen.getByRole('button', { name: /New work item/ }));
    expect(scroller).toContainElement(screen.getByText('Needs you'));
    expect(scroller).not.toContainElement(status);
    expect(nav.lastElementChild).toBe(status);
  });

  it('scrolls the inner list, not the whole side bar', () => {
    /* happy-dom does no layout, so read the stylesheet: only the inner list scrolls, and the side bar is a column it fills. */
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/cowork/factory/workspace/factory-workspace.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = (selector: string) => css.match(new RegExp(`(?:^|\\n)${selector.replace('.', '\\.')} \\{([^}]*)\\}`))?.[1] ?? '';
    expect(rule('.factory-sidebar')).not.toMatch(/overflow/);
    expect(rule('.factory-sidebar')).toMatch(/flex-direction: column/);
    expect(rule('.factory-sidebar__scroll')).toMatch(/overflow-y: auto/);
    expect(rule('.factory-sidebar__scroll')).toMatch(/min-height: 0/);
  });

  it('keeps 10px between New and the Inbox row, and leaves Cowork’s own New task as it is', () => {
    renderSideBar({ onStartWork: vi.fn() });
    const wrap = screen.getByRole('button', { name: /New work item/ }).parentElement;
    expect(wrap).toHaveClass('anton-sidebar__cta-wrap');
    expect(wrap?.nextElementSibling).toContainElement(screen.getByRole('button', { name: 'Inbox' }));
    const css = (file: string) => readFileSync(resolve(process.cwd(), 'src/renderer/cowork', file), 'utf8');
    expect(css('factory/workspace/factory-workspace.css'))
      .toMatch(/\.factory-sidebar \.anton-sidebar__cta-wrap \{\s*padding-bottom: 10px;\s*\}/);
    expect(css('styles/globals.css')).toContain('.anton-sidebar__cta-wrap { padding: 2px 10px 1px; }');
  });

  it('lets a view mark its row open only on one of its pages', () => {
    renderSideBar({ view: 'inbox', views: { inbox: <div /> }, rowActive: { inbox: false } });
    expect(screen.getByRole('button', { name: 'Inbox' })).not.toHaveAttribute('aria-current');
  });

  it('marks the open row as the current page', () => {
    renderSideBar({ view: 'library', views: { library: <div /> } });
    const library = screen.getByRole('button', { name: 'Library' });
    expect(library).toHaveAttribute('aria-current', 'page');
    expect(library).toHaveClass('active');
    expect(screen.getByRole('button', { name: 'Inbox' })).not.toHaveAttribute('aria-current');
  });

  it('shows Coordinator as the current page while its page shows, and as a plain row otherwise', () => {
    renderSideBar({ onOpenCoordinator: vi.fn(), rowActive: { coordinator: true } });
    let coordinator = screen.getByRole('button', { name: 'Coordinator' });
    expect(coordinator).toHaveAttribute('aria-current', 'page');
    expect(coordinator).not.toHaveAttribute('aria-pressed');
    cleanup();
    renderSideBar({ onOpenCoordinator: vi.fn() });
    coordinator = screen.getByRole('button', { name: 'Coordinator' });
    expect(coordinator).not.toHaveAttribute('aria-current');
  });
});
