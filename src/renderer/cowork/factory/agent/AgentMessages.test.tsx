import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FACTORY_MAIL_DELIVERY_TEXT } from '../../../../shared/factory-send-queue';
import { changeLocale } from '../../../lib/i18n';
import { deliverFactoryMail } from '../../../platform/host';
import { readFactoryRoute } from '../factoryRead';
import { agent, minutesAgo, NOW, snapshot } from '../inbox/inboxFixtures';
import { parseInboxSnapshot } from '../inbox/inboxModel';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { AgentMailBadge } from './AgentMailBadge';
import { AgentMessages } from './AgentMessages';

vi.mock('../factoryRead', () => ({ readFactoryRoute: vi.fn() }));
vi.mock('../../../platform/host', async actual => ({
  ...await actual<typeof import('../../../platform/host')>(), deliverFactoryMail: vi.fn(),
}));
const read = vi.mocked(readFactoryRoute);
const send = vi.mocked(deliverFactoryMail);
const props = { sessionId: 'build', name: 'Build', active: true, openConversation: vi.fn() };
const message = {
  id: 'm1', from_session: 'review', from_name: 'Review', to_session: 'build', to_name: 'Build', kind: 'agent_message',
  subject: 'Retry limit?', body: '<strong>Only retry once.</strong>', created_at: '2026-12-13T03:00:00Z',
  read_at: null, announced_at: '2026-12-13T03:00:00Z', wake_blocked_reason: null, chain_id: 'c1',
};
const reply = { ...message, id: 'm2', from_session: 'build', from_name: 'Build', to_session: 'review', to_name: 'Review',
  subject: 'The plan', body: 'Read the plan.', read_at: '2026-12-13T03:01:00Z', announced_at: null };
const result = (messages: unknown[], meta: {
  revision?: string; unchanged?: boolean; next_cursor?: string | null; loop_sender?: { name: string | null } | null;
} = {}) => ({ kind: 'body' as const, body: { messages, revision: 'first', unchanged: false, next_cursor: null, loop_sender: null, ...meta } });
/* The clock time on the test runner's clock, since its time zone varies: "6:56 AM". */
const clock = (at: string) => new Date(at).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' });
afterEach(() => { vi.clearAllMocks(); });

