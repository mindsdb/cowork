import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  });

  /* The tip names the keys once a narrow bar draws the field as its magnifier
     alone; a native title would add the browser's tip over it. */
  it('shows the Search tip with its keys on hover and on keyboard focus, with no native title', async () => {
    vi.spyOn(host, 'isMac').mockReturnValue(true);
    render(<SearchField query="" onOpen={() => {}} />);
    const field = screen.getByRole('button', { name: 'Search' });
    expect(field).not.toHaveAttribute('title');
    expect(screen.queryByText('Search (⌘K)')).toBeNull();
    await userEvent.hover(field);
    await waitFor(() => expect(screen.getByText('Search (⌘K)')).toBeInTheDocument());
    await userEvent.unhover(field);
    await waitFor(() => expect(screen.queryByText('Search (⌘K)')).toBeNull());
    await userEvent.tab();
    expect(field).toHaveFocus();
    await waitFor(() => expect(screen.getByText('Search (⌘K)')).toBeInTheDocument());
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
