import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { terminalPanel } from './panelState';
import { resetTerminalPanel } from './panelStateForTests';
import { terminalToggleButton, UserTerminalToggle } from './UserTerminalToggle';

beforeEach(() => {
  window.localStorage.clear();
  resetTerminalPanel({ shown: false });
});

describe('UserTerminalToggle', () => {
  it('shows and hides the Terminal under one name, with aria-pressed saying which', async () => {
    const user = userEvent.setup();
    render(<UserTerminalToggle />);
    const button = screen.getByRole('button', { name: 'Terminal (Ctrl+J)' });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    await user.click(button);
    expect(terminalPanel.get().shown).toBe(true);
    expect(screen.getByRole('button', { name: 'Terminal (Ctrl+J)' })).toBe(button);
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(window.localStorage.getItem('cowork.userTerminal.shown')).toBe('1');
    act(() => terminalPanel.hide());
    expect(button).toHaveAccessibleName('Terminal (Ctrl+J)');
    expect(button).toHaveAttribute('aria-pressed', 'false');
  });

  it("takes the footer's own button style, lit while the Terminal shows, and the rail's style on the rail", () => {
    const footer = render(<UserTerminalToggle />);
    const button = screen.getByRole('button', { name: 'Terminal (Ctrl+J)' });
    expect(button).toHaveClass('anton-sidebar__footer-btn');
    expect(button).not.toHaveClass('is-on');
    act(() => terminalPanel.show());
    expect(button).toHaveClass('is-on');
    footer.unmount();
    render(<UserTerminalToggle rail />);
    const railButton = screen.getByRole('button', { name: 'Terminal (Ctrl+J)' });
    expect(railButton).toHaveClass('icon-btn', 'sidebar-rail__btn', 'active');
    expect(railButton).not.toHaveClass('anton-sidebar__footer-btn');
  });

  it('asks the panel to take focus each time it shows', () => {
    const before = terminalPanel.get().focusRequest;
    terminalPanel.show();
    terminalPanel.hide();
    terminalPanel.toggle();
    expect(terminalPanel.get()).toEqual({ shown: true, focusRequest: before + 2 });
  });

  it('is the button the panel finds to give focus to, in the footer or on the rail', () => {
    expect(terminalToggleButton()).toBeNull();
    const footer = render(<UserTerminalToggle />);
    expect(terminalToggleButton()).toBe(screen.getByRole('button', { name: 'Terminal (Ctrl+J)' }));
    footer.unmount();
    render(<UserTerminalToggle rail />);
    expect(terminalToggleButton()).toBe(screen.getByRole('button', { name: 'Terminal (Ctrl+J)' }));
  });
});
