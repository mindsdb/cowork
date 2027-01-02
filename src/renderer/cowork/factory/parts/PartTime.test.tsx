import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PartTime, type PartTimeKind } from './PartTime';

const TIMES: readonly [PartTimeKind, string, string][] = [
  ['waiting', '34 min', 'Waiting 34 min'],
  ['running', '49 min', 'Running 49 min'],
  ['idle', '3 h', 'Idle 3 h'],
  ['paused', 'Mon', 'Paused Mon'],
  ['stopped', 'Mon', 'Stopped Mon'],
  ['due', 'Fri', 'Due Fri'],
  ['dueToday', 'Today', 'Due today'],
  ['done', '9:52 AM', 'Done 9:52 AM'],
  ['failed', '8:14 AM', 'Failed 8:14 AM'],
  ['dropped', 'Tue', 'Dropped Tue'],
  ['combined', 'Wed', 'Combined Wed'],
  ['worked', '21 min', 'Worked 21 min'],
];

describe('PartTime', () => {
  it.each(TIMES)('reads %s as its word and value, and hides what it shows', (kind, value, spoken) => {
    const { container } = render(<PartTime kind={kind} value={value} />);
    expect(screen.getByText(spoken)).toHaveClass('sr-only');
    expect(screen.getByText(value)).toHaveAttribute('aria-hidden', 'true');
    const icon = container.querySelector('svg');
    expect(icon).toHaveClass('factory-time__icon');
    expect(icon).toHaveAttribute('aria-hidden', 'true');
  });

  it('draws a failed time with a circle and an x in the muted ink, as every time', () => {
    const { container } = render(<PartTime kind="failed" value="8:14 AM" />);
    expect(container.firstElementChild?.className).toBe('factory-time');
    expect(container.querySelector('svg')).toHaveClass('lucide-circle-x');
  });

  it('draws a dropped work item with the stop square and a combined one with the merge mark', () => {
    const { container, rerender } = render(<PartTime kind="dropped" value="Tue" />);
    expect(container.querySelector('svg')).toHaveClass('lucide-factory-stop');
    rerender(<PartTime kind="combined" value="Wed" />);
    expect(container.querySelector('svg')).toHaveClass('lucide-git-merge');
  });

  it('draws a paused time with the two bars, and a stopped one with the stop square', () => {
    const { container, rerender } = render(<PartTime kind="paused" value="Mon" />);
    expect(container.querySelector('svg')).toHaveClass('lucide-factory-pause');
    rerender(<PartTime kind="stopped" value="Mon" />);
    expect(container.querySelector('svg')).toHaveClass('lucide-factory-stop');
  });

  it('shows the full date on hover when the caller passes one, and no title otherwise', () => {
    const full = 'Saturday, December 12, 2026 at 9:02 PM';
    const { container, rerender } = render(<PartTime kind="idle" value="Sat, Dec 12" title={full} />);
    expect(container.firstElementChild).toHaveAttribute('title', full);
    rerender(<PartTime kind="idle" value="Sat, Dec 12" />);
    expect(container.firstElementChild).not.toHaveAttribute('title');
  });

  it('draws a due date of today in amber', () => {
    const { container, rerender } = render(<PartTime kind="dueToday" value="Today" />);
    expect(container.firstElementChild).toHaveClass('factory-time', 'factory-time--due-today');
    rerender(<PartTime kind="due" value="Fri" />);
    expect(container.firstElementChild).not.toHaveClass('factory-time--due-today');
  });
});
