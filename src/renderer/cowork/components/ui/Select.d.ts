import type { ComponentType, CSSProperties, ReactElement, ReactNode } from 'react';
import type { ClassValue } from 'clsx';

export interface SelectOption {
  value?: string;
  label?: ReactNode;
  triggerLabel?: ReactNode;
  description?: ReactNode;
  meta?: ReactNode;
  disabled?: boolean;
  title?: string;
  icon?: ReactNode;
  separator?: boolean;
  group?: ReactNode;
  options?: SelectOption[];
}

export interface SelectProps {
  value?: string;
  onValueChange?: (value: string) => void;
  onOpenChange?: (open: boolean) => void;
  options?: SelectOption[];
  placeholder?: string;
  variant?: 'field' | 'pill' | 'quiet' | 'unstyled';
  /** Icon before the value; quiet variant only. */
  leading?: ReactNode;
  /** Drawn after the value, before the chevron. */
  trailing?: ReactNode;
  'aria-describedby'?: string;
  size?: 'md' | 'sm';
  disabled?: boolean;
  loading?: boolean;
  invalid?: boolean;
  label?: ReactNode;
  /** false: the pill shows no "Label:" prefix; ariaLabel still names it. */
  showLabel?: boolean;
  menuLabel?: ReactNode;
  /** An element under the options, such as a note on what a pick does, which
   *  takes the id the list's aria-describedby names; renders nothing when unset. */
  menuFooter?: ReactElement<{ id?: string }>;
  /** Names the trigger and the open list. */
  ariaLabel?: string;
  title?: string;
  id?: string;
  name?: string;
  width?: number | string;
  minWidth?: number | string;
  /** Floor for the popup's width; the popup otherwise matches the trigger's width. */
  menuMinWidth?: number | string;
  /** The popup moves within the window, over its trigger if it must, so a long
   *  list takes the window's height before it scrolls. */
  menuFitsWindow?: boolean;
  /** Where the popup lines up along its trigger; unset keeps it centered. */
  menuAlign?: 'start' | 'center' | 'end';
  className?: string;
  style?: CSSProperties;
  zIndex?: number;
}

/**
 * Class names for a Select trigger. Combobox uses it so its trigger looks the
 * same. Only the field variant has a distinct `sm` size.
 */
export function triggerVariants(props?: {
  variant?: 'field' | 'pill' | 'quiet' | null;
  size?: 'md' | 'sm' | null;
  class?: ClassValue;
  className?: ClassValue;
}): string;

/** A heading row inside a picker popup; renders nothing without children. */
export function PickerMenuHeading(props: { children?: ReactNode }): JSX.Element | null;

export const Select: ComponentType<SelectProps>;
export default Select;
