// A page may focus a field of its own as it loads. When the preview reloads
// by itself (the agent rebuilt the artifact) while the person types in the
// chat, the rest of their message would land in the page. This gives the focus
// back to the field they were typing in, until shortly after the page loads.
// A click in the page during that moment still reaches it, but the focus
// returns to the field: the two look the same from outside the frame.
import { useCallback, useEffect, useRef } from 'react';
import { isTextEntry } from '../../lib/isTextEntry';

// Pages often focus from a timer or a script that runs after `load`.
const SETTLE_MS = 1000;

/** Returns the function to call as a reload starts. */
export function useTypingKeptOnReload(iframeRef: React.RefObject<HTMLIFrameElement | null>, iframeReady: boolean) {
  const stopRef = useRef<(() => void) | null>(null);

  const keepTyping = useCallback(() => {
    stopRef.current?.();
    const onFocusOut = (event: FocusEvent) => {
      const field = event.target;
      if (!(field instanceof HTMLElement) || !isTextEntry(field)) return;
      // activeElement settles on the frame right after the focus leaves.
      setTimeout(() => {
        if (iframeRef.current && document.activeElement === iframeRef.current) field.focus({ preventScroll: true });
      }, 0);
    };
    document.addEventListener('focusout', onFocusOut);
    stopRef.current = () => {
      document.removeEventListener('focusout', onFocusOut);
      stopRef.current = null;
    };
  }, [iframeRef]);

  useEffect(() => {
    if (!iframeReady) return undefined;
    const timer = setTimeout(() => stopRef.current?.(), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [iframeReady]);
  useEffect(() => () => stopRef.current?.(), []);

  return keepTyping;
}
