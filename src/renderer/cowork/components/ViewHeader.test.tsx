import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ViewHeader } from './ViewHeader';

describe('ViewHeader', () => {
  it('puts the lead on the left and the actions in their own group on the right', () => {
    render(
      <ViewHeader actions={<button type="button">Share</button>}>
        <span>Projects</span>
      </ViewHeader>,
    );
    const header = screen.getByRole('banner');
    const [lead, actions] = Array.from(header.children);
    expect(lead).toHaveClass('view-header__lead');
    expect(lead).toHaveTextContent('Projects');
    expect(actions).toHaveClass('view-header__actions');
    expect(actions).toContainElement(screen.getByRole('button', { name: 'Share' }));
  });

  it('draws no actions group when there are none', () => {
    const { container } = render(<ViewHeader><span>Chat</span></ViewHeader>);
    expect(container.querySelector('.view-header__actions')).toBeNull();
  });

  it('uses the wider inset for pages whose body is inset 32px', () => {
    const { container } = render(<ViewHeader wide><h1>Projects</h1></ViewHeader>);
    expect(container.firstElementChild).toHaveClass('view-header', 'view-header--wide');
  });
});
