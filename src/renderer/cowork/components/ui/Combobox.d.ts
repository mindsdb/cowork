import type { CSSProperties, ReactNode } from 'react';

export type ComboboxItem = {
  value: string;
  label: string;
  disabled?: boolean;
  title?: string;
  /** Explains the row: an info icon after the label, with this as its tooltip. */
  info?: string;
  icon?: ReactNode;
  tag?: string;
  action?: ReactNode;
  /** Quiet text beside the name: what the row stands for right now. */
  detail?: string;
  /** Shows `detail` in the warning colour. */
  detailWarning?: boolean;
  [key: string]: unknown;
};

export type ComboboxGroup = {
  key: string;
  name: string | null;
  items: ComboboxItem[];
  className?: string;
};

export type ComboboxProps = {
  value?: string | null;
  onValueChange?: (value: string) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  groups?: ComboboxGroup[];
  filter?: (item: ComboboxItem, query: string, contains: (value: string, query: string) => boolean) => boolean;
  renderValue?: (selected: ComboboxItem | null) => ReactNode;
  placeholder?: string;
  searchPlaceholder?: string;
  searchAriaLabel?: string;
  menuLabel?: ReactNode;
  emptyText?: string;
  variant?: 'field' | 'unstyled';
  /** The trigger's caret: `updown` (the default) for a picker, `down` among menu pills. */
  caret?: 'updown' | 'down';
  size?: 'sm' | 'md';
  disabled?: boolean;
  loading?: boolean;
  invalid?: boolean;
  ariaLabel?: string;
  title?: string;
  id?: string;
  width?: string | number;
  minWidth?: string | number;
  className?: string;
  style?: CSSProperties;
  zIndex?: number;
};

export function Combobox(props: ComboboxProps): ReactNode;
export default Combobox;
