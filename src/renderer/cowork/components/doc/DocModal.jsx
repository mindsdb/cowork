// A doc opened over the page (from the library or the rail), in the doc editor.
// Like the artifact viewer it opens full screen or at the viewer's own size,
// sharing that remembered choice; full screen on a Mac makes its header the
// window's title bar. Its rail offers Open chat, the chat the doc was made in,
// unless that chat is the one on screen (`conversationId`); the doc then stays
// open beside that chat, on the tab it showed here. Not on a narrow window,
// where a doc beside the chat covers it. The ask bar's Open in chat does the
// same for the chat the bar sent its message to.
import { useCallback, useContext, useRef } from 'react';
import { Modal } from '../ui/Modal';
import DocPane from './DocPane';
import { useViewerModal } from '../artifact/useViewerLayout';
import { useOriginChatAction } from '../artifact/useOriginChatAction';
import { OriginChatContext } from '../../lib/originChat';
import { useBreakpoint } from '../../hooks/useBreakpoint';
import { useTranslation } from '../../../lib/i18n';
import './docModal.css';

export default function DocModal({ artifact, onClose, onAskAgent, conversationId = null }) {
  const { t } = useTranslation('docs');
  const { layout, toggle, modalProps } = useViewerModal(true);
  const { isNarrow, isMobile } = useBreakpoint();
  const shownTab = useRef(/** @type {string | null} */ (null));
  const onViewChange = useCallback((view) => { shownTab.current = view.tab; }, []);
  const openChat = useOriginChatAction({
    artifact,
    open: true,
    conversationId,
    close: (then) => {
      onClose?.();
      then();
    },
    dock: isNarrow ? undefined : () => ({ tabId: shownTab.current }),
  });
  const chats = useContext(OriginChatContext);
  const openAskChat = chats ? (id) => {
    onClose?.();
    chats.open(id, isNarrow ? undefined : { dock: { artifact, tabId: shownTab.current } });
  } : undefined;
  return (
    <Modal open onClose={onClose} ariaLabel={artifact.title || t('doc')} {...modalProps}>
      <DocPane
        key={artifact.id}
        variant="modal"
        fillsWindow={layout.maximized}
        maximized={layout.maximized}
        // Always full screen on a phone (a sheet, ui/Modal): no maximize there.
        onToggleMaximized={isMobile ? undefined : () => toggle('maximized')}
        projectRef={artifact.projectId || 'local'}
        artifactId={artifact.id}
        title={artifact.title}
        onClose={onClose}
        onAskAgent={onAskAgent}
        onOpenChat={openAskChat}
        onViewChange={onViewChange}
        railActions={openChat ? [openChat] : []}
      />
    </Modal>
  );
}
