import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { EffortChip, effortSteps } from './EffortChip';

function filledSteps(container: HTMLElement): number {
  return container.querySelectorAll('.factory-meter__step--filled').length;
}

describe('effortSteps', () => {
  it.each([
    ['low', 1], ['medium', 2], ['high', 3], ['xhigh', 4], ['max', 5],
    ['ultra', 5], ['none', 0], ['minimal', 0], ['turbo', 0],
  ])('fills %s with %i steps', (level, steps) => {
    expect(effortSteps(level)).toBe(steps);
  });
});

describe('EffortChip', () => {
  it.each([
    ['low', 'Low', 1], ['medium', 'Medium', 2], ['high', 'High', 3], ['xhigh', 'Xhigh', 4], ['max', 'Max', 5],
  ])('fills %s with its steps and shows its name', (level, name, steps) => {
    const { container } = render(<EffortChip harness="claude_code" level={level} />);
    expect(container.querySelectorAll('.factory-meter__step')).toHaveLength(5);
    expect(filledSteps(container)).toBe(steps);
    expect(screen.getByText(name)).toHaveAttribute('aria-hidden', 'true');
    expect(container.querySelector('.factory-meter')).toHaveAttribute('aria-hidden', 'true');
    expect(container.querySelector('.factory-chip')).toHaveClass('text-ink-2');
    expect(container.querySelector('.factory-meter')).not.toHaveClass('factory-meter--ultra');
  });

  it('reads High as 3 of 5', () => {
    render(<EffortChip harness="claude_code" level="high" />);
    expect(screen.getByText('Effort: High, 3 of 5')).toHaveClass('sr-only');
  });

  it("fills Codex's Ultra in the accent on the plain box and names Codex", () => {
    const { container } = render(<EffortChip harness="codex_engine" level="ultra" />);
    expect(filledSteps(container)).toBe(5);
    const chip = container.querySelector('.factory-chip');
    expect(chip).toHaveClass('text-[color:var(--factory-ultracode-ink)]', 'border-line-2', 'bg-transparent');
    expect(chip).not.toHaveClass('text-ink-2');
    expect(container.querySelector('.factory-meter')).toHaveClass('factory-meter--ultra');
    expect(screen.getByText('Ultra')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('Effort: Ultra, 5 of 5, Codex')).toHaveClass('sr-only');
  });

  it('fills no step for a level the meter has no place for', () => {
    const { container } = render(<EffortChip harness="codex_engine" level="none" />);
    expect(filledSteps(container)).toBe(0);
    expect(screen.getByText('Effort: None, 0 of 5')).toBeInTheDocument();
  });

  it('shows nothing for an Anton agent or an agent with no level', () => {
    const { container } = render(<>
      <EffortChip harness="anton" level="high" />
      <EffortChip harness="claude_code" level={null} />
    </>);
    expect(container).toBeEmptyDOMElement();
  });
});
