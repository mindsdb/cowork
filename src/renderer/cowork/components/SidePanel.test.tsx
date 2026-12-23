import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SidePanel } from './SidePanel';

const setWidth = (width: number) => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  window.dispatchEvent(new Event('resize'));
};

describe('SidePanel', () => {
  it('docks as a column where it fits, with no scrim', () => {
    setWidth(1400);
    render(<SidePanel aria-label="Review" width={420} onDismiss={vi.fn()} dismissLabel="Close review">body</SidePanel>);
    const panel = screen.getByRole('complementary', { name: 'Review' });
    expect(panel).toHaveClass('side-panel');
    expect(panel).not.toHaveClass('is-floating');
    expect(panel.style.getPropertyValue('--side-panel-w')).toBe('420px');
    expect(screen.queryByRole('button', { name: 'Close review' })).toBeNull();
  });

  it('floats below the width that fits it, and its scrim closes it', async () => {
    setWidth(1000);
    const onDismiss = vi.fn();
    render(<SidePanel aria-label="Review" floatWidth={540} onDismiss={onDismiss} dismissLabel="Close review">body</SidePanel>);
    const panel = screen.getByRole('complementary', { name: 'Review' });
    expect(panel).toHaveClass('side-panel', 'is-floating');
    expect(panel.style.getPropertyValue('--side-panel-float-w')).toBe('540px');
    await userEvent.click(screen.getByRole('button', { name: 'Close review' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('follows the caller where it says', () => {
    setWidth(1000);
    const { rerender } = render(<SidePanel aria-label="Rail" floating={false}>body</SidePanel>);
    expect(screen.getByRole('complementary', { name: 'Rail' })).not.toHaveClass('is-floating');
    setWidth(1400);
    rerender(<SidePanel aria-label="Rail" floating>body</SidePanel>);
    expect(screen.getByRole('complementary', { name: 'Rail' })).toHaveClass('is-floating');
  });
});
