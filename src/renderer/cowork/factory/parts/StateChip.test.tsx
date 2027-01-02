import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AgentChipState } from '../inbox/agentControl';
import { StateChip } from './StateChip';
import type { DotState } from './StateDot';

/* Each state with the ink its word takes. */
const INKS: Readonly<Record<AgentChipState, string>> = {
  working: 'text-[color:var(--factory-ultracode-ink)]', pausing: 'text-[color:var(--factory-ultracode-ink)]', needs_you: 'text-warning-text',
  done: 'text-success-text', paused: 'text-ink-2', stopped: 'text-ink-3', idle: 'text-ink-3',
};
const STATES = Object.keys(INKS) as AgentChipState[];

function chip(state: AgentChipState, dot: DotState = state): HTMLElement {
  const { container } = render(<StateChip state={state} dot={dot}>{state}</StateChip>);
  return container.firstElementChild as HTMLElement;
}

describe('StateChip', () => {
  it.each(STATES)('draws %s with its own dot, its word and its ink', state => {
    const drawn = chip(state);
    expect(drawn).toHaveAttribute('data-state', state);
    expect(drawn).toHaveTextContent(state);
    expect(drawn).toHaveClass('factory-state-chip', INKS[state]);
    /* The tint replaces the pill's default ink and never sits beside it. */
    if (INKS[state] !== 'text-ink-2') expect(drawn).not.toHaveClass('text-ink-2');
    expect(drawn.querySelectorAll('.factory-dot')).toHaveLength(1);
    expect(drawn.querySelector('.factory-dot')).toHaveAttribute('data-state', state);
  });

  it('draws the dot it is given, so a failed agent reads Stopped with a red one', () => {
    const failed = chip('stopped', 'failed');
    expect(failed).toHaveAttribute('data-state', 'stopped');
    expect(failed.querySelector('.factory-dot')).toHaveAttribute('data-state', 'failed');
  });

  it('gives a screen reader the word once, with the dot hidden', () => {
    render(<StateChip state="needs_you" dot="needs_you">Needs you</StateChip>);
    expect(screen.getByText('Needs you').querySelector('.factory-dot')).toHaveAttribute('aria-hidden', 'true');
  });

  it('draws Pausing as the one dashed outline, with no fill', () => {
    const dashed = STATES.filter(state => chip(state).classList.contains('border-dashed'));
    expect(dashed).toEqual(['pausing']);
    expect(chip('pausing')).toHaveClass('bg-transparent');
    expect(chip('pausing')).not.toHaveClass('bg-surface-2');
  });

  it('gives Paused and Stopped the same fill, and Paused the brighter ink', () => {
    const [paused, stopped] = [chip('paused'), chip('stopped')];
    expect(paused).toHaveClass('bg-surface-2', 'text-ink-2');
    expect(stopped).toHaveClass('bg-surface-2', 'text-ink-3');
  });

  it('takes a class from where it sits', () => {
    const { container } = render(<StateChip state="done" dot="done" className="flex-none">Done</StateChip>);
    expect(container.firstElementChild).toHaveClass('factory-state-chip', 'flex-none');
  });
});
