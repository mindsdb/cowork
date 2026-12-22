// Collapsible (Disclosure) — a labeled header that toggles a collapsible panel.
//
// Built on Base UI's Collapsible for correct <button>/`aria-expanded`
// semantics, panel mount/unmount, and enter/exit height animation.
// Consolidates the ~6 bespoke chevron + `aria-expanded` + show/hide toggles
// across the app (ThinkingBlock, SettingsView Section, MobileShell,
// WorkingFolderLive, OnboardingChecklist, Composer) — ENG-1151.
//
//   <Collapsible title="Advanced">…</Collapsible>
//   <Collapsible open={open} onOpenChange={setOpen} title="Controlled">…</Collapsible>
//
// Three header styles, chosen by `variant`, so call sites don't restyle the
// trigger themselves:
//   section (default) — a form or panel section a person opens deliberately:
//                       12.5px ink-2 title, 36px min height.
//   compact           — a small toggle inside a card, row or list: 11px ink-3
//                       title, 26px min height.
//   inline            — a line of a conversation ("Worked for 2m") that opens
//                       onto what it stands for: message-sized, and only as
//                       wide as its text, so empty space beside it is inert.
// `meta` puts a count or short status beside the chevron in the variant's
// muted style (tabular, mono in compact).
//
// `fill` is for a panel that takes the rest of a flex column and scrolls
// inside it (a sidebar list): open, it fills instead of animating to its
// measured height, which would clip a list that scrolls. Closed, it still
// holds that space, so what sits below it in the column stays put.
//
//   <Collapsible fill defaultOpen title="Recent">…a flex-1 scroller…</Collapsible>
//
// `aside` sits in the header right after the title (a link beside a section
// heading), outside the toggle: the header row is still one toggle, drawn
// under the title, the aside and the chevron, so a click anywhere else on it
// opens or closes the panel. The row is `group/header` for an aside that
// shows on hover.
//
//   <Collapsible title="Recent" aside={<button …>View all</button>}>…</Collapsible>
//
//   <Collapsible title="Included guidance" meta="2 of 3">…</Collapsible>
//   <Collapsible variant="compact" title="Checks" meta={checks.length}>…</Collapsible>
//
// The chevron and height animation are driven by Base UI's own state
// attributes (`data-panel-open` on the trigger, `data-starting/ending-style`
// on the panel) via Tailwind variants — no JS style mutation, no extra CSS.

import { Collapsible as BaseCollapsible } from '@base-ui/react/collapsible';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Icon } from './Icon';
import { Tooltip } from './Tooltip';
import { cva, type VariantProps } from 'class-variance-authority';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

const triggerVariants = cva(
  [
    'group flex w-full cursor-pointer items-center justify-between gap-2',
    'rounded-md border-0 bg-transparent text-left',
    // Base UI marks disabled with data-disabled (it keeps the trigger
    // focusable), NOT the native `disabled` attr — so `disabled:` would
    // never match. Drive the disabled affordance off data-disabled.
    'data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50',
  ],
  {
    variants: {
      variant: {
        section: 'min-h-[36px] py-2 text-sm text-ink-2 hover:text-ink',
        compact: 'min-h-[26px] py-1 text-xs text-ink-3 hover:text-ink-2',
        inline: 'w-fit max-w-full justify-start gap-1.5 text-base text-ink-3 hover:text-ink',
      },
    },
    defaultVariants: { variant: 'section' },
  }
);

const metaVariants = cva('flex-none tabular-nums text-ink-4', {
  variants: {
    variant: {
      section: 'text-xs',
      compact: 'text-2xs',
      inline: 'text-sm',
    },
  },
  defaultVariants: { variant: 'section' },
});

// Lucide directly (like Menu/Select) so the primitive stays free of the product icon set.
// `down` flips to point up when open; `right` is the disclosure-triangle
// style, turning to point down at its content. Inside the trigger it turns
// with the trigger's `data-panel-open`; beside an aside, outside it, with
// the root's `data-open`.
function Chevron({ direction, besideAside = false }: { direction: 'down' | 'right'; besideAside?: boolean }) {
  return (
    <Icon
      of={direction === 'right' ? ChevronRight : ChevronDown}
      size={12}
      className={cn(
        'flex-none text-ink-4 transition-transform duration-layout',
        direction === 'right'
          ? (besideAside ? 'group-data-[open]/collapsible:rotate-90' : 'group-data-[panel-open]:rotate-90')
          : (besideAside ? 'group-data-[open]/collapsible:rotate-180' : 'group-data-[panel-open]:rotate-180'),
      )}
    />
  );
}

