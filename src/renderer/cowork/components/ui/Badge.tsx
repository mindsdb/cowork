import type { ComponentPropsWithRef, ReactNode } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/cn';

// Shared small-rounded-label primitive for status badges, count badges,
// category tags, and "coming soon" markers. This consolidates the migrated
// Badge/Pill/channel/artifact call sites onto one shape and variant palette;
// specialized interactive pills and remaining feature-local annotations stay
// outside this primitive until they can be migrated without changing behavior.
const pillVariants = cva(
  'inline-flex items-center gap-1 rounded-full border font-body leading-none font-medium whitespace-nowrap',
  {
    // Note: these deliberately use the config's dedicated -bg/-border
    // tokens (e.g. `bg-danger-bg`, `border-danger-border`) rather than
    // Tailwind's opacity modifier (`bg-danger/10`). The modifier only
    // resolves when the color is a literal value Tailwind can see at
    // build time — accent/warning/danger are `var(--x)` references in
    // tailwind.config.js, so `bg-danger/10`/`border-danger/30` silently
    // produce no CSS rule at all (only the unmodified `text-danger`
    // works). The -bg/-border tokens are already pre-mixed for exactly
    // this and stay theme-aware, unlike opacity-modifying a color that'd
    // have to be a frozen literal hex to support the modifier at all.
    variants: {
      variant: {
        default:
          'border-line bg-surface-2 text-ink-2',
        // No accent-border token exists (unlike success/warning/danger),
        // and accent-3 is a different, darker color, not a tint of accent
        // — so this one keeps the 30%-opacity intent via an arbitrary
        // color-mix() value instead, which (unlike the opacity modifier)
        // works with a var() reference since it's inserted as literal CSS.
        accent:
          'border-[color-mix(in_srgb,var(--accent)_30%,transparent)] bg-accent-bg text-accent',
        success:
          'border-success-border bg-success-bg text-success-text',
        warning:
          'border-warning-border bg-warning-bg text-warning',
        danger:
          'border-danger-border bg-danger-bg text-danger',
        muted:
          'border-transparent bg-surface-2 text-ink-3',
        // For a badge sitting on a solid/tinted colored surface (e.g. inside
        // an accent-filled button) rather than the app's neutral surface —
        // none of the token-driven variants above read correctly there.
        // Literal arbitrary values, not opacity modifiers: `white` is one
        // of Tailwind's own colors, but empirically `bg-white/16` still
        // silently produced no rule here (`border-white/20` did work,
        // inconsistently) — arbitrary values sidestep the question
        // entirely since they're inserted as raw CSS.
        inverse:
          'border-[rgba(255,255,255,0.2)] bg-[rgba(255,255,255,0.16)] text-[rgba(255,255,255,0.86)]',
      },
      size: {
        xs: 'h-[18px] px-1.5 text-2xs',
        sm: 'h-5 px-1.5 text-2xs',
        md: 'h-[22px] px-2 text-xs',
        lg: 'h-6 px-2.5 text-xs',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'md',
    },
  }
);

// The chip: a 22px box with a line and no fill, for a value in a row, such as
// a priority or a PR number. It inherits its font, weight and line height, so
// it reads as the text around it. The sizes are literal, because a skin that
// rescales the type and radius tokens leaves the box alone. A caller tints it
// through className, whose classes replace these in cn().
const CHIP =
  'inline-flex flex-none items-center gap-[5px] h-[22px] px-[8px] py-0 rounded-[6px] border border-solid border-line-2 bg-transparent text-ink-2 text-[12px] whitespace-nowrap';

type PillStyle = VariantProps<typeof pillVariants>;

// The chip has one size and no color variants, so it takes neither.
type BadgeStyle =
  | ({ shape?: 'pill' } & PillStyle)
  | { shape: 'chip'; variant?: never; size?: never };

const badgeVariants = ({ shape, ...pill }: BadgeStyle = {}) => (shape === 'chip' ? CHIP : pillVariants(pill));

// The span's own props and ref pass through, so a Tooltip can make a badge
// its trigger.
export type BadgeProps = ComponentPropsWithRef<'span'> & BadgeStyle & {
  // Leading colored dot (currentColor, so it always matches the variant).
  dot?: boolean;
  // Leading icon slot, rendered before the label.
  icon?: ReactNode;
};

export function Badge({ className, shape, variant, size, dot, icon, children, ...props }: BadgeProps) {
  const look = shape === 'chip' ? badgeVariants({ shape }) : badgeVariants({ variant, size });
  return (
    <span className={cn(look, className)} {...props}>
      {dot && <span className="w-[5px] h-[5px] rounded-full bg-current shrink-0" />}
      {icon && <span className="inline-flex shrink-0">{icon}</span>}
      {children}
    </span>
  );
}

export { badgeVariants };
export default Badge;
