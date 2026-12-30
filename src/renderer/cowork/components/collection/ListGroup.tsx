// Row layout of a collection: one rounded container whose rows are split by
// hairlines (t3code `ui/discovery-list.tsx`, ChatGPT Apps rows with a ••• menu).
//
//   <ListGroup title={<h2>GitHub</h2>} actions={<Button>Connect</Button>}>
//     {accounts.map((a) => <ListItem key={a.id} {...slots(a)} />)}
//     <ListNotice>Waiting for GitHub…</ListNotice>
//   </ListGroup>
//
// The group is one grid and every row a subgrid of it, so context, time and
// actions line up down the list however wide each row's own are, and a column
// no row uses takes no room. A row is one line; a description or meta adds a
// second. Keep a list to one kind: all one line or all two.
// Titles are 14px and everything beside or under them is 13px.
// Slots are the same as <ItemCard>'s; see itemParts.tsx.

import { forwardRef } from 'react';
import type { ComponentPropsWithoutRef, ElementType, HTMLAttributes, ReactNode } from 'react';
import { cva } from 'class-variance-authority';
import { cn } from '../../lib/cn';
import { ITEM_ROOT, ItemActions, ItemLeading, ItemTitle } from './itemParts';
import type { ItemElement, ItemSlots } from './itemParts';

// Padding shared by rows and notices. A one-line row is 44px, a two-line 60px.
const ROW_PAD = 'px-4 py-2.5';

export interface ListGroupProps extends Omit<ComponentPropsWithoutRef<'section'>, 'title'> {
  /** Optional group header: a heading element, e.g. `<h2>`. */
  title?: ReactNode;
  description?: ReactNode;
  meta?: ReactNode;
  /** Header actions (a Connect button per provider). */
  actions?: ReactNode;
}

/** The header over a group. A card grid uses it directly, so a heading keeps
 *  its size and place when the page switches between cards and rows. */
export function GroupHeader({ title, description, meta, actions }: Pick<ListGroupProps, 'title' | 'description' | 'meta' | 'actions'>) {
  return (
    <header className="flex min-h-8 items-center gap-3">
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        {/* The kit sets the title's size and weight; a caller's heading
            element keeps its semantics and inherits the look. */}
        <span className="min-w-0 truncate font-body text-base font-semibold text-ink [&>*]:m-0 [&>*]:text-[length:inherit] [&>*]:[font-weight:inherit]">{title}</span>
        {description && <span className="truncate text-13 text-ink-4">{description}</span>}
      </div>
      {meta && <span className="shrink-0 text-13 text-ink-4">{meta}</span>}
      {actions}
    </header>
  );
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
        <GroupHeader title={title} description={description} meta={meta} actions={actions} />
      )}
      {/* Preflight is off, so each hairline sets its own style and zeroes
          the other sides; end rows take the container's radius. */}
      <div
        className={cn(
          // Lead, title, context, time, actions. Cells carry their own left
          // padding, so a column no row fills closes up entirely.
          'grid grid-cols-[auto_minmax(0,1fr)_auto_auto_auto] [container-type:inline-size] [&>*]:col-span-full',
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
  [ITEM_ROOT, 'grid min-h-11 grid-cols-subgrid items-center transition-colors'],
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
  as: As = 'div', leading, title, badges, description, meta, context, time, state, actions,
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
      {/* The gap rides on the icon's cell, so the column keeps it for every
          row and titles line up whether or not a row has an icon. */}
      {(leading || state || select) && (
        <span className="col-start-1 inline-flex pr-3">
          <ItemLeading leading={leading} state={state} select={select} />
        </span>
      )}
      <div className="col-start-2 flex min-w-0 flex-col gap-0.5">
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
        {(description || meta) && (
          // The description truncates; a long unbroken meta word wraps rather than widening the row.
          <div className="flex min-w-0 items-center gap-2 font-body text-13 text-ink-3">
            {description && <span className="min-w-0 truncate">{description}</span>}
            {meta && <span className="flex min-w-0 flex-wrap items-center gap-x-2 [overflow-wrap:anywhere]">{meta}</span>}
          </div>
        )}
        {children}
      </div>
      {/* Dropped in a narrow list: the title keeps the room. */}
      {context && (
        <div className="col-start-3 max-w-[16rem] truncate pl-6 font-body text-13 text-ink-3 [@container(max-width:560px)]:hidden">
          {context}
        </div>
      )}
      {time && <div className="col-start-4 whitespace-nowrap pl-6 text-right font-body text-13 text-ink-4">{time}</div>}
      {actions && <ItemActions className="col-start-5 justify-end pl-3">{actions}</ItemActions>}
    </Comp>
  );
});
ListItem.displayName = 'ListItem';

/** A full-width line inside a ListGroup (OAuth waiting, an inline error). */
export function ListNotice({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('col-span-full', ROW_PAD, className)}>{children}</div>;
}
