import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FADE_MS, FADE_OUT_MS, fadeStyle, readingMs, useFade } from './useFade';

function Message({ text, ms }) {
  const shows = useFade(text, ms);
  return shows ? <p>{text}</p> : null;
}

describe('a message that goes away on its own', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('shows for its time, then goes', () => {
    render(<Message text="Clicking New Meeting" ms={FADE_MS.status} />);
    expect(screen.getByText('Clicking New Meeting')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(FADE_MS.status - 1); });
    expect(screen.queryByText('Clicking New Meeting')).not.toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.queryByText('Clicking New Meeting')).toBeNull();
  });

  it('a newer one replaces it at once and has its own time; an old one coming back shows again', () => {
    const { rerender } = render(<Message text="A" ms={4000} />);
    act(() => { vi.advanceTimersByTime(3000); });
    rerender(<Message text="B" ms={4000} />);
    expect(screen.queryByText('A')).toBeNull();
    act(() => { vi.advanceTimersByTime(3000); });
    expect(screen.getByText('B')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.queryByText('B')).toBeNull();
    rerender(<Message text="A" ms={4000} />);
    expect(screen.getByText('A')).toBeTruthy();
  });

  it('nothing to say shows nothing; no time keeps it until it changes', () => {
    const { rerender } = render(<Message text="" ms={4000} />);
    expect(screen.queryByRole('paragraph')).toBeNull();
    rerender(<Message text="Which one?" ms={0} />);
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByText('Which one?')).toBeTruthy();
  });

  it('a longer text shows longer, within bounds, and fades over its last moment', () => {
    expect(readingMs('short')).toBe(FADE_MS.notice);
    expect(readingMs('x'.repeat(200))).toBe(12_000);
    expect(readingMs('x'.repeat(5000))).toBe(15_000);
    expect(readingMs(null, FADE_MS.read)).toBe(FADE_MS.read);
    expect(fadeStyle(4000)).toEqual({ '--fade-delay': `${4000 - FADE_OUT_MS}ms`, '--fade-ms': `${FADE_OUT_MS}ms` });
    expect(fadeStyle(100)['--fade-delay']).toBe('0ms');
  });
});
