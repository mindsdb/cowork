import { useId, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react';

import { useTranslation } from '../../../lib/i18n';
import { host } from '../../../platform/host';
import Button from '../../components/ui/Button';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import { TEXT_SLOT, withTextSlot } from '../../lib/textSlot';
import { displayFolder } from '../../terminal/userTerminalLabels';

const PATH = 'break-all font-mono text-[12px]';
/* Taller than a small dialog's 480px cap, so the folder's four files and the
   line that a hand-over can't be undone show without a scroll
   (LibraryFolderProjectPageFiles). A dialog with fewer lines shrinks to them. */
const MAX_HEIGHT = 'min(760px, 86vh)';

interface LibraryFolderSaveDialogProps {
  readonly open: boolean;
  /* The folder the Save would set, as the folder picker answered it. */
  readonly folder: string | null;
  /* Called on Save folder. The dialog doesn't close itself: the caller closes
     it and runs the Save. */
  readonly onSave: () => void;
  /* Called on Cancel, Esc, the X and a click outside. Nothing is saved. */
  readonly onClose: () => void;
  /* Where focus goes when the dialog closes: the button that opened it. Once
     that button has left the document, as it has when a Save answered before
     the dialog finished closing, focus goes nowhere and the caller places it. */
  readonly finalFocus: RefObject<HTMLElement | null>;
  /* Holds the dialog's content, so the caller can tell whether focus is in
     the dialog. */
  readonly contentRef: RefObject<HTMLDivElement | null>;
  /* Lines under the message, such as the folder's own files the Save asks
     about. */
  readonly children?: ReactNode;
}

/*
 * Asks before a project's Library folder is saved, since a saved folder can't
 * be changed or cleared. It names the folder, says what Cowork does with it,
 * and says that Cowork finds the folder by its path. It opens over Project
 * settings, so every way to dismiss it closes only this dialog and keeps the
 * settings and the picked folder as they were.
 */
export function LibraryFolderSaveDialog({
  open, folder, onSave, onClose, finalFocus, contentRef, children,
}: LibraryFolderSaveDialogProps) {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const saveButton = useRef<HTMLButtonElement>(null);
  /* Base UI treats a ref as the place to return focus to even when the ref
     holds nothing, and then falls back to whatever had focus before the outer
     dialog opened, such as the button behind Project settings that opened it.
     A function that answers false returns focus nowhere instead. */
  const returnFocus = () => finalFocus.current ?? false;
  /* Save folder holds focus as the dialog opens, so an Enter held on the row's
     Save folder… would press it with its repeats. A repeat presses nothing, as
     in ConfirmModal, so the Save takes a press of its own. */
  const ignoreRepeat = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Enter' && event.repeat) event.preventDefault();
  };
  return (
    <Modal open={open && folder !== null} onClose={onClose} size="sm" maxHeight={MAX_HEIGHT} labelledBy={titleId} initialFocus={saveButton} finalFocus={returnFocus}>
      <div ref={contentRef} className="contents">
        <ModalHeader id={titleId} title={t('projectSettings.libraryFolder.confirm.title')} onClose={onClose} />
        <ModalBody>
          <div className="grid gap-3 text-sm text-ink-2">
            {folder !== null && <p className="m-0">
              {withTextSlot(
                t('projectSettings.libraryFolder.confirm.message', { path: TEXT_SLOT }),
                <code className={PATH} title={folder}>{displayFolder(folder, host.homeDir)}</code>,
              )}
            </p>}
            <p className="m-0">{t('projectSettings.libraryFolder.confirm.final')}</p>
            {children}
          </div>
        </ModalBody>
        <ModalFooter cancel={<Button variant="subtle" onClick={onClose}>{t('code:projectSettings.cancel')}</Button>}>
          <Button ref={saveButton} variant="primary" onClick={onSave} onKeyDown={ignoreRepeat}>{t('projectSettings.libraryFolder.confirm.save')}</Button>
        </ModalFooter>
      </div>
    </Modal>
  );
}
