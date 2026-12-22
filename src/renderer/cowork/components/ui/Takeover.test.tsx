import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import Takeover from './Takeover';
import { LAYERS } from './Modal.jsx';
import { useNativeOverlayOpen } from '../../lib/nativeOverlay';

function OverlayProbe() {
  return <span data-testid="overlay">{String(useNativeOverlayOpen())}</span>;
}

describe('Takeover', () => {
  it('replace mode renders in place with the orb, title and a live status line', () => {
    const { container } = render(<Takeover title="Welcome to Cowork" status="Starting the server" />);
    const root = container.firstElementChild as HTMLElement;
    expect(root).toHaveClass('takeover', 'takeover--replace');
    expect(root).not.toHaveAttribute('role');
    expect(root.querySelector('.orbit-morph')).not.toBeNull();
    expect(root.querySelector('.titlebar-drag')).not.toBeNull();
    expect(screen.getByRole('heading', { name: 'Welcome to Cowork' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Starting the server');
  });

  it('uses the display title by default and a small one for status-only screens', () => {
    const { rerender } = render(<Takeover title="Welcome" />);
    expect(screen.getByRole('heading')).toHaveClass('takeover__title--lg');
    rerender(<Takeover title="Updating" titleSize="sm" />);
    expect(screen.getByRole('heading')).toHaveClass('takeover__title--sm');
  });

  it('drops the orb when the mark is null', () => {
    const { container } = render(<Takeover title="x" mark={null} />);
    expect(container.querySelector('.orbit-morph')).toBeNull();
  });

  it('cover mode is a labelled modal dialog over an inert page, and gives both back', () => {
    const page = document.createElement('div');
    page.innerHTML = '<button>behind</button>';
    document.body.appendChild(page);
    const behind = page.querySelector('button')!;
    behind.focus();

    const { unmount } = render(<><OverlayProbe /><Takeover mode="cover" title="Updating" /></>);
    const dialog = screen.getByRole('dialog', { name: 'Updating' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog.parentElement).toBe(document.body);
    expect(dialog.style.zIndex).toBe(String(LAYERS.takeover));
    expect(document.activeElement).toBe(dialog);
    expect(page.inert).toBe(true);
    expect(screen.getByTestId('overlay')).toHaveTextContent('true');

    unmount();
    expect(page.inert).toBe(false);
    expect(document.activeElement).toBe(behind);
    page.remove();
  });

  it('shows an indeterminate bar with no value', () => {
    render(<Takeover title="Updating" progress={{ kind: 'indeterminate' }} />);
    const bar = screen.getByRole('progressbar', { name: 'Updating' });
    expect(bar).not.toHaveAttribute('aria-valuenow');
    expect(bar).toHaveAttribute('data-indeterminate');
  });

  it('shows a clamped determinate percent', () => {
    const { rerender } = render(<Takeover title="Downloading" progress={{ kind: 'percent', value: 41.6 }} />);
    const bar = screen.getByRole('progressbar', { name: 'Downloading' });
    expect(bar).toHaveAttribute('aria-valuenow', '42');
    expect(bar.firstElementChild).toHaveStyle({ width: '42%' });
    rerender(<Takeover title="Downloading" progress={{ kind: 'percent', value: 140 }} />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
  });

  it('lists named steps in one panel under a head row, and marks the current one', () => {
    render(
      <Takeover
        title="Setting up"
        progress={{ kind: 'steps', head: <span>Step 3 of 4</span>, details: <p>log</p>, steps: [
          { label: 'Install', state: 'done', note: 'Done' },
          { label: 'Verify', state: 'failed' },
          { label: 'Start', state: 'current' },
          { label: 'Sign in', state: 'todo' },
        ] }}
      />,
    );
    const items = screen.getAllByRole('listitem');
    expect(items.map((li) => li.dataset.state)).toEqual(['done', 'failed', 'current', 'todo']);
    expect(items[2]).toHaveAttribute('aria-current', 'step');
    expect(items[0]).not.toHaveAttribute('aria-current');
    const panel = items[0].closest('.takeover__panel')!;
    expect(panel.firstElementChild).toHaveTextContent('Step 3 of 4');
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(items[0]).toHaveTextContent('InstallDone');
    expect(panel.lastElementChild).toHaveTextContent('log');
  });

  it('announces an error and wires the actions', () => {
    const primary = vi.fn();
    const secondary = vi.fn();
    const tertiary = vi.fn();
    render(
      <Takeover
        title="Couldn't finish setup"
        error="Network unreachable"
        actions={{
          primary: { label: 'Retry', onClick: primary },
          secondary: { label: 'Back', onClick: secondary },
          tertiary: { label: 'Get help', onClick: tertiary, disabled: true },
        }}
        footer="v1.2.3"
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Network unreachable');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(primary).toHaveBeenCalledOnce();
    expect(secondary).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Get help' })).toBeDisabled();
    expect(screen.getByText('v1.2.3')).toBeInTheDocument();
  });
});
