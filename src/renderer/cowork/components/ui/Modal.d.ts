import type { CSSProperties, ReactNode, RefObject } from 'react';

export interface ModalProps {
  open: boolean;
  onClose?: () => void;
  size?: 'sm' | 'md' | 'lg';
  layer?: 'default' | 'palette' | 'system';
  labelledBy?: string;
  ariaLabel?: string;
  closeOnBackdrop?: boolean;
  closeOnEsc?: boolean;
  dismissible?: boolean;
  lockBodyScroll?: boolean;
  width?: string | number;
  height?: string | number;
  maxHeight?: string | number;
  fullBleed?: boolean;
  placement?: 'center' | 'left' | 'right' | 'top' | 'bottom';
  leftOffset?: number;
  /** Dim the dialog under this one when it is opened over another (Base UI draws no nested backdrop by default). */
  backdropWhenNested?: boolean;
  slotStyles?: { backdrop?: CSSProperties; viewport?: CSSProperties; popup?: CSSProperties };
  /** Where focus goes when the dialog opens, as Base UI's `Dialog.Popup` takes it. */
  initialFocus?: boolean | RefObject<HTMLElement | null> | (() => boolean | HTMLElement | null);
  /** Where focus goes when the dialog closes, as Base UI's `Dialog.Popup` takes it. */
  finalFocus?: boolean | RefObject<HTMLElement | null> | (() => boolean | HTMLElement | null);
  children?: ReactNode;
}

export const LAYERS: { default: number; palette: number; system: number; takeover: number };
export function Modal(props: ModalProps): ReactNode;
export function ModalHeader(props: { id?: string; title?: ReactNode; subtitle?: ReactNode; onClose?: () => void; right?: ReactNode; leading?: ReactNode }): ReactNode;
export function ModalToolbar(props: { children?: ReactNode; flush?: boolean; style?: CSSProperties }): ReactNode;
export function ModalBody(props: { children?: ReactNode; padding?: string | number; background?: string; style?: CSSProperties }): ReactNode;
export function ModalFooter(props: { children?: ReactNode; cancel?: ReactNode; align?: CSSProperties['justifyContent']; style?: CSSProperties }): ReactNode;
export default Modal;
