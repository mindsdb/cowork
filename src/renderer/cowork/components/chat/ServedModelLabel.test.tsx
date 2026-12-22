import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ServedModelLabel } from './ServedModelLabel';

describe('ServedModelLabel', () => {
  it('says the router sent the reply to the model that answered', () => {
    render(<ServedModelLabel servedModels={{ model: 'auto', served: 'claude-opus-5-5', also: [] }} modelLabels={{ auto: 'Auto' }} />);
    expect(screen.getByText('Auto → Claude Opus 5.5')).toBeInTheDocument();
    expect(screen.getByText('Auto routed this reply to Claude Opus 5.5')).toHaveClass('sr-only');
  });

  it('lists the other models the reply used', () => {
    render(<ServedModelLabel servedModels={{ model: 'auto', served: 'claude-opus-5-5', also: ['claude-haiku-5-5'] }} />);
    expect(screen.getByText('auto → Claude Opus 5.5')).toBeInTheDocument();
    expect(screen.getByText('auto routed this reply to Claude Opus 5.5')).toHaveClass('sr-only');
    expect(screen.getByText('Also used: Claude Haiku 5.5')).toHaveClass('sr-only');
  });

  it('can take keyboard focus, so its tooltip is reachable', () => {
    render(<ServedModelLabel servedModels={{ model: 'auto', served: 'claude-opus-5-5', also: [] }} />);
    expect(screen.getByRole('button')).toBeInTheDocument();
  });

  it('shows nothing for a reply without the event, or one that echoes the router', () => {
    const { container } = render(
      <>
        <ServedModelLabel servedModels={{ model: 'auto', served: 'auto', also: [] }} />
        <ServedModelLabel servedModels={null} />
      </>,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
