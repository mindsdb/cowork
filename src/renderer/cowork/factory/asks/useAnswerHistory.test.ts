import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ask, KEPT_QUESTION, keptAsk } from '../inbox/inboxFixtures';
import type { FactoryAsk } from './types';
import { useAnswerHistory } from './useAnswerHistory';

/* The answers route's first page, as each test sets it. */
const page = vi.hoisted(() => ({ asks: [] as unknown[] }));
vi.mock('../factoryRead', async importActual => ({
  ...await importActual<typeof import('../factoryRead')>(),
  readFactoryRoute: vi.fn(async () => ({ kind: 'body', body: { asks: page.asks, next_before: null } })),
}));

afterEach(() => { page.asks = []; });

describe("History beside a kept card", () => {
  const closed = { state: 'withdrawn', withdrawal_reason: 'Cowork restarted', closed_at: '2026-12-16T19:10:00Z' } as const;
  const original = ask('ask-question', { kind: 'question', session_id: 'b1', opened_seq: 3, ...closed,
    questions: KEPT_QUESTION.shown.shows === 'questions' ? KEPT_QUESTION.shown.questions : [] });
  const other = ask('ask-other', { session_id: 'b1', opened_seq: 2, ...closed });

  it('lists no answer for an original that an open kept card in the window copies', async () => {
    page.asks = [original, other];
    const window: FactoryAsk[] = [keptAsk('kept-1', {}, { opened_seq: 4 })];
    const view = renderHook(() => useAnswerHistory({ sessionId: 'b1' }, window));
    await waitFor(() => expect(view.result.current.status).toBe('ready'));
    expect(view.result.current.answers.map(answer => answer.ask_id)).toEqual(['ask-other']);
  });

  it('lists the closed kept card, and still no answer for its original', async () => {
    const dismissed = keptAsk('kept-1', {}, { opened_seq: 4, state: 'answered', decision: 'dismiss', closed_at: '2026-12-16T19:20:00Z' });
    page.asks = [dismissed, original, other];
    const view = renderHook(() => useAnswerHistory({ sessionId: 'b1' }, []));
    await waitFor(() => expect(view.result.current.status).toBe('ready'));
    expect(view.result.current.answers.map(answer => answer.ask_id)).toEqual(['kept-1', 'ask-other']);
  });
});
