import Button from '../ui/Button';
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
// `aria-pressed` is rendered only when a caller passes `active`: on a plain
// action or a popup trigger it would announce a toggle button that isn't one.
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { size = 30, disabled = false, active, className, style, children, ...rest }, ref,
) {
  return (
    <Button variant="subtle" icon
      ref={ref}
      disabled={disabled}
      aria-pressed={active}
      {...rest}
      className={cn('shrink-0 artifact-icon-action', className)}
      style={{ width: size, height: size, ...style }}
    >
      {children}
    </Button>
  );
});
