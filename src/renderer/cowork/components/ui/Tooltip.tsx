// Tooltip — a hover/focus hint built on Base UI's Tooltip.
//
// Why a primitive: hover hints were previously done with the native
// `title=""` attribute, which can't be styled, has an inconsistent OS
// delay, and never shows on keyboard focus. Base UI gives us delay
// control, focus support, collision-aware positioning, and a portal
// (so it escapes the artifact modal's clipping / stacking context).
// We own only the skin, wired to the same `--ink` / `--surface` tokens
// the rest of the app uses, so it reads as an inverted high-contrast
// pill in both light and dark themes.
//
//   <Tooltip content="Open local folder">
//     <button>{icon}</button>
//   </Tooltip>

import type { CSSProperties, PointerEventHandler, ReactElement, ReactNode, RefObject } from 'react';
import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';

type CollisionAvoidance = BaseTooltip.Positioner.Props['collisionAvoidance'];

// Used only until globals.css has loaded; the token sets the real delay.
const DEFAULT_DELAY_MS = 0;

// Parses a CSS time ("0", "0ms", "0s", "250ms", "0.8s"). Returns null for
// an empty or unreadable value so the caller falls back to the default.
export function parseTooltipDelay(raw: string): number | null {
  const match = /^(\d*\.?\d+)(ms|s)?$/.exec(raw.trim());
  if (!match) return null;
  return parseFloat(match[1]) * (match[2] === 's' ? 1000 : 1);
}

// The open delay comes from the `--tooltip-delay` motion token on :root
// (globals.css). The first readable value is cached for the session; an
// unreadable one (stylesheet not loaded yet) is retried on the next render.
let cachedDelay: number | null = null;

export function tokenDelay(): number {
  if (cachedDelay != null) return cachedDelay;
  if (typeof document === 'undefined') return DEFAULT_DELAY_MS;
  const parsed = parseTooltipDelay(
    getComputedStyle(document.documentElement).getPropertyValue('--tooltip-delay'),
  );
  if (parsed == null) return DEFAULT_DELAY_MS;
  cachedDelay = parsed;
  return parsed;
}

export interface TooltipProps {
  content: ReactNode;
  children: ReactElement;
  side?: 'top' | 'bottom' | 'left' | 'right';
  sideOffset?: number;
  // Where along its side the bubble lines up with the trigger (Base UI's default: center).
  align?: 'start' | 'center' | 'end';
  // How far the bubble moves along its side from that line, in px.
  alignOffset?: number;
  // Overrides the `--tooltip-delay` token for this one tooltip.
  delay?: number;
  className?: string;
  // Skip the hint-bubble skin, for a richer preview its className styles.
  unstyled?: boolean;
  // Controlled open, for a hint that a tap also opens (touch has no hover).
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  // Whether a click on the trigger closes the hint (Base UI's default: yes).
  closeOnClick?: boolean;
  // Where the bubble goes when its side doesn't fit (Base UI's default: the opposite side).
  collisionAvoidance?: CollisionAvoidance;
}

const POPUP_STYLE: CSSProperties = {
  background: 'var(--ink)',
  color: 'var(--surface)',
  fontFamily: 'var(--font-body)',
  fontSize: 11.5,
  fontWeight: 500,
  lineHeight: 1.3,
  padding: '5px 9px',
  borderRadius: 7,
  /* Floating, like every popover: the elevation ladder has one level for
     anything drawn over the page. */
  boxShadow: 'var(--sh-popup)',
  maxWidth: 240,
  userSelect: 'none',
};

export interface TooltipBubbleProps {
  children: ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  sideOffset?: number;
  align?: 'start' | 'center' | 'end';
  alignOffset?: number;
  className?: string;
  unstyled?: boolean;
  // The element the bubble points at, when no Trigger of its Root does.
  anchor?: RefObject<Element | null>;
  onPointerEnter?: PointerEventHandler<HTMLDivElement>;
  onPointerLeave?: PointerEventHandler<HTMLDivElement>;
  collisionAvoidance?: CollisionAvoidance;
}

/* The bubble itself: the portal, positioner and popup in this skin. Tooltip
   renders it under its own Root and Trigger. A caller that opens the Root
   itself, with no Trigger, passes `anchor` (FigureMark, which mounts the Root
   only on first hover or focus). */
export function TooltipBubble({
  children,
  side = 'bottom',
  sideOffset = 8,
  align,
  alignOffset,
  className,
  unstyled,
  anchor,
  onPointerEnter,
  onPointerLeave,
  collisionAvoidance,
}: TooltipBubbleProps) {
  return (
    <BaseTooltip.Portal>
      <BaseTooltip.Positioner anchor={anchor} side={side} sideOffset={sideOffset} align={align} alignOffset={alignOffset}
        collisionAvoidance={collisionAvoidance} style={{ zIndex: 2000 }}>
        <BaseTooltip.Popup
          className={className}
          style={unstyled ? undefined : POPUP_STYLE}
          onPointerEnter={onPointerEnter}
          onPointerLeave={onPointerLeave}
        >
          {children}
        </BaseTooltip.Popup>
      </BaseTooltip.Positioner>
    </BaseTooltip.Portal>
  );
}

export function Tooltip({
  content,
  children,
  side = 'bottom',
  sideOffset = 8,
  align,
  alignOffset,
  delay,
  className,
  unstyled,
  open,
  onOpenChange,
  closeOnClick,
  collisionAvoidance,
}: TooltipProps) {
  // No content → render the trigger bare so callers can pass a
  // possibly-empty label without branching.
  if (content == null || content === '') return children;
  return (
    <BaseTooltip.Root open={open} onOpenChange={onOpenChange ? (next) => onOpenChange(next) : undefined}>
      <BaseTooltip.Trigger delay={delay ?? tokenDelay()} closeOnClick={closeOnClick} render={children} />
      <TooltipBubble side={side} sideOffset={sideOffset} align={align} alignOffset={alignOffset} className={className} unstyled={unstyled}
        collisionAvoidance={collisionAvoidance}>
        {content}
      </TooltipBubble>
    </BaseTooltip.Root>
  );
}

export default Tooltip;
