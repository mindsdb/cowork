import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

// In-chat usage alerts live on `task.usageNotices` and render at the turn they
// happened in, which for a one-turn task is after the reply.

const hostMock = vi.hoisted(() => ({
  host: {
    isElectron: true, isMac: () => false,
    getApiOrigin: () => 'http://localhost:1', isLocalApiOrigin: () => false,
    openPath: vi.fn(), openExternal: vi.fn(),
    mindshubFinalize: vi.fn(async () => ({ ok: true })),
    mindshubLogin: vi.fn(async () => ({ ok: true })),
  },
  getAccessToken: vi.fn(async () => null),
  isElectron: true, isWeb: false,
}));
vi.mock('../../platform/host', () => hostMock);
vi.mock('../hooks/useAccountUser', () => ({ useAccountUser: () => ({ orgId: 'org-1', sub: 'u1' }) }));
const analyticsMock = vi.hoisted(() => ({ trackBillingOpened: vi.fn(), trackKeyProvisioningRefused: vi.fn() }));
vi.mock('../lib/analytics', () => analyticsMock);

import ChatView from './ChatView';

const task = (usageNotices, extraMessages = []) => ({
  id: 'conv-a',
  title: 'Weekly digest',
  status: 'idle',
  messages: [
    { role: 'user', id: 'u0', content: 'Pull last week into a digest.' },
    { role: 'assistant', id: 'a0', content: 'Done. Here is the digest.' },
    ...extraMessages,
  ],
  usageNotices,
});

