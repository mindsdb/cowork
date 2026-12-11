import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { host } from '../../../platform/host';
import { SearchField } from './SearchField';

afterEach(() => vi.restoreAllMocks());

describe('SearchField', () => {
  it('shows the placeholder and the Cmd-K hint when no search was typed, named Search', () => {
    vi.spyOn(host, 'isMac').mockReturnValue(true);
    render(<SearchField query="" onOpen={() => {}} />);
    const field = screen.getByRole('button', { name: 'Search' });
    expect(field).toHaveTextContent(/^Search⌘K$/);
    expect(screen.getByText('⌘K').tagName).toBe('KBD');
    expect(field).toHaveAttribute('aria-keyshortcuts', 'Meta+K');
    expect(field).toHaveAttribute('title', 'Search (⌘K)');
  });

  it('shows the last search after its prefix and names it', () => {
    vi.spyOn(host, 'isMac').mockReturnValue(true);
    render(<SearchField query="sync" onOpen={() => {}} />);
    const field = screen.getByRole('button', { name: 'Search, last search: sync' });
    expect(screen.getByText('Search:')).toBeVisible();
    expect(screen.getByText('sync')).toBeVisible();
    expect(field).toHaveTextContent(/^Search: sync⌘K$/);
  });

  it('names Control and Ctrl off macOS', () => {
    vi.spyOn(host, 'isMac').mockReturnValue(false);
    render(<SearchField query="" onOpen={() => {}} />);
    const field = screen.getByRole('button', { name: 'Search' });
    expect(field).toHaveAttribute('aria-keyshortcuts', 'Control+K');
    expect(field).toHaveAttribute('title', 'Search (Ctrl+K)');
    expect(screen.getByText('Ctrl+K')).toBeVisible();
  });

  it('opens the search once for a click and once for Enter', async () => {
    const onOpen = vi.fn();
    render(<SearchField query="sync" onOpen={onOpen} />);
    const field = screen.getByRole('button', { name: 'Search, last search: sync' });
    fireEvent.click(field);
    expect(onOpen).toHaveBeenCalledOnce();
    const user = userEvent.setup();
    act(() => field.focus());
    await user.keyboard('{Enter}');
    expect(onOpen).toHaveBeenCalledTimes(2);
  });
});
