import { useRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { host } from '../../../platform/host';
import { useCollectionShortcut } from './useCollectionShortcut';

function Collection({ enabled = true, showInput = true }) {
  const ref = useRef(null);
  useCollectionShortcut(ref, enabled);
  return showInput ? <input ref={ref} aria-label="Collection search" /> : null;
}

describe('collection search shortcut routing', () => {
  it.each(['before', 'after'])('claims Cmd/Ctrl+K when the global listener mounts %s it', (order) => {
    // App's window listener opens global search without checking defaultPrevented.
    const openGlobalSearch = vi.fn();
    const onGlobalKey = event => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') openGlobalSearch();
    };
    if (order === 'before') window.addEventListener('keydown', onGlobalKey);
    const view = render(<Collection />);
    if (order === 'after') window.addEventListener('keydown', onGlobalKey);
    try {
      for (const modifier of ['metaKey', 'ctrlKey']) {
        screen.getByRole('textbox').blur();
        expect(fireEvent.keyDown(document.body, { key: 'k', [modifier]: true })).toBe(false);
        expect(screen.getByRole('textbox')).toHaveFocus();
      }
      expect(openGlobalSearch).not.toHaveBeenCalled();
      view.unmount();
      fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
      expect(openGlobalSearch).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener('keydown', onGlobalKey);
    }
  });

  it.each([{ enabled: false }, { showInput: false }])('does not claim search when inactive: %j', props => {
    render(<Collection {...props} />);
    expect(fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })).toBe(true);
    expect(screen.queryByRole('textbox')).not.toBe(document.activeElement);
  });

  it('leaves global search available when its mounted workspace becomes hidden', () => {
    const view = render(<section><Collection /></section>);
    fireEvent.keyDown(document.body, { key: 'k', metaKey: true });
    const input = screen.getByRole('textbox');
    input.blur();
    view.rerender(<section hidden><Collection /></section>);
    expect(fireEvent.keyDown(document.body, { key: 'k', metaKey: true })).toBe(true);
    expect(input).not.toHaveFocus();
  });

  it('focuses only the visible collection when both workspaces remain mounted', () => {
    const view = render(<><section hidden><Collection /></section><section><Collection /></section></>);
    const [cowork, code] = view.container.querySelectorAll('input');
    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
    expect(code).toHaveFocus();
    view.rerender(<><section><Collection /></section><section hidden><Collection /></section></>);
    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
    expect(cowork).toHaveFocus();
  });

  it('leaves Control+K to a terminal below the page on every platform, while Command+K on a Mac still claims search', () => {
    const platform = vi.spyOn(host, 'isMac').mockReturnValue(true);
    try {
      render(<><Collection /><div className="xterm"><textarea aria-label="Shell" /></div></>);
      const search = screen.getByRole('textbox', { name: 'Collection search' });
      const shell = screen.getByRole('textbox', { name: 'Shell' });
      const shellKey = vi.fn();
      shell.addEventListener('keydown', shellKey);
      shell.focus();
      expect(fireEvent.keyDown(shell, { key: 'k', ctrlKey: true })).toBe(true);
      expect(shellKey).toHaveBeenCalledOnce();
      expect(search).not.toHaveFocus();
      expect(shell).toHaveFocus();
      expect(fireEvent.keyDown(shell, { key: 'k', metaKey: true })).toBe(false);
      expect(search).toHaveFocus();
      shell.focus();
      platform.mockReturnValue(false);
      expect(fireEvent.keyDown(shell, { key: 'k', ctrlKey: true })).toBe(true);
      expect(shell).toHaveFocus();
      expect(fireEvent.keyDown(shell, { key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true })).toBe(false);
      expect(search).toHaveFocus();
      search.blur();
      expect(fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })).toBe(false);
      expect(search).toHaveFocus();
    } finally { platform.mockRestore(); }
  });

  it.each([{ shiftKey: true }, { altKey: true }, { ctrlKey: false }])('leaves other shortcuts alone: %j', modifiers => {
    render(<Collection />);
    expect(fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true, ...modifiers })).toBe(true);
    expect(screen.getByRole('textbox')).not.toHaveFocus();
  });
});
