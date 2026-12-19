import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import WorkspaceModeSwitch from '../../components/WorkspaceModeSwitch';

const labels = () => screen.getAllByRole('button').map((b) => b.textContent?.trim());
const names = () => screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'));

describe('the workspace switch with Factory', () => {
  it('reads Cowork, Code, Factory in the full switch', () => {
    render(<WorkspaceModeSwitch withFactory value="cowork" onChange={vi.fn()} />);
    expect(labels()).toEqual(['Cowork', 'Code', 'Factory']);
  });

  it('puts Factory after Compare in the icon-only switch', () => {
    render(<WorkspaceModeSwitch iconOnly withCompare withFactory value="cowork" onChange={vi.fn()} />);
    expect(names()).toEqual(['Cowork', 'Compare Models', 'Code', 'Factory']);
  });

  it('has no Factory without withFactory, in either variant', () => {
    const { unmount } = render(<WorkspaceModeSwitch value="cowork" onChange={vi.fn()} />);
    expect(labels()).toEqual(['Cowork', 'Code']);
    unmount();
    render(<WorkspaceModeSwitch iconOnly withCompare value="cowork" onChange={vi.fn()} />);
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

  it('shows the amber dot in the full switch when something waits', () => {
    render(<WorkspaceModeSwitch withFactory factoryDot value="cowork" onChange={vi.fn()} />);
    expect(screen.getAllByRole('img', { name: 'Something waits on you' })).toHaveLength(1);
  });

  it('names the waiting in the icon-only Factory button, where its dot draws silently', () => {
    const { container } = render(<WorkspaceModeSwitch iconOnly withFactory factoryDot value="cowork" onChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Factory, something waits on you' })).toBeInTheDocument();
    expect(container.querySelectorAll('.workspace-mode-switch__dot')).toHaveLength(1);
    expect(screen.queryByRole('img', { name: 'Something waits on you' })).toBeNull();
  });

  it("names the waiting in the full switch's Factory button too", () => {
    render(<WorkspaceModeSwitch withFactory factoryDot value="cowork" onChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Factory.*Something waits on you/ })).toBeInTheDocument();
  });

  it('shows no dot when nothing waits', () => {
    const { unmount } = render(<WorkspaceModeSwitch withFactory value="cowork" onChange={vi.fn()} />);
    expect(screen.queryByRole('img', { name: 'Something waits on you' })).toBeNull();
    unmount();
    const { container } = render(<WorkspaceModeSwitch iconOnly withFactory value="cowork" onChange={vi.fn()} />);
    expect(screen.queryByRole('img', { name: 'Something waits on you' })).toBeNull();
    expect(container.querySelector('.workspace-mode-switch__dot')).toBeNull();
    expect(screen.getByRole('button', { name: 'Factory' })).toBeInTheDocument();
  });

  it('marks Factory as current while on it', () => {
    render(<WorkspaceModeSwitch withFactory value="factory" onChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Factory/ })).toHaveAttribute('aria-pressed', 'true');
  });
});
