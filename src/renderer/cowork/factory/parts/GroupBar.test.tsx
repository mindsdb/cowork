import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { GroupBar, useGroupFolds, type GroupBarProps } from './GroupBar';

function bar(props: Partial<GroupBarProps> = {}) {
  return <GroupBar state="needs_you" name="Needs you" shown={1} total={3} folded={false} onToggle={vi.fn()}
    controls="needs-you-rows" {...props} />;
}

describe('GroupBar', () => {
  it('names the group and counts the rows it shows out of all of them, in words for a screen reader', () => {
    render(bar());
    const button = screen.getByRole('button', { name: 'Needs you 1 of 3 shown' });
    expect(screen.getByText('1 / 3')).toHaveClass('factory-group-bar__count');
    expect(screen.getByText('1 / 3')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('1 of 3 shown')).toHaveClass('sr-only');
    expect(button).toHaveAttribute('aria-controls', 'needs-you-rows');
    expect(button.querySelector('.factory-dot')).toHaveAttribute('data-state', 'needs_you');
  });

  it('shows the total alone when every row shows, and a screen reader hears that number too', () => {
    render(bar({ shown: 3 }));
    expect(screen.getByRole('button', { name: 'Needs you 3' })).toBeVisible();
    expect(screen.getByText('3')).toHaveClass('factory-group-bar__count');
    expect(screen.queryByText(/shown/)).toBeNull();
  });

  it('says whether the group is open', () => {
    const { rerender } = render(bar());
    expect(screen.getByRole('button')).toHaveAttribute('aria-expanded', 'true');
    rerender(bar({ folded: true }));
    expect(screen.getByRole('button')).toHaveAttribute('aria-expanded', 'false');
  });

  it('folds and unfolds on a press', async () => {
    const onToggle = vi.fn();
    render(bar({ onToggle }));
    await userEvent.click(screen.getByRole('button'));
    expect(onToggle).toHaveBeenCalledOnce();
  });
});

describe('useGroupFolds', () => {
  it('folds and unfolds each group on its own', () => {
    const { result } = renderHook(() => useGroupFolds<'needs_you' | 'working'>());
    expect(result.current.isFolded('needs_you')).toBe(false);
    act(() => result.current.toggle('needs_you'));
    expect(result.current.isFolded('needs_you')).toBe(true);
    expect(result.current.isFolded('working')).toBe(false);
    act(() => result.current.toggle('working'));
    act(() => result.current.toggle('needs_you'));
    expect(result.current.isFolded('needs_you')).toBe(false);
    expect(result.current.isFolded('working')).toBe(true);
  });
});
