// A chat's right-hand column: the item beside the conversation (over it on a
// narrow window), with the divider that resizes it. `layout` is
// useSideColumnLayout's.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useReportDockedPanel } from '../../lib/dockedPanels';
import { SHARE_MAX, SHARE_MIN, docShare, docShareAt, docShareForKey } from '../doc/docLayout';
import type { useSideColumnLayout } from './useSideColumnLayout';
import './side-column.css';

type AreaRef = React.RefObject<HTMLElement | null>;
type Layout = ReturnType<typeof useSideColumnLayout>;

const pct = (share: number) => Math.round(share * 100);

/**
 * The divider. The pointer is captured on it, so the drag's moves and its end
 * (released, cancelled, or the capture lost) all arrive here, and nothing
 * outlives the column.
 */
export function Resizer({ areaRef, label, share, resizing, onResizing, onShare }: {
  areaRef: AreaRef;
  label: string;
  share: number | null;
  resizing: boolean;
  onResizing: (active: boolean) => void;
  onShare: (value: number) => void;
}) {
  const box = useRef<DOMRect | null>(null); // the chat area, measured when the drag starts
  const end = () => {
    if (!box.current) return;
    box.current = null;
    onResizing(false);
  };
  // Closed mid-drag: the chat area gets its column transition back.
  useEffect(() => () => { if (box.current) onResizing(false); }, [onResizing]);
  return (
    <div
      className="doc-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={pct(SHARE_MIN)}
      aria-valuemax={pct(SHARE_MAX)}
      aria-valuenow={pct(docShare(share))}
      tabIndex={0}
      data-active={resizing || undefined}
      onKeyDown={(e) => {
        const next = docShareForKey(share, e.key);
        if (next == null) return;
        e.preventDefault();
        onShare(next);
      }}
      onPointerDown={(e) => {
        if (!areaRef.current) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        box.current = areaRef.current.getBoundingClientRect();
        onResizing(true);
      }}
      onPointerMove={(e) => { if (box.current) onShare(docShareAt(box.current, e.clientX)); }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
    />
  );
}

// Puts the column's children in the chat's slot, or over the chat on a narrow
// window: a full-screen sheet (.phone-sheet), clear of the status bar and the
// keyboard. It goes on the page itself: inside the chat it sits below the
// phone's top bar (MobileShell), which then covers its header and X. Beside the
// chat the host element takes no box, so the children lay out as the slot's own.
function placeHost(host: HTMLDivElement, slot: HTMLDivElement, narrow: boolean) {
  host.className = narrow ? 'phone-sheet z-[52]' : '';
  host.style.display = narrow ? '' : 'contents';
  const parent = narrow ? document.body : slot;
  // moveBefore keeps an iframe's document and the focus; where the browser
  // lacks it, a moved iframe reloads.
  if (host.isConnected && 'moveBefore' in parent && typeof parent.moveBefore === 'function') parent.moveBefore(host, null);
  else parent.appendChild(host);
}

// The room it asks for beside the chat; in a window without it, the sidebar
// steps down to its rail.
const DOCK_PX = 480;

export default function SideColumn({ narrow, areaRef, layout, resizeLabel, children }: {
  narrow: boolean;
  areaRef: AreaRef;
  layout: Layout;
  resizeLabel: string;
  children: React.ReactNode;
}) {
  useReportDockedPanel(!narrow && !layout.expanded, DOCK_PX);
  // The children always render into this one element, which moves between the
  // chat and the page: a change of `narrow` then does not remount them, which
  // would drop unsaved text and abort a running edit.
  const [host] = useState(() => document.createElement('div'));
  // A ref callback, so the element is on the page before the children's layout
  // effects and focus calls run.
  const attach = useCallback((slot: HTMLDivElement | null) => {
    if (slot) placeHost(host, slot, narrow);
  }, [host, narrow]);
  // A layout cleanup: a passive one can leave an empty sheet on screen for a frame.
  useLayoutEffect(() => () => host.remove(), [host]);
  return (
    <>
      <div
        className={narrow ? 'hidden' : `side-column${layout.expanded ? ' is-expanded' : ''} relative min-w-0 min-h-0`}
        style={narrow ? undefined : { height: '100%' }}
      >
        {!narrow && !layout.expanded && (
          <Resizer
            areaRef={areaRef}
            label={resizeLabel}
            share={layout.share}
            resizing={layout.resizing}
            onResizing={layout.setResizing}
            onShare={layout.setShare}
          />
        )}
        <div ref={attach} style={{ display: 'contents' }} />
      </div>
      {createPortal(children, host)}
    </>
  );
}
