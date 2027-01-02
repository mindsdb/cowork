import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PriorityMark } from './PriorityMark';

describe('PriorityMark', () => {
  it.each([
    [1, 'Urgent', '!', 0],
    [2, 'High', '', 3],
    [3, 'Medium', '', 3],
    [4, 'Low', '', 3],
    [0, 'No priority', '···', 0],
  ] as const)('draws priority %i as its mark, named %s', (priority, label, text, bars) => {
    render(<PriorityMark priority={priority} label={label} />);
    const mark = screen.getByRole('img', { name: label });
    expect(mark).toHaveAttribute('data-priority', String(priority));
    expect(mark).toHaveTextContent(text === '' ? /^$/ : text);
    expect(mark.querySelectorAll('i')).toHaveLength(bars);
  });

  it('hides itself from a screen reader when it has no label', () => {
    const { container } = render(<PriorityMark priority={2} />);
    expect(screen.queryByRole('img')).toBeNull();
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true');
  });
});
