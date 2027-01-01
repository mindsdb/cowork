// MoreMenu — the ⋯ at the end of a row of buttons. A row shows at most two
// buttons, and every other action goes in this menu. It is a bordered icon
// Button at the row's own size, so the row keeps one height.
//
// ActionBar draws one for its `overflow`. A row that isn't an ActionBar ends
// with its own. An item is a Menu item or an ActionSpec: its shortcut shows at
// the item's end, and while it is off, why (`offReason`) shows under its
// label, whole. An item that can be off has to pass `offReason`, so a caller
// says why or passes undefined on purpose. Nothing shows with no items.
//
//   <Button size="sm">Resolve</Button>
//   <MoreMenu items={[onTakeBack && { label: 'Back to tray', onClick: onTakeBack }]} />
//
// `quiet` drops the border, for a list whose every row ends with one.
//
// A list row's quiet ⋮, which shows on hover, is OverflowMenu's.

import { Ellipsis } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { usesMacShortcuts } from '../../lib/shortcutLabel';
import Button from './Button';
import { Icon, type IconSize } from './Icon';
import Menu, { type MenuItem } from './Menu';

export type MoreMenuSize = 'xs' | 'sm' | 'md';
interface MoreMenuItemBase extends Omit<MenuItem, 'disabled'> {
  tone?: 'default' | 'danger';
  /** An `aria-keyshortcuts` value, e.g. "Meta+Enter". The owning surface handles the key. */
  shortcut?: string;
  describedBy?: string;
}
/** An action that is never off. */
interface AlwaysOn { disabled?: false; busy?: false; offReason?: undefined }
/** An action that can be off, and why it is while it is. */
interface CanBeOff { disabled?: boolean; busy?: boolean; offReason: string | undefined }
/** A Menu item that also takes what an ActionSpec has. */
export type MoreMenuItem = MoreMenuItemBase & (AlwaysOn | CanBeOff);
/** Falsy entries are skipped so callers can write `cond && item`, and a list
 * inside the list joins it. */
export type MoreMenuItems = readonly (MoreMenuItem | MoreMenuItems | false | null | undefined)[];

export interface MoreMenuProps {
  items: MoreMenuItems;
  /** The row's button size. */
  size?: MoreMenuSize;
  side?: 'top' | 'bottom';
  /** No border until hover. */
  quiet?: boolean;
  /** The accessible name of the button and its menu; "More actions" by default. */
  label?: string;
  /** For a list of rows: the button's id, and the ids that name it with its row. */
  id?: string;
  labelledBy?: string;
  /** Runs as the menu opens, such as to read what an item needs. */
  onOpen?: () => void;
}

const ICON_SIZE: Record<MoreMenuSize, IconSize> = { xs: 14, sm: 16, md: 16 };

const KEY_GLYPHS: Record<string, string> = { Enter: '↵', Escape: 'Esc' };
const MAC_MODIFIERS: Record<string, string> = { Meta: '⌘', Control: 'Ctrl', Alt: '⌥', Shift: '⇧' };
/* Off a Mac, Ctrl takes the Command key's place, as shortcutLabel.ts writes it. */
const OTHER_MODIFIERS: Record<string, string> = { Meta: 'Ctrl+', Control: 'Ctrl+', Alt: 'Alt+', Shift: 'Shift+' };

/** "Meta+Enter" → "⌘↵" on a Mac and "Ctrl+↵" elsewhere, the way the app writes key hints. */
export function shortcutHint(shortcut: string): string {
  const modifiers = usesMacShortcuts() ? MAC_MODIFIERS : OTHER_MODIFIERS;
  return shortcut.split('+').map((key) => modifiers[key] ?? KEY_GLYPHS[key] ?? key).join('');
}

/** An item as Menu draws it, for a menu that no ⋯ opens. */
export function menuItem({ tone, busy, shortcut, offReason, describedBy, ...item }: MoreMenuItem): MenuItem {
  const off = Boolean(item.disabled || busy);
  const why = off && offReason;
  return {
    ...item,
    ...(why && {
      id: item.id ?? item.key ?? (typeof item.label === 'string' ? item.label : undefined),
      label: (
        <>
          <span className="block truncate">{item.label}</span>
          <span className="block max-w-[16rem] whitespace-normal text-xs text-ink-3">{why}</span>
        </>
      ),
    }),
    danger: item.danger || tone === 'danger',
    disabled: off,
    hint: why ? undefined : shortcut ? shortcutHint(shortcut) : item.hint,
    aria: { 'aria-keyshortcuts': shortcut, 'aria-describedby': describedBy, 'aria-busy': busy || undefined, ...item.aria },
  };
}

/** The items that show, in one list. */
export function moreMenuItems(items: MoreMenuItems): MoreMenuItem[] {
  return items.flatMap((item) => (!item ? [] : 'length' in item ? moreMenuItems(item) : [item]));
}

export function MoreMenu({ items, size = 'sm', side = 'bottom', quiet = false, label, id, labelledBy, onOpen }: MoreMenuProps) {
  const { t } = useTranslation('shell');
  const shown = moreMenuItems(items).map(menuItem);
  if (shown.length === 0) return null;
  const name = label ?? t('ui.actionBar.moreActions');
  return (
    <Menu
      trigger={(
        <Button icon variant={quiet ? 'subtle' : 'default'} size={size} id={id} className="shrink-0" aria-label={name} aria-labelledby={labelledBy}>
          <Icon of={Ellipsis} size={ICON_SIZE[size]} />
        </Button>
      )}
      items={shown}
      side={side}
      align="end"
      ariaLabel={name}
      onOpenChange={(open) => { if (open) onOpen?.(); }}
    />
  );
}

export default MoreMenu;
