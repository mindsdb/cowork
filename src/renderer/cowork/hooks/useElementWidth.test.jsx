import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { useRef, useState } from 'react';
import { useElementWidth, useElementWidthOf } from './useElementWidth';

function Probe({ onWidth }) {
  const ref = useRef(null);
  onWidth(useElementWidth(ref));
  return <div ref={ref} style={{ paddingLeft: '28px', paddingRight: '28px' }} />;
}

describe('useElementWidth', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('knows the content width when it mounts, without waiting for an observer report', () => {
    // An observer that never reports: the width has to come from measuring.
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390);
    const widths = [];
    render(<Probe onWidth={(w) => widths.push(w)} />);
    expect(widths.at(-1)).toBe(334);
  });

  it('follows the observer as the element resizes', () => {
    let report;
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb) { report = cb; }
      observe() {}
      disconnect() {}
    });
    const widths = [];
    render(<Probe onWidth={(w) => widths.push(w)} />);
    act(() => report([{ contentRect: { width: 900 } }]));
    expect(widths.at(-1)).toBe(900);
  });

  it('stays 0 where there is no layout to measure', () => {
    const widths = [];
    render(<Probe onWidth={(w) => widths.push(w)} />);
    expect(widths.at(-1)).toBe(0);
  });
});

/* Draws one box or another in the same place, as a page draws a new box when
   it switches between Read and Edit, and measures whichever shows through a
   callback ref. */
function Swapper({ wide, onWidth }) {
  const [box, setBox] = useState(null);
  onWidth(useElementWidthOf(box));
  return wide ? <section ref={setBox} className="wide" /> : <div ref={setBox} className="narrow" />;
}

describe('useElementWidthOf', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('measures the element in state, and the next one when another takes its place', () => {
    const watched = [];
    vi.stubGlobal('ResizeObserver', class {
      observe(el) { watched.push(el); }
      disconnect() {}
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get')
      .mockImplementation(function () { return this.classList.contains('wide') ? 900 : 500; });
    const widths = [];
    const view = render(<Swapper wide={false} onWidth={(w) => widths.push(w)} />);
    expect(widths.at(-1)).toBe(500);
    view.rerender(<Swapper wide onWidth={(w) => widths.push(w)} />);
    expect(widths.at(-1)).toBe(900);
    expect(watched.map(el => el.className)).toEqual(['narrow', 'wide']);
  });
});
