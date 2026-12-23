import type { ComponentPropsWithoutRef, CSSProperties } from 'react';
import { cn } from '../lib/cn';
import { useBreakpoint } from '../hooks/useBreakpoint';
import { useReportDockedPanel } from '../lib/dockedPanels';
import { useAppHeaderScopeActive } from './appHeader';

type PanelStyle = CSSProperties & { '--side-panel-w'?: string; '--side-panel-float-w'?: string };

const px = (value: number | string) => (typeof value === 'number' ? `${value}px` : value);

// The one frame for every panel that opens on the right of a view: chat's and
// a project's side panel, Code's Files, Review and Preview, the shared
// browser, the artifact viewer's side panel and the Use Case Gallery.
//
// Docked, it is a flush full-height column with a rule on its left, the
// mirror of the sidebar. Floating (below the width where a panel fits beside
// the content, or wherever a caller always floats it), it is one card over
// the content: under the titlebar, so the titlebar's buttons stay usable, 9px
// in from the window, with a scrim that closes it when `onDismiss` is given.
//
// `width` sizes the docked column; `floatWidth` caps the floating card
// (defaults to `width`). A panel that stays mounted while closed passes
// `open`; docked and open, it tells App how much room it takes (`dockWidth`,
// else `width`, else 320), so the sidebar can step down to its rail in a
// narrow window. Each panel keeps its own content and header text;
// `side-panel__header` and `side-panel__resize` give them one header row and
// one drag handle.
export function SidePanel({
  floating,
  onDismiss,
  dismissLabel,
  width,
  floatWidth,
  open = true,
  dockWidth,
  className,
  style,
  children,
  ...rest
}: ComponentPropsWithoutRef<'aside'> & {
  /** Overrides the width-based choice (useBreakpoint's paneFloats). */
  floating?: boolean;
  onDismiss?: () => void;
  dismissLabel?: string;
  width?: number | string;
  floatWidth?: number | string;
  open?: boolean;
  /** The room it takes docked, when `width` is not a number of pixels. */
  dockWidth?: number;
}) {
  const { paneFloats } = useBreakpoint();
  const floats = floating ?? paneFloats;
  const onScreen = useAppHeaderScopeActive();
  useReportDockedPanel(!floats && open && onScreen, dockWidth ?? (typeof width === 'number' ? width : 320));
  const panelStyle: PanelStyle = { ...style };
  if (width != null) panelStyle['--side-panel-w'] = px(width);
  if (floatWidth != null) panelStyle['--side-panel-float-w'] = px(floatWidth);
  return (
    <>
      {floats && onDismiss && (
        <button type="button" className="side-panel-scrim" aria-label={dismissLabel} onClick={onDismiss} />
      )}
      <aside {...rest} className={cn('side-panel', floats && 'is-floating', className)} style={panelStyle}>
        {children}
      </aside>
    </>
  );
}
