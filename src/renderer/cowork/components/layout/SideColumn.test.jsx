import { StrictMode, useEffect, useLayoutEffect, useRef } from 'react';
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

  const column = (narrow, child) => (
    <SideColumn narrow={narrow} areaRef={{ current: null }} layout={layout()} resizeLabel="R">{child}</SideColumn>
  );

  it.each([['', ({ children }) => children], [' under StrictMode', StrictMode]])('keeps the children mounted when the window narrows and widens%s', (_, Wrapper) => {
    const mounts = vi.fn();
    const unmounts = vi.fn();
    function Child() {
      useEffect(() => { mounts(); return unmounts; }, []);
      return <input aria-label="draft" />;
    }
    const tree = (narrow) => <Wrapper>{column(narrow, <Child />)}</Wrapper>;
    const { rerender, unmount } = render(tree(false));
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'unsaved' } });
    const before = [mounts.mock.calls.length, unmounts.mock.calls.length];

    rerender(tree(true));
    expect(screen.getByRole('textbox')).toBe(input);
    expect(input.parentElement).toHaveClass('phone-sheet', 'z-[52]');
    expect(input.parentElement.parentElement).toBe(document.body);

    rerender(tree(false));
    expect(screen.getByRole('textbox')).toBe(input);
    expect(input).toHaveValue('unsaved');
    expect(document.querySelector('.phone-sheet')).toBeNull();
    expect([mounts.mock.calls.length, unmounts.mock.calls.length]).toEqual(before);

    rerender(tree(true));
    unmount();
    expect(document.body.querySelector('input, .phone-sheet')).toBeNull();
  });

  it('takes the sheet off the page in the commit that closes the column', () => {
    const seen = vi.fn();
    function Probe({ open }) {
      useLayoutEffect(() => { if (!open) seen(document.querySelector('.phone-sheet')); }, [open]);
      return null;
    }
    const tree = (open) => <>{open && column(true, <p>pane</p>)}<Probe open={open} /></>;
    const { rerender } = render(tree(true));
    rerender(tree(false));
    expect(seen).toHaveBeenCalledWith(null);
  });

  it.each([false, true])('is on the page before the children\'s layout effects run (narrow: %s)', (narrow) => {
    const seen = vi.fn();
    function Child() {
      const ref = useRef(null);
      useLayoutEffect(() => { seen(ref.current.isConnected); }, []);
      return <p ref={ref}>pane</p>;
    }
    render(column(narrow, <Child />));
    expect(seen).toHaveBeenCalledWith(true);
  });

  // moveBefore keeps an iframe's document and the focus; appendChild does not.
  it('moves the children with moveBefore where the browser has it', () => {
    const moveBefore = vi.fn(function (node) { this.appendChild(node); });
    document.body.moveBefore = moveBefore;
    try {
      const { rerender } = render(column(false, <p>pane</p>));
      rerender(column(true, <p>pane</p>));
      expect(moveBefore).toHaveBeenCalledWith(screen.getByText('pane').parentElement, null);
    } finally {
      delete document.body.moveBefore;
    }
  });
});
