import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AttentionChip } from './Chip';
import { DenseRow } from './DenseRow';
import { WorkKindChip } from './KindChip';
import { PartTime } from './PartTime';

describe('DenseRow', () => {
  it('shows the name, the context, the chips and the time', () => {
    const { container } = render(
      <DenseRow state="needs_you" name="Fix the flaky login test" context="Review · Fix plan"
        chips={[<WorkKindChip key="kind" kind="small_fix" />, <AttentionChip key="asks" count={1} />]}
        time={<PartTime kind="waiting" value="34 min" />} />,
    );
    const row = container.firstElementChild as HTMLElement;
    expect(row).toHaveClass('factory-row');
    expect(within(row).getByText('Fix the flaky login test')).toHaveClass('factory-row__name');
    expect(within(row).getByText('Review · Fix plan')).toHaveClass('factory-row__context');
    const chips = row.querySelector('.factory-row__chips') as HTMLElement;
    expect(within(chips).getByText('Kind: Small fix')).toBeInTheDocument();
    expect(within(chips).getByText('1 ask')).toBeInTheDocument();
    const time = row.querySelector('.factory-row__time') as HTMLElement;
    expect(within(time).getByText('Waiting 34 min')).toBeInTheDocument();
    expect(row.querySelector('.factory-dot')).toHaveAttribute('data-state', 'needs_you');
  });

  it('puts the lead and the due column in their places', () => {
    const { container } = render(
      <DenseRow lead={<span data-testid="lead" />} state="idle" name="Ask about retry limits"
        due={<PartTime kind="due" value="Fri" />} time={<PartTime kind="idle" value="3 h" />} />,
    );
    const row = container.firstElementChild as HTMLElement;
    expect(row.querySelector('.factory-row__line')?.firstElementChild).toBe(screen.getByTestId('lead'));
    expect(within(row.querySelector('.factory-row__due') as HTMLElement).getByText('Due Fri')).toBeInTheDocument();
    expect(row.querySelector('.factory-row__chips')).toBeNull();
  });

  it('passes the screen its own props, such as how the row opens', async () => {
    const onClick = vi.fn();
    render(<DenseRow state="working" name="Review" time="49 min" role="link" tabIndex={0} aria-label="Review"
      onClick={onClick} />);
    await userEvent.click(screen.getByRole('link', { name: 'Review' }));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('stays one line with no detail, and grows a second line under the name with one', () => {
    const { container, rerender } = render(<DenseRow state="needs_you" name="Start work" time="2 min" />);
    const row = container.firstElementChild as HTMLElement;
    expect(row).not.toHaveClass('factory-row--detail');
    expect(row.querySelector('.factory-row__detail')).toBeNull();
    const name = screen.getByText('Start work');
    rerender(<DenseRow state="needs_you" name="Start work" time="2 min"
      detail={<span>Answer the trust prompt in its terminal</span>} />);
    const two = container.firstElementChild as HTMLElement;
    expect(two).toHaveClass('factory-row', 'factory-row--detail');
    expect(within(two.querySelector('.factory-row__line') as HTMLElement).getByText('Start work')).toHaveClass('factory-row__name');
    expect(within(two.querySelector('.factory-row__detail') as HTMLElement).getByText('Answer the trust prompt in its terminal'))
      .toBeInTheDocument();
    /* The first line keeps its elements, so a focused button in it keeps focus. */
    expect(screen.getByText('Start work')).toBe(name);
    rerender(<DenseRow state="needs_you" name="Start work" time="2 min" />);
    expect(screen.getByText('Start work')).toBe(name);
    expect(row.querySelector('.factory-row__detail')).toBeNull();
  });

  it('puts the action before the time and the trailing parts after it', () => {
    const { container } = render(<DenseRow state="needs_you" name="Start work" time="2 min"
      action={<button type="button">Open Terminal</button>} trailing={<span data-testid="menu" />} />);
    const line = container.querySelector('.factory-row__line') as HTMLElement;
    const parts = [...line.children].map(child => child.className || (child as HTMLElement).dataset.testid);
    expect(parts.slice(-3)).toEqual(['factory-row__action', 'factory-row__time', 'menu']);
  });

  it('skips an empty chip slot, and draws no chips column when every slot is empty', () => {
    const { container, rerender } = render(<DenseRow state="idle" name="Build" chips={[null, 'Small fix', false]} time="2 min" />);
    expect(container.querySelector('.factory-row__chips')?.childNodes).toHaveLength(1);
    rerender(<DenseRow state="idle" name="Build" chips={[null, false]} time="2 min" />);
    expect(container.querySelector('.factory-row__chips')).toBeNull();
  });

  it('draws no state dot for a row with no state', () => {
    const { container } = render(<DenseRow name="The retry race" time="today" />);
    const row = container.firstElementChild as HTMLElement;
    expect(row.querySelector('.factory-dot')).toBeNull();
    expect(within(row).getByText('The retry race')).toHaveClass('factory-row__name');
  });

  it('takes at most four chips', () => {
    const fiveChips = () => (
      // @ts-expect-error a row holds at most four chips
      <DenseRow state="idle" name="Build" chips={['a', 'b', 'c', 'd', 'e']} time="2 min" />
    );
    expect(fiveChips).toBeTypeOf('function');
  });
});
