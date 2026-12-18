import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import SideColumn from './SideColumn';

const layout = (over = {}) => ({
  share: 0.5, expanded: false, resizing: false, setShare: vi.fn(), setResizing: vi.fn(), ...over,
});

describe('SideColumn', () => {
  it('beside the chat: a divider with the given label, moved by the arrow keys', () => {
    const l = layout();
    render(<SideColumn narrow={false} areaRef={{ current: null }} layout={l} resizeLabel="Resize the artifact"><p>pane</p></SideColumn>);
    const divider = screen.getByRole('separator', { name: 'Resize the artifact' });
    fireEvent.keyDown(divider, { key: 'ArrowLeft' });
    expect(l.setShare.mock.calls[0][0]).toBeCloseTo(0.52);
    expect(document.querySelector('.phone-sheet')).toBeNull();
  });

  it('a drag sets the share from the pointer position', () => {
    const l = layout();
    const area = { current: { getBoundingClientRect: () => ({ left: 0, right: 1000, width: 1000 }) } };
    render(<SideColumn narrow={false} areaRef={area} layout={l} resizeLabel="R"><p>pane</p></SideColumn>);
    const divider = screen.getByRole('separator');
    divider.setPointerCapture = vi.fn();
    fireEvent.pointerDown(divider, { pointerId: 1 });
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 400 });
    expect(l.setShare.mock.calls.at(-1)[0]).toBeCloseTo(0.6);
    fireEvent.pointerUp(divider, { pointerId: 1 });
    expect(l.setResizing).toHaveBeenLastCalledWith(false);
  });

  it('expanded: no divider', () => {
    render(<SideColumn narrow={false} areaRef={{ current: null }} layout={layout({ expanded: true })} resizeLabel="R"><p>pane</p></SideColumn>);
    expect(screen.queryByRole('separator')).toBeNull();
  });

  it('closed mid-drag gives the chat its transition back', () => {
    const l = layout();
    const area = { current: { getBoundingClientRect: () => ({ left: 0, right: 1000, width: 1000 }) } };
    const { unmount } = render(<SideColumn narrow={false} areaRef={area} layout={l} resizeLabel="R"><p>pane</p></SideColumn>);
    const divider = screen.getByRole('separator');
    divider.setPointerCapture = vi.fn();
    fireEvent.pointerDown(divider, { pointerId: 1 });
    expect(l.setResizing).toHaveBeenLastCalledWith(true);
    unmount();
    expect(l.setResizing).toHaveBeenLastCalledWith(false);
  });

  it('narrow: a sheet on the page itself, outside the chat, with no divider', () => {
    const { container } = render(<div><SideColumn narrow areaRef={{ current: null }} layout={layout()} resizeLabel="R"><p>pane</p></SideColumn></div>);
    const sheet = screen.getByText('pane').parentElement;
    expect(sheet).toHaveClass('phone-sheet');
    expect(sheet.parentElement).toBe(document.body);
    expect(container.querySelector('.phone-sheet')).toBeNull();
    expect(screen.queryByRole('separator')).toBeNull();
  });
});
