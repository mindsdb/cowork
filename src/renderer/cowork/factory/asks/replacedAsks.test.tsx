import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ask, minutesAgo } from '../inbox/inboxFixtures';
import { ReplacedAskNotes } from './ReplacedAskNote';
import { dropReplacedAsks, forgetReplacedAsks, recordReplacedAsk, replacementOf, REPLACED_NOTE_MS } from './replacedAsks';
import type { FactoryAsk } from './types';

const on = { kind: 'question', session_id: 'build' } as const;
const gone = ask('gone', { ...on, opened_seq: 4, opened_at: minutesAgo(9) });
const next = ask('next', { ...on, opened_seq: 7, opened_at: minutesAgo(1) });
const REPLACED = 'This ask was replaced. Answer the one below.';
const CLOSED = 'This ask closed before your answer arrived.';

beforeEach(() => { vi.useFakeTimers(); forgetReplacedAsks(); });
afterEach(() => { vi.useRealTimers(); });

const show = (asks: readonly FactoryAsk[], stood = (row: FactoryAsk) => row.session_id === 'build') =>
  render(<ReplacedAskNotes stood={stood} asks={asks} />);

describe('the note of an ask that closed before the answer arrived', () => {
  it('names the ask below while one took its place, and else says only that the ask closed', () => {
    const view = show([]);
    act(() => recordReplacedAsk({ ask: gone, closed: true }));
    expect(screen.getByRole('status')).toHaveTextContent(CLOSED);
    view.rerender(<ReplacedAskNotes stood={() => true} asks={[next]} />);
    expect(screen.getByRole('status')).toHaveTextContent(REPLACED);
  });

  it('shows only in the list the ask stood in, and waits for the next snapshot where the answer only came too late', () => {
    act(() => recordReplacedAsk({ ask: gone, closed: false }));
    const view = show([gone]);
    expect(screen.queryByRole('status')).toBeNull();
    view.rerender(<ReplacedAskNotes stood={() => true} asks={[next]} />);
    expect(screen.getByRole('status')).toHaveTextContent(REPLACED);
    view.rerender(<ReplacedAskNotes stood={() => false} asks={[next]} />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('leaves after a minute, or with the next answer to that agent', () => {
    show([next]);
    act(() => recordReplacedAsk({ ask: gone, closed: true }));
    act(() => dropReplacedAsks(ask('elsewhere', { ...on, session_id: 'review' })));
    expect(screen.getByRole('status')).toBeVisible();
    act(() => dropReplacedAsks(next));
    expect(screen.queryByRole('status')).toBeNull();
    act(() => recordReplacedAsk({ ask: gone, closed: true }));
    act(() => { vi.advanceTimersByTime(REPLACED_NOTE_MS); });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it("finds the replacement in the same agent's first later open ask of its kind", () => {
    const later = ask('later', { ...on, opened_seq: 9 });
    const others = [ask('older', { ...on, opened_seq: 2 }), ask('permission', { session_id: 'build', opened_seq: 5 }),
      ask('elsewhere', { ...on, session_id: 'review', opened_seq: 5 }), ask('answered', { ...on, opened_seq: 5, state: 'answered' })];
    expect(replacementOf(gone, [...others, later, next])).toBe(next);
    expect(replacementOf(gone, [...others, gone])).toBeNull();
  });
});
