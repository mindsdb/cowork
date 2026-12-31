import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import UsageCallout from './UsageCallout';

describe('UsageCallout', () => {
  it('runs the title into the body as a sentence and offers each action as a link', () => {
    const onClick = vi.fn();
    render(<UsageCallout tone="danger" title="Session limit used up" body="Paused until 3:40 PM." actions={[{ key: 'a', label: 'Add funds', onClick }]} />);
    expect(screen.getByText('Session limit used up.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add funds' }));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('keeps a title that already ends a sentence', () => {
    render(<UsageCallout title="Paused?" />);
    expect(screen.getByText('Paused?')).toBeInTheDocument();
  });

  it('passes disabled and expanded states through, and draws no close button without onDismiss', () => {
    const { container } = render(<UsageCallout tone="neutral" title="Task paused" actions={[
      { key: 'reopen', label: 'Reopening…', onClick: () => {}, disabled: true },
      { key: 'detail', label: 'Hide details', onClick: () => {}, expanded: true },
    ]} />);
    expect(screen.getByRole('button', { name: 'Reopening…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Hide details' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
    expect(container.querySelector('.usage-bar')?.className).toContain('bg-surface');
  });

  it('draws no action row when there is nothing to offer', () => {
    const { container } = render(<UsageCallout title="Balance running low" />);
    expect(container.querySelector('.usage-bar .flex')).toBeNull();
  });

  it('closes through onDismiss', () => {
    const onDismiss = vi.fn();
    render(<UsageCallout title="Balance running low" onDismiss={onDismiss} dismissLabel="Dismiss" />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});
