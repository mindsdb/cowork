import './factory-workspace.css';

interface ResizeProps {
  label: string;
  min: number;
  max: number;
  value: number;
  step: number;
  onChange: (value: number) => void;
}

/* A separator that resizes by pointer and by arrow, Home and End keys:
   it sizes the Terminal below it, up from the parent's bottom edge. */
export function ResizeHandle({ label, min, max, value, step, onChange }: ResizeProps) {
  const clamp = (n: number) => Math.max(min, Math.min(max, n));
  return (
    <div className="factory-workspace__terminal-divider"
      role="separator" tabIndex={0} aria-label={label} aria-orientation="horizontal"
      aria-valuenow={value} aria-valuemin={min} aria-valuemax={max}
      onKeyDown={event => {
        const lower = 'ArrowDown';
        const higher = 'ArrowUp';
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
        if (bounds.height > 0) onChange(clamp(bounds.bottom - event.clientY));
      }}
    />
  );
}
