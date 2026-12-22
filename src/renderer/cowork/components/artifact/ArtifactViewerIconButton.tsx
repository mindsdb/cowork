import { forwardRef } from 'react';
import { cn } from '../../lib/cn';

type IconButtonProps = React.ComponentPropsWithoutRef<'button'> & {
  size?: number;
  active?: boolean;
};

// Ghost icon button shared by every top-bar affordance (folder, reload,
// open-in-browser, kebab, close). forwardRef so it can be the render
// target of a Base UI Tooltip/Menu trigger (those inject a ref).
//
// `active` gives a persistent toggled-on state (accent-tinted fill + accent
// glyph) that survives mouse-leave — used by the comments and Stats switches so they read
// as on/off, not just a hover. Each state carries its own hover classes, so
// the two never fight over the background.
//
// `aria-pressed` is rendered only when a caller passes `active`: on a plain
// action or a popup trigger it would announce a toggle button that isn't one.
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { size = 30, disabled = false, active, className, style, children, ...rest }, ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      disabled={disabled}
      aria-pressed={active}
      {...rest}
      className={cn(
        'inline-grid shrink-0 cursor-pointer place-items-center rounded-lg border-0',
        '[transition:background_var(--dur-hover)_ease,color_var(--dur-hover)_ease]',
        'disabled:cursor-not-allowed disabled:opacity-40',
        active
          ? 'bg-accent-bg text-accent enabled:hover:bg-[color-mix(in_srgb,var(--accent)_22%,transparent)]'
          : 'bg-transparent text-ink-3 enabled:hover:bg-surface-2 enabled:hover:text-ink',
        className,
      )}
      style={{ width: size, height: size, ...style }}
    >
      {children}
    </button>
  );
});
