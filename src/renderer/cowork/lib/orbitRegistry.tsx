// Single OrbitMorph anchored to one registered "slot" (ChatView uses
// the streaming ANTON header only). Slots register via useOrbitSlot;
// OrbitProvider reads the active slot id + streamState and positions
// the morph in canvas coordinates.
//
// Position (top/left) snaps on every layout/scroll tick — no transition,
// or the orb would lag behind the slot while scrolling. Opacity/scale
// still ease. Recomputed on:
//   - slot id change
//   - registered slot ref change (mount/unmount)
//   - window resize
//   - scroll inside the conversation column (passed in via scrollRef)
//   - a ResizeObserver on the active slot itself (handles content
//     reflow as steps stream in)
//   - a ResizeObserver on the scroll container's content, since content
//     growing above the slot (the instant first take) moves it without
//     resizing it

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { OrbitMorph } from '../components/ui';
import type { OrbitState } from '../components/ui/OrbitMorph';

const OrbitContext = createContext<{ register: (id: string, el: Element | null) => void } | null>(null);

export function useOrbitSlot(id: string) {
  const ctx = useContext(OrbitContext);
  // Returns a callback ref: pass to ref={cb} on the element you want
  // the orb to anchor to. No-op when no provider is mounted.
  return useCallback(
    (el: Element | null) => {
      if (!ctx) return;
      ctx.register(id, el);
    },
    [ctx, id]
  );
}

export function OrbitProvider({
  // The relative-positioned ancestor the orb is laid against. The
  // provider renders an absolute-positioned canvas inside this element
  // (passed by ref) and the orb's top/left are computed relative to it.
  canvasRef,
  // Optional scroll container — when it scrolls, slot rects move,
  // so we recompute. Defaults to window.
  scrollRef,
  // Visual config
  size = 22,
  // 'thinking' while the work is in flight, 'done' once resolved,
  // 'idle' between requests. `null` hides the orb entirely.
  state = null,
  // The currently active slot id, or null to hide.
  activeSlot = null,
  children,
}: {
  canvasRef?: RefObject<HTMLElement | null>;
  scrollRef?: RefObject<HTMLElement | null>;
  size?: number;
  state?: OrbitState | null;
  activeSlot?: string | null;
  children?: ReactNode;
}) {
  // Slot registry — mutable map kept in a ref so register() doesn't
  // trigger re-renders of unrelated consumers.
  const slotsRef = useRef(new Map<string, Element>());
  // Position the orb is currently rendered at. State so it triggers
  // a paint.
  const [pos, setPos] = useState({ top: 0, left: 0, visible: false });
  // The canvas element, read once canvasRef has populated so the portal
  // (which needs the element) actually mounts.
  const [canvasEl, setCanvasEl] = useState<HTMLElement | null>(null);
  useEffect(() => { setCanvasEl(canvasRef?.current ?? null); }, [canvasRef]);

  // Bumped whenever a slot element mounts/unmounts so the position
  // recomputes even when the SAME slot id moves between elements
  // (e.g. `header:streaming` jumps from the pre-step placeholder to
  // the ThinkingBlock header once steps arrive).
  const [slotVersion, setSlotVersion] = useState(0);

  const register = useCallback((id: string, el: Element | null) => {
    if (el == null) {
      slotsRef.current.delete(id);
    } else {
      slotsRef.current.set(id, el);
    }
    setSlotVersion((n) => n + 1);
  }, []);

  const compute = useCallback(() => {
    if (!activeSlot || !canvasRef?.current) {
      setPos((p) => (p.visible ? { ...p, visible: false } : p));
      return;
    }
    const slot = slotsRef.current.get(activeSlot);
    if (!slot) {
      setPos((p) => (p.visible ? { ...p, visible: false } : p));
      return;
    }
    const slotRect = slot.getBoundingClientRect();
    const canvasRect = canvasRef.current.getBoundingClientRect();
    // Center the orb on the slot's bounding box centre.
    const cx = slotRect.left + slotRect.width / 2 - canvasRect.left;
    const cy = slotRect.top + slotRect.height / 2 - canvasRect.top;
    const top = Math.round(cy - size / 2);
    const left = Math.round(cx - size / 2);
    // The transcript scrolls on up under the titlebar; the orb stops at its edge.
    const visible = top >= 0;
    setPos((p) => (p.visible === visible && p.top === top && p.left === left ? p : { top, left, visible }));
  }, [activeSlot, canvasRef, size]);

  // Recompute when the active slot id, the size, or any registered
  // slot element changes. Also wire up listeners below so the orb
  // tracks layout reflows.
  useLayoutEffect(() => {
    compute();
  }, [compute, slotVersion]);

  useEffect(() => {
    const onResize = () => compute();
    window.addEventListener('resize', onResize);
    const scrollEl = scrollRef?.current;
    scrollEl?.addEventListener('scroll', onResize, { passive: true });

    let ro: ResizeObserver | undefined;
    const target = activeSlot ? slotsRef.current.get(activeSlot) : null;
    if (target && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => compute());
      ro.observe(target);
      const content = scrollEl?.firstElementChild;
      if (content) ro.observe(content);
    }

    return () => {
      window.removeEventListener('resize', onResize);
      scrollEl?.removeEventListener('scroll', onResize);
      if (ro) ro.disconnect();
    };
  }, [compute, activeSlot, scrollRef]);

  const ctx = useMemo(() => ({ register }), [register]);

  // Portal the orb into the canvas element itself. That way the
  // canvas's `overflow: hidden` (or any clip on its ancestors) bounds
  // the orb naturally — it can never leak past the conv column into
  // the rail. Without the portal, the orb is a sibling of the canvas
  // and only the chat outer's clip applies, which is too permissive.
  const orbNode = state ? (
    <div
      aria-hidden="true"
      className="absolute pointer-events-none z-[6] [transition:opacity_var(--dur-layout)_ease,transform_var(--dur-layout)_ease]"
      style={{
        // Dynamic: measured position + prop size, plus the visibility fade/scale.
        top: pos.top, left: pos.left,
        width: size, height: size,
        opacity: pos.visible ? 1 : 0,
        transform: pos.visible ? 'scale(1)' : 'scale(0.6)',
      }}
    >
      <OrbitMorph state={state} size={size} />
    </div>
  ) : null;

  return (
    <OrbitContext.Provider value={ctx}>
      {children}
      {orbNode && canvasEl && createPortal(orbNode, canvasEl)}
    </OrbitContext.Provider>
  );
}
