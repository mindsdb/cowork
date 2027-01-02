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

const baseProps = {
  route: 'home',
  tasks: [],
  projects: [],
  scheduled: [],
  artifacts: [],
};

describe('MobileShell — header actions', () => {
  it('leaves theme switching to Settings', () => {
    render(<MobileShell {...baseProps}>content</MobileShell>);
    expect(screen.queryByRole('button', { name: /switch to (light|dark) mode/i })).toBeNull();
  });

  it('never renders a coding-mode toggle in the mobile chrome', () => {
    render(<MobileShell {...baseProps}>content</MobileShell>);
    expect(screen.queryByRole('button', { name: /coding mode/i })).toBeNull();
  });
});

describe('MobileShell — call button and recent chats', () => {
  it('puts the call button at the trailing edge after the browser', () => {
    const onClick = vi.fn();
    const onShowBrowser = vi.fn();
    render(<MobileShell {...baseProps} onShowBrowser={onShowBrowser} callShortcut={{ label: 'Call Anton', onClick }}>content</MobileShell>);
    const order = [...document.querySelectorAll('.mshell__top button')].map((b) => b.getAttribute('aria-label'));
    expect(order.slice(-2)).toEqual(['Show browser', 'Call Anton']);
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

describe('MobileShell — artifact navigation', () => {
  it.each([{ artifacts: [] }, { artifacts: [{ id: 'one' }] }])('opens the library directly with $artifacts', ({ artifacts }) => {
    const onNavigate = vi.fn();
    render(<MobileShell {...baseProps} artifacts={artifacts} onNavigate={onNavigate}>content</MobileShell>);
    fireEvent.click(screen.getByRole('button', { name: /open menu/i }));
    fireEvent.click(screen.getByRole('button', { name: /^artifacts/i }));
    expect(onNavigate).toHaveBeenCalledWith('artifacts');
    expect(screen.getByRole('button', { name: /open menu/i })).toHaveAttribute('aria-expanded', 'false');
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

it('returns from chat to its source and keeps the tab bar off the transcript', () => {
  const onNavigate = vi.fn();
  const shell = (route) => <MobileShell {...baseProps} route={route} onNavigate={onNavigate}>content</MobileShell>;
  const { rerender } = render(shell('home'));
  expect(screen.getByRole('button', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
  fireEvent.click(screen.getByRole('button', { name: 'Chats' }));
  expect(onNavigate).toHaveBeenCalledWith('tasks');
  rerender(shell('tasks'));
  expect(screen.getByRole('button', { name: 'Chats' })).toHaveAttribute('aria-current', 'page');
  rerender(shell('task'));
  expect(screen.queryByRole('navigation', { name: 'Main navigation' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(onNavigate).toHaveBeenNthCalledWith(2, 'tasks');
});

it('remembers the originating project even if the chat changes project context', () => {
  const project = { id: 'alpha', name: 'Alpha' };
  const onSelectProject = vi.fn();
  const { rerender } = render(
    <MobileShell {...baseProps} route="projects" selectedProject={project} onSelectProject={onSelectProject} />,
  );
  rerender(<MobileShell {...baseProps} route="task" selectedProject={null} onSelectProject={onSelectProject} />);
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(onSelectProject).toHaveBeenCalledWith(project);
});

it('lets a project use the whole screen and returns to the project list', () => {
  const onNavigate = vi.fn();
  render(<MobileShell {...baseProps} route="projects" selectedProject={{ id: 'a', name: 'Alpha' }} onNavigate={onNavigate} />);
  expect(screen.queryByRole('navigation', { name: 'Main navigation' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(onNavigate).toHaveBeenCalledWith('projects');
});

describe('MobileShell drawer gestures', () => {
  const point = (clientX, clientY = 200) => ({ clientX, clientY });
  const swipe = (target, from, to) => {
    fireEvent.touchStart(target, { touches: [from] });
    fireEvent.touchMove(target, { touches: [to] });
    fireEvent.touchEnd(target, { touches: [], changedTouches: [to] });
  };

  it('keeps a menu button for signed-in users', () => {
    render(<MobileShell {...baseProps} accountUser={{ name: 'Test User' }}>content</MobileShell>);
    const menu = screen.getByRole('button', { name: 'Open menu' });
    expect(menu.querySelector('svg')).toBeTruthy();
    fireEvent.click(menu);
    expect(menu).toHaveAttribute('aria-expanded', 'true');
  });

  it.each([['task', null], ['projects', { name: 'Growth' }]])('opens from %s without navigating back', (route, selectedProject) => {
    const onNavigate = vi.fn();
    render(<MobileShell {...baseProps} route={route} selectedProject={selectedProject} onNavigate={onNavigate}>content</MobileShell>);
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
    swipe(screen.getByText('content'), point(16), point(130, 210));
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('ignores vertical scrolls, short or interior swipes, canceled touches, and editors', () => {
    render(<MobileShell {...baseProps}><div>content</div><textarea /></MobileShell>);
    const body = screen.getByText('content');
    swipe(body, point(8), point(105, 340));
    swipe(body, point(8), point(39));
    swipe(body, point(90), point(210));
    swipe(screen.getByRole('textbox'), point(8), point(180));
    fireEvent.touchStart(body, { touches: [point(8)] });
    fireEvent.touchCancel(body);
    fireEvent.touchEnd(body, { touches: [], changedTouches: [point(180)] });
    expect(screen.getByRole('button', { name: 'Open menu' })).toHaveAttribute('aria-expanded', 'false');
  });
});

// ENG-5491: opening the menu refreshes its chats in the background.
it('asks for a fresh task list each time the menu opens', async () => {
  const onPeekTasks = vi.fn();
  render(<MobileShell {...baseProps} onPeekTasks={onPeekTasks}>content</MobileShell>);
  expect(onPeekTasks).not.toHaveBeenCalled();
  await act(async () => { screen.getByRole('button', { name: /open menu/i }).click(); });
  expect(onPeekTasks).toHaveBeenCalledTimes(1);
});
