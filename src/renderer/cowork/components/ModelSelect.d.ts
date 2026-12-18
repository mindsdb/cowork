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
  /** Explains the row: an info icon after the label, with this as its tooltip. */
  info?: string;
  tag?: string;
  maker?: string;
  provider?: string;
  pin?: 'top' | 'bottom';
  action?: ReactNode;
}

export interface ModelSelectProps {
  value?: string;
  onValueChange?: (value: string) => void;
  /** Controlled open state; omit for the usual uncontrolled popup. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Reasoning-effort footer: the levels each model takes and its default. Omit for no footer. */
  modelEfforts?: Record<string, { efforts?: string[]; default?: string } | null | undefined> | null;
  effort?: string;
  onEffortChange?: (effort: string) => void;
  options?: ModelSelectOption[];
  placeholder?: string;
  emptyText?: string;
  menuLabel?: ReactNode;
  /** `menu-pill` is a pill drawn as a menu pill beside it: no maker mark, one down chevron. */
  variant?: 'field' | 'pill' | 'menu-pill' | 'unstyled';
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

/**
 * The fields a Model Router option carries for what it will run: `detail`
 * names the model and effort, `detailWarning` is set when the Settings model
 * can't run as it is. Empty without a status.
 */
export function routerDetailFields(
  status?: { text?: ReactNode; warning?: unknown } | null,
): { detail?: ReactNode; detailWarning?: unknown };

export function ModelSelect(props: ModelSelectProps): ReactNode;
export default ModelSelect;
