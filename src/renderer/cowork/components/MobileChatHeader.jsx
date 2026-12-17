import { createContext, useContext } from 'react';
import { createPortal } from 'react-dom';

export const MobileChatHeaderTarget = createContext(null);

export function ChatHeaderPlacement({ children }) {
  const target = useContext(MobileChatHeaderTarget);
  return target ? createPortal(children, target) : children;
}
