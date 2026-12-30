import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render as rtlRender, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from './ui/Toast';

// Mutable host mock so each test can flip isWeb. getAccessToken resolves the
// token behind the footer user menu — null (signed out) unless a test sets
// one; openExternal/logout are consumed by the UserMenu the footer renders
// when signed in.
const hostMock = vi.hoisted(() => ({ isWeb: true, isMac: () => false, logout: async () => {}, onWindowVisibility: () => () => {} }));
const getAccessTokenMock = vi.hoisted(() => vi.fn(async () => null));
vi.mock('../../platform/host', () => ({
  host: hostMock,
  getAccessToken: getAccessTokenMock,
  openExternal: vi.fn(async () => {}),
}));
// The footer user menu now reads the organization listing through the main
// process. Stubbed rather than served, because nothing in this file is about
// organizations; the menu and the hook each have their own test file.
vi.mock('../hooks/useMindsOrgs', () => ({
  useMindsOrgs: () => ({
    orgs: [], activeOrg: null, activeOrgId: null, switching: false,
    switchOrg: vi.fn(), refresh: vi.fn(),
  }),
}));

const hubWorkspacesMock = vi.hoisted(() => ({
  useHubWorkspaces: vi.fn(() => ({
    enabled: false,
    reachable: false,
    workspaces: [],
    activeWorkspaceId: null,
    switching: false,
    switchWorkspace: vi.fn(),
    refresh: vi.fn(),
  })),
}));
// Stubbed rather than exercised here: these tests are about the account
// destinations, and the real hook pulls in api.js, which reads host.getApiOrigin
// at module load and this file's host mock does not provide one. The workspace
// group has its own test file.
vi.mock('../hooks/useHubWorkspaces', () => hubWorkspacesMock);

// The selector ships hidden. The placement tests below turn it on
// to keep covering the code that stays behind the flag.
const workspaceFlag = vi.hoisted(() => ({ WORKSPACE_SELECTOR_ENABLED: false }));
vi.mock('../lib/workspaceSelectorFlag', () => workspaceFlag);

// WorkspaceSelector calls `useToastManager()` unconditionally, before its own
// early return, and Base UI requires a provider for it. The real tree has one
// (App wraps AppCore, and the sidebar is inside it), so wrap here too rather
// than making the component tolerate its absence.
const render = (ui, options) => rtlRender(ui, { wrapper: ToastProvider, ...options });

import Sidebar from './Sidebar';
import { HubUsageContext } from '../lib/hubUsageContext';
import { deriveUpdateBanner } from '../../../shared/update-banner';
import { reset as resetOnboarding } from './onboarding/onboardingStore';
import { EMPTY_UPDATE_INPUT, coordinateUpdates, legacyOtaInput } from '../../../shared/update-coordinator';

const baseProps = { tasks: [], onNavigate: () => {}, showWorkspaceSwitch: true };

// Minimal decodable JWT for the signed-in footer tests.
const jwt = (payload) =>
  `header.${btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')}.sig`;

describe('Factory in the side bar', () => {
  it.each([false, true])('draws Factory\'s own body in place of Cowork\'s navigation (collapsed = %s)', collapsed => {
    const props = {
      ...baseProps,
      collapsed,
      showFactory: true,
      factoryBody: <div>Factory body</div>,
      factoryRail: <div>Factory rail</div>,
    };
    const view = render(<Sidebar {...props} />);
    expect(screen.queryByText(collapsed ? 'Factory rail' : 'Factory body')).toBeNull();
    expect(screen.getByRole('button', { name: 'Projects' })).toBeInTheDocument();

    view.rerender(<Sidebar {...props} activeWorkspace="factory" />);
    expect(screen.getByText(collapsed ? 'Factory rail' : 'Factory body')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Projects' })).toBeNull();
    expect(screen.queryByRole('button', { name: /New task/ })).toBeNull();
  });

  // The interim hooks' props, as a caller from before the takeover passed them:
  // Cowork's side bar takes none of them, so no Library or Inbox row comes back.
  it.each([false, true])('draws no Library or Inbox row in Cowork, even when handed the old hooks (collapsed = %s)', collapsed => {
    render(<Sidebar {...baseProps} collapsed={collapsed} showFactory activeWorkspace="cowork"
      showFactoryLibrary onOpenInbox={() => {}} factoryInbox={<section aria-label="Inbox" />} />);
    expect(screen.queryByRole('button', { name: 'Library' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Inbox' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Inbox' })).toBeNull();
  });

  it.each([false, true])('shows the Terminal button only when asked to, beside Settings (collapsed = %s)', collapsed => {
    hostMock.isWeb = false;
    try {
      const view = render(<Sidebar {...baseProps} collapsed={collapsed} />);
      expect(screen.queryByRole('button', { name: 'Terminal (Ctrl+`)' })).toBeNull();
      view.rerender(<Sidebar {...baseProps} collapsed={collapsed} terminalToggle />);
      expect(screen.getByRole('button', { name: 'Terminal (Ctrl+`)' })).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('button', { name: /Settings/ })).toBeInTheDocument();
    } finally {
      hostMock.isWeb = true;
    }
  });

  it('offers Factory on the switch only when asked to, with its dot', async () => {
    hostMock.isWeb = false;
    try {
      const onWorkspaceChange = vi.fn();
      const view = render(<Sidebar {...baseProps} showWorkspaceSwitch onWorkspaceChange={onWorkspaceChange} />);
      expect(screen.queryByRole('button', { name: /^Factory/ })).toBeNull();

      view.rerender(<Sidebar {...baseProps} showWorkspaceSwitch onWorkspaceChange={onWorkspaceChange} showFactory factoryDot />);
      expect(screen.getByRole('button', { name: 'Factory, something needs you' })).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: /^Factory/ }));
      expect(onWorkspaceChange).toHaveBeenCalledWith('factory');
    } finally {
      hostMock.isWeb = true;
    }
  });
});

describe('Factory in the side bar: the footer notice', () => {
  const NOTICE = 'Reconnecting to Cowork’s service…';
  const props = { ...baseProps, showFactory: true, activeWorkspace: 'factory', serverOnline: true, terminalToggle: true };

  it('shows the notice above the row of controls, in the same footer, and the controls keep focus as it comes and goes', () => {
    hostMock.isWeb = false;
    try {
      const view = render(<Sidebar {...props} />);
      const settings = screen.getByRole('button', { name: 'Settings' });
      settings.focus();
      view.rerender(<Sidebar {...props} factoryFooterNotice={NOTICE} />);

      const notice = screen.getByRole('status');
      expect(notice).toHaveTextContent(NOTICE);
      const row = notice.nextElementSibling;
      expect(notice.parentElement).toHaveClass('anton-sidebar__footer');
      expect(row).toHaveClass('anton-sidebar__footer-row');
      expect(row).toContainElement(settings);
      expect(row).toContainElement(screen.getByRole('button', { name: 'Terminal (Ctrl+`)' }));
      expect(settings).toHaveFocus();

      view.rerender(<Sidebar {...props} />);
      expect(screen.queryByRole('status')).toBeNull();
      expect(settings).toHaveFocus();
    } finally {
      hostMock.isWeb = true;
    }
  });

  it('draws no notice on the collapsed rail, or outside Factory', () => {
    const view = render(<Sidebar {...props} collapsed factoryFooterNotice={NOTICE} />);
    expect(screen.queryByText(NOTICE)).toBeNull();
    view.rerender(<Sidebar {...props} activeWorkspace="cowork" factoryFooterNotice={NOTICE} />);
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  /* happy-dom does no layout, so the rules are locked as written. */
  it('stacks the footer and lays the controls in a row', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/cowork/styles/globals.css'), 'utf8');
    expect(css).toMatch(/\n\.anton-sidebar__footer \{[^}]*flex-direction: column;/);
    const rows = css.match(/^\.anton-sidebar__footer-row \{[^}]*\}/gm);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('align-items: center;');
    expect(rows[0]).not.toContain('flex-direction');
  });
});

