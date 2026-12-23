import { useEffect, useState } from 'react';

/* Bumps whenever the app's theme, skin or custom accent changes (they live
   on body: data-theme, data-skin, and the inline accent style), so a
   drawing made from the tokens can redraw in the new palette. Same body
   observer the terminal and browser panel use. */
export function useThemeVersion() {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return undefined;
    const observer = new MutationObserver(() => setVersion((v) => v + 1));
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-theme', 'data-skin', 'style'] });
    return () => observer.disconnect();
  }, []);
  return version;
}
