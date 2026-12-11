import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

import MobileShell from './MobileShell';
import { HubUsageContext } from '../lib/hubUsageContext';
import { rememberLastOrg } from '../lib/orgLanding';
import { useMindsOrgs } from '../hooks/useMindsOrgs';

vi.mock('../lib/orgLanding', () => ({ rememberLastOrg: vi.fn() }));

afterEach(() => {
  useMindsOrgs.mockReset();
  rememberLastOrg.mockClear();
});

vi.mock('../hooks/useMindsOrgs', () => ({
  useMindsOrgs: vi.fn(() => ({ orgs: [] })),
}));

// The mobile chrome has no room for the desktop floating-toggle-row
// (bottom-right, over the FAB) — the theme toggle moves into the top bar,
// opposite the hamburger, and the coding-mode toggle is dropped entirely
// rather than given a second spot.

const baseProps = {
  route: 'home',
  tasks: [],
  projects: [],
  scheduled: [],
  artifacts: [],
};

describe('MobileShell — top-bar theme toggle', () => {
  it('renders a theme toggle opposite the hamburger by default', () => {
    render(<MobileShell {...baseProps}>content</MobileShell>);
    expect(screen.getByRole('button', { name: /open menu/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /switch to light mode/i })).toBeInTheDocument();
  });

  it('shows the light-mode icon label when theme is light', () => {
    render(<MobileShell {...baseProps} theme="light">content</MobileShell>);
    expect(screen.getByRole('button', { name: /switch to dark mode/i })).toBeInTheDocument();
  });

  it('calls onToggleTheme when tapped', () => {
    const onToggleTheme = vi.fn();
    render(<MobileShell {...baseProps} theme="dark" onToggleTheme={onToggleTheme}>content</MobileShell>);
    screen.getByRole('button', { name: /switch to light mode/i }).click();
    expect(onToggleTheme).toHaveBeenCalledTimes(1);
  });

  it('falls back to a plain spacer (no toggle) when showThemeToggle is false', () => {
    render(<MobileShell {...baseProps} showThemeToggle={false}>content</MobileShell>);
    expect(screen.queryByRole('button', { name: /switch to (light|dark) mode/i })).toBeNull();
  });

  it('never renders a coding-mode toggle in the mobile chrome', () => {
    render(<MobileShell {...baseProps}>content</MobileShell>);
    expect(screen.queryByRole('button', { name: /coding mode/i })).toBeNull();
  });
});

describe('MobileShell — call button and recent chats', () => {
  it('puts the browser and call buttons left of the theme toggle', () => {
    const onClick = vi.fn();
    const onShowBrowser = vi.fn();
    render(<MobileShell {...baseProps} onShowBrowser={onShowBrowser} callShortcut={{ label: 'Call Anton', onClick }}>content</MobileShell>);
    const order = [...document.querySelectorAll('.mshell__top button')].map((b) => b.getAttribute('aria-label'));
    expect(order.slice(-3)).toEqual(['Show browser', 'Call Anton', 'Switch to light mode']);
    screen.getByRole('button', { name: 'Call Anton' }).click();
    screen.getByRole('button', { name: 'Show browser' }).click();
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onShowBrowser).toHaveBeenCalledTimes(1);
  });

  it('lists the 4 newest chats under Chat, and See all opens the rest in place', async () => {
    const tasks = Array.from({ length: 6 }, (_, i) => ({ id: `t${i}`, title: `Chat ${i}` }));
    render(<MobileShell {...baseProps} tasks={tasks}>content</MobileShell>);
    await act(async () => { screen.getByRole('button', { name: /open menu/i }).click(); });
    const chats = () => [...document.querySelectorAll('.mshell-recent-chat')];
    expect(chats().map((n) => n.textContent)).toEqual(['Chat 0', 'Chat 1', 'Chat 2', 'Chat 3']);
    await act(async () => { screen.getByRole('button', { name: 'See all 6' }).click(); });
    expect(chats()).toHaveLength(6);
    expect(screen.getByRole('button', { name: 'Show fewer' })).toHaveAttribute('aria-expanded', 'true');
  });
});

