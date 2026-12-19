import { useCallback, useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import './factory-workspace.css';

interface ResizeProps {
  label: string;
  vertical: boolean;
  min: number;
  max: number;
  value: number;
  step: number;
  onChange: (value: number) => void;
}

/* A separator that resizes by pointer and by arrow, Home and End keys:
   vertical between Factory's split panes, horizontal above a Terminal. A
   horizontal one sizes what sits below it inside its parent, to the parent's
   bottom edge. */
export function ResizeHandle({ label, vertical, min, max, value, step, onChange }: ResizeProps) {
  const clamp = (n: number) => Math.max(min, Math.min(max, n));
  const preview = useRef<{ grid: HTMLElement; size: number } | null>(null);
  const commitDrag = useCallback(() => {
    const drag = preview.current;
    if (!drag) return;
    preview.current = null;
    drag.grid.style.removeProperty('--factory-drag-fraction');
    onChange(drag.size);
  }, [onChange]);
  useEffect(() => {
    if (!vertical) return;
    const flush = () => { if (preview.current !== null) flushSync(commitDrag); };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      commitDrag();
    };
  }, [vertical, commitDrag]);
  return (
    <div className={vertical ? 'factory-workspace__divider' : 'factory-workspace__terminal-divider'}
      role="separator" tabIndex={0} aria-label={label} aria-orientation={vertical ? 'vertical' : 'horizontal'}
      aria-valuenow={value} aria-valuemin={min} aria-valuemax={max}
      onKeyDown={event => {
        const lower = vertical ? 'ArrowLeft' : 'ArrowDown';
        const higher = vertical ? 'ArrowRight' : 'ArrowUp';
        if (event.key !== lower && event.key !== higher && event.key !== 'Home' && event.key !== 'End') return;
        event.preventDefault();
        onChange(event.key === 'Home' ? min : event.key === 'End' ? max : clamp(value + (event.key === lower ? -step : step)));
      }}
      onPointerDown={event => { if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId); }}
      onPointerMove={event => {
        if (!event.currentTarget.hasPointerCapture?.(event.pointerId)) return;
        const grid = event.currentTarget.parentElement;
        if (!grid) return;
        const bounds = grid.getBoundingClientRect();
        if (!bounds.width) return;
        if (vertical) {
          const size = clamp((event.clientX - bounds.left) / bounds.width * 100);
          preview.current = { grid, size };
          grid.style.setProperty('--factory-drag-fraction', size + '%');
          event.currentTarget.setAttribute('aria-valuenow', String(Math.round(size)));
        } else {
          onChange(clamp(bounds.bottom - event.clientY));
        }
      }}
      onPointerUp={commitDrag} onLostPointerCapture={commitDrag} onPointerCancel={commitDrag}
    />
  );
}