export interface CollapsibleProps extends VariantProps<typeof triggerVariants> {
  // Header content (left side of the trigger row).
  title: ReactNode;
  // Count or short status shown beside the chevron.
  meta?: ReactNode;
  // Panel content, revealed when open.
  children: ReactNode;
  // Controlled open state; pair with onOpenChange.
  open?: boolean;
  // Uncontrolled initial open state.
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  // Hide the default chevron (e.g. when the header supplies its own affordance).
  hideChevron?: boolean;
  // Open, fill the rest of the parent flex column (no height animation).
  fill?: boolean;
  // Hover and focus hint for the toggle.
  tooltip?: ReactNode;
  // Beside the title, outside the toggle (a link next to a section heading).
  aside?: ReactNode;
  // Which way the closed chevron points: down (flips up when open) or right
  // (turns down when open).
  chevron?: 'down' | 'right';
  // Keep the body mounted (hidden) while closed, so content that loads its
  // own data is already there when the panel reopens.
  keepMounted?: boolean;
  // Layout-only escape hatches (appended via cn) — never a style treatment.
  className?: string; // Root
  triggerClassName?: string; // header button
  panelClassName?: string; // inner content wrapper (padding/spacing)
}

export function Collapsible({
  title,
  meta,
  variant,
  children,
  open,
  defaultOpen,
  onOpenChange,
  disabled,
  hideChevron = false,
  fill = false,
  aside = null,
  chevron = 'down',
  keepMounted = false,
  tooltip,
  className,
  triggerClassName,
  panelClassName,
}: CollapsibleProps) {
  const toggle = (
    <BaseCollapsible.Trigger
      className={cn(triggerVariants({ variant }), triggerClassName)}
    >
      <span className={cn('min-w-0', variant !== 'inline' && 'flex-1')}>{title}</span>
      {meta != null && meta !== '' && <span className={metaVariants({ variant })}>{meta}</span>}
      {!hideChevron && <Chevron direction={chevron} />}
    </BaseCollapsible.Trigger>
  );
  return (
    <BaseCollapsible.Root
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange}
      disabled={disabled}
      className={cn('group/collapsible w-full', fill && 'flex min-h-0 flex-1 flex-col', className)}
    >
      {aside != null ? (
        <div className={cn(triggerVariants({ variant }), 'group/header relative justify-start', triggerClassName)}>
          {/* The toggle covers the row; the visible title and chevron are drawn over it. */}
          <BaseCollapsible.Trigger className="absolute inset-0 z-0 m-0 cursor-pointer rounded-md border-0 bg-transparent p-0">
            <span className="sr-only">{title}</span>
          </BaseCollapsible.Trigger>
          <span aria-hidden="true" className="pointer-events-none relative min-w-0 truncate">{title}</span>
          <span className="relative z-10 inline-flex shrink-0">{aside}</span>
          <span className="flex-1" />
          {meta != null && meta !== '' && <span className={cn('pointer-events-none relative', metaVariants({ variant }))}>{meta}</span>}
          {!hideChevron && <span className="pointer-events-none relative inline-flex"><Chevron direction={chevron} besideAside /></span>}
        </div>
      ) : tooltip ? <Tooltip content={tooltip}>{toggle}</Tooltip> : toggle}
      {/* Base UI publishes the measured height as `--collapsible-panel-height`
          and flags enter/exit with data-starting/ending-style, so height
          animates both ways; it also defers unmount until the animation ends.
          Note: `overflow-hidden` is a permanent clip box — an adopter nesting a
          non-portaled popover/tooltip inside the panel should portal it out. */}
      <BaseCollapsible.Panel
        keepMounted={keepMounted}
        className={fill ? 'flex min-h-0 flex-1 flex-col' : cn(
          'h-[var(--collapsible-panel-height)] overflow-hidden transition-[height] duration-layout ease-out',
          'data-[starting-style]:h-0 data-[ending-style]:h-0',
        )}
      >
        <div className={cn('pt-1', fill && 'flex min-h-0 flex-1 flex-col', panelClassName)}>{children}</div>
      </BaseCollapsible.Panel>
    </BaseCollapsible.Root>
  );
}

export default Collapsible;
