import { useEffect, useRef, useState, type FocusEvent, type PointerEvent } from 'react';
import { tokenDelay } from './Tooltip';

/* How long the tooltip stays after the pointer leaves its trigger, so the
   pointer can cross onto the tooltip without it closing. */
const CLOSE_GRACE_MS = 120;

/* Opens and closes a tooltip that mounts only while it is open, for a trigger
   a screen can draw by the hundred, such as a figure in an answer or a state
   in a list row. The caller draws a controlled Tooltip root with a
   TooltipBubble anchored to its trigger.

   The tooltip opens after the pointer rests on the trigger (the app's tooltip
   delay) or on keyboard focus, and closes on leave, blur, a press or Escape.
   The pointer can cross onto the tooltip without closing it. `openedBy` says
   which opened it, or is null while it is closed. */
export function useHoverTip() {
  const [openedBy, setOpenedBy] = useState<'pointer' | 'keyboard' | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = () => {
    if (timer.current != null) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  const after = (ms: number, next: typeof openedBy) => {
    clear();
    if (ms <= 0) setOpenedBy(next);
    else timer.current = setTimeout(() => setOpenedBy(next), ms);
  };
  const hide = () => { clear(); setOpenedBy(null); };
  const hideSoon = () => after(CLOSE_GRACE_MS, null);
  return {
    open: openedBy != null,
    openedBy,
    hide,
    triggerProps: {
      onPointerEnter: (event: PointerEvent) => { if (event.pointerType === 'mouse') after(tokenDelay(), 'pointer'); },
      onPointerLeave: (event: PointerEvent) => { if (event.pointerType === 'mouse') hideSoon(); },
      onFocus: (event: FocusEvent) => {
        let keyboard = true;
        try { keyboard = event.currentTarget.matches(':focus-visible'); } catch { /* no :focus-visible support */ }
        if (keyboard) after(tokenDelay(), 'keyboard');
      },
      onBlur: hide,
    },
    bubbleProps: { onPointerEnter: clear, onPointerLeave: hideSoon },
  };
}
