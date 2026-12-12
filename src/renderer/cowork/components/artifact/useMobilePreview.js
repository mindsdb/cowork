import { useLayoutEffect, useState } from 'react';

// Give the existing sandbox a desktop viewport. Changing its geometry keeps
// the frame's JS, forms and navigation alive, even on a different origin.
const DESKTOP_WIDTH = 1280;

export function useMobilePreview(frame, mode, ready) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (mode !== 'fit') return;
    const box = frame.current?.parentElement;
    if (!box) return;
    const measure = () => setWidth(box.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [frame, mode, ready]);

  if (mode === 'desktop') return { width: DESKTOP_WIDTH, display: 'block' };
  if (mode !== 'fit' || !width) return null;
  const scale = Math.min(1, width / DESKTOP_WIDTH);
  return {
    display: 'block',
    width: DESKTOP_WIDTH,
    height: `${100 / scale}%`,
    transformOrigin: 'top left',
    transform: `scale(${scale})`,
  };
}
