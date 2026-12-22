import { describe, expect, it, vi } from 'vitest';
import { render, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import NoticeBell, { badgeText, useNoticeMenuItems } from './NoticeBell';

const now = new Date().toISOString();
const failed = (id, read = false) => ({
  id, kind: 'scheduled_run.failed', subject: 'Weekly digest', target: { scheduleId: 's1' }, createdAt: now, readAt: read ? now : null,
});
const notices = [
  failed('a'),
  { id: 'q', kind: 'scheduled_run.failed', subject: 'Inbox triage', target: { scheduleId: 's3', outcome: 'waiting_for_user' }, createdAt: now, readAt: null },
  failed('a2', true),
  { id: 'b', kind: 'scheduled_run.succeeded', subject: 'Inbox sweep', target: { scheduleId: 's2' }, createdAt: now, readAt: now },
  { id: 'c', kind: 'something.new', subject: 'Later kind', target: null, fallback: { summary: 'A task is waiting for approval.' }, createdAt: now, readAt: null },
];

function renderBell(props = {}) {
  const handlers = { showList: vi.fn(), openNotice: vi.fn(), markAllRead: vi.fn() };
  render(<NoticeBell available unreadCount={3} notices={notices} listStatus="ready" {...handlers} {...props} />);
  return handlers;
}

async function openPanel(user) {
  await user.click(screen.getByRole('button', { name: /Notifications/ }));
  return screen.findByRole('dialog');
}

describe('NoticeBell', () => {
  it('draws nothing on a server without notices', () => {
    const { container } = render(<NoticeBell available={false} unreadCount={3} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the unread count, and says it in the label', () => {
    renderBell();
    expect(screen.getByRole('button', { name: 'Notifications, 3 unread' })).toBeInTheDocument();
    expect(screen.getByTestId('notice-badge')).toHaveTextContent('3');
    expect(badgeText(120)).toBe('99+');
  });

  it('keeps the bell, without a badge, when everything is read', () => {
    renderBell({ unreadCount: 0 });
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeInTheDocument();
    expect(screen.queryByTestId('notice-badge')).toBeNull();
  });

  it('reads the list on opening and sorts it into sections, folding repeats', async () => {
    const user = userEvent.setup();
    const { showList } = renderBell();
    const panel = await openPanel(user);
    expect(showList).toHaveBeenCalledTimes(1);
    const sections = within(panel).getAllByRole('region');
    expect(sections.map((s) => s.getAttribute('aria-labelledby'))).toEqual([
      'notice-section-needs', 'notice-section-problems', 'notice-section-finished',
    ]);
    expect(within(sections[0]).getByRole('listitem')).toHaveTextContent('Unread: Inbox triage needs your answer');
    expect(within(sections[1]).getByRole('listitem')).toHaveTextContent('Unread: Weekly digest failed 2 times');
    const finished = within(sections[2]).getAllByRole('listitem');
    expect(finished[0]).toHaveTextContent('Inbox sweep finished a run');
    expect(finished[0]).not.toHaveTextContent('Unread');
    expect(finished[1]).toHaveTextContent('A task is waiting for approval.');
  });

  it('opens a folded problem row’s schedule with its repeats, and closes', async () => {
    const user = userEvent.setup();
    const { openNotice } = renderBell();
    await openPanel(user);
    await user.click(screen.getByRole('button', { name: 'View runs' }));
    expect(openNotice).toHaveBeenCalledWith(notices[0], [notices[0], notices[2]], { view: 'schedule' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens a question’s run, and labels a problem without a schedule as a plain open', async () => {
    const user = userEvent.setup();
    const orphan = { ...failed('o'), target: {} };
    const { openNotice } = renderBell({ notices: [notices[1], orphan] });
    await openPanel(user);
    await user.click(screen.getByRole('button', { name: 'Answer' }));
    expect(openNotice).toHaveBeenLastCalledWith(notices[1], [notices[1]], undefined);
    await openPanel(user);
    expect(screen.queryByRole('button', { name: 'View runs' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(openNotice).toHaveBeenLastCalledWith(orphan, [orphan], undefined);
  });

  it('labels each action by its row and walks the buttons with the arrow keys', async () => {
    const user = userEvent.setup();
    renderBell();
    await openPanel(user);
    const answer = screen.getByRole('button', { name: 'Answer' });
    expect(answer).toHaveAccessibleDescription(/^Unread: Inbox triage needs your answer/);
    screen.getByRole('button', { name: 'Mark all read' }).focus();
    await user.keyboard('{ArrowDown}');
    expect(answer).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('button', { name: 'Mark all read' })).toHaveFocus();
  });

  it('marks all read', async () => {
    const user = userEvent.setup();
    const { markAllRead } = renderBell();
    await openPanel(user);
    await user.click(screen.getByRole('button', { name: 'Mark all read' }));
    expect(markAllRead).toHaveBeenCalledTimes(1);
  });

  it('shows the empty state, with nothing to mark read', async () => {
    const user = userEvent.setup();
    renderBell({ notices: [], unreadCount: 0 });
    await openPanel(user);
    expect(screen.getByText('No notifications')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark all read' })).toBeDisabled();
  });

  it('says when the list could not load', async () => {
    const user = userEvent.setup();
    renderBell({ notices: [], listStatus: 'failed' });
    await openPanel(user);
    expect(screen.getByText('Couldn’t load notifications.')).toBeInTheDocument();
  });
});

describe('useNoticeMenuItems', () => {
  it('gives the rail the same folded rows under section headings', () => {
    const openNotice = vi.fn();
    const { result } = renderHook(() => useNoticeMenuItems({ unreadCount: 3, notices, listStatus: 'ready', openNotice }));
    const rows = result.current.items.filter((item) => item.onClick && item.id !== 'mark-all-read');
    expect(rows.map((r) => r.id)).toEqual(['q', 's1:failed', 's2:succeeded', 'c']);
    rows[1].onClick();
    expect(openNotice).toHaveBeenCalledWith(notices[0], [notices[0], notices[2]], { view: 'schedule' });
  });
});
