import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('./DocPane', () => ({ default: ({ title }) => <div data-testid="doc-pane">{title}</div> }));

import DocColumn from './DocColumn';

const side = {
  doc: { artifactId: 'a1', projectRef: 'local', title: 'Mochi GTM plan' },
  close: vi.fn(), askAgent: vi.fn(), onViewChange: vi.fn(),
};
const layout = {
  expanded: false, share: 0.5, resizing: false,
  setResizing: vi.fn(), setShare: vi.fn(), toggleExpand: vi.fn(),
};

// Over the chat (a phone) the doc is a sheet on the page itself: inside the
// chat the phone's top bar covered its header, and it slid under the status bar.
describe('DocColumn', () => {
  it('over the chat, is a sheet on the page, outside the chat', () => {
    const { container } = render(<div data-testid="chat"><DocColumn side={side} layout={layout} narrow areaRef={{ current: null }} /></div>);
    const sheet = screen.getByTestId('doc-pane').parentElement;
    expect(sheet).toHaveClass('phone-sheet');
    expect(sheet.parentElement).toBe(document.body);
    expect(container.querySelector('.phone-sheet')).toBeNull();
  });

  it('beside the chat, stays in the chat with its divider', () => {
    const { container } = render(<DocColumn side={side} layout={layout} narrow={false} areaRef={{ current: null }} />);
    expect(container.querySelector('[data-testid="doc-pane"]')).not.toBeNull();
    expect(screen.getByRole('separator')).toBeInTheDocument();
    expect(document.querySelector('.phone-sheet')).toBeNull();
  });
});
