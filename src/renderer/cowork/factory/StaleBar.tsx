/* A stale list's bar, as ST-Lists draws it: a 7px dot in the Idle dot's
   muted ink (parts.css) before the line, in a 5% ink fill with 7px
   corners. size="list" is W-Conn's larger bar across a main-area list: 8px
   corners, 7px by 10px padding, 12px type and the dot 8px before it. */
import type { ReactNode } from 'react';
import './parts/parts.css';

const SIZES = {
  side: 'inline-flex gap-1.5 self-start justify-self-start rounded-[7px] px-2 py-[5px] text-[11.5px]',
  list: 'flex gap-2 rounded-[8px] px-2.5 py-[7px] text-[12px]',
};

export function StaleBar({ children, size = 'side' }: { children: ReactNode; size?: keyof typeof SIZES }) {
  return <p role="status"
    className={`m-0 items-center bg-[color:color-mix(in_srgb,var(--ink)_5%,transparent)] font-body text-ink-3 ${SIZES[size]}`}>
    <span aria-hidden="true" className="h-[7px] w-[7px] shrink-0 rounded-full bg-[color:var(--factory-ink-idle)]" />
    {children}
  </p>;
}
