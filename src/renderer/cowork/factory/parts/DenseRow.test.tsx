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
    expect(row.firstElementChild).toBe(screen.getByTestId('lead'));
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

  it('skips an empty chip slot, and draws no chips column when every slot is empty', () => {
    const { container, rerender } = render(<DenseRow state="idle" name="Build" chips={[null, 'Small fix', false]} time="2 min" />);
    expect(container.querySelector('.factory-row__chips')?.childNodes).toHaveLength(1);
    rerender(<DenseRow state="idle" name="Build" chips={[null, false]} time="2 min" />);
    expect(container.querySelector('.factory-row__chips')).toBeNull();
  });

  it('takes at most four chips', () => {
    const fiveChips = () => (
      // @ts-expect-error a row holds at most four chips
      <DenseRow state="idle" name="Build" chips={['a', 'b', 'c', 'd', 'e']} time="2 min" />
    );
    expect(fiveChips).toBeTypeOf('function');
  });
});
