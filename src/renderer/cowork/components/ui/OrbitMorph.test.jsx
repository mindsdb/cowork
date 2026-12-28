import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/react';
import OrbitMorph from './OrbitMorph';

let rafSpy;
let cancelSpy;

beforeEach(() => {
  let nextId = 0;
  rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => ++nextId);
  cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

const renderOrb = (props) => {
  const view = render(<OrbitMorph {...props} />);
  const host = view.container.querySelector('.orbit-morph');
  return {
    ...view,
    svg: host.querySelector(':scope > svg'),
    satLayer: host.querySelector(':scope > span'),
  };
};

describe('OrbitMorph frame loop', () => {
  it('draws idle once and spins its satellite with CSS', () => {
    const { svg, satLayer } = renderOrb({ state: 'idle' });
    expect(rafSpy).not.toHaveBeenCalled();
    expect(svg.querySelector('circle')).not.toBeNull();
    expect(satLayer.style.display).toBe('block');
    expect(satLayer.style.animation).toContain('spin 4500ms');
    expect(satLayer.style.animationPlayState).toBe('running');
  });

  it('sizes the idle satellite to the ring, not to the host box', () => {
    const { svg, satLayer } = renderOrb({ state: 'idle', style: { display: 'block', width: 300 } });
    expect(satLayer.style.width).toBe(svg.style.width);
    expect(satLayer.style.height).toBe(svg.style.height);
    expect(satLayer.style.top).toBe('0px');
    expect(satLayer.style.left).toBe('0px');
  });

  it('draws done once and hides the idle satellite', () => {
    const { svg, satLayer } = renderOrb({ state: 'done' });
    expect(rafSpy).not.toHaveBeenCalled();
    expect(svg.querySelector('path')).not.toBeNull();
    expect(satLayer.style.display).toBe('none');
    expect(satLayer.style.animation).toBe('');
  });

  it('runs frames while thinking and hides the idle satellite', () => {
    const { satLayer } = renderOrb({ state: 'thinking' });
    expect(rafSpy).toHaveBeenCalledTimes(1);
    expect(satLayer.style.display).toBe('none');
  });

  it('stops frames while paused and resumes when unpaused', () => {
    const { rerender, svg } = renderOrb({ state: 'thinking', paused: true });
    expect(rafSpy).not.toHaveBeenCalled();
    expect(svg.childNodes.length).toBeGreaterThan(0);

    rerender(<OrbitMorph state="thinking" />);
    expect(rafSpy).toHaveBeenCalledTimes(1);

    rerender(<OrbitMorph state="thinking" paused />);
    expect(cancelSpy).toHaveBeenCalledWith(1);
    expect(rafSpy).toHaveBeenCalledTimes(1);
  });

  it('pauses the idle satellite without restarting its animation', () => {
    const { rerender, satLayer } = renderOrb({ state: 'idle' });
    const animation = satLayer.style.animation;

    rerender(<OrbitMorph state="idle" paused />);
    expect(satLayer.style.animationPlayState).toBe('paused');
    expect(satLayer.style.animation).toBe(animation);

    rerender(<OrbitMorph state="idle" />);
    expect(satLayer.style.animationPlayState).toBe('running');
    expect(satLayer.style.animation).toBe(animation);
    expect(rafSpy).not.toHaveBeenCalled();
  });

  it('stops the loop when thinking turns idle and restarts it when thinking again', () => {
    const { rerender } = renderOrb({ state: 'thinking' });
    expect(rafSpy).toHaveBeenCalledTimes(1);

    rerender(<OrbitMorph state="idle" />);
    expect(cancelSpy).toHaveBeenCalledWith(1);

    rerender(<OrbitMorph state="thinking" />);
    expect(rafSpy).toHaveBeenCalledTimes(2);
  });

  it('draws the satellite in the accent token, through a theme change, without a frame or a restart', () => {
    const { rerender, satLayer } = renderOrb({ state: 'idle', theme: 'light' });
    const sat = satLayer.querySelector('circle');
    const animation = satLayer.style.animation;
    expect(sat.getAttribute('fill')).toBe('currentColor');
    expect(satLayer.closest('.orbit-morph').style.color).toBe('var(--accent)');

    rerender(<OrbitMorph state="idle" theme="dark" />);
    expect(sat.getAttribute('fill')).toBe('currentColor');
    expect(satLayer.style.animation).toBe(animation);
    expect(rafSpy).not.toHaveBeenCalled();
  });

  it('restarts the idle satellite when its period changes', () => {
    const { rerender, satLayer } = renderOrb({ state: 'idle' });
    const writes = [];
    const style = satLayer.style;
    vi.spyOn(satLayer, 'style', 'get').mockReturnValue(new Proxy(style, {
      set(target, prop, value) {
        if (prop === 'animation') writes.push(value);
        target[prop] = value;
        return true;
      },
    }));
    const layoutRead = vi.spyOn(satLayer, 'offsetWidth', 'get');

    rerender(<OrbitMorph state="idle" orbitPeriodMs={3000} />);
    expect(writes).toHaveLength(2);
    expect(writes[0]).toBe('none');
    expect(writes[1]).toContain('spin 3000ms');
    expect(layoutRead).toHaveBeenCalled();
  });

  it('cancels the pending frame and removes both layers on unmount', () => {
    const { unmount, svg, satLayer } = renderOrb({ state: 'thinking' });
    unmount();
    expect(cancelSpy).toHaveBeenCalledWith(1);
    expect(svg.parentNode).toBeNull();
    expect(satLayer.parentNode).toBeNull();
  });
});
