// A chat's right-hand column: the item beside the conversation (over it on a
// narrow window), with the divider that resizes it. `layout` is
// useSideColumnLayout's.
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { SHARE_MAX, SHARE_MIN, docShare, docShareAt, docShareForKey } from '../doc/docLayout';

const pct = (share) => Math.round(share * 100);

/**
 * The divider. The pointer is captured on it, so the drag's moves and its end
 * (released, cancelled, or the capture lost) all arrive here, and nothing
 * outlives the column.
 */
function Resizer({ areaRef, label, share, resizing, onResizing, onShare }) {
  const box = useRef(/** @type {DOMRect | null} */ (null)); // the chat area, measured when the drag starts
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

export default function SideColumn({ narrow, areaRef, layout, resizeLabel, children }) {
  const column = (
    <div
      // Narrow: a full-screen sheet over the chat (.phone-sheet), clear of the
      // status bar and the keyboard.
      className={narrow ? 'phone-sheet z-[52]' : 'relative min-w-0 min-h-0'}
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
      {children}
    </div>
  );
  // Over the chat it goes on the page itself: inside the chat it sits below
  // the phone's top bar (MobileShell), which then covers its header and X.
  return narrow ? createPortal(column, document.body) : column;
}
