import type { ReactElement } from 'react';

export interface AppTitlebarProps {
  onOpenDrawer?: (() => void) | null;
  openDrawerLabel?: string;
  shortcut?: string;
}

export default function AppTitlebar(props: AppTitlebarProps): ReactElement;
