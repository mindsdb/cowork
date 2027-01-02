// ToggleGroup — a row of mutually exclusive options.
//
// Built on Base UI's ToggleGroup for proper radiogroup semantics
// and keyboard navigation (arrow keys, Home/End).
//
//   <ToggleGroup
//     value="grid"
//     onValueChange={setView}
//     options={[
//       { value: 'grid', label: 'Grid' },
//       { value: 'list', label: 'List' },
//     ]}
//   />
//
//   <ToggleGroup size="sm" ... />
//   <ToggleGroup disabled={busy} ... />
//   <ToggleGroup block ... />   fills its column, options equal width
//   <ToggleGroup wrap ... />    wraps onto more lines on a narrow screen
//
// Several options at once: pass `values` and `onValuesChange` in place of
// `value` and `onValueChange`. At least one stays pressed.
//
//   <ToggleGroup values={sounds} onValuesChange={setSounds} options={…} />
//
// The selected fill is one pill that slides to the chosen option rather than
// each option painting its own, so a change reads as motion, not a swap.

import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import { ToggleGroup as BaseToggleGroup } from '@base-ui/react/toggle-group';
import { Toggle as BaseToggle } from '@base-ui/react/toggle';
import { cn } from '../../lib/cn';
import { Tooltip } from './Tooltip';

// Outer container sizes mirror toolbar controls (SearchInput / SortPill).
// Container padding (2px) + item vertical padding + font line-height ≈ same
// total height as a SortPill with padding: 7px 11px.
const CONTAINER_SIZE = {
  md: { padding: 2,     borderRadius: 7 },
  sm: { padding: 1,     borderRadius: 5 },
};
const ITEM_SIZE = {
  md: { padding: '5px 10px', borderRadius: 5, fontSize: 12.5, dividerHeight: 12 },
  sm: { padding: '3px 7px',  borderRadius: 3, fontSize: 11,   dividerHeight: 10 },
};

export interface ToggleGroupOption {
  value: string;
  label: React.ReactNode;
  icon?: React.ReactNode;
  disabled?: boolean;
  title?: string;
  'aria-label'?: string;
  /** A hover/focus hint, for an option whose label may be hidden. Replaces `title`. */
  tooltip?: React.ReactNode;
}

export interface ToggleGroupProps {
  value?: string;
  onValueChange?: (value: string) => void;
  /** Several options pressed at once, in place of `value`. */
  values?: string[];
  onValuesChange?: (values: string[]) => void;
  /** Wraps onto more lines rather than overflowing (each option paints its own fill). */
  wrap?: boolean;
  options: ToggleGroupOption[];
  size?: 'sm' | 'md';
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
  /** Overrides the size's item padding, e.g. to tighten a mostly icon-only group. */
  itemPadding?: string;
  /** Fill the container's width, splitting it evenly between the options. */
  block?: boolean;
}

