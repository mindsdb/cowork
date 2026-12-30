import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ContextBox } from './ContextBox';

vi.mock('./ContextCard', () => ({ ContextCard: () => <div>Project files</div> }));

describe('ContextBox', () => {
  it('sets its groups in the panel with no Context heading over them', () => {
    render(<ContextBox project={{ name: 'general' }} />);
    expect(screen.getByText('Project files')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Context' })).toBeNull();
  });

  it('folds them under a closed Context heading when collapsible', () => {
    render(<ContextBox collapsible project={{ name: 'general' }} />);
    const heading = screen.getByRole('button', { name: 'Context' });
    expect(heading.getAttribute('aria-expanded')).toBe('false');
  });
});
