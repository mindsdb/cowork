import type { ReactNode } from 'react';

import type { ModalProps } from './ui/Modal';

export interface ConfirmModalProps {
  open: boolean;
  title: string;
  message?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  confirmDisabled?: boolean;
  dismissableWhileBusy?: boolean;
  note?: string;
  busyLabel?: string;
  error?: string;
  /** Where focus goes when the dialog closes; Modal's finalFocus. */
  finalFocus?: ModalProps['finalFocus'];
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
}

export function ConfirmModal(props: ConfirmModalProps): JSX.Element | null;

export type ConfirmOptions = Omit<ConfirmModalProps, 'open' | 'onClose' | 'onConfirm'>;
export function useConfirm(): [(options: ConfirmOptions) => Promise<boolean>, JSX.Element];
