// Row layout of a collection: one rounded container whose rows are split by
// hairlines (t3code `ui/discovery-list.tsx`, ChatGPT Apps rows with a ••• menu).
//
//   <ListGroup title={<h2>GitHub</h2>} actions={<Button>Connect</Button>}>
//     {accounts.map((a) => <ListItem key={a.id} {...slots(a)} />)}
//     <ListNotice>Waiting for GitHub…</ListNotice>
//   </ListGroup>
//
// One rhythm everywhere: no minimum height, so a row's height follows its
// content and a one-line row stays compact.
// Slots are the same as <ItemCard>'s; see itemParts.tsx.

import { forwardRef } from 'react';
import type { ComponentPropsWithoutRef, ElementType, HTMLAttributes, ReactNode } from 'react';
import { cva } from 'class-variance-authority';
import { cn } from '../../lib/cn';
import { Checkbox } from '../ui/Checkbox';
import { ITEM_ROOT, ItemActions, ItemTitle } from './itemParts';
import type { ItemElement, ItemSlots } from './itemParts';

// Padding shared by rows, the new row, and notices.
const ROW_PAD = 'px-4 py-2.5';

export interface ListGroupProps extends Omit<ComponentPropsWithoutRef<'section'>, 'title'> {
  /** Optional group header: a heading element, e.g. `<h2>`. */
  title?: ReactNode;
  description?: ReactNode;
  meta?: ReactNode;
  /** Header actions (a Connect button per provider). */
  actions?: ReactNode;
}

export function ListGroup({
  title, description, meta, actions, children, className, ...rest
}: ListGroupProps) {
  const hasHeader = title || description || meta || actions;
  // min-w-0 and minmax(0,1fr) stop a long unwrapped description from
  // widening the group past its parent, so rows truncate instead.
  return (
    <section className={cn('grid min-w-0 grid-cols-1 gap-2', className)} {...rest}>
      {hasHeader && (
        <header className="flex min-h-8 items-center gap-3 px-1">
          <div className="flex min-w-0 flex-1 items-baseline gap-2">
            {/* The kit sets the title's size and weight; a caller's heading
                element keeps its semantics and inherits the look. */}
            <span className="min-w-0 truncate font-body text-base font-semibold text-ink [&>*]:m-0 [&>*]:text-[length:inherit] [&>*]:font-[inherit]">{title}</span>
            {description && <span className="truncate text-sm text-ink-4">{description}</span>}
          </div>
          {meta && <span className="shrink-0 text-sm text-ink-4">{meta}</span>}
          {actions}
        </header>
      )}
      {/* Preflight is off, so each hairline sets its own style and zeroes
          the other sides; end rows take the container's radius. */}
      <div
        className={cn(
          'rounded-card border border-solid border-line bg-surface',
          '[&>*+*]:border-x-0 [&>*+*]:border-b-0 [&>*+*]:border-t [&>*+*]:border-solid [&>*+*]:border-line',
          '[&>*:first-child]:rounded-t-card [&>*:last-child]:rounded-b-card',
        )}
      >
        {children}
      </div>
    </section>
  );
}

const listItem = cva(
  [ITEM_ROOT, 'flex items-center gap-x-3 transition-colors'],
  {
    variants: {
      activatable: { true: 'hover:bg-surface-2', false: '' },
      // The accent tint, not a deeper hover grey, so a ticked row doesn't read
      // as the one under the pointer.
      selected: { true: 'bg-accent-bg hover:bg-accent-bg', false: '' },
    },
    defaultVariants: { activatable: false, selected: false },
  },
);

export interface ListItemProps extends ItemSlots, Omit<HTMLAttributes<HTMLElement>, 'title' | 'children' | 'className'> {
  /** Container tag; activation is always the nested title button. */
  as?: ItemElement;
}

export const ListItem = forwardRef<HTMLElement, ListItemProps>(function ListItem({
  as: As = 'div', leading, title, badges, description, meta, actions,
  onActivate, activateLabel, selected = false, select, busy = false, children, className, ...rest
}, ref) {
  // Widened so JSX accepts the HTMLElement ref for whichever tag is chosen.
  const Comp = As as ElementType;
  return (
    <Comp
      ref={ref}
      aria-busy={busy || undefined}
      className={cn(
        listItem({ activatable: !!onActivate && !busy, selected }),
        ROW_PAD,
        busy && 'opacity-60',
        className,
      )}
      {...rest}
    >
      {/* In select mode the checkbox takes the icon's slot, so titles stay on
          one line whether or not a row can be selected. */}
      {select ? (
        <ItemActions className="w-6 justify-center">
          <Checkbox size="sm" checked={select.checked} onCheckedChange={select.onChange} aria-label={select.label} />
        </ItemActions>
      ) : leading && <span className="inline-flex w-6 shrink-0 justify-center text-ink-4">{leading}</span>}
      {/* Title and meta wrap as one unit: the title column claims at least
          14rem, so once the row can't fit that beside the meta, the meta
          drops under the title rather than squeezing it. This follows the
          row's own width, not the viewport, since the sidebar and panes make
          the list narrower than the window. Actions stay outside, beside the
          title. A long unbroken meta word wraps instead of widening the page. */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">
        <div className="flex min-w-0 flex-[1_1_14rem] flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-2">
            <ItemTitle
              title={title}
              onActivate={onActivate}
              activateLabel={activateLabel}
              busy={busy}
              className="font-body text-base font-medium text-ink has-[input]:flex-1"
            />
            {badges}
          </div>
          {description && <div className="truncate font-body text-sm text-ink-3">{description}</div>}
          {children}
        </div>
        {meta && (
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-1 font-body text-sm text-ink-4 [overflow-wrap:anywhere]">
            {meta}
          </div>
        )}
      </div>
      {actions && <ItemActions>{actions}</ItemActions>}
    </Comp>
  );
});
ListItem.displayName = 'ListItem';

/** A full-width line inside a ListGroup (OAuth waiting, an inline error). */
export function ListNotice({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn(ROW_PAD, className)}>{children}</div>;
}
