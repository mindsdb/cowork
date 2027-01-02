// Switch — an accessible on/off control.
//
// Built on Base UI's Switch for proper role="switch" semantics,
// keyboard handling (Space to toggle), and focus management.
// Styled with cva to match the existing .toggle appearance.
//
// `mixed` draws a switch over several items of which only some are on: the
// thumb in the middle of a half-strength on track. ARIA's switch role has no
// mixed value, so a mixed switch is a checkbox with aria-checked="mixed".
// It still reports `checked` false, so a click asks for on.
//
//   <Switch checked={on} onCheckedChange={setOn} />
//   <Switch checked={on} onCheckedChange={setOn} size="sm" />
//   <Switch checked={false} mixed onCheckedChange={setAllOn} size="sm" />

import { Switch as BaseSwitch } from '@base-ui/react/switch';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/cn';

const trackVariants = cva(
  'relative inline-flex shrink-0 cursor-pointer rounded-full border-0 p-0.5 transition-colors duration-hover',
  {
    variants: {
      size: {
        sm: 'h-[18px] w-[32px]',
        md: 'h-[22px] w-[38px]',
      },
    },
    defaultVariants: {
      size: 'md',
    },
  }
);

// On, the thumb sits as far in from the track's right edge as it does from the
// left when off: the track's width less the thumb and that 2px inset. Written
// as that sum so it can't drift onto a spacing step (an 18px left became 20px
// once and ran the thumb into the edge).
const thumbVariants = cva(
  'block rounded-full bg-white shadow-sm transition-[left] duration-hover absolute top-0.5',
  {
    variants: {
      size: {
        sm: 'h-3.5 w-3.5 left-0.5 data-[checked]:left-[calc(100%-14px-2px)]',
        md: 'h-[18px] w-[18px] left-0.5 data-[checked]:left-[calc(100%-18px-2px)]',
      },
      mixed: {
        true: '',
        false: '',
      },
    },
    compoundVariants: [
      { size: 'sm', mixed: true, class: 'left-[9px]' },
      { size: 'md', mixed: true, class: 'left-[10px]' },
    ],
    defaultVariants: {
      size: 'md',
      mixed: false,
    },
  }
);

/* Base UI's root takes its role and aria-checked from these over its own
   switch and true or false, because a caller's props merge after its own. */
const MIXED_ROLE = { role: 'checkbox', 'aria-checked': 'mixed' } as const;

export interface SwitchProps extends VariantProps<typeof trackVariants> {
  checked: boolean;
  /* Some of the items the switch stands for are on and some are off. */
  mixed?: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  title?: string;
}

export function Switch({
  checked,
  mixed = false,
  onCheckedChange,
  disabled,
  size,
  className,
  ...rest
}: SwitchProps) {
  return (
    <BaseSwitch.Root
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      className={cn(
        trackVariants({ size }),
        checked ? 'bg-[var(--accent-solid)]'
          : mixed ? 'bg-[color-mix(in_srgb,var(--accent-solid)_50%,transparent)]'
            : 'bg-[var(--stone-300)]',
        disabled && 'cursor-not-allowed opacity-50',
        className,
      )}
      {...rest}
      {...(mixed ? MIXED_ROLE : {})}
    >
      <BaseSwitch.Thumb className={cn(thumbVariants({ size, mixed }))} />
    </BaseSwitch.Root>
  );
}

export default Switch;
