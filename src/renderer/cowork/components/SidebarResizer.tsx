import { useLayoutEffect, useState } from 'react';

import { useTranslation } from '../../lib/i18n';
import { SIDEBAR_DEFAULT_PX } from '../lib/dockedPanels';

// Where the person's own width is kept, per device.
const WIDTH_KEY = 'cowork.sidebarWidth';
// The narrowest that holds the macOS window buttons, the toggle and the
// workspace switch in one row.
const MIN_PX = 240;
const STEP_PX = 20;

function readWidth() {
  try {
    return Number(window.localStorage.getItem(WIDTH_KEY)) || SIDEBAR_DEFAULT_PX;
  } catch {
    return SIDEBAR_DEFAULT_PX;
  }
}

/**
 * The divider on the open sidebar's right edge: drag it, use the arrow keys, or
 * double-click for the default width. It sets --sidebar-w itself, so a drag
 * renders nothing else. `max` is what the window can spare just now
 * (sidebarMaxWidth); a wider choice is kept for when there is room again.
 */
export function SidebarResizer({ max }: { max: number }) {
  const { t } = useTranslation('shell');
  const [chosen, setChosen] = useState(readWidth);
  const fit = (px: number) => Math.round(Math.min(max, Math.max(MIN_PX, px)));
  const width = fit(chosen);

  useLayoutEffect(() => {
    document.documentElement.style.setProperty('--sidebar-w', `${width}px`);
  }, [width]);
  useLayoutEffect(() => () => { document.documentElement.style.removeProperty('--sidebar-w'); }, []);
  const choose = (px: number) => {
    setChosen(px);
    try {
      window.localStorage.setItem(WIDTH_KEY, String(px));
    } catch {
      // Storage blocked (private window, quota): the width lasts this session.
    }
  };

  return (
    <div className="sidebar-resizer">
      <div
        className="side-panel__resize"
        role="separator"
        aria-label={t('sidebar.resize')}
        aria-orientation="vertical"
        aria-valuemin={MIN_PX}
        aria-valuemax={max}
        aria-valuenow={width}
        tabIndex={0}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          // The sidebar starts at the window's left edge.
          if (event.currentTarget.hasPointerCapture(event.pointerId)) choose(fit(event.clientX));
        }}
        onDoubleClick={() => choose(SIDEBAR_DEFAULT_PX)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          choose(fit(width + (event.key === 'ArrowRight' ? STEP_PX : -STEP_PX)));
        }}
      />
    </div>
  );
}
