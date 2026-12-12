import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { onFactoryAgentPageSelection } from '../agent/agentPage';
import { ask } from './inboxFixtures';
import { NotificationAsk } from './NotificationAsk';

it('opens only the notified opening, including across reuse of its ID and a store restore', () => {
  const first = ask('same-id', { storeEpoch: 3, opened_seq: 11, opened_at: 'first', summary: 'First ask' });
  const later = { ...first, opened_seq: 52, opened_at: 'later', summary: 'Different ask' };
  const restored = { ...first, storeEpoch: 4, summary: 'Restored ask' };
  const target = { kind: 'work-item' as const, workItemId: '00000001-0000-4000-8000-000000000001', askId: 'same-id', storeEpoch: 3 };
  const answer = vi.fn();
  const view = render(<NotificationAsk asks={[first]} answer={answer} target={{ ...target, openedSeq: 11 }} />);
  expect(screen.getByText('First ask')).toBeVisible();
  view.rerender(<NotificationAsk asks={[later]} answer={answer} target={{ ...target, openedSeq: 11 }} />);
  expect(screen.queryByText('Different ask')).toBeNull();
  view.rerender(<NotificationAsk asks={[later]} answer={answer} target={{ ...target, openedAt: 'first' }} />);
  expect(screen.queryByText('Different ask')).toBeNull();
  view.rerender(<NotificationAsk asks={[later]} answer={answer} target={{ ...target, openedAt: 'later' }} />);
  expect(screen.getByText('Different ask')).toBeVisible();
  view.rerender(<NotificationAsk asks={[restored]} answer={answer} target={{ ...target, openedSeq: 11 }} />);
  expect(screen.queryByText('Restored ask')).toBeNull();
});

it('opens a coordinator permission notification in the requesting session’s Terminal', () => {
  const permission = ask('permit', { harness: 'claude_code', session_id: 'claude-1', opened_seq: 12 });
  const target = { kind: 'coordinator' as const, projectId: 'p1', sessionId: 'claude-1', askId: 'permit', openedSeq: 12 };
  const select = vi.fn();
  const unsubscribe = onFactoryAgentPageSelection(select);
  try {
    render(<NotificationAsk asks={[permission]} answer={vi.fn()} target={target} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open Terminal' }));
    expect(select).toHaveBeenCalledExactlyOnceWith('claude-1', true);
  } finally {
    unsubscribe();
  }
});

it("names a notified coordinator's request to end by its kind, from the agent's row", () => {
  const close = ask('close-c', { kind: 'session_close', session_id: 'coordinator-1', agent_name: 'coordinator-1',
    opened_seq: 14, summary: 'End Coordinator?', answerable_in: ['inbox'] });
  const target = { kind: 'coordinator' as const, projectId: 'p1', sessionId: 'coordinator-1', askId: 'close-c', openedSeq: 14 };
  render(<NotificationAsk asks={[close]} answer={vi.fn()} target={target}
    agentRow={() => ({ name: 'coordinator-1', flow_agent: 'coordinator' })} />);
  expect(screen.getByRole('heading', { name: 'End Coordinator?' })).toBeVisible();
});
