// The artifact viewer over the page: ArtifactPane in a dialog. The pane mounts
// on every open and unmounts on close, keyed by an open counter, so nothing
// from one open reaches the next. Esc and the backdrop go through the pane's
// unsaved-text guard.
import { useRef } from 'react';
import { Modal } from '../ui/Modal';
import { useBreakpoint } from '../../hooks/useBreakpoint';
import { ArtifactPane } from './ArtifactPane';
import { useOpenSeq } from './openSeq';
import { useViewerModal } from './useViewerLayout';

export function ArtifactViewer({ open, artifact, onClose, ...rest }) {
  const { layout, toggle, modalProps } = useViewerModal(open);
  const { isMobile } = useBreakpoint();
  const leave = useRef(null);
  const openSeq = useOpenSeq(open, artifact);
  if (!open || !artifact) return null;
  return (
    <Modal
      open
      onClose={() => (leave.current ? leave.current(null) : onClose?.())}
      {...modalProps}
      labelledBy="artifact-viewer-title"
    >
      <ArtifactPane
        key={openSeq}
        openNonce={openSeq}
        variant="modal"
        artifact={artifact}
        onClose={onClose}
        maximized={layout.maximized}
        onToggleMaximized={isMobile ? undefined : () => toggle('maximized')}
        registerLeave={(fn) => { leave.current = fn; }}
        {...rest}
      />
    </Modal>
  );
}
