import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SidebarResizer } from './SidebarResizer';

const shown = () => document.documentElement.style.getPropertyValue('--sidebar-w');
const divider = () => screen.getByRole('separator', { name: 'Resize sidebar' });

describe('SidebarResizer', () => {
  beforeEach(() => { localStorage.clear(); });

  it('moves with the arrow keys, stops at both ends, and is remembered', () => {
    const { unmount } = render(<SidebarResizer max={290} />);
    expect(shown()).toBe('256px');
    expect(localStorage.getItem('cowork.sidebarWidth')).toBeNull();
    fireEvent.keyDown(divider(), { key: 'ArrowRight' });
    expect(shown()).toBe('276px');
    fireEvent.keyDown(divider(), { key: 'ArrowRight' });
    expect(shown()).toBe('290px');
    unmount();
    render(<SidebarResizer max={400} />);
    expect(shown()).toBe('290px');
    for (let i = 0; i < 4; i += 1) fireEvent.keyDown(divider(), { key: 'ArrowLeft' });
    expect(shown()).toBe('240px');
    fireEvent.doubleClick(divider());
    expect(shown()).toBe('256px');
  });

  it('gives way to a panel, then takes the chosen width back', () => {
    localStorage.setItem('cowork.sidebarWidth', '380');
    const { rerender } = render(<SidebarResizer max={400} />);
    expect(shown()).toBe('380px');
    rerender(<SidebarResizer max={300} />);
    expect(shown()).toBe('300px');
    rerender(<SidebarResizer max={400} />);
    expect(shown()).toBe('380px');
  });

  it('ignores a saved width that is not a number', () => {
    localStorage.setItem('cowork.sidebarWidth', 'wide');
    render(<SidebarResizer max={400} />);
    expect(shown()).toBe('256px');
  });
});
