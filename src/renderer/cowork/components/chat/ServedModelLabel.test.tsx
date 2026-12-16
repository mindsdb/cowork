import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ServedModelLabel } from './ServedModelLabel';

const ROUTERS = { routerModels: ['auto'], modelProviders: { auto: 'mindshub' } };

describe('ServedModelLabel', () => {
  it('says the router sent the reply to the model that answered', () => {
    render(<ServedModelLabel servedModels={{ model: 'auto', served: 'claude-opus-5-5', also: [] }} routerMeta={ROUTERS} modelLabels={{ auto: 'Auto' }} />);
    expect(screen.getByText('Auto → Claude Opus 5.5')).toBeInTheDocument();
    expect(screen.getByText('Auto routed this reply to Claude Opus 5.5')).toHaveClass('sr-only');
  });

  it('lists the other models the reply used', () => {
    render(<ServedModelLabel servedModels={{ model: 'auto', served: 'claude-opus-5-5', also: ['claude-haiku-5-5'] }} routerMeta={ROUTERS} />);
    expect(screen.getByText('auto → Claude Opus 5.5')).toBeInTheDocument();
    expect(screen.getByText('auto routed this reply to Claude Opus 5.5. Also used: Claude Haiku 5.5')).toHaveClass('sr-only');
  });

  it('shows nothing for a reply on a fixed model, or one from before the label', () => {
    const { container } = render(
      <>
        <ServedModelLabel servedModels={{ model: 'sonnet', served: 'claude-sonnet-5-5', also: [] }} routerMeta={ROUTERS} />
        <ServedModelLabel servedModels={null} routerMeta={ROUTERS} />
      </>,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
