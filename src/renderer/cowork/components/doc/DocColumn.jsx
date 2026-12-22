// The chat's doc column: the doc pane beside the conversation (over it on a
// phone), with the divider that resizes it. `side` is useDocBesideChat's.
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import DocPane from './DocPane';
import { SHARE_MAX, SHARE_MIN, docShare, docShareAt, docShareForKey } from './docLayout';
import { useTranslation } from '../../../lib/i18n';

const pct = (share) => Math.round(share * 100);

/**
 * The divider. The pointer is captured on it, so the drag's moves and its end
 * (released, cancelled, or the capture lost) all arrive here, and nothing
 * outlives the column.
 */
function Resizer({ areaRef, share, resizing, onResizing, onShare }) {
  const { t } = useTranslation('docs');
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
      aria-label={t('column.resize')}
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

export default function DocColumn({ side, narrow, areaRef }) {
  const { doc } = side;
  const column = (
    <div
      // Narrow: a full-screen sheet over the chat (.phone-sheet), clear of the
      // status bar and the keyboard.
      className={narrow ? 'phone-sheet z-[52]' : 'relative min-w-0 min-h-0'}
      style={narrow ? undefined : { height: '100%' }}
    >
      {!narrow && !side.expanded && (
        <Resizer areaRef={areaRef} share={side.share} resizing={side.resizing} onResizing={side.setResizing} onShare={side.setShare} />
      )}
      <DocPane
        key={doc.artifactId}
        projectRef={doc.projectRef}
        artifactId={doc.artifactId}
        title={doc.title}
        initialTab={doc.tabId}
        expanded={side.expanded}
        fillsWindow={narrow}
        onToggleExpand={narrow ? undefined : side.toggleExpand}
        onClose={side.close}
        onAskAgent={side.askAgent}
        onViewChange={side.onViewChange}
      />
    </div>
  );
  // Over the chat it goes on the page itself: inside the chat it sits below
  // the phone's top bar (MobileShell), which then covers its header and X.
  return narrow ? createPortal(column, document.body) : column;
}
