// ActionBar — the action row of a card, tray or notice, in one hierarchy:
// at most one filled primary, one quiet secondary to its left, and every
// other action behind a "More actions" menu.
//
//   [leading ……………………]  [secondary] [PRIMARY] [⋯]
//
// A decision with three answers of rising commitment (Deny · Always allow ·
// Allow once) adds a ghost `tertiary` on the left; the secondary then takes
// the outlined treatment, so emphasis steps ghost → outline → filled. A
// secondary the design draws bordered with no tertiary sets `outlined`.
//
// The ⋯ (MoreMenu) trails the primary, as ComposerLip already placed it, so
// the menu opens flush with the bar's trailing edge. Bars docked to the
// composer pass `menuSide="top"` so the menu opens upward.
//
// Shortcuts are announced, not bound: `shortcut` sets `aria-keyshortcuts` and
// shows a key hint in the tooltip, and the owning surface handles the key
// (DecisionTray's `isTrayShortcut`), since only it knows when a key is free.
//
// A label never wraps inside its button: in a bar too narrow for it, its words
// end in an ellipsis. A label of more than words gives its words that span.
// A key hint in a label is a <kbd>, which gives way off a Mac before it cuts
// or wraps the bar's words (useKeysGiveWay).
//
//   <ActionBar
//     leading={<p>Runs outside the sandbox</p>}
//     secondary={{ label: 'Deny', onClick: deny, shortcut: 'Escape' }}
//     primary={{ label: 'Allow once', onClick: allow, shortcut: 'Enter' }}
//     overflow={[{ label: 'Always allow', onClick: always }]}
//   />

import { useState, type HTMLAttributes, type ReactNode } from 'react';
import { cva } from 'class-variance-authority';
import { cn } from '../../lib/cn';
import Button, { type ButtonVariant } from './Button';
import Kbd from './Kbd';
import MoreMenu, { moreMenuItems, shortcutHint, type MoreMenuItems, type MoreMenuSize } from './MoreMenu';
import Tooltip from './Tooltip';
import { useKeysGiveWay } from './useKeysGiveWay';

export interface ActionSpec {
  label: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  /** Work in flight: the button holds and says so (`aria-busy`). */
  busy?: boolean;
  tone?: 'default' | 'danger';
  tooltip?: ReactNode;
  /** An `aria-keyshortcuts` value, e.g. "Enter" or "Meta+Enter". */
  shortcut?: string;
  icon?: ReactNode;
  /** For a disclosure toggle such as "Details": sets `aria-expanded`. */
  expanded?: boolean;
  /** `submit` when the bar sits inside a form the action submits. */
  type?: 'button' | 'submit';
  /** A secondary the design draws bordered beside the primary takes the
   *  outlined treatment, as it does beside a tertiary. */
  outlined?: boolean;
  /** The id of a line that says what the action does, for `aria-describedby`,
   *  such as a caveat beside an Allow. */
  describedBy?: string;
  /** Why the action is off, which its item in a ⋯ menu says. */
  offReason?: string;
}

export type ActionBarSize = MoreMenuSize;

export interface ActionBarProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  primary?: ActionSpec | null;
  secondary?: ActionSpec | null;
  /** A ghost action left of the secondary; promotes the secondary to outlined. */
  tertiary?: ActionSpec | null;
  /** Menu items; falsy entries are skipped so callers can write `cond && item`. */
  overflow?: MoreMenuItems;
  /** Context on the leading edge, such as a risk note or a status line. */
  leading?: ReactNode;
  size?: ActionBarSize;
  align?: 'start' | 'end';
  menuSide?: 'top' | 'bottom';
  /** Accessible name of the overflow trigger and its menu. */
  overflowLabel?: string;
}

const barVariants = cva('flex min-w-0 items-center', {
  variants: {
    size: { xs: 'gap-1', sm: 'gap-1.5', md: 'gap-2' },
    align: { start: 'justify-start', end: 'justify-end' },
  },
  defaultVariants: { size: 'sm', align: 'end' },
});

export { shortcutHint };

function ActionButton({ action, variant, size }: { action: ActionSpec; variant: ButtonVariant; size: ActionBarSize }) {
  const button = (
    <Button
      size={size}
      variant={variant}
      disabled={action.disabled || action.busy}
      aria-busy={action.busy || undefined}
      aria-keyshortcuts={action.shortcut}
      aria-expanded={action.expanded}
      aria-describedby={action.describedBy}
      type={action.type}
      className={cn('min-w-0', action.busy && 'is-busy')}
      onClick={action.onClick}
    >
      {action.icon}{typeof action.label === 'string' ? <span className="min-w-0 truncate">{action.label}</span> : action.label}
    </Button>
  );
  const hint = action.shortcut && <Kbd>{shortcutHint(action.shortcut)}</Kbd>;
  const content = action.tooltip && hint
    ? <span className="inline-flex items-center gap-1.5">{action.tooltip}{hint}</span>
    : action.tooltip || hint;
  return <Tooltip content={content} side="top">{button}</Tooltip>;
}

export function ActionBar({
  primary,
  secondary,
  tertiary,
  overflow = [],
  leading,
  size = 'sm',
  align = 'end',
  menuSide = 'bottom',
  overflowLabel,
  className,
  ...rest
}: ActionBarProps) {
  const [bar, setBar] = useState<HTMLElement | null>(null);
  /* A row of buttons in `leading` looks after its own hints. */
  const keysOut = useKeysGiveWay(primary || secondary || tertiary ? bar : null);
  if (!primary && !secondary && !tertiary && moreMenuItems(overflow).length === 0 && !leading) return null;
  return (
    <div ref={setBar} data-keys-out={keysOut ? '' : undefined} className={cn(barVariants({ size, align }), className)} {...rest}>
      {leading && <div className="min-w-0 flex-1">{leading}</div>}
      {tertiary && <ActionButton action={tertiary} size={size} variant={tertiary.tone === 'danger' ? 'danger' : 'subtle'} />}
      {secondary && <ActionButton action={secondary} size={size} variant={secondary.tone === 'danger' ? 'danger' : tertiary || secondary.outlined ? 'default' : 'subtle'} />}
      {primary && <ActionButton action={primary} size={size} variant={primary.tone === 'danger' ? 'danger-solid' : 'primary'} />}
      <MoreMenu items={overflow} size={size} side={menuSide} label={overflowLabel} />
    </div>
  );
}

export default ActionBar;