describe('MobileShell — account footer', () => {
  it('shows who is signed in and asks before logging out', async () => {
    render(<MobileShell {...baseProps} accountUser={{ email: 'jorge@mindsdb.com' }}>content</MobileShell>);
    await act(async () => { screen.getByRole('button', { name: /open menu/i }).click(); });
    expect(screen.getByText('jorge@mindsdb.com')).toBeInTheDocument();
    await act(async () => { screen.getByRole('button', { name: 'Log out' }).click(); });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('shows what is left of the plan above the account, and Manage opens Settings → Usage', async () => {
    const onNavigate = vi.fn();
    const usage = {
      reachable: true,
      balance: { usd: 4, canConsume: true, alert: '' },
      autoTopUp: { enabled: false, status: 'ok' },
      plan: { tier: 'plus', status: 'active', windows: [{ window: '5h', percentUsed: 30, resetsAt: null }, { window: '7d', percentUsed: 10, resetsAt: null }] },
    };
    render(
      <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud' }}>
        <MobileShell {...baseProps} onNavigate={onNavigate} accountUser={{ email: 'jorge@mindsdb.com' }}>content</MobileShell>
      </HubUsageContext.Provider>,
    );
    await act(async () => { screen.getByRole('button', { name: /open menu/i }).click(); });
    await act(async () => { screen.getByRole('button', { name: /Usage: Session limit · 70% left/ }).click(); });
    await act(async () => { screen.getByRole('button', { name: 'Manage' }).click(); });
    expect(onNavigate).toHaveBeenCalledWith('settings:usage');
  });

  it('lets a member select another organization and reports a refused switch', async () => {
    const orgs = [{ id: 'one', name: 'First team' }, { id: 'two', name: 'Second team' }];
    const switchOrg = vi.fn().mockResolvedValue({ ok: false, error: 'Switch refused' });
    useMindsOrgs.mockReturnValue({ orgs, activeOrg: orgs[0], switchOrg });
    render(<MobileShell {...baseProps} accountUser={{ sub: 'member' }}>content</MobileShell>);
    fireEvent.click(screen.getByRole('button', { name: /open menu/i }));
    const picker = screen.getByRole('combobox', { name: /organization/i });
    expect(picker).toHaveValue('one');
    fireEvent.change(picker, { target: { value: 'two' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('Switch refused');
    expect(switchOrg).toHaveBeenCalledWith('two');
    expect(picker).toHaveValue('one');
  });

  it('remembers the selected organization after the switch succeeds', async () => {
    const orgs = [{ id: 'one', name: 'First team' }, { id: 'two', name: 'Second team' }];
    const switchOrg = vi.fn().mockResolvedValue({ ok: true });
    useMindsOrgs.mockReturnValue({ orgs, activeOrg: orgs[0], switchOrg });
    render(<MobileShell {...baseProps} accountUser={{ sub: 'member' }}>content</MobileShell>);
    fireEvent.click(screen.getByRole('button', { name: /open menu/i }));
    await act(async () => {
      fireEvent.change(screen.getByRole('combobox', { name: /organization/i }), { target: { value: 'two' } });
    });
    expect(rememberLastOrg).toHaveBeenCalledWith('member', 'two');
  });

  it('has no footer when nobody is signed in', () => {
    render(<MobileShell {...baseProps}>content</MobileShell>);
    expect(screen.queryByRole('button', { name: 'Log out' })).toBeNull();
  });
});

it('opens the schedules page from an empty mobile drawer', async () => {
  const onNavigate = vi.fn();
  render(<MobileShell {...baseProps} onNavigate={onNavigate}>content</MobileShell>);
  await act(async () => { screen.getByRole('button', { name: /open menu/i }).click(); });
  await act(async () => { screen.getByRole('button', { name: 'Scheduled Tasks' }).click(); });
  expect(screen.getByText('No scheduled tasks.')).toBeInTheDocument();
  await act(async () => { screen.getByRole('button', { name: 'All scheduled tasks' }).click(); });
  expect(onNavigate).toHaveBeenCalledWith('scheduled');
});

// Home already is the new-task screen, so the [+] menu there offers only
// New project (ENG-5259). Elsewhere New task still leads somewhere.
describe('MobileShell — [+] create menu', () => {
  it('offers only New project on Home', () => {
    const onNewProject = vi.fn();
    render(<MobileShell {...baseProps} route="home" onNewProject={onNewProject}>content</MobileShell>);
    screen.getByRole('button', { name: 'Create new' }).click();
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['New project']);
    screen.getByRole('menuitem', { name: 'New project' }).click();
    expect(onNewProject).toHaveBeenCalledTimes(1);
  });

  it('keeps New task on the projects page, in the open project', () => {
    const onNewTaskInProject = vi.fn();
    const project = { id: 'p1', name: 'Acme' };
    render(
      <MobileShell {...baseProps} route="projects" selectedProject={project} onNewTaskInProject={onNewTaskInProject}>
        content
      </MobileShell>,
    );
    screen.getByRole('button', { name: 'Create new' }).click();
    const items = screen.getAllByRole('menuitem').map((item) => item.textContent);
    expect(items).toEqual(['New taskin Acme', 'New project']);
    screen.getByRole('menuitem', { name: /New task/ }).click();
    expect(onNewTaskInProject).toHaveBeenCalledWith(project);
  });

  it('keeps New task on the scheduled page', () => {
    const onNewTask = vi.fn();
    render(<MobileShell {...baseProps} route="scheduled" onNewTask={onNewTask}>content</MobileShell>);
    screen.getByRole('button', { name: 'Create new' }).click();
    screen.getByRole('menuitem', { name: 'New task' }).click();
    expect(onNewTask).toHaveBeenCalledTimes(1);
  });
});
