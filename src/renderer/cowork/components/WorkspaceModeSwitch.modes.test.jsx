import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import WorkspaceModeSwitch from './WorkspaceModeSwitch';

// The new-task screens' Cowork | Compare | Code switch (ENG-4923).
describe('the three-way mode switch', () => {
  it('offers Compare between Cowork and Code, icons named on hover', async () => {
    const onChange = vi.fn();
    render(<WorkspaceModeSwitch iconOnly withCompare value="cowork" onChange={onChange} />);
    const names = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual(['Cowork', 'Compare Models', 'Code']);
    const compare = screen.getByRole('button', { name: 'Compare Models' });
    await userEvent.hover(compare);
    expect(await screen.findByText('Switch to Compare Models')).toBeInTheDocument();
    await userEvent.click(compare);
    expect(onChange).toHaveBeenCalledWith('compare');
  });

  it('marks Compare as current while on it', () => {
    render(<WorkspaceModeSwitch iconOnly withCompare value="compare" onChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Compare Models' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('has no Compare where it is not offered', () => {
    render(<WorkspaceModeSwitch iconOnly value="cowork" onChange={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Compare Models' })).toBeNull();
  });
});