describe('the Messages tab', () => {
  it('reads the original API 89 history when the sidecar returns no paging metadata', async () => {
    read.mockResolvedValue({ kind: 'body', body: { messages: [message] } });
    render(<AgentMessages {...props} />);
    expect(await screen.findByRole('button', { name: /From Review.*Retry limit/ })).toBeVisible();
  });

  it('shows forwarded peer mail as incoming and attributes a wake to its receiving session', async () => {
    read.mockResolvedValue(result([{ ...message, to_session: 'previous', to_name: 'Previous coordinator',
      wake_recipient: { session_id: 'build', name: 'Build' } }]));
    render(<AgentMessages {...props} />);
    expect(await screen.findByRole('button', { name: /From Review.*Retry limit.*woke Build/ })).toBeVisible();
    expect(screen.getByText('This message woke Build.')).toBeVisible();
    expect(screen.getByText(/Review.*Previous coordinator/)).toBeVisible();
  });

  it('says the woken agent answered only once the turn the wake opened has ended', async () => {
    read.mockResolvedValue(result([{ ...message, answered_at: '2026-12-13T03:02:00Z' }]));
    const { unmount } = render(<AgentMessages {...props} />);
    expect(await screen.findByText('This message woke Build, and Build answered it in its chat.')).toBeVisible();
    unmount();
    read.mockResolvedValue(result([{ ...message, answered_at: null }]));
    render(<AgentMessages {...props} />);
    expect(await screen.findByText('This message woke Build.')).toBeVisible();
    expect(screen.queryByText(/answered it in its chat/)).toBeNull();
  });

  it('names both agents, the woken one and the loop’s sender by kind, never by session name', async () => {
    const build = agent('build', null, { name: 'build-8cb51212', woken_by: 'review-8cb51212', unread_mail: 1 });
    const review = agent('review', null, { name: 'review-8cb51212', flow_agent: 'review' });
    read.mockResolvedValue(result([{ ...message, from_name: review.name, to_name: build.name },
      { ...reply, from_name: build.name, to_name: review.name }]));
    const { container } = render(<InboxSnapshotProvider value={snapshot({ sessions: [build, review] })}>
      <AgentMessages {...props} name={build.name} agent={build} /><AgentMailBadge agent={build} />
    </InboxSnapshotProvider>);
    await userEvent.click(await screen.findByRole('button', { name: /From Review.*Retry limit.*woke Build/ }));
    expect(screen.getByRole('button', { name: /To Review.*The plan/ })).toBeVisible();
    expect(screen.getByText('This message woke Build.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Open Build’s chat' })).toBeVisible();
    expect(container).not.toHaveTextContent('8cb51212');
  });

  it('reads in both directions, shows the selected body as text, and never marks a read', async () => {
    read.mockResolvedValue(result([message, reply]));
    render(<AgentMessages {...props} />);
    expect(await screen.findByRole('button', { name: /To Review.*The plan.*read by Review/ })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Open Build’s chat' }));
    expect(props.openConversation).toHaveBeenCalledOnce();
    expect(screen.queryByText('This message woke Build.')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /From Review.*Retry limit.*woke Build/ }));
    expect(screen.getByText(message.body)).toBeVisible();
    expect(screen.getByText('This message woke Build.')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Open Build’s chat' }));
    expect(props.openConversation).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledExactlyOnceWith('/factory/sessions/build/messages', expect.any(AbortSignal));
    expect(send).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('dates each message in the list and the open message by its day, with the full date and time on hover', async () => {
    /* The clock reads the fixtures' NOW, Friday, December 4, 2026, so the reply is from today and the question from Tuesday. */
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    try {
      const today = { ...reply, created_at: minutesAgo(4) };
      const tuesday = { ...message, created_at: '2026-12-01T12:00:00Z' };
      read.mockResolvedValue(result([tuesday, today]));
      render(<AgentMessages {...props} />);
      const todayTime = (await screen.findByRole('button', { name: /To Review.*The plan/ })).querySelector('time');
      const tuesdayTime = screen.getByRole('button', { name: /From Review.*Retry limit/ }).querySelector('time');
      const openTime = () => screen.getByRole('article').querySelector('time');
      expect(todayTime?.textContent).toBe('today, ' + clock(today.created_at));
      expect(todayTime).toHaveAttribute('title', expect.stringMatching(new RegExp(`^Friday, December 4, 2026(?:,| at) ${clock(today.created_at)}$`)));
      expect(tuesdayTime?.textContent).toBe('Tue, Dec 1');
      expect(tuesdayTime).toHaveAttribute('title', expect.stringMatching(new RegExp(`^Tuesday, December 1, 2026(?:,| at) ${clock(tuesday.created_at)}$`)));
      expect(openTime()?.textContent).toBe('today, ' + clock(today.created_at));
      expect(openTime()).toHaveAttribute('title', todayTime?.title);
      await userEvent.click(screen.getByRole('button', { name: /From Review.*Retry limit/ }));
      expect(openTime()?.textContent).toBe('Tue, Dec 1');
      expect(openTime()).toHaveAttribute('title', tuesdayTime?.title);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a retry on first failure, the empty state on recovery, and cached mail on a later failure', async () => {
    read.mockRejectedValueOnce(new Error()).mockResolvedValueOnce(result([])).mockRejectedValueOnce(new Error());
    const page = render(<AgentMessages {...props} />);
    expect(await screen.findByText('Couldn’t load Build’s messages.')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No messages yet.')).toBeVisible();
    page.rerender(<AgentMessages {...props} active={false} />);
    page.rerender(<AgentMessages {...props} />);
    expect(await screen.findByText(/Reconnecting… messages as of/)).toBeVisible();
    expect(screen.getByText('No messages yet.')).toBeVisible();
  });

  it('paginates older mail and refreshes receipts without replacing an unchanged head page', async () => {
    const recent = result([reply], { revision: 'r1', next_cursor: 'cursor' });
    const unchanged = result([], { revision: 'r1', next_cursor: 'cursor', unchanged: true });
    const older = { ...message, announced_at: null, subject: 'Older mail' };
    read.mockResolvedValueOnce(recent).mockResolvedValueOnce(unchanged)
      .mockResolvedValueOnce(result([older], { revision: 'r2' }))
      .mockResolvedValueOnce(unchanged).mockResolvedValueOnce(result([{ ...older, read_at: reply.read_at }], { revision: 'r3' }));
    const page = render(<AgentMessages {...props} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Load older messages' }));
    await userEvent.click(await screen.findByRole('button', { name: /From Review.*Older mail/ }));
    expect(screen.queryByRole('button', { name: 'Load older messages' })).toBeNull();
    page.rerender(<AgentMessages {...props} active={false} />);
    page.rerender(<AgentMessages {...props} />);
    expect(await screen.findByRole('button', { name: /Older mail.*read/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /To Review.*The plan/ })).toBeVisible();
    expect(read.mock.calls.map(([path]) => path)).toEqual(['', '?revision=r1', '?before=cursor',
      '?revision=r1', '?before=cursor&revision=r2'].map(query => '/factory/sessions/build/messages' + query));
  });

  it('translates an unidentified Claude session and multi-sender wake in the active locale', async () => {
    await changeLocale('es');
    try {
      read.mockResolvedValue(result([{ ...message, from_session: null, from_name: null }]));
      const row = agent('build', null, { woken_by: null, woken_by_fallback: 'agent', woken_by_others: 2 });
      render(<><AgentMessages {...props} /><AgentMailBadge agent={row} /></>);
      expect(await screen.findByRole('button', { name: /De otra sesión de Claude Code/ })).toBeVisible();
      expect(screen.getByText('Se activó por un mensaje de otro agente y 2 agentes más')).toBeVisible();
    } finally {
      await act(async () => { await changeLocale('en'); });
    }
  });

  it('names both agents of a stopped loop by kind', async () => {
    const build = agent('build', null, { name: 'build-8cb51212', unread_mail: 2, mail_badge: 'loop_stopped' });
    const review = agent('review', null, { name: 'review-8cb51212', flow_agent: 'review' });
    read.mockResolvedValue(result([message], { loop_sender: { name: review.name } }));
    render(<InboxSnapshotProvider value={snapshot({ sessions: [build, review] })}>
      <AgentMessages {...props} name={build.name} agent={build} />
    </InboxSnapshotProvider>);
    expect(await screen.findByText(/Build and Review messaged each other 3 times/)).toBeVisible();
  });

  it.each([
    ['the list names', 'build-second'], ['only an older page names', 'review'],
  ])('tells two Builds of a stopped loop apart when its sender is one %s', async (_, listed) => {
    const item = '8cb51212-0000-4000-8000-000000000012';
    const build = agent('build', item, { name: 'build-8cb51212', unread_mail: 2, mail_badge: 'loop_stopped' });
    const second = agent('build-second', item, { name: 'build-8cb51212-b' });
    const review = agent('review', item, { name: 'review-8cb51212', flow_agent: 'review' });
    const from = listed === 'review' ? review : second;
    read.mockResolvedValue(result([{ ...message, from_session: from.session_id, from_name: from.name, to_name: build.name }],
      { loop_sender: { name: second.name } }));
    render(<InboxSnapshotProvider value={snapshot({ sessions: [build, second, review] })}>
      <AgentMessages {...props} name={build.name} agent={build} />
    </InboxSnapshotProvider>);
    expect(await screen.findByText(/^Build and Build 2 messaged each other 3 times/)).toBeVisible();
    expect(screen.getByRole('button', { name: listed === 'review' ? /From Review/ : /From Build 2/ })).toBeVisible();
  });

  it('keeps the current conversation separate from a late read of another session', async () => {
    let finish!: (answer: ReturnType<typeof result>) => void;
    read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(result([]));
    const page = render(<AgentMessages key="build" {...props} />);
    page.rerender(<AgentMessages key="review" {...props} sessionId="review" name="Review" />);
    await screen.findByText('No messages yet.');
    await act(async () => { finish(result([message])); });
    expect(screen.queryByText(message.subject)).toBeNull();
  });

  it('continues the unread loop through the same manual action even when another message arrived later', async () => {
    // The loop's actual message is on an older, unloaded page.
    read.mockResolvedValue(result([{ ...message, id: 'm3', from_name: 'Coordinator', announced_at: null }],
      { next_cursor: 'older', loop_sender: { name: 'Review' } }));
    send.mockResolvedValue({ kind: 'typed', id: 'rec', state: 'next_step', agentName: 'Build' });
    const row = agent('build', null, { name: 'Build', unread_mail: 2, mail_badge: 'loop_stopped' });
    render(<AgentMessages {...props} agent={row} />);
    expect(await screen.findByText(/Build and Review messaged each other 3 times/)).toBeVisible();
    const button = screen.getByRole('button', { name: 'Continue' });
    expect(button).toHaveAccessibleDescription(FACTORY_MAIL_DELIVERY_TEXT);
    await userEvent.click(button);
    expect(send).toHaveBeenCalledExactlyOnceWith('build', 'a'.repeat(64));
    expect(await screen.findByText('Build reads it at its next step')).toBeVisible();
  });
});

describe('mail on an agent row', () => {
  it.each([['stopped', '1 message held until it resumes'], ['no_wait', '1 unread: it reads it when you start its turn']] as const)(
    'shows %s without a manual delivery', (reason, expected) => {
      render(<AgentMailBadge agent={agent('build', null, { unread_mail: 1, mail_badge: reason })} />);
      expect(screen.getByText(value => value.startsWith(expected))).toBeVisible();
      expect(screen.queryByRole('button')).toBeNull();
    });
  it('uses only the session ID for a manual rule override, and keeps failure visible for retry', async () => {
    send.mockResolvedValue({ kind: 'failed', failure: 'unavailable' });
    render(<AgentMailBadge agent={agent('build', null, { unread_mail: 1, mail_badge: 'permission_class' })} />);
    const button = screen.getByRole('button', { name: 'Deliver now' });
    expect(button).toHaveAccessibleDescription(FACTORY_MAIL_DELIVERY_TEXT);
    await userEvent.click(button);
    await waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith('build', 'a'.repeat(64)));
    expect(await screen.findByText('Couldn’t deliver the message.')).toBeVisible();
  });
  it('clears the delivery result when the reported held batch changes', async () => {
    send.mockResolvedValue({ kind: 'typed', id: 'rec', state: 'next_step', agentName: 'Build' });
    const row = agent('build', null, { name: 'Build', unread_mail: 1, mail_badge: 'permission_class' });
    const page = render(<AgentMailBadge agent={row} />);
    await userEvent.click(screen.getByRole('button', { name: 'Deliver now' }));
    await screen.findByText('Build reads it at its next step');
    page.rerender(<AgentMailBadge agent={{ ...row, mail_batch_id: 'b'.repeat(64) }} />);
    expect(screen.queryByText('Build reads it at its next step')).toBeNull();
    expect(screen.getByRole('button', { name: 'Deliver now' })).toBeEnabled();
  });
  it('accepts older rows that omit the new mail fields', () => {
    const { unread_mail, held_mail, mail_badge, woken_by, ...old } = agent('build', null);
    expect(parseInboxSnapshot({ ...snapshot(), sessions: [old] }).sessions[0]).toMatchObject({ unread_mail, held_mail, mail_badge, woken_by });
  });
  it('counts only held messages when a previously announced message is still unread', () => {
    const row = agent('build', null, { unread_mail: 3, held_mail: 1, mail_badge: 'permission_class' });
    render(<AgentMailBadge agent={parseInboxSnapshot(snapshot({ sessions: [row] })).sessions[0]} />);
    expect(screen.getByText('1 message held · a rule blocked the wake')).toBeVisible();
    expect(screen.getByText('3 unread messages')).toBeVisible();
  });
});