describe('Factory in the side bar: the usage gauge', () => {
  /* A reachable MindsHub read with 5% of the free allowance left, so the gauge
     has a figure to draw in either workspace. Signed in too: the gauge mounts
     only beside the account, so a signed-out side bar draws none on any route. */
  const hubUsage = {
    providerType: 'minds-cloud',
    usage: {
      reachable: true,
      freeTokens: { limit: 100, remaining: 5, resetsAt: '2099-09-11T12:00:00Z' },
      balance: null,
      autoTopUp: null,
    },
  };
  const sidebar = (props) => (
    <HubUsageContext.Provider value={hubUsage}>
      <Sidebar {...baseProps} serverOnline showFactory onToggleCollapsed={vi.fn()}
        factoryBody={<div>Factory body</div>} factoryRail={<div>Factory rail</div>} {...props} />
    </HubUsageContext.Provider>
  );
  const gauge = () => screen.queryByRole('button', { name: /^Usage:/ });

  beforeEach(() => {
    getAccessTokenMock.mockResolvedValue(
      jwt({ name: 'Hazem Ahmed', email: 'hazem@example.com', active_organization: { displayName: 'MindsDB' } })
    );
  });

  afterEach(() => {
    getAccessTokenMock.mockResolvedValue(null);
  });

  it.each([false, true])('draws the gauge in Cowork and Code and none in Factory, beside the same account (collapsed = %s)', async collapsed => {
    const account = collapsed ? 'Account' : /Hazem Ahmed/;
    const view = render(sidebar({ collapsed }));
    await screen.findByRole('button', { name: account });
    /* Collapsed, the gauge is the rail's ring; wide, the bar above the account row. */
    const drawn = collapsed ? 'usage-gauge__rail-btn' : 'usage-gauge__bar';
    expect(gauge()).toHaveClass(drawn);

    view.rerender(sidebar({ collapsed, activeWorkspace: 'factory' }));
    expect(screen.getByText(collapsed ? 'Factory rail' : 'Factory body')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: account })).toBeInTheDocument();
    expect(gauge()).toBeNull();

    view.rerender(sidebar({ collapsed, activeWorkspace: 'code' }));
    expect(screen.getByRole('button', { name: account })).toBeInTheDocument();
    expect(gauge()).toHaveClass(drawn);
  });
});


