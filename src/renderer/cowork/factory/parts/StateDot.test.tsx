import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StateDot, type DotState } from './StateDot';

const DOT_STATES: readonly DotState[] = ['needs_you', 'working', 'idle', 'done', 'stopped', 'failed', 'pausing', 'paused'];

describe('StateDot', () => {
  it.each(DOT_STATES)('draws %s', state => {
    const { container } = render(<StateDot state={state} />);
    const dot = container.firstElementChild;
    expect(dot).toHaveAttribute('data-state', state);
    expect(dot).toHaveAttribute('aria-hidden', 'true');
  });

  const statesWith = (mark: string) => {
    const { container } = render(<>{DOT_STATES.map(state => <StateDot key={state} state={state} />)}</>);
    return Array.from(container.children).filter(dot => dot.classList.contains(mark)).map(dot => dot.getAttribute('data-state'));
  };

  it('draws Stopped as the one hollow dot', () => {
    expect(statesWith('factory-dot--hollow')).toEqual(['stopped']);
  });

  it('draws the pause mark for Pausing and Paused alone', () => {
    expect(statesWith('factory-dot--pause')).toEqual(['pausing', 'paused']);
  });

  it('gives a screen reader its label', () => {
    const { container } = render(<StateDot state="needs_you" label="Needs you" />);
    expect(screen.getByText('Needs you')).toHaveClass('sr-only');
    expect(container.firstElementChild).not.toHaveAttribute('aria-hidden');
  });
});
