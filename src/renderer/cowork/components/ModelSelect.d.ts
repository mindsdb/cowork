import type { CSSProperties, ReactNode } from 'react';

export interface ModelSelectOption {
  value: string;
  label: string;
  /** The closed trigger's name for this option, when it differs from the menu row's. */
  triggerLabel?: string;
  disabled?: boolean;
  /** The wallet or the spent allowance closes the row; an "Add credits" button attaches. */
  locked?: boolean;
  /** An org admin's model rule closes the row; no credits action attaches. */
  restricted?: boolean;
  /** A spent budget closes the row; no credits action attaches. */
  budgetReached?: boolean;
  title?: string;
  tag?: string;
  maker?: string;
  provider?: string;
  pin?: 'top' | 'bottom';
  action?: ReactNode;
}

export interface ModelSelectProps {
  value?: string;
  onValueChange?: (value: string) => void;
  onOpenChange?: (open: boolean) => void;
  options?: ModelSelectOption[];
  placeholder?: string;
  emptyText?: string;
  menuLabel?: ReactNode;
  variant?: 'field' | 'pill' | 'unstyled';
  size?: 'sm' | 'md';
  disabled?: boolean;
  loading?: boolean;
  ariaLabel?: string;
  title?: string;
  id?: string;
  width?: number | string;
  minWidth?: number | string;
  className?: string;
  style?: CSSProperties;
  zIndex?: number;
  /** Drawn in the closed pill after the model's name, before the chevron. */
  trailing?: ReactNode;
  'aria-describedby'?: string;
}

export function ModelSelect(props: ModelSelectProps): ReactNode;
export default ModelSelect;