describe('Sidebar — persistent Cowork / Code workspace switch', () => {
  it('hides the entire workspace switch until Code Mode is enabled', () => {
    hostMock.isWeb = false;
    render(<Sidebar {...baseProps} showWorkspaceSwitch={false} />);
    expect(screen.queryByRole('button', { name: 'Cowork' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Code' })).toBeNull();
  });

  it('switches to Code from the dedicated Electron workspace control', () => {
    hostMock.isWeb = false;
    const onWorkspaceChange = vi.fn();
    render(<Sidebar {...baseProps} onWorkspaceChange={onWorkspaceChange} />);
    expect(screen.getByRole('button', { name: 'Cowork' })).toBeInTheDocument();
    screen.getByRole('button', { name: 'Code' }).click();
    expect(onWorkspaceChange).toHaveBeenCalledWith('code');
  });

  it('switches directly back to Cowork without using a Cowork navigation route', () => {
    hostMock.isWeb = false;
    const onWorkspaceChange = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        activeWorkspace="code"
        onWorkspaceChange={onWorkspaceChange}
      />
    );
    screen.getByRole('button', { name: 'Cowork' }).click();
    expect(onWorkspaceChange).toHaveBeenCalledWith('cowork');
  });

  it('offers Compare between the two workspaces, on the web too', () => {
    hostMock.isWeb = true;
    const onWorkspaceChange = vi.fn();
    render(<Sidebar {...baseProps} showCompare workspaceSwitchValue="compare" onWorkspaceChange={onWorkspaceChange} />);
    const compare = screen.getByRole('button', { name: 'Compare Models' });
    expect(compare).toHaveAttribute('aria-pressed', 'true');
    screen.getByRole('button', { name: 'Cowork' }).click();
    expect(onWorkspaceChange).toHaveBeenCalledWith('cowork');
  });

  it('gives Code first-class Projects and Connectors destinations without leaking Cowork navigation', () => {
    hostMock.isWeb = false;
    const onOpenCodingProjects = vi.fn();
    const onOpenCodingTasks = vi.fn();
    const onOpenCodingConnectors = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        activeWorkspace="code"
        onOpenCodingProjects={onOpenCodingProjects}
        onOpenCodingTasks={onOpenCodingTasks}
        onOpenCodingConnectors={onOpenCodingConnectors}
      />,
    );
    screen.getByRole('button', { name: 'Projects' }).click();
    screen.getByRole('button', { name: 'All tasks' }).click();
    screen.getByRole('button', { name: 'Connectors' }).click();
    expect(onOpenCodingProjects).toHaveBeenCalledOnce();
    expect(onOpenCodingTasks).toHaveBeenCalledOnce();
    expect(onOpenCodingConnectors).toHaveBeenCalledOnce();
    expect(screen.getByText('Code tasks')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Scheduled Tasks' })).toBeNull();
  });

  it('uses the canonical sidebar collapse control in Code', () => {
    hostMock.isWeb = false;
    const onToggleCollapsed = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        activeWorkspace="code"
        onToggleCollapsed={onToggleCollapsed}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect(onToggleCollapsed).toHaveBeenCalledOnce();
  });

  it('keeps the collapse control out of the accessibility tree when unavailable', () => {
    hostMock.isWeb = false;
    render(<Sidebar {...baseProps} activeWorkspace="code" />);
    expect(screen.queryByRole('button', { name: 'Collapse sidebar' })).toBeNull();
  });

  it('collapses Code to an icon rail that still navigates (ENG-4923)', () => {
    hostMock.isWeb = false;
    const onToggleCollapsed = vi.fn();
    const onOpenCodingTasks = vi.fn();
    const { container } = render(
      <Sidebar
        {...baseProps}
        activeWorkspace="code"
        activeCodeRoute="tasks"
        collapsed
        onToggleCollapsed={onToggleCollapsed}
        onOpenCodingTasks={onOpenCodingTasks}
      />,
    );
    expect(container.querySelector('aside')).not.toHaveAttribute('inert');
    const rail = screen.getByRole('navigation', { name: 'Navigation' });
    // The full sidebar's rows are gone: only the rail's icons are left.
    expect(within(rail).queryByText('All tasks')).toBeNull();
    expect(within(rail).getByRole('button', { name: 'New code task' })).toBeInTheDocument();
    const tasks = within(rail).getByRole('button', { name: 'All tasks' });
    expect(tasks).toHaveAttribute('aria-current', 'page');
    fireEvent.click(tasks);
    expect(onOpenCodingTasks).toHaveBeenCalledOnce();
    fireEvent.click(within(rail).getByRole('button', { name: 'Expand sidebar' }));
    expect(onToggleCollapsed).toHaveBeenCalledOnce();
  });

  it('is a full-height column on the window edge, not an inset card', () => {
    const { container } = render(<Sidebar {...baseProps} />);
    const aside = container.querySelector('.app-sidebar');
    expect(aside).toHaveClass('h-full', 'border-r');
    expect(aside.className).not.toMatch(/rounded|shadow|my-\[/);
  });

  it.each([
    ['the macOS app', { isWeb: false, isMac: () => true }, '104px'],
    ['the web on a Mac', { isWeb: true, isMac: () => true }, '60px'],
    ['the Windows app', { isWeb: false, isMac: () => false }, '60px'],
  ])('sizes the rail in %s so the traffic lights, if any, sit centred over it', (_, platform, width) => {
    const before = { isWeb: hostMock.isWeb, isMac: hostMock.isMac };
    Object.assign(hostMock, platform);
    try {
      const { container } = render(<Sidebar {...baseProps} collapsed onToggleCollapsed={vi.fn()} />);
      expect(container.querySelector('.app-sidebar')).toHaveStyle({ width });
    } finally {
      Object.assign(hostMock, before);
    }
  });

  it('collapses Cowork to an icon rail with its destinations (ENG-4923)', () => {
    hostMock.isWeb = false;
    const onNavigate = vi.fn();
    render(<Sidebar {...baseProps} activeRoute="scheduled" collapsed onToggleCollapsed={vi.fn()} onNavigate={onNavigate} />);
    const rail = screen.getByRole('navigation', { name: 'Navigation' });
    for (const name of ['New task', 'Projects', 'Scheduled Tasks', 'More', 'View all tasks and conversations', 'Settings']) {
      expect(within(rail).getByRole('button', { name })).toBeInTheDocument();
    }
    expect(within(rail).getByRole('button', { name: 'Scheduled Tasks' })).toHaveAttribute('aria-current', 'page');
    fireEvent.click(within(rail).getByRole('button', { name: 'Projects' }));
    expect(onNavigate).toHaveBeenCalledWith('projects');
  });

  it('peeks at the latest conversations on hover over the rail\'s all-tasks button', () => {
    vi.useFakeTimers();
    try {
      hostMock.isWeb = false;
      const onNavigate = vi.fn();
      const onSelectTask = vi.fn();
      const tasks = Array.from({ length: 12 }, (_, i) => ({
        id: `t${i}`, title: `Task ${i}`, updatedAt: new Date(Date.UTC(2026, 0, 1, i)).toISOString(),
      }));
      render(<Sidebar {...baseProps} tasks={tasks} collapsed onToggleCollapsed={vi.fn()} onNavigate={onNavigate} onSelectTask={onSelectTask} />);
      const button = screen.getByRole('button', { name: 'View all tasks and conversations' });

      fireEvent.mouseEnter(button);
      act(() => { vi.advanceTimersByTime(200); });
      const rows = screen.getAllByRole('listitem').map((row) => row.textContent);
      expect(rows).toEqual(['Task 11', 'Task 10', 'Task 9', 'Task 8', 'Task 7', 'Task 6', 'Task 5', 'Task 4']);

      expect(screen.getByRole('button', { name: 'Task 10' })).toHaveAttribute('title', 'Task 10');
      fireEvent.click(screen.getByRole('button', { name: 'Task 10' }));
      expect(onSelectTask).toHaveBeenCalledWith('t10');

      fireEvent.mouseEnter(button);
      act(() => { vi.advanceTimersByTime(200); });
      fireEvent.click(screen.getByRole('button', { name: 'View all →' }));
      expect(onNavigate).toHaveBeenCalledWith('tasks');

      fireEvent.click(button);
      expect(onNavigate).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  // ENG-5491: reaching the button refreshes the list behind it, and a task
  // running anywhere shows the working dot.
  it('asks for a fresh list as the pointer reaches the rail\'s all-tasks button, and marks running tasks', () => {
    vi.useFakeTimers();
    try {
      hostMock.isWeb = false;
      const onPeekTasks = vi.fn();
      const tasks = [
        { id: 'run', title: 'Running elsewhere', updatedAt: '2026-01-02T00:00:00Z' },
        { id: 'idle', title: 'Done', updatedAt: '2026-01-01T00:00:00Z' },
      ];
      render(<Sidebar {...baseProps} tasks={tasks} inFlightIds={new Set(['run'])} onPeekTasks={onPeekTasks} collapsed onToggleCollapsed={vi.fn()} />);
      fireEvent.mouseEnter(screen.getByRole('button', { name: 'View all tasks and conversations' }));
      expect(onPeekTasks).toHaveBeenCalledTimes(1);
      act(() => { vi.advanceTimersByTime(200); });
      const [running, done] = screen.getAllByRole('listitem');
      expect(within(running).getByLabelText('Active')).toBeInTheDocument();
      expect(within(done).queryByLabelText('Active')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks for a fresh list on hover even before there are tasks to peek at', () => {
    hostMock.isWeb = false;
    const onPeekTasks = vi.fn();
    render(<Sidebar {...baseProps} tasks={[]} onPeekTasks={onPeekTasks} collapsed onToggleCollapsed={vi.fn()} />);
    fireEvent.mouseEnter(screen.getByRole('button', { name: 'View all tasks and conversations' }));
    expect(onPeekTasks).toHaveBeenCalledTimes(1);
  });

  it('tints the rail\'s New task like the full sidebar\'s, and only that button', () => {
    hostMock.isWeb = false;
    render(<Sidebar {...baseProps} collapsed onToggleCollapsed={vi.fn()} onNavigate={vi.fn()} />);
    const rail = screen.getByRole('navigation', { name: 'Navigation' });
    expect(within(rail).getByRole('button', { name: 'New task' })).toHaveClass('sidebar-rail__btn--primary');
    expect(rail.querySelectorAll('.sidebar-rail__btn--primary')).toHaveLength(1);
  });

  it('keeps search, memories, skills and compare behind the rail\'s More, before all tasks (ENG-4923)', () => {
    hostMock.isWeb = false;
    const onNavigate = vi.fn();
    const onOpenSearch = vi.fn();
    render(<Sidebar {...baseProps} collapsed showCompare onToggleCollapsed={vi.fn()} onNavigate={onNavigate} onOpenSearch={onOpenSearch} />);
    const rail = screen.getByRole('navigation', { name: 'Navigation' });
    for (const name of ['Search', 'Memories', 'Skills', 'Compare Models']) {
      expect(within(rail).queryByRole('button', { name })).toBeNull();
    }
    const names = within(rail).getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    expect(names.indexOf('View all tasks and conversations')).toBe(names.indexOf('More') + 1);

    fireEvent.click(within(rail).getByRole('button', { name: 'More' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent.replace(/⌘K|Ctrl\+K/, ''))).toEqual(['Search', 'Memories', 'Skills', 'Compare Models']);
    fireEvent.click(screen.getByRole('menuitem', { name: /Memories/ }));
    expect(onNavigate).toHaveBeenCalledWith('memory');
    fireEvent.click(within(rail).getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Search/ }));
    expect(onOpenSearch).toHaveBeenCalledOnce();
  });

  it('lists notifications in the rail\'s More, with the unread count (ENG-4923)', () => {
    hostMock.isWeb = false;
    const showList = vi.fn();
    const notices = { available: true, unreadCount: 2, notices: [], listStatus: 'ready', showList, openNotice: vi.fn(), markAllRead: vi.fn() };
    render(<Sidebar {...baseProps} collapsed onToggleCollapsed={vi.fn()} notices={notices} />);
    const rail = screen.getByRole('navigation', { name: 'Navigation' });
    fireEvent.click(within(rail).getByRole('button', { name: 'More' }));
    expect(showList).toHaveBeenCalledOnce();
    expect(screen.getByRole('menuitem', { name: /Notifications/ })).toHaveTextContent('2');
  });

  it('tops the rail with the logo as the expand control, and a count of unread notices that opens them (ENG-4923)', () => {
    hostMock.isWeb = false;
    const onToggleCollapsed = vi.fn();
    const showList = vi.fn();
    const notices = { available: true, unreadCount: 3, notices: [], listStatus: 'ready', showList, openNotice: vi.fn(), markAllRead: vi.fn() };
    const brand = { wordmark: 'MindsHub', logo: '/org.png' };
    const { container, rerender } = render(<Sidebar {...baseProps} collapsed onToggleCollapsed={onToggleCollapsed} notices={notices} brand={brand} />);
    const rail = screen.getByRole('navigation', { name: 'Navigation' });
    expect(container.querySelector('.sidebar-rail__brand-logo img')).toHaveAttribute('src', '/org.png');
    fireEvent.click(within(rail).getByRole('button', { name: 'Expand sidebar' }));
    expect(onToggleCollapsed).toHaveBeenCalledOnce();

    const inbox = within(rail).getByRole('button', { name: 'Notifications, 3 unread' });
    expect(inbox).toHaveTextContent('3');
    fireEvent.click(inbox);
    expect(showList).toHaveBeenCalledOnce();
    expect(screen.getByText('No notifications')).toBeInTheDocument();

    // The org's square icon, when it set one, tops the rail rather than its
    // wide logo.
    rerender(<Sidebar {...baseProps} collapsed onToggleCollapsed={onToggleCollapsed} notices={notices} brand={brand} navRailIcon="/org-icon.png" />);
    expect(container.querySelector('.sidebar-rail__brand-logo img')).toHaveAttribute('src', '/org-icon.png');

    // No organization logo: the MindsHub mark. Nothing unread: no count.
    rerender(<Sidebar {...baseProps} collapsed onToggleCollapsed={onToggleCollapsed} notices={{ ...notices, unreadCount: 0 }} />);
    expect(container.querySelector('.sidebar-rail__brand-logo svg')).not.toBeNull();
    expect(within(rail).queryByRole('button', { name: /^Notifications/ })).toBeNull();
  });

  // The web shows no Cowork / Code tabs in the sidebar: New task's switch is
  // where people find Code mode there.
  it('shows no Cowork / Code tabs on the hosted web shell', () => {
    hostMock.isWeb = true;
    render(<Sidebar {...baseProps} showWorkspaceSwitch={false} />);
    expect(screen.queryByRole('button', { name: 'Cowork' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Code/ })).toBeNull();
  });

  it('shows no Code entry inside the mobile app', () => {
    hostMock.isWeb = true;
    hostMock.isMobileShell = true;
    try {
      render(<Sidebar {...baseProps} />);
      expect(screen.queryByRole('button', { name: /^Code/ })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Cowork' })).toBeNull();
    } finally {
      hostMock.isMobileShell = false;
    }
  });

  it('leaves the desktop switch without a Desktop tag', () => {
    hostMock.isWeb = false;
    render(<Sidebar {...baseProps} />);
    expect(screen.getByRole('button', { name: 'Code' })).not.toHaveTextContent('Desktop');
    expect(screen.getAllByRole('button', { name: /^Code/ })).toHaveLength(1);
  });
});

describe('Sidebar — notification bell', () => {
  const brand = { wordmark: 'MindsHub' };

  it('sits in the brand row beside search, and is absent on a server without notices', () => {
    const notices = { available: true, unreadCount: 3, notices: [] };
    const { container, rerender } = render(<Sidebar {...baseProps} brand={brand} onOpenSearch={vi.fn()} notices={notices} />);
    const bell = screen.getByRole('button', { name: 'Notifications, 3 unread' });
    expect(container.querySelector('.app-brand').contains(bell)).toBe(true);
    rerender(<Sidebar {...baseProps} brand={brand} notices={{ ...notices, available: false }} />);
    expect(screen.queryByRole('button', { name: /Notifications/ })).toBeNull();
  });

  it('gives Code its attention slot in place of the notices bell, docked or as the rail', () => {
    const notices = { available: true, unreadCount: 3, notices: [] };
    const { container, rerender } = render(<Sidebar {...baseProps} brand={brand} activeWorkspace="code" notices={notices} />);
    expect(container.querySelector('.app-brand .app-brand__attention')).not.toBeNull();
    expect(container.querySelector('.app-brand').textContent).not.toContain('3');
    rerender(<Sidebar {...baseProps} brand={brand} activeWorkspace="code" notices={notices} collapsed onToggleCollapsed={vi.fn()} />);
    expect(container.querySelector('.sidebar-rail .sidebar-rail__attention')).not.toBeNull();
  });
});

describe('Sidebar — head and brand rows', () => {
  it('heads its column with the toggle and the switch, then the brand in its own row', () => {
    hostMock.isWeb = false;
    const onToggleCollapsed = vi.fn();
    const { container } = render(<Sidebar {...baseProps} brand={{ wordmark: 'MindsHub' }} onToggleCollapsed={onToggleCollapsed} />);
    const head = container.querySelector('.app-sidebar__head');
    expect(head.closest('aside')).not.toBeNull();
    expect(head.querySelector('[role="group"][aria-label="Workspace"]')).not.toBeNull();
    const brandRow = container.querySelector('.app-brand');
    expect(head.nextElementSibling).toBe(brandRow);
    expect(brandRow).toHaveTextContent('MindsHub');
    fireEvent.click(within(head).getByRole('button', { name: 'Collapse sidebar' }));
    expect(onToggleCollapsed).toHaveBeenCalledOnce();
  });

  it('starts a task from a plain row, and opens search from the brand row', () => {
    hostMock.isWeb = false;
    const onNewTask = vi.fn();
    const onOpenSearch = vi.fn();
    const { container } = render(<Sidebar {...baseProps} brand={{ wordmark: 'MindsHub' }} onNewTask={onNewTask} onOpenSearch={onOpenSearch} />);
    const newTask = screen.getByRole('button', { name: /^New task/ });
    expect(newTask).toHaveClass('nav-item');
    expect(newTask).not.toHaveClass('btn');
    fireEvent.click(newTask);
    expect(onNewTask).toHaveBeenCalledOnce();
    const search = screen.getByRole('button', { name: 'Search' });
    expect(container.querySelector('.app-brand').contains(search)).toBe(true);
    fireEvent.click(search);
    expect(onOpenSearch).toHaveBeenCalledOnce();
  });

  it('as a drawer, closes from the head row instead of collapsing', () => {
    hostMock.isWeb = true;
    const onToggleCollapsed = vi.fn();
    render(<Sidebar {...baseProps} popout onToggleCollapsed={onToggleCollapsed} />);
    expect(screen.queryByRole('button', { name: 'Collapse sidebar' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close sidebar' }));
    expect(onToggleCollapsed).toHaveBeenCalledOnce();
  });

  it('keeps display settings on the rail too', () => {
    hostMock.isWeb = true;
    const onClick = vi.fn();
    render(<Sidebar {...baseProps} collapsed onToggleCollapsed={vi.fn()} displayToggle={{ label: 'Display settings', icon: null, onClick }} />);
    const rail = screen.getByRole('navigation', { name: 'Navigation' });
    fireEvent.click(within(rail).getByRole('button', { name: 'Display settings' }));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('docks display settings in the footer when enabled', () => {
    hostMock.isWeb = true;
    const onClick = vi.fn();
    const { rerender } = render(<Sidebar {...baseProps} />);
    expect(screen.queryByRole('button', { name: 'Display settings' })).toBeNull();
    rerender(<Sidebar {...baseProps} displayToggle={{ label: 'Display settings', icon: null, onClick }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Display settings' }));
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe('Sidebar — Channels has no standalone entry on either platform (ENG-932)', () => {
  // ENG-720 gave web a standalone Channels row *because* the web shell hid
  // Settings entirely, and Channels lives under Settings. ENG-932 makes
  // Settings reachable on web, so the workaround is removed — shipping both
  // would leave web with two ways in and desktop with one.
  beforeEach(() => {
    hostMock.isWeb = true;
  });

  it('does not render a standalone Channels nav item in the web build', () => {
    hostMock.isWeb = true;
    render(<Sidebar {...baseProps} />);
    expect(screen.queryByRole('button', { name: 'Channels' })).toBeNull();
  });

  it('does not render one in the Electron build either (reachable via Settings)', () => {
    hostMock.isWeb = false;
    render(<Sidebar {...baseProps} />);
    expect(screen.queryByRole('button', { name: 'Channels' })).toBeNull();
  });
});

describe('Sidebar — Settings is reachable on web (ENG-932)', () => {
  // The web shell hid the whole Settings entry point, which also hid the
  // reasoning-effort control — the only user-side workaround for a turn that
  // burns its entire output budget and returns nothing (ENG-1042). A hosted
  // user hitting that had no recourse at all.
  it('renders a Settings button in the web build', () => {
    hostMock.isWeb = true;
    render(<Sidebar {...baseProps} />);
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
  });

  it('opens general settings (not forced to a specific section)', () => {
    // Was: forced straight to 'settings:agent'. The Agent section (where
    // reasoning effort lives) is still one click away via Settings' own
    // nav — this button is just a general entry point now, not an
    // Agent-specific shortcut.
    const onNavigate = vi.fn();
    hostMock.isWeb = true;
    render(<Sidebar {...baseProps} onNavigate={onNavigate} />);
    screen.getByRole('button', { name: 'Settings' }).click();
    expect(onNavigate).toHaveBeenCalledWith('settings');
  });

  it('still renders Settings on Electron when the server is healthy', () => {
    hostMock.isWeb = false;
    render(<Sidebar {...baseProps} serverOnline />);
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
  });

  it('keeps the backend status pill Electron-only when the server is down', () => {
    // The pill reports on a locally-controllable server, which web does not
    // have — but its absence must not take Settings down with it.
    hostMock.isWeb = true;
    render(<Sidebar {...baseProps} serverOnline={false} />);
    expect(screen.queryByRole('button', { name: /Backend status/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
  });
});

describe('Sidebar — the single update banner (consolidated, shell-first)', () => {
  beforeEach(() => {
    hostMock.isWeb = false;
  });

  // Which-banner-wins is covered in update-banner.test.ts; these assert the
  // sidebar renders one banner and wires its action/dismiss to the callback.
  const bannerFor = ({ ota = null, shellAuto = null, shellManual = null }) => deriveUpdateBanner(
    coordinateUpdates({
      ...EMPTY_UPDATE_INPUT,
      ...legacyOtaInput(ota),
      shell: shellAuto ? { mode: 'auto', channel: 'prod', currentVersion: '1.0.0', ...shellAuto } : null,
      shellManual: shellManual ? { version: shellManual.version } : null,
    }),
    { debInstaller: !!shellManual?.debInstaller },
  );

  it('renders the OTA "Update ready" (restart) banner and fires reload', () => {
    const onUpdateAction = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        serverOnline
        updateBanner={bannerFor({ ota: { phase: 'available', version: '1.2.3' } })}
        onUpdateAction={onUpdateAction}
      />
    );
    const btn = screen.getByRole('button', { name: /Update ready/ });
    expect(screen.queryByRole('button', { name: /New version available/ })).toBeNull();
    fireEvent.click(btn);
    expect(onUpdateAction).toHaveBeenCalledWith('reload');
  });

  it('renders the dismissible manual installer notice and fires download + dismiss', () => {
    const onUpdateAction = vi.fn();
    const onDismissUpdate = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        serverOnline
        updateBanner={bannerFor({ shellManual: { version: '2.0.0' } })}
        onUpdateAction={onUpdateAction}
        onDismissUpdate={onDismissUpdate}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /New version available/ }));
    expect(onUpdateAction).toHaveBeenCalledWith('open-download-page');
    fireEvent.click(screen.getByRole('button', { name: /Dismiss update notice/ }));
    expect(onDismissUpdate).toHaveBeenCalledTimes(1);
  });

  it('names apt in the manual notice hint on linux, narrowed to the offered version', async () => {
    render(
      <Sidebar
        {...baseProps}
        serverOnline
        updateBanner={bannerFor({ shellManual: { version: '2.0.0', debInstaller: true } })}
        onUpdateAction={vi.fn()}
        onDismissUpdate={vi.fn()}
      />
    );
    await userEvent.hover(screen.getByRole('button', { name: /New version available/ }));
    expect(await screen.findByText(/run sudo apt install \.\/mindshub-cowork-2\.0\.0\*\.deb from the directory you downloaded it to/)).toBeInTheDocument();
  });

  it('keeps the "open it" hint off linux', async () => {
    render(
      <Sidebar
        {...baseProps}
        serverOnline
        updateBanner={bannerFor({ shellManual: { version: '2.0.0', debInstaller: false } })}
        onUpdateAction={vi.fn()}
        onDismissUpdate={vi.fn()}
      />
    );
    await userEvent.hover(screen.getByRole('button', { name: /New version available/ }));
    expect(await screen.findByText(/open it to update/)).toBeInTheDocument();
  });

  it('shows exactly one banner (shell-first) when OTA and a shell update both pend', () => {
    render(
      <Sidebar
        {...baseProps}
        serverOnline
        updateBanner={bannerFor({
          ota: { phase: 'available', version: '1.2.3' },
          shellAuto: { phase: 'ready-to-install' },
        })}
        onUpdateAction={vi.fn()}
      />
    );
    // Both ready banners read "Update ready"; the shell's says "Restart now".
    const pills = screen.getAllByRole('button', { name: /Update ready/ });
    expect(pills).toHaveLength(1);
    expect(pills[0]).toHaveTextContent(/Restart now/);
    expect(pills[0]).not.toHaveTextContent('1.2.3');
  });

  it('surfaces a labelled retry when an OTA apply failed (does not go silent)', () => {
    const onUpdateAction = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        serverOnline
        updateBanner={bannerFor({ ota: { phase: 'error', version: '1.2.3' } })}
        onUpdateAction={onUpdateAction}
      />
    );
    const retry = screen.getByRole('button', { name: /Update failed/ });
    expect(retry).toHaveTextContent(/Try again/);
    fireEvent.click(retry);
    expect(onUpdateAction).toHaveBeenCalledWith('reload');
  });

  it('renders the shell auto-update ready banner and fires relaunch', () => {
    const onUpdateAction = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        serverOnline
        updateBanner={bannerFor({ shellAuto: { phase: 'ready-to-install' } })}
        onUpdateAction={onUpdateAction}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Update ready.*Restart now/ }));
    expect(onUpdateAction).toHaveBeenCalledWith('relaunch');
  });

  it('renders an in-flight download as a disabled banner with no action', () => {
    const onUpdateAction = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        serverOnline
        updateBanner={bannerFor({ shellAuto: { phase: 'downloading', progress: { percent: 42 } } })}
        onUpdateAction={onUpdateAction}
      />
    );
    const btn = screen.getByRole('button', { name: /Downloading update/ });
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(onUpdateAction).not.toHaveBeenCalled();
  });

  it('renders no banner when nothing is pending', () => {
    render(<Sidebar {...baseProps} serverOnline updateBanner={bannerFor({})} />);
    expect(screen.queryByRole('button', { name: /Update ready|New version available|App update/ })).toBeNull();
  });
});

describe('Sidebar — footer user menu when signed in (ENG-1408)', () => {
  // Parity with the web console: a signed-in user gets the account row
  // (avatar + name · org + menu) instead of the bare Settings row. Settings
  // moves inside the menu, but the quick theme + 8-bit toggles stay in the
  // footer (ENG-1545) — restored from the menu-only placement ENG-1408 used.
  beforeEach(() => {
    getAccessTokenMock.mockResolvedValue(
      jwt({ name: 'Hazem Ahmed', email: 'hazem@example.com', active_organization: { displayName: 'MindsDB' } })
    );
  });

  afterEach(() => {
    getAccessTokenMock.mockResolvedValue(null);
  });

  it('replaces the Settings row with the account row', async () => {
    hostMock.isWeb = false;
    render(<Sidebar {...baseProps} serverOnline />);
    const row = await screen.findByRole('button', { name: /Hazem Ahmed/ });
    expect(row.textContent).toContain('MindsDB');
    expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
  });

  it('keeps the plain Settings row when signed out', async () => {
    getAccessTokenMock.mockResolvedValue(null);
    hostMock.isWeb = false;
    render(<Sidebar {...baseProps} serverOnline />);
    expect(await screen.findByRole('button', { name: 'Settings' })).toBeInTheDocument();
  });

  it('offers Settings only through the account menu', async () => {
    hostMock.isWeb = false;
    render(<Sidebar {...baseProps} serverOnline />);
    await screen.findByRole('button', { name: /Hazem Ahmed/ });
    expect(screen.queryByRole('button', { name: /Settings/ })).toBeNull();
  });

  it('keeps display settings in the footer beside the account row', async () => {
    hostMock.isWeb = false;
    const onClick = vi.fn();
    render(<Sidebar {...baseProps} serverOnline displayToggle={{ label: 'Display settings', icon: null, onClick }} />);
    await screen.findByRole('button', { name: /Hazem Ahmed/ });
    fireEvent.click(screen.getByRole('button', { name: 'Display settings' }));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('keeps the account row under the backend status pill when the server is down', async () => {
    hostMock.isWeb = false;
    render(<Sidebar {...baseProps} serverOnline={false} />);
    expect(await screen.findByRole('button', { name: /Backend status/i })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Hazem Ahmed/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Settings/ })).toBeNull();
  });

  /* ENG-5106: the voice call starts from the composer, in Send's place,
     not from the sidebar. */
  it('keeps no voice call button in the collapsed rail', async () => {
    hostMock.isWeb = false;
    render(<Sidebar {...baseProps} serverOnline collapsed onToggleCollapsed={vi.fn()} />);
    const rail = screen.getByRole('navigation', { name: 'Navigation' });
    await within(rail).findByRole('button', { name: 'Account' });
    expect(within(rail).queryByRole('button', { name: /^Call / })).toBeNull();
  });

  it('ends the collapsed rail with the account avatar instead of the cog, its menu holding Settings and Appearance (ENG-4923)', async () => {
    hostMock.isWeb = false;
    const onNavigate = vi.fn();
    const onOpenDisplaySettings = vi.fn();
    render(<Sidebar {...baseProps} serverOnline collapsed onToggleCollapsed={vi.fn()} onNavigate={onNavigate} onOpenDisplaySettings={onOpenDisplaySettings} />);
    const rail = screen.getByRole('navigation', { name: 'Navigation' });
    const avatar = await within(rail).findByRole('button', { name: 'Account' });
    expect(within(rail).queryByRole('button', { name: 'Settings' })).toBeNull();
    fireEvent.click(avatar);
    fireEvent.click(screen.getByRole('menuitem', { name: /Appearance/ }));
    expect(onOpenDisplaySettings).toHaveBeenCalledOnce();
    fireEvent.click(avatar);
    fireEvent.click(screen.getByRole('menuitem', { name: /Settings/ }));
    expect(onNavigate).toHaveBeenCalledWith('settings');
  });
});

describe('Sidebar — where the MindsHub workspace control sits', () => {
  // Two things are pinned here that the component's own tests cannot see: that
  // the control is drawn from the bottom of the rail rather than the top, and
  // that a one-workspace organization gets nothing in either shell.
  //
  // The signed-in token matters. The render site sits behind the resolved
  // account user, so a signed-out sidebar draws no control whatever the
  // threshold does, and every assertion below would pass for the wrong reason.
  const withWorkspaces = (workspaces) =>
    hubWorkspacesMock.useHubWorkspaces.mockReturnValue({
      enabled: true,
      reachable: true,
      workspaces,
      activeWorkspaceId: 'ws-default',
      switching: false,
      switchWorkspace: vi.fn(),
      refresh: vi.fn(),
    });

  const DEFAULT_WS = { id: 'ws-default', displayName: 'Default', isDefault: true, archivedAt: null, role: 'member' };
  const CLIENT_A = { id: 'ws-client-a', displayName: 'Client A', isDefault: false, archivedAt: null, role: 'manager' };

  beforeEach(() => {
    workspaceFlag.WORKSPACE_SELECTOR_ENABLED = true;
    getAccessTokenMock.mockResolvedValue(
      jwt({ name: 'Hazem Ahmed', email: 'hazem@example.com', active_organization: { displayName: 'MindsDB' } })
    );
  });

  afterEach(() => {
    workspaceFlag.WORKSPACE_SELECTOR_ENABLED = false;
    getAccessTokenMock.mockResolvedValue(null);
    // Back to the file's resting answer. Nothing below this block mentions
    // workspaces, so a leaked `mockReturnValue` would quietly hand them a
    // rendered control and they would never say why they changed.
    hubWorkspacesMock.useHubWorkspaces.mockReturnValue({
      enabled: false,
      reachable: false,
      workspaces: [],
      activeWorkspaceId: null,
      switching: false,
      switchWorkspace: vi.fn(),
      refresh: vi.fn(),
    });
  });

  it('draws nothing while the selector is switched off', async () => {
    workspaceFlag.WORKSPACE_SELECTOR_ENABLED = false;
    withWorkspaces([DEFAULT_WS, CLIENT_A]);
    const { container } = render(<Sidebar {...baseProps} serverOnline />);
    await screen.findByRole('button', { name: /Hazem Ahmed/ });

    expect(container.querySelector('[data-workspace-selector]')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Workspace:/ })).toBeNull();
  });

  it('draws it below the New task CTA, against the footer', async () => {
    hostMock.isWeb = false;
    withWorkspaces([DEFAULT_WS, CLIENT_A]);
    const { container } = render(<Sidebar {...baseProps} serverOnline />);
    await screen.findByRole('button', { name: /Hazem Ahmed/ });

    const cta = container.querySelector('.anton-sidebar__cta-wrap');
    const wrap = container.querySelector('.anton-sidebar__workspace-wrap');
    expect(wrap).toBeTruthy();
    expect(cta.compareDocumentPosition(wrap) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(wrap.nextElementSibling.className).toContain('anton-sidebar__footer');
  });

  it.each([
    ['desktop', false],
    ['web', true],
  ])('keeps keyboard focus in the footer when the workspace control disappears on %s', async (_shell, isWeb) => {
    hostMock.isWeb = isWeb;
    withWorkspaces([DEFAULT_WS, CLIENT_A]);
    const { rerender } = render(<Sidebar {...baseProps} serverOnline />);
    const trigger = await screen.findByRole('button', { name: 'Workspace: Default' });
    trigger.focus();

    withWorkspaces([DEFAULT_WS]);
    rerender(<Sidebar {...baseProps} serverOnline />);

    expect(screen.queryByRole('button', { name: /^Workspace:/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Hazem Ahmed/ })).toHaveFocus();
  });

  it.each([
    ['desktop', false],
    ['web', true],
  ])('draws nothing for a one-workspace organization on %s', async (_shell, isWeb) => {
    hostMock.isWeb = isWeb;
    withWorkspaces([DEFAULT_WS]);
    const { container } = render(<Sidebar {...baseProps} serverOnline />);
    await screen.findByRole('button', { name: /Hazem Ahmed/ });

    expect(container.querySelector('[data-workspace-selector]')).toBeNull();
    expect(screen.queryByText('Default')).toBeNull();
  });
});

describe('Sidebar — recents tell loading, empty and failed apart (ENG-2246)', () => {
  // Before this, all three rendered as an unexplained blank list: `tasks`
  // started as `[]` with no status, and a failed fetch was collapsed to `[]`
  // too. A returning user reads an empty sidebar as lost work, not as a wait.
  it('shows skeleton rows, and no empty-state copy, while loading', () => {
    render(<Sidebar {...baseProps} tasksStatus="loading" />);
    expect(screen.getByLabelText('Loading tasks')).toBeTruthy();
    expect(screen.queryByText('No tasks yet')).toBeNull();
    expect(screen.queryByText(/Couldn’t load your tasks/)).toBeNull();
  });

  it('shows the empty state only once the fetch has succeeded', () => {
    render(<Sidebar {...baseProps} tasksStatus="ready" />);
    expect(screen.getByText('No tasks yet')).toBeTruthy();
    expect(screen.queryByLabelText('Loading tasks')).toBeNull();
  });

  it('shows a distinct failure with a retry, never the empty state', () => {
    const onRetryTasks = vi.fn();
    render(<Sidebar {...baseProps} tasksStatus="failed" onRetryTasks={onRetryTasks} />);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByText('No tasks yet')).toBeNull();
    const retry = screen.getByRole('button', { name: 'Retry' });
    expect(retry).toHaveClass('btn-link');
    expect(retry).not.toHaveAttribute('style');
    fireEvent.click(retry);
    expect(onRetryTasks).toHaveBeenCalledTimes(1);
  });

  it('never claims "no tasks" to a user whose tasks are all pinned', () => {
    // recents deliberately excludes pinned items, so keying the empty state on
    // it told an all-pinned user they had nothing — with their pinned tasks
    // visible directly above.
    const t = { id: 'p1', title: 'Pinned thing', messages: [], updatedAt: '2026-09-02T10:00:00Z' };
    const pins = [{ item_type: 'conversation', item_id: 'p1' }];
    render(<Sidebar {...baseProps} tasks={[t]} pins={pins} tasksStatus="ready" />);
    expect(screen.getByText('Pinned thing')).toBeTruthy();
    expect(screen.queryByText('No tasks yet')).toBeNull();
  });

  it('shows no skeleton while loading if pinned tasks are already on screen', () => {
    const t = { id: 'p1', title: 'Pinned thing', messages: [], updatedAt: '2026-09-02T10:00:00Z' };
    const pins = [{ item_type: 'conversation', item_id: 'p1' }];
    render(<Sidebar {...baseProps} tasks={[t]} pins={pins} tasksStatus="loading" />);
    expect(screen.queryByLabelText('Loading tasks')).toBeNull();
  });

  it('never shows loading or empty copy once tasks exist', () => {
    const tasks = [{ id: 't1', title: 'Real task', messages: [], updatedAt: '2026-09-02T10:00:00Z' }];
    render(<Sidebar {...baseProps} tasks={tasks} tasksStatus="loading" />);
    expect(screen.getByText('Real task')).toBeTruthy();
    expect(screen.queryByLabelText('Loading tasks')).toBeNull();
    expect(screen.queryByText('No tasks yet')).toBeNull();
  });
});

describe('Sidebar — says why other work is missing (ENG-2169)', () => {
  // Web and desktop look the same but keep separate work, so an empty
  // task list points at the other app.
  afterEach(() => {
    getAccessTokenMock.mockResolvedValue(null);
    hostMock.isWeb = true;
  });

  it('on web, an empty task list points at the desktop app', () => {
    hostMock.isWeb = true;
    render(<Sidebar {...baseProps} tasksStatus="ready" />);
    expect(screen.getByText('No tasks yet')).toBeInTheDocument();
    expect(screen.getByText('Tasks made in the desktop app stay there.')).toBeInTheDocument();
  });

  it('on desktop, an empty task list points at the web app', () => {
    hostMock.isWeb = false;
    render(<Sidebar {...baseProps} serverOnline tasksStatus="ready" />);
    expect(screen.getByText('Tasks made in the web app stay there.')).toBeInTheDocument();
  });

  it('says nothing about the other app while loading, after a failure, or once there are tasks', () => {
    hostMock.isWeb = false;
    const { unmount } = render(<Sidebar {...baseProps} serverOnline tasksStatus="loading" />);
    expect(screen.queryByText(/stay there/)).toBeNull();
    unmount();
    const failed = render(<Sidebar {...baseProps} serverOnline tasksStatus="failed" />);
    expect(screen.queryByText(/stay there/)).toBeNull();
    failed.unmount();
    render(<Sidebar {...baseProps} serverOnline tasksStatus="ready" tasks={[{ id: 't1', title: 'Real task', messages: [] }]} />);
    expect(screen.queryByText(/stay there/)).toBeNull();
  });
});

describe('Sidebar — onboarding checklist rows', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetOnboarding();
    hostMock.isWeb = true;
  });

  it('opens Home from both rows without starting a chat', async () => {
    const onStartChat = vi.fn().mockResolvedValue(true);
    const onOpenExamples = vi.fn();
    const onOpenOwnWork = vi.fn();
    const user = userEvent.setup();
    render(<Sidebar {...baseProps} onStartChat={onStartChat} onOpenExamples={onOpenExamples} onOpenOwnWork={onOpenOwnWork} />);

    await user.click(screen.getByText('Try an example'));
    expect(onOpenExamples).toHaveBeenCalledTimes(1);

    await user.click(screen.getByText('Start with your own work'));
    expect(onOpenOwnWork).toHaveBeenCalledTimes(1);
    expect(onStartChat).not.toHaveBeenCalled();
  });
});

describe('Sidebar — running dot survives a reload (ENG-3939)', () => {
  // After Cmd+R the tasks come back without their `_streaming` placeholder,
  // which only returns once the task is opened and re-attaches. The server's
  // in-flight list is fetched at boot, so the dot must follow it too.
  const task = { id: 't1', title: 'Sleeping task', messages: [], updatedAt: '2026-11-02T10:00:00Z' };

  it('shows the running dot for a task the server lists as in flight', () => {
    render(<Sidebar {...baseProps} tasks={[task]} tasksStatus="ready" inFlightIds={new Set(['t1'])} />);
    expect(screen.getByLabelText('Active')).toBeTruthy();
  });

  it('still shows it for a task this window is streaming', () => {
    const streaming = { ...task, messages: [{ role: '_streaming' }] };
    render(<Sidebar {...baseProps} tasks={[streaming]} tasksStatus="ready" />);
    expect(screen.getByLabelText('Active')).toBeTruthy();
  });

  it('shows no dot when neither signal says the task is running', () => {
    render(<Sidebar {...baseProps} tasks={[task]} tasksStatus="ready" inFlightIds={new Set(['other'])} />);
    expect(screen.queryByLabelText('Active')).toBeNull();
  });
});

describe('Sidebar — task row titles', () => {
  const task = { id: 't1', title: 'A task title long enough to reach the end of the row', updatedAt: new Date().toISOString(), messages: [] };
  const titleOf = () => screen.getByRole('button', { name: task.title }).querySelector('.recent-row__title');

  it('fades the title out early only while the menu button floats over its end', () => {
    hostMock.isWeb = false;
    render(<Sidebar {...baseProps} tasks={[task]} tasksStatus="ready" />);
    expect(titleOf()).not.toHaveClass('is-clipped');
    fireEvent.mouseEnter(screen.getByRole('button', { name: task.title }).parentElement);
    expect(titleOf()).toHaveClass('is-clipped');
  });

  it('leaves the title alone when a timestamp already holds the row end', () => {
    hostMock.isWeb = false;
    render(<Sidebar {...baseProps} tasks={[task]} tasksStatus="ready" showCounters />);
    fireEvent.mouseEnter(screen.getByRole('button', { name: task.title }).parentElement);
    expect(titleOf()).not.toHaveClass('is-clipped');
  });
});

/* ENG-5106: the Memory & Skills group (Memories, Skills) starts
   closed, so the person's tasks get the room, and opens by itself when one
   of its pages is the one showing. Compare Models is not in it: it is an
   option of the switch under the new-task box. */
describe('Sidebar — the Memory & Skills group', () => {
  it('starts closed, and opens and closes from its heading', () => {
    // Without the top row's switch, which offers Compare too.
    render(<Sidebar {...baseProps} showWorkspaceSwitch={false} showCompare />);
    const heading = screen.getByRole('button', { name: 'Memory & Skills' });
    expect(heading).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Memories' })).toBeNull();
    fireEvent.click(heading);
    expect(heading).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Memories' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Skills' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Compare Models' })).toBeNull();
  });

  it.each(['memory', 'skills'])('starts open on its own %s page', (route) => {
    render(<Sidebar {...baseProps} showCompare activeRoute={route} />);
    expect(screen.getByRole('button', { name: 'Memory & Skills' })).toHaveAttribute('aria-expanded', 'true');
  });
});

describe('Sidebar — a schedule’s runs fold into one Recents row', () => {
  const schedules = [{
    id: 's1', title: 'Daily digest', projectId: 'p1',
    createdAt: '2026-10-01T00:00:00Z', lastResultConversationId: 'r3',
  }];
  const run = (id, day) => ({
    id, title: 'Daily digest', projectId: 'p1', projectName: 'general', messages: [],
    createdAt: `2026-10-0${day}T08:00:00Z`, updatedAt: `2026-10-0${day}T08:05:00Z`,
  });

  it('folds runs the server sent without a scheduledId', () => {
    render(
      <Sidebar
        {...baseProps}
        schedules={schedules}
        tasks={[run('r3', 4), run('r2', 3), run('r1', 2), { id: 't1', title: 'Chat', messages: [] }]}
      />
    );
    expect(screen.getAllByText('Daily digest')).toHaveLength(1);
    expect(screen.getByText('3 runs')).toBeInTheDocument();
    expect(screen.getByText('Chat')).toBeInTheDocument();
  });
});

/* ENG-5106: Recent tasks is open by default and collapsible from its
   heading, with View all beside the heading. */
describe('Sidebar — Recent tasks', () => {
  const task = { id: 't1', title: 'Quarterly review', messages: [], updatedAt: new Date().toISOString() };

  it('starts open, and collapses and opens from its heading', () => {
    render(<Sidebar {...baseProps} tasks={[task]} tasksStatus="ready" />);
    const heading = screen.getByRole('button', { name: 'Recent tasks' });
    expect(heading).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Quarterly review' })).toBeInTheDocument();
    fireEvent.click(heading);
    expect(heading).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Quarterly review' })).toBeNull();
    fireEvent.click(heading);
    expect(screen.getByRole('button', { name: 'Quarterly review' })).toBeInTheDocument();
  });

  /* View all sits beside the Recent tasks heading, as before ENG-5106:
     right after the title, outside the heading's toggle. */
  it('offers View all beside the heading, and it opens the task list', () => {
    const onNavigate = vi.fn();
    render(<Sidebar {...baseProps} tasks={[task]} tasksStatus="ready" onNavigate={onNavigate} />);
    const heading = screen.getByRole('button', { name: 'Recent tasks' });
    const viewAll = screen.getByRole('button', { name: 'View all →' });
    // Not inside the toggle, so a click on it never folds the list.
    expect(heading.contains(viewAll)).toBe(false);
    fireEvent.click(viewAll);
    expect(onNavigate).toHaveBeenCalledWith('tasks');
    expect(heading).toHaveAttribute('aria-expanded', 'true');
    // The heading still opens and closes the list.
    fireEvent.click(heading);
    expect(heading).toHaveAttribute('aria-expanded', 'false');
    // No navigation row for it any more.
    expect(screen.queryByRole('button', { name: /^All tasks and conversations/ })).toBeNull();
  });
});


// ENG-5349: the nav row reads "Artifacts"; hovering it says what lives there.
describe('the Artifacts nav row', () => {
  it('says "Documents & Artifacts" on hover in the expanded sidebar', async () => {
    render(<Sidebar {...baseProps} />);
    await userEvent.hover(screen.getByRole('button', { name: /^Artifacts/ }));
    expect(await screen.findByText('Documents & Artifacts')).toBeInTheDocument();
  });

  it('says the same on hover on the collapsed rail', async () => {
    render(<Sidebar {...baseProps} collapsed onToggleCollapsed={vi.fn()} />);
    await userEvent.hover(screen.getByRole('button', { name: 'Artifacts' }));
    expect(await screen.findByText('Documents & Artifacts')).toBeInTheDocument();
  });
});

// ENG-5349: before the first task, the collapsed rail shows only what starting
// one needs; the expanded sidebar shows everything. The rail's other icons
// play in once when the first task arrives.
describe('the sidebar on a first visit', () => {
  const railHidden = ['Projects', 'Scheduled Tasks', 'Artifacts'];

  it('keeps the expanded sidebar whole', () => {
    render(<Sidebar {...baseProps} firstRun />);
    for (const name of [...railHidden, 'Memory & Skills']) {
      expect(screen.getByRole('button', { name: new RegExp(`^${name}`) })).toBeInTheDocument();
    }
  });

  it('shows only New task and Connect Apps on the collapsed rail', () => {
    render(<Sidebar {...baseProps} firstRun collapsed onToggleCollapsed={vi.fn()} />);
    for (const name of railHidden) {
      expect(screen.queryByRole('button', { name: new RegExp(`^${name}`) })).toBeNull();
    }
    expect(screen.queryByRole('button', { name: /View all tasks/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /More/ })).toBeNull();
    expect(screen.getByRole('button', { name: /New task/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Connect Apps/ })).toBeInTheDocument();
  });

  it('plays the other rail icons in once when the first task arrives', () => {
    const props = { ...baseProps, collapsed: true, onToggleCollapsed: vi.fn() };
    const { rerender } = render(<Sidebar {...props} firstRun />);
    rerender(<Sidebar {...props} firstRun={false} />);
    const projects = screen.getByRole('button', { name: /^Projects/ });
    expect(projects.closest('.sidebar-rail__group')).toHaveClass('sidebar-rail__group--reveal');
  });

  it('does not play them in on a load that already has tasks', () => {
    render(<Sidebar {...baseProps} collapsed onToggleCollapsed={vi.fn()} />);
    const projects = screen.getByRole('button', { name: /^Projects/ });
    expect(projects.closest('.sidebar-rail__group')).not.toHaveClass('sidebar-rail__group--reveal');
  });
});

describe('Sidebar — a finished task is marked until opened', () => {
  const at = new Date().toISOString();
  const tasks = [
    { id: 'done', title: 'Carrier rates', messages: [], updatedAt: at },
    { id: 'bad', title: 'Supplier emails', messages: [], updatedAt: at },
    { id: 'run', title: 'Supply plan', messages: [], updatedAt: at },
    { id: 'seen', title: 'Vendor sheet', messages: [], updatedAt: at },
  ];
  const marks = new Map([['done', 'finished'], ['bad', 'failed'], ['run', 'finished']]);
  const rowOf = (title) => screen.getByRole('button', { name: title }).parentElement;

  it('marks finished and failed rows, and leaves running and seen rows alone', () => {
    render(<Sidebar {...baseProps} tasks={tasks} tasksStatus="ready" inFlightIds={new Set(['run'])} finishedMarks={marks} />);
    expect(within(rowOf('Carrier rates')).getByLabelText('Finished since you last opened it')).toBeInTheDocument();
    expect(within(rowOf('Supplier emails')).getByLabelText('Failed since you last opened it')).toBeInTheDocument();
    // Running wins over a stale mark: the row shows it is working.
    expect(within(rowOf('Supply plan')).queryByLabelText(/since you last opened it/)).toBeNull();
    expect(within(rowOf('Vendor sheet')).queryByLabelText(/since you last opened it/)).toBeNull();
  });

  it('shows no marks without any', () => {
    render(<Sidebar {...baseProps} tasks={tasks} tasksStatus="ready" />);
    expect(screen.queryByLabelText(/since you last opened it/)).toBeNull();
  });

  it('uses a neutral mark while the outcome is unknown, then shows the loaded outcome', () => {
    const props = { ...baseProps, tasks, tasksStatus: 'ready' };
    const { rerender } = render(<Sidebar {...props} finishedMarks={new Map([['bad', 'unseen']])} />);
    const unknown = within(rowOf('Supplier emails')).getByLabelText('Updated since you last opened it');
    expect(unknown).toHaveClass('bg-[var(--ink-3)]');
    expect(unknown).not.toHaveClass('bg-accent');
    expect(screen.queryByLabelText('Finished since you last opened it')).toBeNull();
    rerender(<Sidebar {...props} finishedMarks={new Map([['bad', 'failed']])} />);
    expect(within(rowOf('Supplier emails')).getByLabelText('Failed since you last opened it')).toHaveClass('bg-[var(--danger)]');
    expect(screen.queryByLabelText('Updated since you last opened it')).toBeNull();
  });
});

describe('Sidebar — docked footer divider (ENG-5766)', () => {
  it('draws one line between the task list and the docked footer when expanded', () => {
    const { container } = render(<Sidebar {...baseProps} />);
    const dividers = container.querySelectorAll('.sidebar-dock-divider');
    expect(dividers).toHaveLength(1);
    expect(dividers[0]).toHaveAttribute('aria-hidden', 'true');
  });

  it('leaves it out of the collapsed rail', () => {
    const { container } = render(<Sidebar {...baseProps} collapsed onToggleCollapsed={() => {}} />);
    expect(container.querySelector('.sidebar-dock-divider')).toBeNull();
  });
});
