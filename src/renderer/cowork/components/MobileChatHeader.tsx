import { createContext, useContext } from 'react';
import { createPortal } from 'react-dom';

export const MobileChatHeaderTarget = createContext<HTMLElement | null>(null);

type ChatHeaderPlacementProps = { children: React.ReactNode };

export function ChatHeaderPlacement({ children }: ChatHeaderPlacementProps) {
  const target = useContext(MobileChatHeaderTarget);
  return target ? createPortal(children, target) : children;
}