describe('ChatView usage notices', () => {
  it('marks the allowance running out with one quiet line after the reply, not a card', () => {
    render(<ChatView task={task([{ kind: 'free_used', resetsAt: '2099-09-11T12:00:00Z', createdAt: '2099-08-28T10:00:00Z' }])} />);
    // Anchored at both ends, so dropping resetsAt (which would degrade the
    // clause to nothing) fails here rather than passing on a prefix match.
    const line = screen.getByText(/^Free allowance used up · now using your balance until Sep 1[12], 12:00 PM$/);
    const reply = screen.getByText('Done. Here is the digest.');
    expect(reply.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('marks the allowance running low with one quiet line after the reply, not a card', () => {
    render(<ChatView task={task([{ kind: 'free_low', fractionLeft: 0.124, resetsAt: '2099-09-11T12:00:00Z', createdAt: '2099-08-28T10:00:00Z' }])} />);
    const line = screen.getByText(/^Free allowance 12% left · more available at Sep 1[12], 12:00 PM$/);
    const reply = screen.getByText('Done. Here is the digest.');
    expect(reply.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText('Free allowance running low')).toBeNull();
  });

  it('drops the reset clause when there is no reset time', () => {
    render(<ChatView task={task([
      { kind: 'free_low', fractionLeft: 0.124, createdAt: '2099-08-28T10:00:00Z', anchorId: 'u0' },
      { kind: 'free_used', createdAt: '2099-08-28T10:00:00Z', anchorId: 'u0' },
    ])} />);
    expect(screen.getByText(/^Free allowance 12% left$/)).toBeInTheDocument();
    expect(screen.getByText(/^Free allowance used up · now using your balance$/)).toBeInTheDocument();
  });

  // Most people who reach billing from a chat notice never click the composer
  // bar, so the line keeps its own link, and the click says which notice it was.
  it('keeps a View usage link on the line and records which notice was clicked', () => {
    analyticsMock.trackBillingOpened.mockClear();
    render(<ChatView task={task([{ kind: 'free_low', fractionLeft: 0.124, resetsAt: '2099-09-11T12:00:00Z', createdAt: '2099-08-28T10:00:00Z' }])} />);
    fireEvent.click(screen.getByRole('button', { name: 'View usage' }));
    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith('usage_alert', undefined, 'free_low');
    expect(hostMock.host.openExternal).toHaveBeenCalled();
  });

  it('renders the auto top up failure with both actions', () => {
    render(<ChatView task={task([{ kind: 'auto_top_up_failed', createdAt: '2099-08-28T10:00:00Z' }])} />);
    expect(screen.getByText('Auto top up failed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add funds' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Update payment method' })).toBeInTheDocument();
  });

  it("opens the auto top up failure's Add funds for this session's organization (ENG-4333)", () => {
    hostMock.host.openExternal.mockClear();
    render(<ChatView task={task([{ kind: 'auto_top_up_failed', createdAt: '2099-08-28T10:00:00Z' }])} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add funds' }));
    const opened = new URL(hostMock.host.openExternal.mock.calls[0][0]);
    expect(opened.searchParams.get('organization')).toBe('org-1');
    expect(opened.searchParams.get('subject')).toBe('u1');
  });

  it('inside the mobile app, shows the allowance change and hides the payment failure', () => {
    hostMock.host.isMobileShell = true;
    try {
      render(<ChatView task={task([
        { kind: 'free_low', fractionLeft: 0.124, resetsAt: '2099-09-11T12:00:00Z', createdAt: '2099-08-28T10:00:00Z' },
        { kind: 'auto_top_up_failed', createdAt: '2099-08-28T10:01:00Z' },
      ])} />);
      expect(screen.queryByText('Auto top up failed')).toBeNull();
      expect(screen.getByText(/Free allowance 12% left/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'View usage' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Add funds' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Update payment method' })).toBeNull();
    } finally {
      hostMock.host.isMobileShell = false;
    }
  });

  it('says the wallet pays only if balance use is on when the setting is unknown (ENG-4707)', () => {
    render(<ChatView task={task([
      { kind: 'window_exhausted', window: '7d', onWallet: true, walletIfOn: true, resetsAt: '2099-09-11T12:00:00Z', createdAt: '2099-08-28T10:01:00Z' },
      { kind: 'window_exhausted', window: '5h', onWallet: true, resetsAt: '2099-09-11T12:00:00Z', createdAt: '2099-08-28T10:02:00Z' },
    ])} />);
    expect(screen.getByText('Weekly limit used up · your balance pays at API rates if balance use is on in Billing')).toBeInTheDocument();
    expect(screen.getByText('Session limit used up · now using your balance at API rates')).toBeInTheDocument();
  });

  it('inside the mobile app, shows a plan window running low or pausing the task, but not one that put the task on the wallet', () => {
    hostMock.host.isMobileShell = true;
    try {
      render(<ChatView task={task([
        { kind: 'window_low', window: '5h', percentUsed: 82, resetsAt: '2099-09-11T12:00:00Z', createdAt: '2099-08-28T10:00:00Z' },
        { kind: 'window_exhausted', window: '7d', onWallet: true, resetsAt: '2099-09-11T12:00:00Z', createdAt: '2099-08-28T10:01:00Z' },
        { kind: 'window_exhausted', window: '5h', onWallet: false, resetsAt: '2099-09-11T12:00:00Z', createdAt: '2099-08-28T10:02:00Z' },
      ])} />);
      expect(screen.getByText(/^18% of your session limit left · more available at /)).toBeInTheDocument();
      expect(screen.getByText(/^Session limit used up · paused until Sep 1[12], 12:00 PM$/)).toBeInTheDocument();
      expect(screen.queryByText(/Weekly limit used up/)).toBeNull();
      expect(screen.queryByText(/wallet|balance/i)).toBeNull();
      expect(screen.queryByRole('button', { name: 'View usage' })).toBeNull();
    } finally {
      hostMock.host.isMobileShell = false;
    }
  });

  it('names the session and weekly limits in every plan window line, with or without a time', () => {
    render(<ChatView task={task([
      { kind: 'window_low', window: '7d', percentUsed: 82, resetsAt: null, createdAt: '2099-08-28T10:00:00Z' },
      { kind: 'window_exhausted', window: '5h', onWallet: false, resetsAt: null, createdAt: '2099-08-28T10:01:00Z' },
      { kind: 'window_exhausted', window: '7d', onWallet: true, resetsAt: '2099-09-11T12:00:00Z', createdAt: '2099-08-28T10:02:00Z' },
    ])} />);
    expect(screen.getByText('18% of your weekly limit left')).toBeInTheDocument();
    expect(screen.getByText('Session limit used up')).toBeInTheDocument();
    expect(screen.getByText('Weekly limit used up · now using your balance at API rates')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/allowance/i);
  });

  // The cards used to be appended after every turn, so after a top-up a
  // "running low" card sat below the newer messages.
  it('leaves a notice at the turn it happened in when the conversation continues', () => {
    const notices = [{ kind: 'free_used', resetsAt: '2099-09-11T12:00:00Z', createdAt: '2099-08-28T10:00:00Z', anchorId: 'u0' }];
    const later = [
      { role: 'user', content: 'Added credits — carry on.' },
      { role: 'assistant', content: 'Picking it back up.' },
    ];
    render(<ChatView task={task(notices, later)} />);
    const card = screen.getByText(/^Free allowance used up/);
    const nextQuestion = screen.getByText('Added credits — carry on.');
    expect(card.compareDocumentPosition(nextQuestion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // The anchor is the turn, not the row, so a card never splits a question from
  // its answer.
  it('keeps the reply next to its question', () => {
    const notices = [{ kind: 'free_used', createdAt: '2099-08-28T10:00:00Z', anchorId: 'u0' }];
    render(<ChatView task={task(notices, [{ role: 'user', content: 'Added credits — carry on.' }])} />);
    const question = screen.getByText('Pull last week into a digest.');
    const reply = screen.getByText('Done. Here is the digest.');
    const card = screen.getByText(/^Free allowance used up/);
    expect(question.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(reply.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // The streaming answer is a sibling of the transcript rows, so a trailing
  // card used to render above it, then move once the turn committed.
  it('keeps a live turn\'s notice below the answer still streaming', () => {
    const notices = [{ kind: 'free_used', createdAt: '2099-08-28T10:00:00Z', anchorId: 'u1' }];
    const streaming = [
      { role: 'user', id: 'u1', content: 'One more thing.' },
      { role: '_streaming', content: 'Working on it', streamStatus: 'in_progress' },
    ];
    // Streaming text is one <span> per word, so a single node never holds the
    // whole reply. textContent concatenates in document order regardless.
    const { container } = render(<ChatView task={task(notices, streaming)} />);
    const questionIdx = container.textContent.indexOf('One more thing.');
    const replyIdx = container.textContent.indexOf('Working on it');
    const cardIdx = container.textContent.indexOf('Free allowance used up');
    expect(replyIdx).toBeGreaterThan(questionIdx);
    expect(cardIdx).toBeGreaterThan(replyIdx);
  });

  it('renders nothing extra when there are no notices', () => {
    render(<ChatView task={task(undefined)} />);
    expect(screen.queryByText('Free monthly tokens used')).toBeNull();
  });

  it('does not show an older turn\'s alert at the bottom when that turn is not loaded', () => {
    // After a delete resync only the newest page is loaded; the alert belongs
    // to a turn further back and must not read as one about the latest reply.
    render(<ChatView task={task([
      { kind: 'auto_top_up_failed', createdAt: '2099-08-28T10:00:00Z', anchorId: 'u-older' },
      { kind: 'free_used', resetsAt: '2099-09-11T12:00:00Z', createdAt: '2099-08-28T10:00:00Z', anchorId: 'u0' },
    ])} />);
    expect(screen.queryByText('Auto top up failed')).toBeNull();
    expect(screen.getByText(/^Free allowance used up/)).toBeInTheDocument();
  });
});
