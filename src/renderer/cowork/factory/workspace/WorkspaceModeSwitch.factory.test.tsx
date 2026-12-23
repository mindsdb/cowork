import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import WorkspaceModeSwitch from '../../components/WorkspaceModeSwitch';

const names = () => screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'));

describe('the workspace switch with Factory', () => {
  it('puts Factory last, after Code', () => {
    render(<WorkspaceModeSwitch withFactory value="cowork" onChange={vi.fn()} />);
    expect(names()).toEqual(['Cowork', 'Code', 'Factory']);
  });

  it('puts Factory after Compare and Code', () => {
    render(<WorkspaceModeSwitch withCompare withFactory value="cowork" onChange={vi.fn()} />);
    expect(names()).toEqual(['Cowork', 'Compare Models', 'Code', 'Factory']);
  });

  it('has no Factory without withFactory', () => {
    const { unmount } = render(<WorkspaceModeSwitch value="cowork" onChange={vi.fn()} />);
    expect(names()).toEqual(['Cowork', 'Code']);
    unmount();
    render(<WorkspaceModeSwitch withCompare value="cowork" onChange={vi.fn()} />);
    expect(names()).toEqual(['Cowork', 'Compare Models', 'Code']);
  });

  it('switches to Factory on a click when Factory is offered', async () => {
    const onChange = vi.fn();
    render(<WorkspaceModeSwitch withFactory value="cowork" onChange={onChange} />);
    await userEvent.click(screen.getByRole('button', { name: /Factory/ }));
    expect(onChange).toHaveBeenCalledWith('factory');
  });

  it('never reports factory when Factory is not offered', async () => {
    const onChange = vi.fn();
    render(<WorkspaceModeSwitch value="cowork" onChange={onChange} />);
    await userEvent.click(screen.getByRole('button', { name: /Code/ }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('code');
    expect(onChange).not.toHaveBeenCalledWith('factory');
  });

  it('names the waiting in the Factory button, where its dot draws silently', () => {
    const { container } = render(<WorkspaceModeSwitch withFactory factoryDot value="cowork" onChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Factory, something waits on you' })).toBeInTheDocument();
    expect(container.querySelectorAll('.workspace-mode-switch__dot')).toHaveLength(1);
    expect(screen.queryByRole('img', { name: 'Something waits on you' })).toBeNull();
  });

  it('shows no dot when nothing waits', () => {
    const { container } = render(<WorkspaceModeSwitch withFactory value="cowork" onChange={vi.fn()} />);
    expect(container.querySelector('.workspace-mode-switch__dot')).toBeNull();
    expect(screen.getByRole('button', { name: 'Factory' })).toBeInTheDocument();
  });

  it('marks Factory as current while on it', () => {
    render(<WorkspaceModeSwitch withFactory value="factory" onChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Factory/ })).toHaveAttribute('aria-pressed', 'true');
  });
});
