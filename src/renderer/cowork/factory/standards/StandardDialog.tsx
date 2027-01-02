/*
 * The dialog Settings › Standards and learning opens on one standard: Edit
 * opens its text in the Markdown editor, and Re-import shows the file picked
 * beside the text agents load now. Nothing changes until Save, Save waits
 * until an edit changes the text unless the file on disk is a link or not a
 * regular file, and the dialog stays open on a refusal so its text isn't
 * lost.
 */
import { Suspense, useId, useRef, useState } from 'react';

import { useTranslation } from '../../../lib/i18n';
import MarkdownEditor from '../../components/markdown/LazyMarkdownEditor';
import { joinFileText, splitFileText } from '../../components/markdown/markdownEditorText';
import Button from '../../components/ui/Button';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import { LibraryDiff } from '../library/LibraryDiff';
import { StandardNoticeText, type StandardNotice } from './StandardNotice';

/* Edit: the standard's text, to change by hand, and whether the file in
   Cowork's standards folder is a link or not a regular file (the row's
   unreadable_on_disk). Re-import: a file's text to take in place of the
   standard's, with the file's name. */
export type StandardDialogOpen =
  | { readonly mode: 'edit'; readonly name: string; readonly text: string; readonly unreadableOnDisk: boolean }
  | { readonly mode: 'reimport'; readonly name: string; readonly text: string; readonly fileName: string; readonly fileText: string };

interface StandardDialogProps {
  open: StandardDialogOpen;
  /* Saves the text, with the file's name for a re-import or null for an edit,
     and answers the notice to show, or null once it is saved. */
  onSave: (text: string, sourceName: string | null) => Promise<StandardNotice | null>;
  onClose: () => void;
}

export function StandardDialog({ open, onSave, onClose }: StandardDialogProps) {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const [file] = useState(() => splitFileText(open.mode === 'edit' ? open.text : open.fileText));
  const draft = useRef(file.text);
  /* Whether the edit's text differs from the stored text, so Save would
     write a version. */
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<StandardNotice | null>(null);
  /* An edit's Save waits until the text changes, so an unchanged edit writes
     no version. Any save replaces a file on disk that is a link or not a
     regular file (save_standard in cowork-server's
     cowork/factory/memory_versions.py), as the row's notice says, so then
     Save takes the text unchanged too. */
  const waitsForChange = open.mode === 'edit' && !open.unreadableOnDisk;

  /* The edit with the stored text's byte order mark, so an unchanged line
     keeps its exact bytes, or the file's text. */
  function textToSave(): string {
    return open.mode === 'edit' ? joinFileText({ ...file, text: draft.current }) : open.fileText;
  }

  async function save() {
    const text = textToSave();
    if (busy || (waitsForChange && text === open.text)) return;
    setBusy(true);
    setNotice(null);
    const next = await onSave(text, open.mode === 'edit' ? null : open.fileName);
    setBusy(false);
    if (next) setNotice(next);
    else onClose();
  }

  const title = open.mode === 'edit'
    ? t('standards.dialog.editTitle', { name: open.name })
    : t('standards.dialog.reimportTitle', { name: open.name });

  return (
    <Modal open onClose={busy ? undefined : onClose} size="lg" labelledBy={titleId} height="80vh">
      <ModalHeader id={titleId} title={title} onClose={busy ? undefined : onClose}
        subtitle={open.mode === 'reimport' ? t('standards.dialog.reimportLead', { file: open.fileName }) : undefined} />
      <ModalBody style={{ display: 'flex', flexDirection: 'column', gap: 12, minHeight: 0, flex: 1 }}>
        {open.mode === 'edit' ? (
          <Suspense fallback={null}>
            <MarkdownEditor docKey="standard" initialText={file.text} separator={file.separator}
              onChange={(text) => {
                draft.current = text;
                setChanged(joinFileText({ ...file, text }) !== open.text);
              }}
              onSave={() => void save()} ariaLabel={open.name} focusOnOpen className="min-h-0 flex-1" />
          </Suspense>
        ) : (
          <div className="min-h-0 flex-1">
            <LibraryDiff before={{ label: t('standards.dialog.now'), text: open.text }}
              after={{ label: open.fileName, text: file.text }} />
          </div>
        )}
        {notice && <StandardNoticeText notice={notice} />}
      </ModalBody>
      <ModalFooter cancel={<Button variant="subtle" disabled={busy} onClick={onClose}>{t('standards.dialog.cancel')}</Button>}>
        <Button variant="primary" disabled={busy || (waitsForChange && !changed)} onClick={() => void save()}>
          {busy ? t('standards.dialog.saving') : t('standards.dialog.save')}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
