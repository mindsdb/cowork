// Card layout of a collection item, and the grid that holds the cards.
//
//   <CardGrid className="px-page pt-5 pb-14">
//     {items.map((i) => <ItemCard key={i.id} {...slots(i)} />)}
//   </CardGrid>
//
// One card language: flat at rest (border only), lift on hover when it opens,
// one title line, a muted description, meta as a quiet footer. Slots are the
// same as <ListItem>'s; see itemParts.tsx.

import { forwardRef } from 'react';
import type { HTMLAttributes, ReactNode } from 'react';
import { Card } from '../ui/Card';
import { cn } from '../../lib/cn';
import { ITEM_ROOT, ItemActions, ItemLeading, ItemTitle } from './itemParts';
import type { ItemElement, ItemSlots } from './itemParts';

export interface CardGridProps {
  children: ReactNode;
  /** Layout only (page padding). */
  className?: string;
}

/** Responsive card grid, the same track and gap as the loading skeleton. */
export function CardGrid({ children, className }: CardGridProps) {
  return <div className={cn('grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3.5', className)}>{children}</div>;
}

export interface ItemCardProps extends ItemSlots, Omit<HTMLAttributes<HTMLElement>, 'title' | 'children' | 'className'> {
  /** Container tag; activation is always the nested title button. */
  as?: ItemElement;
}

export const ItemCard = forwardRef<HTMLElement, ItemCardProps>(function ItemCard({
  as = 'div', leading, title, badges, description, meta, context, time, state, actions,
  onActivate, activateLabel, selected = false, select, busy = false, children, className, ...rest
}, ref) {
  return (
    <Card
      ref={ref}
      as={as}
      flat
      interactive={!!onActivate && !busy}
      selected={selected}
      padding="cozy"
      aria-busy={busy || undefined}
      className={cn(ITEM_ROOT, 'flex min-h-[120px] flex-col gap-2', busy && 'opacity-60', className)}
      {...rest}
    >
      <div className="flex min-h-7 min-w-0 items-center gap-2">
        {/* The checkbox, else the state, else the icon: as in a row. */}
        <ItemLeading leading={leading} state={state} select={select} fixed={false} />
        <ItemTitle
          title={title}
          onActivate={onActivate}
          activateLabel={activateLabel}
          busy={busy}
          className="font-body text-base font-medium text-ink has-[input]:flex-1"
        />
        {badges}
        {/* Actions take their own width at the end of the title row, so the
            title truncates beside them instead of under them. */}
        {actions && <ItemActions className="ml-auto">{actions}</ItemActions>}
      </div>
      {description && <div className="line-clamp-2 font-body text-sm leading-normal text-ink-3">{description}</div>}
      {children}
      {(context || meta || time) && (
        // Wraps rather than squeezing: a card is narrow, and its footer can
        // hold a count, who made it and when.
        <div className="mt-auto flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 pt-1 font-body text-xs text-ink-4 [overflow-wrap:anywhere]">
          {context && <span className="min-w-0 max-w-full truncate text-ink-3">{context}</span>}
          {meta}
          {time && <span className="ml-auto shrink-0 whitespace-nowrap">{time}</span>}
        </div>
      )}
    </Card>
  );
});
ItemCard.displayName = 'ItemCard';
