import type { ComponentType, ReactElement, ReactNode } from 'react';

export interface MenuItem {
  id?: string;
  key?: string;
  icon?: ReactNode;
  label?: ReactNode;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  hint?: ReactNode;
  title?: string;
  keepOpen?: boolean;
  divider?: boolean;
  separator?: boolean;
  submenu?: MenuItem[];
  heading?: ReactNode;
  /** Spread onto the item, e.g. `{ role: 'menuitemradio', 'aria-checked': true }`. */
  aria?: Record<string, unknown>;
}

export interface MenuProps {
  trigger?: ReactElement;
  items?: MenuItem[];
  open?: boolean;
  anchor?: DOMRect | Element | null;
  onClose?: () => void;
  zIndex?: number;
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  /** Min width in px; 'anchor' makes the popup exactly as wide as its trigger. */
  width?: number | 'anchor';
  popupClassName?: string;
  ariaLabel?: string;
  tooltip?: ReactNode;
  /** Where focus goes when the menu closes (Base UI's Menu.Popup finalFocus). */
  finalFocus?: boolean | { current: HTMLElement | null } | ((closeType: unknown) => boolean | HTMLElement | null | void);
  onOpenChange?: (open: boolean, details?: unknown) => void;
}

export const Menu: ComponentType<MenuProps>;
export default Menu;

/** Whether an anchored menu's fly-out stays open through this close reason. */
export function submenuFocusOutIgnored(reason?: string): boolean;
