import { createContext, useContext, useLayoutEffect, useMemo, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../lib/cn';

// The titlebar owns two slots that views fill without lifting their state:
//
//   • header     the active view's breadcrumbs / title and its view actions
//   • attention  app-wide attention (Code's "needs you" bell), hosted by the
//                sidebar's brand row or rail, in every view
//
// A view renders <AppHeader>…</AppHeader> where its header used to be; the
// content portals into the titlebar, so it keeps the view's state, refs and
// handlers. Where no titlebar is mounted (MobileShell, isolated tests) the
// header renders inline with the padding the views used to carry.
//
// Both workspaces stay mounted while one is hidden, so the header slot is
// gated by AppHeaderScope: only the visible workspace may write into it.

interface Slots {
  header: HTMLElement | null;
  attention: HTMLElement | null;
  setHeader: (el: HTMLElement | null) => void;
  setAttention: (el: HTMLElement | null) => void;
}

const SlotContext = createContext<Slots>({ header: null, attention: null, setHeader: () => {}, setAttention: () => {} });
const ScopeContext = createContext(true);
// Set by Page: a header rendered inside one lines up with the page's column.
export const InPageContext = createContext(false);

export function AppHeaderProvider({ children }: { children: ReactNode }) {
  const [header, setHeader] = useState<HTMLElement | null>(null);
  const [attention, setAttention] = useState<HTMLElement | null>(null);
  const value = useMemo(() => ({ header, attention, setHeader, setAttention }), [header, attention]);
  return <SlotContext.Provider value={value}>{children}</SlotContext.Provider>;
}

export function useAppHeaderSlots() {
  return useContext(SlotContext);
}

// Whether the surrounding workspace is the one on screen.
export function useAppHeaderScopeActive() {
  return useContext(ScopeContext);
}

export function AppHeaderScope({ active, children }: { active: boolean; children: ReactNode }) {
  return <ScopeContext.Provider value={!!active}>{children}</ScopeContext.Provider>;
}

// `as="div"` for a header placed inside another banner (MobileShell's top
// bar), so the page doesn't get a second banner landmark.
export function AppHeader({ children, className, as: Tag = 'header' }: { children: ReactNode; className?: string; as?: 'header' | 'div' }) {
  const { header } = useContext(SlotContext);
  const active = useContext(ScopeContext);
  const inPage = useContext(InPageContext);
  if (!header) {
    return (
      <Tag
        className={cn(
          'app-header-inline flex items-center justify-between gap-3 shrink-0 min-w-0 overflow-hidden',
          // The crumb's own 6px brings its text to the page's edge.
          'py-3.5 pl-[26px] pr-7 max-sm:pl-2 max-sm:pr-3.5',
          className,
        )}
      >
        {children}
      </Tag>
    );
  }
  if (!active) return null;
  return createPortal(
    <div className={cn('app-titlebar__view', inPage && 'is-page', className)}>{children}</div>,
    header,
  );
}

// Starts the titlebar's header on the left edge of a centred column: `ref`
// itself, or the chat column inside it. Measured, because panels docked beside
// the view move the column but not the titlebar.
export function useHeaderEdge(ref: RefObject<HTMLElement | null>, enabled = true) {
  const { header } = useContext(SlotContext);
  const active = useContext(ScopeContext);
  useLayoutEffect(() => {
    const column = ref.current?.querySelector('.chat-column') ?? ref.current;
    if (!header || !active || !enabled || !column?.parentElement || typeof ResizeObserver === 'undefined') return undefined;
    const place = () => header.style.setProperty('--header-edge', `${column.getBoundingClientRect().left - header.getBoundingClientRect().left}px`);
    place();
    // The parent: a column at its full width moves without resizing.
    const resize = new ResizeObserver(place);
    resize.observe(column.parentElement);
    return () => { resize.disconnect(); header.style.removeProperty('--header-edge'); };
  }, [ref, header, active, enabled]);
}

// Portals into the app-wide attention slot. `fallback` renders in place when
// there is no titlebar (MobileShell, tests), so the control is never lost.
export function AppAttention({ children, fallback = null }: { children: ReactNode; fallback?: ReactNode }) {
  const { attention } = useContext(SlotContext);
  if (!attention) return <>{fallback}</>;
  return createPortal(children, attention);
}