export function ToggleGroup({
  value = '',
  onValueChange,
  values,
  onValuesChange,
  wrap = false,
  options,
  size = 'md',
  disabled = false,
  className,
  'aria-label': ariaLabel,
  itemPadding,
  block = false,
}: ToggleGroupProps) {
  const cs = CONTAINER_SIZE[size] ?? CONTAINER_SIZE.md;
  const is = ITEM_SIZE[size] ?? ITEM_SIZE.md;
  const groupRef = useRef<HTMLDivElement>(null);
  const items = useRef(new Map<string, HTMLElement>());
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null);
  // The pill lands without sliding on first paint; only later moves animate.
  const [settled, setSettled] = useState(false);
  const multiple = Array.isArray(values);
  // One sliding pill needs one selection on one line; otherwise each pressed
  // option paints its own fill.
  const slides = !multiple && !wrap;
  const pressed = (v: string) => (multiple ? values.includes(v) : value === v);

  // Measured, not computed: option widths change when labels hide at narrow
  // widths, and content-sized options change width on their own (a label
  // translated live), so the pill follows the group's and each option's size
  // as well as the selection.
  useLayoutEffect(() => {
    const group = groupRef.current;
    const measure = () => {
      const el = slides ? items.current.get(value) : undefined;
      // No layout (hidden, or a DOM without one): the option paints its own fill.
      setPill(el && el.offsetWidth ? { x: el.offsetLeft, w: el.offsetWidth } : null);
    };
    measure();
    if (!group || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(group);
    items.current.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [value, options.length, slides]);
  useLayoutEffect(() => {
    if (!pill || settled) return undefined;
    const frame = requestAnimationFrame(() => setSettled(true));
    return () => cancelAnimationFrame(frame);
  }, [pill, settled]);

  return (
    <BaseToggleGroup
      value={multiple ? values : [value]}
      multiple={multiple}
      onValueChange={(newValue) => {
        if (multiple) {
          // Keep at least one pressed.
          if (newValue.length) onValuesChange?.(newValue);
          return;
        }
        // BaseToggleGroup returns an array; we want single-select behavior.
        // When clicking the already-active item, newValue removes it
        // (empty array) — ignore that to keep one always selected.
        const next = newValue.find((v) => v !== value);
        if (next) onValueChange?.(next);
      }}
      disabled={disabled}
      ref={groupRef}
      className={cn('relative items-center', block ? 'flex w-full' : 'inline-flex', wrap && 'flex-wrap gap-0.5', disabled && 'opacity-[0.55]', className)}
      style={{
        padding: cs.padding,
        borderRadius: cs.borderRadius,
        background: 'var(--toggle-track-bg, var(--surface-2))',
        border: 'var(--toggle-track-border, 1px solid var(--line))',
      }}
      aria-label={ariaLabel}
    >
      {pill && (
        <span
          aria-hidden="true"
          data-toggle-pill=""
          style={{
            position: 'absolute',
            left: 0,
            top: cs.padding,
            bottom: cs.padding,
            width: pill.w,
            transform: `translateX(${pill.x}px)`,
            borderRadius: is.borderRadius,
            background: 'var(--toggle-selected-bg, var(--surface-3))',
            boxShadow: 'var(--toggle-selected-shadow, inset 0 0 0 1px var(--line-2))',
            transition: settled
              ? 'transform var(--dur-layout) var(--ease-out), width var(--dur-layout) var(--ease-out)'
              : 'none',
          }}
        />
      )}
      {options.map((opt, i) => {
        // A divider between two UNselected neighbors reads as a segmented
        // control; between a selected item and its neighbor it would cut
        // across the selected item's own background fill/shadow, which
        // looks like a stray line broken over the pill rather than a
        // separator — hidden (not removed, so nothing reflows) whenever
        // either side of the boundary is the current selection.
        const prev = options[i - 1];
        const dividerHidden = pressed(opt.value) || (prev && pressed(prev.value));
        const toggle = (
          <BaseToggle
            value={opt.value}
            disabled={opt.disabled || disabled}
            ref={(el: HTMLElement | null) => {
              if (el) items.current.set(opt.value, el);
              else items.current.delete(opt.value);
            }}
            aria-label={opt['aria-label'] || opt.title}
            title={opt.tooltip ? undefined : opt.title}
            // Ink lives in classes, not the style below, so an unselected
            // option can darken a step on hover.
            className={cn(
              'relative inline-flex items-center gap-1.5 text-ink-3 data-[pressed]:text-ink',
              block && 'min-w-0 flex-1 basis-0 justify-center',
              disabled || opt.disabled ? 'cursor-not-allowed opacity-55' : 'cursor-pointer hover:text-ink-2',
            )}
            style={(state: { pressed: boolean }) => ({
              padding: itemPadding ?? is.padding,
              borderRadius: is.borderRadius,
              fontFamily: 'var(--font-body)',
              fontSize: is.fontSize,
              border: 0,
              background: state.pressed && !pill
                ? 'var(--toggle-selected-bg, var(--surface-3))'
                : 'transparent',
              boxShadow: state.pressed && !pill
                ? 'var(--toggle-selected-shadow, inset 0 0 0 1px var(--line-2))'
                : 'none',
              transition: 'background var(--dur-hover) ease, color var(--dur-hover) ease',
            })}
          >
            {opt.icon && <span className="inline-flex">{opt.icon}</span>}
            {opt.label}
          </BaseToggle>
        );
        return (
          <Fragment key={opt.value}>
            {i > 0 && !wrap && (
              <span
                aria-hidden="true"
                style={{
                  width: 1,
                  height: is.dividerHeight,
                  alignSelf: 'center',
                  // color-mix, not the bare token: a bit more subtle than a
                  // full-strength line between such small, tightly-packed
                  // items.
                  background: 'color-mix(in srgb, var(--line) 55%, transparent)',
                  opacity: dividerHidden ? 0 : 1,
                  transition: 'opacity var(--dur-hover) ease',
                }}
              />
            )}
            {opt.tooltip ? <Tooltip content={opt.tooltip}>{toggle}</Tooltip> : toggle}
          </Fragment>
        );
      })}
    </BaseToggleGroup>
  );
}
