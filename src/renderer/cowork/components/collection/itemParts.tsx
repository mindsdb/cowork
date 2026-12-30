// Parts shared by <ItemCard> and <ListItem>: the stretched activation button
// and the action cluster.
//
// Activation is a real <button> around the title whose ::after stretches over
// the whole item, so the item itself can stay a <div>/<article>/<li> and still
// nest its own buttons (HTML forbids buttons inside a role=button). Controls
// that must sit above the stretched area go in <ItemActions> (always z-10).

import { forwardRef } from 'react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';
import Tooltip from '../ui/Tooltip';
import { Checkbox } from '../ui/Checkbox';
import Ico from '../Icons';
import type { StatusTone } from './StatusDot';

/** Root classes for an item that hosts an <ItemActivator>: positioning
 *  context, the reveal group, and the focus ring drawn on the whole item. */
export const ITEM_ROOT = 'group/item relative has-[[data-item-activator]:focus-visible]:[box-shadow:var(--ring)]';

export interface ItemActivatorProps {
  onActivate: () => void;
  /** Accessible name when the visible title is not enough (e.g. "Manage Gmail: work"). */
  label?: string;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}

export const ItemActivator = forwardRef<HTMLButtonElement, ItemActivatorProps>(function ItemActivator(
  { onActivate, label, disabled, className, children },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      data-item-activator=""
      aria-label={label}
      disabled={disabled}
      onClick={() => onActivate()}
      className={cn(
        'm-0 min-w-0 cursor-pointer truncate border-0 bg-transparent p-0 text-left',
        'focus-visible:outline-none disabled:cursor-wait',
        "after:absolute after:inset-0 after:content-['']",
        className,
      )}
    >
      {children}
    </button>
  );
});

/** An item's controls, always visible. Sits above the stretched activator. */
export function ItemActions({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div data-item-actions="" className={cn('relative z-10 flex shrink-0 items-center gap-1', className)}>
      {children}
    </div>
  );
}

/** Slots both item layouts share, so a page builds an item once and renders it
 *  as a card or a row. */
export interface ItemSlots {
  /** Icon or logo before the title. */
  leading?: ReactNode;
  /** The one strong line. Wrapped in the activator when `onActivate` is set. */
  title: ReactNode;
  /** Small inline tags after the title (Built-in, Disabled). */
  badges?: ReactNode;
  /** One muted line (row) or up to two (card). */
  description?: ReactNode;
  /** Anything else worth a glance (a duration, a run note): after the
   *  description on a row's second line, in a card's footer. Wrap a control
   *  here in `<ItemActions>` so it sits above the activator. */
  meta?: ReactNode;
  /** Where the item lives or what it holds (a project, an account, counts):
   *  one short fact. A row lines it up in a column with its neighbours'. */
  context?: ReactNode;
  /** When: an age or the next run. The row's last column before actions. */
  time?: ReactNode;
  /** Only a state worth noticing (running, needs you, paused, failed); the
   *  normal one shows nothing. Its glyph takes the leading icon's place, and
   *  its label is the glyph's tooltip and accessible name. */
  state?: ItemState;
  /** Kebab etc. Always visible, in flow at the item's end. */
  actions?: ReactNode;
  /** Opens the item. Omit while the title holds an input (inline rename). */
  onActivate?: () => void;
  /** Accessible name for the activator; defaults to the title text. */
  activateLabel?: string;
  selected?: boolean;
  /** Select mode (ENG-4937): a checkbox before the leading icon. The page
   *  usually also points `onActivate` at the toggle, so a click anywhere on
   *  the item ticks it. */
  select?: ItemSelect;
  /** Dims the item, marks it aria-busy, and disables activation. */
  busy?: boolean;
  /** Extra body content (an Alert, a progress line …). */
  children?: ReactNode;
  className?: string;
}

export interface ItemState {
  tone: StatusTone;
  label: string;
}

export interface ItemSelect {
  checked: boolean;
  onChange: () => void;
  /** Accessible name, e.g. "Select Weekly report". */
  label: string;
}

/** Non-interactive container tags an item may render as. */
export type ItemElement = 'div' | 'article' | 'li';

/** The title: the activator when the item opens, plain text otherwise. */
export function ItemTitle({ title, onActivate, activateLabel, busy, className }:
  Pick<ItemSlots, 'title' | 'onActivate' | 'activateLabel' | 'busy'> & { className: string }) {
  return onActivate
    ? <ItemActivator onActivate={onActivate} label={activateLabel} disabled={busy} className={className}>{title}</ItemActivator>
    : <span className={cn('min-w-0 truncate', className)}>{title}</span>;
}

// A state in place of the leading icon: a turning ring while it runs, an amber
// dot when it needs someone, a warning when it failed, a hollow ring for a
// quiet stop (paused, done). Above the activator so the tooltip can show.
const GLYPH: Record<StatusTone, ReactNode> = {
  accent: <span className="block size-3.5 rounded-full border-2 border-solid border-accent-bg border-t-accent motion-safe:animate-spin" />,
  warning: <span className="block size-2.5 rounded-full bg-warning shadow-[0_0_0_3px_color-mix(in_srgb,var(--warning)_18%,transparent)]" />,
  danger: <span className="inline-flex text-danger">{Ico.warning(16)}</span>,
  muted: <span className="block size-3 rounded-full border-2 border-solid border-ink-4" />,
  success: <span className="block size-2 rounded-full bg-[var(--success)]" />,
};

export function ItemStateGlyph({ state }: { state: ItemState }) {
  return (
    <Tooltip content={state.label}>
      <span role="img" aria-label={state.label} className="relative z-10 inline-flex size-5 items-center justify-center">
        {GLYPH[state.tone]}
      </span>
    </Tooltip>
  );
}

/** The leading slot: the select checkbox, else the state, else the icon.
    A row gives it a fixed width so titles line up down the list; a card
    stands alone, so it keeps its own width and the title its room. */
export function ItemLeading({ leading, state, select, fixed = true }: Pick<ItemSlots, 'leading' | 'state' | 'select'> & { fixed?: boolean }) {
  const slot = fixed ? 'w-6 justify-center' : '';
  if (select) {
    return (
      <ItemActions className={slot}>
        <Checkbox size="sm" checked={select.checked} onCheckedChange={select.onChange} aria-label={select.label} />
      </ItemActions>
    );
  }
  if (state) return <span className={cn('inline-flex shrink-0', slot)}><ItemStateGlyph state={state} /></span>;
  return leading ? <span className={cn('inline-flex shrink-0 text-ink-4', slot)}>{leading}</span> : null;
}
