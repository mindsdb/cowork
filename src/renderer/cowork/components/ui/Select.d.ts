import type { ComponentType, CSSProperties, ReactNode } from 'react';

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
  size?: 'md' | 'sm';
  disabled?: boolean;
  loading?: boolean;
  invalid?: boolean;
  label?: ReactNode;
  /** false: the pill shows no "Label:" prefix; ariaLabel still names it. */
  showLabel?: boolean;
  menuLabel?: ReactNode;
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

declare const Select: ComponentType<SelectProps>;
export default Select;
