import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Folder } from 'lucide-react';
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

  it('groups the digits of a filtered count, as the total and the pills do', () => {
    render(bar({ shown: 1250, total: 4504 }));
    expect(screen.getByRole('button', { name: 'Needs you 1,250 of 4,504 shown' })).toBeVisible();
    expect(screen.getByText('1,250 / 4,504')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('1,250 of 4,504 shown')).toHaveClass('sr-only');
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

describe('GroupBar with a link', () => {
  function linked(props: Partial<GroupBarProps> = {}) {
    return bar({ name: 'Fix login', shown: 2, total: 2, link: { onOpen: vi.fn(), label: 'Open the work item Fix login' }, ...props });
  }

  it('makes the name and its arrow one button that opens the target, apart from the caret', async () => {
    const onToggle = vi.fn();
    const onOpen = vi.fn();
    render(linked({ onToggle, link: { onOpen, label: 'Open the work item Fix login' } }));
    const open = screen.getByRole('button', { name: 'Open the work item Fix login' });
    expect(open).toHaveTextContent('Fix login');
    expect(open.querySelector('.factory-group-bar__arrow')).not.toBeNull();
    await userEvent.click(open);
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('folds only from the caret, which says whether the group is open and names the rows it holds', async () => {
    const onToggle = vi.fn();
    const onOpen = vi.fn();
    const { rerender } = render(linked({ onToggle, link: { onOpen, label: 'Open the work item Fix login' } }));
    const fold = screen.getByRole('button', { name: 'Fix login 2' });
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    expect(fold).toHaveAttribute('aria-controls', 'needs-you-rows');
    expect(fold).not.toHaveTextContent('Fix login');
    await userEvent.click(fold);
    expect(onToggle).toHaveBeenCalledOnce();
    expect(onOpen).not.toHaveBeenCalled();
    rerender(linked({ folded: true }));
    expect(screen.getByRole('button', { name: 'Fix login 2' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('names the caret for the group and its count, as an unlinked bar is named', () => {
    const { rerender } = render(linked({ shown: 1, total: 2 }));
    expect(screen.getByRole('button', { name: 'Fix login 1 of 2 shown', expanded: true })).toHaveClass('factory-group-bar__fold');
    rerender(bar({ name: 'Fix login', shown: 1, total: 2 }));
    expect(screen.getByRole('button', { name: 'Fix login 1 of 2 shown', expanded: true })).toHaveClass('factory-group-bar');
  });

  it('keeps the dot and the count beside the link', () => {
    const { container } = render(linked({ shown: 1, total: 2 }));
    expect(container.querySelector('.factory-dot')).toHaveAttribute('data-state', 'needs_you');
    expect(screen.getByText('1 / 2')).toHaveClass('factory-group-bar__count');
  });
});

describe('GroupBar with a status', () => {
  const status = { text: 'In progress' };

  it('shows the status in the count\'s place, and a screen reader hears it after the name', () => {
    const { container } = render(bar({ name: 'Fix login', shown: 1, total: 2, status }));
    expect(screen.getByText('In progress')).toHaveClass('factory-group-bar__status');
    expect(container.querySelector('.factory-group-bar__count')).toBeNull();
    expect(screen.getByRole('button', { name: 'Fix login In progress', expanded: true })).toHaveClass('factory-group-bar');
  });

  it('names a linked bar\'s caret for the group and its status, and keeps the link', () => {
    render(bar({ name: 'Fix login', status, link: { onOpen: vi.fn(), label: 'Open the work item Fix login' } }));
    expect(screen.getByRole('button', { name: 'Fix login In progress', expanded: true })).toHaveClass('factory-group-bar__fold');
    expect(screen.getByRole('button', { name: 'Open the work item Fix login' })).toBeInTheDocument();
  });

  it('draws a status that needs the user in the warning ink, and any other in the plain one', () => {
    const { rerender } = render(bar({ status: { text: 'Needs you', attention: true } }));
    expect(screen.getByText('Needs you', { selector: '.factory-group-bar__status' })).toHaveClass('factory-group-bar__status--attention');
    rerender(bar({ status }));
    expect(screen.getByText('In progress')).not.toHaveClass('factory-group-bar__status--attention');
  });
});

describe('GroupBar with a status that draws at the bar\'s end', () => {
  const status = { text: 'In progress', end: <span data-testid="marks">Build · Code</span> };

  it('draws it last in the bar, after the status, on a bar with a link and on one without', () => {
    const { rerender, container } = render(bar({ name: 'Fix login', status }));
    const last = () => container.querySelector('.factory-group-bar')!.lastElementChild!;
    expect(last()).toHaveClass('factory-group-bar__end');
    expect(last()).toContainElement(screen.getByTestId('marks'));
    expect(last().previousElementSibling).toHaveClass('factory-group-bar__status');
    rerender(bar({ name: 'Fix login', status, link: { onOpen: vi.fn(), label: 'Open the work item Fix login' } }));
    expect(last()).toContainElement(screen.getByTestId('marks'));
    /* The fold button's name keeps to the group and its status. */
    expect(screen.getByRole('button', { name: 'Fix login In progress' })).toHaveClass('factory-group-bar__fold');
  });

  it('draws no end without one', () => {
    const { container } = render(bar({ status: { text: 'In progress' } }));
    expect(container.querySelector('.factory-group-bar__end')).toBeNull();
  });
});

describe('GroupBar leads', () => {
  it('draws an icon in the dot\'s place, and the whole bar stays one fold button with no link', async () => {
    const onToggle = vi.fn();
    const { container } = render(bar({ icon: Folder, name: 'Auth', shown: 5, total: 5, onToggle }));
    expect(container.querySelector('.factory-dot')).toBeNull();
    expect(container.querySelector('.factory-group-bar__icon')).not.toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Auth 5' }));
    expect(onToggle).toHaveBeenCalledOnce();
  });

  it('draws no dot without a state or an icon', () => {
    const { container } = render(bar({ state: undefined }));
    expect(container.querySelector('.factory-dot')).toBeNull();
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

  it('unfolds every group once its scope changes, and folds afresh in the new scope', () => {
    const { result, rerender } = renderHook(({ scope }) => useGroupFolds<'needs_you' | 'working'>(scope), { initialProps: { scope: 'all' } });
    act(() => result.current.toggle('needs_you'));
    expect(result.current.isFolded('needs_you')).toBe(true);
    rerender({ scope: 'plans' });
    expect(result.current.isFolded('needs_you')).toBe(false);
    act(() => result.current.toggle('working'));
    expect(result.current.isFolded('working')).toBe(true);
    expect(result.current.isFolded('needs_you')).toBe(false);
    rerender({ scope: 'all' });
    expect(result.current.isFolded('working')).toBe(false);
    expect(result.current.isFolded('needs_you')).toBe(false);
  });
});
