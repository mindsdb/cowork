import type { ComponentType, ReactNode } from 'react';

export const SettingsLayoutContext: {
  Provider: ComponentType<{ value: { mobile: boolean }; children?: ReactNode }>;
};

export function SettingsGroup(props: {
  title?: ReactNode;
  /** A short line under the heading saying what the group is for. */
  description?: ReactNode;
  children?: ReactNode;
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  /** The boards' plain card on desktop: a 14px title in the text color, over plain rows. */
  plain?: boolean;
}): ReactNode;

export function Section(props: {
  title?: ReactNode;
  subtitle?: ReactNode;
  notice?: ReactNode;
  children?: ReactNode;
  /** A plain card's row on desktop: the control at the right of a 340px column, centered on the row. */
  plain?: boolean;
}): ReactNode;

export function SettingsSectionPanel(props: {
  children?: ReactNode;
  footer?: ReactNode;
  autoSaved?: boolean;
}): ReactNode;
