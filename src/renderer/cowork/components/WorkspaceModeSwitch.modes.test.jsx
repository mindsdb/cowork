import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import WorkspaceModeSwitch from './WorkspaceModeSwitch';

// The new-task screens' Cowork | Compare | Code switch (ENG-4923).
describe('the three-way mode switch', () => {
  it('offers Compare between Cowork and Code, icons named on hover', async () => {
    const onChange = vi.fn();
    render(<WorkspaceModeSwitch withCompare value="cowork" onChange={onChange} />);
    const names = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual(['Cowork', 'Compare Models', 'Code']);
    const compare = screen.getByRole('button', { name: 'Compare Models' });
    await userEvent.hover(compare);
    expect(await screen.findByText('Compare Mode: Compare how models perform on a task')).toBeInTheDocument();
    await userEvent.click(compare);
    expect(onChange).toHaveBeenCalledWith('compare');
  });

  it('marks Compare as current while on it', () => {
    render(<WorkspaceModeSwitch withCompare value="compare" onChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Compare Models' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows icons only, each named for screen readers', () => {
    render(<WorkspaceModeSwitch value="cowork" onChange={vi.fn()} />);
    for (const name of ['Cowork', 'Code']) {
      const button = screen.getByRole('button', { name });
      expect(button).toHaveTextContent('');
      expect(button.querySelector('svg')).not.toBeNull();
    }
  });

  it('has no Compare where it is not offered', () => {
    render(<WorkspaceModeSwitch value="cowork" onChange={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Compare Models' })).toBeNull();
  });

  it('says what each mode is for, whichever one is current', async () => {
    render(<WorkspaceModeSwitch value="code" onChange={vi.fn()} />);
    await userEvent.hover(screen.getByRole('button', { name: /Cowork/ }));
    expect(await screen.findByText('Cowork Mode: Assign tasks')).toBeInTheDocument();
    await userEvent.hover(screen.getByRole('button', { name: /Code/ }));
    expect(await screen.findByText('Code Mode: Code with AI')).toBeInTheDocument();
  });
});
