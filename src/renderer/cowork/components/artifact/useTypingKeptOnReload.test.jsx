import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { useTypingKeptOnReload } from './useTypingKeptOnReload';

function Host({ ready }) {
  const frameRef = useRef(null);
  const keepTyping = useTypingKeptOnReload(frameRef, ready);
  return (
    <>
      <textarea aria-label="Reply" />
      <button type="button">Other</button>
      <button type="button" onClick={keepTyping}>Reload</button>
      <iframe ref={frameRef} title="preview" />
    </>
  );
}
// Does not move the focus, as a reload by itself does not.
const startReload = () => fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
const field = () => screen.getByLabelText('Reply');
// jsdom's frame takes focus as the page inside a real one does with focus().
const pageTakesFocus = () => act(() => {
  screen.getByTitle('preview').focus();
  vi.advanceTimersByTime(0);
});

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('useTypingKeptOnReload', () => {
  it('gives the focus back when the reloaded page takes it, until shortly after it has loaded', () => {
    const { rerender } = render(<Host ready />);
    field().focus();
    startReload();
    rerender(<Host ready={false} />);
    pageTakesFocus();
    expect(field()).toHaveFocus();
    rerender(<Host ready />);
    pageTakesFocus();
    expect(field()).toHaveFocus();
    act(() => { vi.advanceTimersByTime(2000); });
    pageTakesFocus();
    expect(screen.getByTitle('preview')).toHaveFocus();
  });

  it('lets the page have the focus when no reload is under way, or when nobody was typing', () => {
    render(<Host ready />);
    field().focus();
    pageTakesFocus();
    expect(screen.getByTitle('preview')).toHaveFocus();
    screen.getByRole('button', { name: 'Other' }).focus();
    startReload();
    pageTakesFocus();
    expect(screen.getByTitle('preview')).toHaveFocus();
  });

  it('does not hold the person in the field when they move elsewhere', () => {
    render(<Host ready />);
    field().focus();
    startReload();
    act(() => { screen.getByRole('button', { name: 'Other' }).focus(); vi.advanceTimersByTime(0); });
    expect(screen.getByRole('button', { name: 'Other' })).toHaveFocus();
  });
});
