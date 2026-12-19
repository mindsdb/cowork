import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SESSION_STATES, type SessionState } from '../../../../shared/factory-contract';
import { dotState, StateDot, type DotState } from './StateDot';

const DOT_STATES: readonly DotState[] = ['needs_you', 'working', 'idle', 'done', 'stopped', 'failed'];

describe('StateDot', () => {
  it.each(DOT_STATES)('draws %s', state => {
    const { container } = render(<StateDot state={state} />);
    const dot = container.firstElementChild;
    expect(dot).toHaveAttribute('data-state', state);
    expect(dot).toHaveAttribute('aria-hidden', 'true');
  });

  it('draws Stopped as the one hollow dot', () => {
    const { container } = render(<>
      <StateDot state="stopped" />
      <StateDot state="idle" />
    </>);
    const [stopped, idle] = Array.from(container.children);
    expect(stopped).toHaveClass('factory-dot--hollow');
    expect(idle).not.toHaveClass('factory-dot--hollow');
  });

  it('gives a screen reader its label', () => {
    const { container } = render(<StateDot state="needs_you" label="Needs you" />);
    expect(screen.getByText('Needs you')).toHaveClass('sr-only');
    expect(container.firstElementChild).not.toHaveAttribute('aria-hidden');
  });
});

describe('dotState', () => {
  it('maps every session state to a dot', () => {
    const dots = Object.fromEntries(SESSION_STATES.map(state => [state, dotState(state)]));
    expect(dots).toEqual({
      starting: 'working',
      waiting_on_trust: 'needs_you',
      waiting_on_setup: 'needs_you',
      waiting_on_approval: 'needs_you',
      working: 'working',
      needs_you: 'needs_you',
      waiting_outside: 'idle',
      limit_reached: 'working',
      idle: 'idle',
      stopping: 'working',
      stopped: 'stopped',
      interrupted: 'stopped',
      failed: 'failed',
      done: 'done',
    } satisfies Record<SessionState, DotState>);
  });
});
